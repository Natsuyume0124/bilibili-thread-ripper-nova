"use strict";
// Which frames of a bilibili page get the script: the page itself and the live player's iframe.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");

async function open({ hostname, frame }) {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const script = buildNovaUserscript();
  // The manager's side only: what the page code does is not of interest here.
  const source = `function pageCode() { document.documentElement.setAttribute("data-btr-userscript", ""); }\n${script.slice(script.indexOf("\n/* src/nova/command-key.js */"), script.lastIndexOf("})();"))}`;
  const seen = { scripts: 0, listeners: [], menus: [], watched: [], reads: 0 };
  const attributes = new Map();
  const documentElement = {
    hasAttribute: (name) => attributes.has(name), getAttribute: (name) => attributes.get(name) ?? null,
    setAttribute: (name, value) => attributes.set(name, value),
    append() {}
  };
  const context = vm.createContext({
    console, crypto: globalThis.crypto, TextEncoder, location: { hostname },
    CustomEvent: class { constructor(type, init) { Object.assign(this, { type, ...init }); } },
    document: { documentElement, addEventListener: (type) => seen.listeners.push(type), dispatchEvent() {}, createElement: () => ({ remove() {} }) },
    GM: { getValue: async () => { seen.reads += 1; return undefined; }, setValue: async () => {} },
    GM_addValueChangeListener: (name) => seen.watched.push(name),
    GM_registerMenuCommand: (name) => seen.menus.push(name),
    GM_addElement: () => { seen.scripts += 1; attributes.set("data-btr-userscript", ""); return { remove() {} }; }
  });
  const window = vm.runInContext("globalThis", context);
  window.window = window;
  window.self = window;
  if (frame === "unreadable") Object.defineProperty(window, "top", { get() { throw new Error("blocked"); } });
  else window.top = frame ? {} : window;
  vm.runInContext(source, context, { filename: "manager-side.js" });
  await new Promise((resolve) => setImmediate(resolve));
  return { ...seen, attributes: attributes.size };
}

test("comment and event iframes get nothing at all", async () => {
  for (const where of [{ hostname: "www.bilibili.com", frame: true }, { hostname: "message.bilibili.com", frame: true }, { hostname: "www.bilibili.com", frame: "unreadable" }]) {
    assert.deepEqual(await open(where), { scripts: 0, listeners: [], menus: [], watched: [], reads: 0, attributes: 0 }, JSON.stringify(where));
  }
});

test("the page itself gets the script and the six menu entries", async () => {
  const page = await open({ hostname: "www.bilibili.com", frame: false });
  assert.deepEqual([page.scripts, page.menus.length], [1, 6]);
  assert.deepEqual(page.watched, ["sync", "local"]);
  assert.ok(page.listeners.includes("btr-userscript-storage-request"));
});

test("the live player's iframe gets the script, without menu entries of its own", async () => {
  const frame = await open({ hostname: "live.bilibili.com", frame: true });
  assert.deepEqual([frame.scripts, frame.menus.length], [1, 0]);
  assert.ok(frame.listeners.includes("btr-userscript-storage-request"));
});
