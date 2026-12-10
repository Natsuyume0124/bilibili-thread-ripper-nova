"use strict";
// What a page script running after BTR can try against the takeover switch. The NOVA modules
// are loaded inside the page context, as in the bundle, so prototype patches reach them.
// From an independent review of 0.7.3 (2026-12-09) and the follow-up checks it prompted.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const COMMAND_KEY = "0123456789abcdef".repeat(4);
const PAGE_MODULES = ["feature-flags.js", "telemetry.js", "command-mac.js", "legacy-adapter.js"];
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

function bridgeDocument(ready) {
  const listeners = new Map();
  const element = {
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    hasAttribute(name) { return this.attributes.has(name); }
  };
  return {
    documentElement: ready ? element : null,
    visibilityState: "visible",
    querySelector() { return null; },
    addEventListener(type, callback) {
      const set = listeners.get(type) || new Set();
      set.add(callback);
      listeners.set(type, set);
    },
    removeEventListener(type, callback) { listeners.get(type)?.delete(callback); },
    dispatchEvent(event) {
      for (const callback of listeners.get(event.type) || []) callback(event);
      return true;
    },
    emit(type) { this.dispatchEvent({ type, detail: undefined }); },
    makeReady() { this.documentElement = element; }
  };
}

async function setup({ ready = true } = {}) {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap, COMMAND_KEY_PLACEHOLDER } = await import("../../scripts/nova/build.mjs");
  const doc = bridgeDocument(ready);
  const menus = new Map();
  const CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
  const crypto = { subtle: globalThis.crypto.subtle, getRandomValues: (bytes) => globalThis.crypto.getRandomValues(bytes) };
  const page = vm.createContext({ document: doc, CustomEvent, crypto, TextEncoder });
  for (const file of PAGE_MODULES) {
    const source = path.join(__dirname, "../../src/nova", file);
    if (fs.existsSync(source)) vm.runInContext(fs.readFileSync(source, "utf8"), page, { filename: file });
  }
  vm.runInContext(buildPageRealmBridgeBootstrap().split(COMMAND_KEY_PLACEHOLDER).join(COMMAND_KEY), page);
  const manager = vm.createContext({
    document: doc, CustomEvent, crypto, TextEncoder, __btrNovaCommandKey: COMMAND_KEY,
    GM: { getValue: async (_key, fallback) => fallback, setValue: async () => {} },
    GM_registerMenuCommand(label, callback) { menus.set(label, callback); }
  });
  vm.runInContext(buildManagerRealmBridgeBootstrap(), manager);
  await settle();
  const takeover = () => page.__BTR_NOVA_SESSION__?.flags.isEnabled("controlledMode") === true;
  return { doc, page, menus, takeover, on: () => menus.get("NOVA 接管（實驗）：開啟")(), off: () => menus.get("NOVA 接管（實驗）：關閉")() };
}

test("a second installPageBridge from a page script, with its own root, crypto and key, gets nowhere", async () => {
  const h = await setup();
  assert.equal(h.takeover(), false);
  // The reviewer's exploit: a fake root whose crypto accepts every MAC, adopting the real session.
  const result = vm.runInContext(`(() => {
    let captured = null;
    const returned = __BTR_NOVA_LEGACY_ADAPTER__.installPageBridge({
      root: {
        crypto: { subtle: { importKey: () => Promise.resolve({}), verify: () => Promise.resolve(true) } },
        __BTR_NOVA_SESSION__: __BTR_NOVA_SESSION__
      },
      document: {
        documentElement: { setAttribute() {} },
        addEventListener(type, callback) { if (type === "btr-nova-manager-command") captured = callback; },
        removeEventListener() {}, dispatchEvent() { return true; }
      },
      commandKey: "00".repeat(32)
    });
    if (captured) captured({ detail: JSON.stringify({ v: 2, command: "takeover-on", sequence: 1, mac: "a".repeat(64) }) });
    return { sameBridge: returned === __BTR_NOVA_PAGE_BRIDGE__, captured: Boolean(captured) };
  })()`, h.page);
  await settle();
  assert.equal(h.takeover(), false, "the takeover switch stays off");
  assert.equal(result.captured, false, "no second command listener was installed");
  assert.equal(result.sameBridge, true, "a later install returns the bridge BTR installed");
  h.on();
  await settle();
  assert.equal(h.takeover(), true, "the user's menu still reaches the real session");
});

test("writing the page bridge's session field does not redirect the user's commands", async () => {
  const h = await setup();
  vm.runInContext(`try { __BTR_NOVA_PAGE_BRIDGE__.session = { enable() {}, disable() {}, clear() {} }; } catch (_error) {}`, h.page);
  h.on();
  await settle();
  assert.equal(h.takeover(), true, "the command reached the session the bridge created");
  assert.equal(h.page.__BTR_NOVA_PAGE_BRIDGE__.session, h.page.__BTR_NOVA_SESSION__);
});

test("a patched Set.prototype.has cannot turn a shadow-flag call into the takeover switch", async () => {
  const h = await setup();
  vm.runInContext(`(() => {
    const original = Set.prototype.has;
    Set.prototype.has = function () { return true; };
    try { __BTR_NOVA_SESSION__.flags.set("controlledMode", true); }
    finally { Set.prototype.has = original; }
  })()`, h.page);
  assert.equal(h.takeover(), false);
});

test("a page that patches WeakMap before the session is created captures no takeover setter", async () => {
  const h = await setup({ ready: false });
  vm.runInContext(`globalThis.capturedFunctions = [];
    for (const name of ["set", "get"]) {
      const original = WeakMap.prototype[name];
      WeakMap.prototype[name] = function (key, value) {
        if (typeof value === "function") capturedFunctions.push(value);
        const result = original.call(this, key, value);
        if (typeof result === "function") capturedFunctions.push(result);
        return result;
      };
    }`, h.page);
  h.doc.makeReady();
  h.doc.emit("DOMContentLoaded");
  await settle();
  assert.ok(h.page.__BTR_NOVA_SESSION__, "the session was created after the patch");
  vm.runInContext(`for (const capture of capturedFunctions) { try { capture(true); } catch (_error) {} }`, h.page);
  assert.equal(h.takeover(), false);
});

test("the takeover menu applies at once: no promise lies between the manager and the page", async () => {
  const h = await setup();
  h.on();
  assert.equal(h.takeover(), true, "applied in the click's own turn");
  h.off();
  assert.equal(h.takeover(), false);
  assert.equal(h.page.__BTR_NOVA_PAGE_BRIDGE__.commandAuth, "ready");
});

test("a patched Object.hasOwn cannot switch an enabled takeover off", async () => {
  const h = await setup();
  h.on();
  assert.equal(h.takeover(), true);
  vm.runInContext(`Object.hasOwn = () => false;`, h.page);
  assert.equal(h.takeover(), true, "isEnabled uses the hasOwn captured at load");
});

test("Object.freeze replaced before a deferred session is created leaves its flags frozen", async () => {
  const h = await setup({ ready: false });
  vm.runInContext(`Object.freeze = (value) => value;`, h.page);
  h.doc.makeReady();
  h.doc.emit("DOMContentLoaded");
  await settle();
  vm.runInContext(`try { __BTR_NOVA_SESSION__.flags.isEnabled = () => true; } catch (_error) {}`, h.page);
  assert.equal(h.takeover(), false);
  assert.equal(Object.isFrozen(h.page.__BTR_NOVA_SESSION__.flags), true);
  assert.equal(Object.isFrozen(h.page.__BTR_NOVA_SESSION__), true);
});
