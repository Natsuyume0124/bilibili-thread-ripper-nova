"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const regionChannel = "__BTR_REGION_CONTROL_V1__";
const btrChannel = "__BILI_RANGE_ACCELERATOR_V1__";

function contentBridgeHarness() {
  const source = fs.readFileSync(path.join(root, "region-companion/src/content-bridge.js"), "utf8");
  let listener;
  const requests = [];
  const replies = [];
  const pageWindow = {
    addEventListener(type, callback) { if (type === "message") listener = callback; },
    postMessage(message, target) { replies.push({ message, target }); }
  };
  let callback;
  vm.runInNewContext(source, {
    window: pageWindow,
    location: { origin: "https://www.bilibili.com" },
    chrome: { runtime: {
      get lastError() { return null; },
      sendMessage(message, done) { requests.push(message); callback = done; }
    } },
    Set
  });
  return {
    requests, replies,
    send(data, origin = "https://www.bilibili.com") { listener({ source: pageWindow, origin, data }); },
    reply(value) { callback(value); }
  };
}

function btrBridgeHarness() {
  const source = fs.readFileSync(path.join(root, "src/bridge.js"), "utf8");
  const listeners = new Map();
  const messages = [];
  let timerId = 0;
  const pageWindow = {
    top: null,
    addEventListener(type, callback) { const list = listeners.get(type) || []; list.push(callback); listeners.set(type, list); },
    postMessage(message, target) { messages.push({ message, target }); }
  };
  pageWindow.top = pageWindow;
  const document = {
    getElementById() { return null; },
    documentElement: { getAttribute() { return ""; } }
  };
  const chrome = { storage: {
    sync: {
      get(_keys, callback) { callback({}); },
      set(_value, callback) { callback?.(); },
      remove(_keys, callback) { callback?.(); }
    },
    onChanged: { addListener() {}, removeListener() {} }
  } };
  const context = vm.createContext({
    window: pageWindow, document, chrome, location: { origin: "https://www.bilibili.com", hostname: "www.bilibili.com" },
    setTimeout() { return ++timerId; }, clearTimeout() {}, console: { error() {} }
  });
  context.globalThis = context;
  vm.runInContext(source, context, { filename: "bridge.js" });
  return { listeners, messages, pageWindow, emit(event) { for (const listener of listeners.get("message") || []) listener(event); } };
}

const companion = contentBridgeHarness();
companion.send({ channel: regionChannel, direction: "page-to-companion", requestId: "r1", operation: "set", regionMode: "mainland" }, "https://attacker.example");
assert.equal(companion.requests.length, 0, "cross-origin region messages are ignored");
companion.send({ channel: regionChannel, direction: "page-to-companion", requestId: "r2", operation: "playurl-result", regionMode: "hkmt", outcome: "success" });
assert.equal(companion.requests.length, 0, "the bridge does not accept playinfo or per-request health reports");
companion.send({ channel: regionChannel, direction: "page-to-companion", requestId: "r3", operation: "set", regionMode: "hkmt", cookie: "must-not-forward" });
assert.deepEqual(JSON.parse(JSON.stringify(companion.requests[0])), { type: "btr-region:set", regionMode: "hkmt" });
companion.reply({ ok: true, regionMode: "hkmt", activeRegionMode: "hkmt", availability: true, health: "healthy", controlOwnership: "owned", playinfo: "must-not-forward", token: "must-not-forward" });
assert.deepEqual(Object.keys(companion.replies[0].message.status).sort(), ["availability", "controlOwnership", "health", "regionMode"].sort());
assert.equal(companion.replies[0].message.status.regionMode, "hkmt");
assert.equal(companion.replies[0].target, "https://www.bilibili.com");
assert.equal(JSON.stringify(companion.replies[0]).includes("must-not-forward"), false, "response fields are allowlisted before crossing into the page");
companion.send({ channel: regionChannel, direction: "page-to-companion", requestId: "r4", operation: "health", regionMode: "hkmt", health: "degraded", signedUrl: "must-not-forward" });
assert.deepEqual(JSON.parse(JSON.stringify(companion.requests[1])), { type: "btr-region:health", regionMode: "hkmt", health: "degraded" });
companion.reply({ ok: true, regionMode: "hkmt", activeRegionMode: "hkmt", availability: true, health: "degraded", controlOwnership: "owned", signedUrl: "must-not-forward" });
assert.equal(JSON.stringify(companion.replies[1]).includes("must-not-forward"), false);

const btr = btrBridgeHarness();
const initialRequest = btr.messages.find(item => item.message.channel === regionChannel)?.message;
assert.equal(initialRequest?.operation, "get", "BTR reads the companion's persisted mode on startup");
assert.deepEqual(Object.keys(initialRequest).sort(), ["channel", "direction", "operation", "requestId"].sort());
btr.emit({ source: btr.pageWindow, origin: "https://www.bilibili.com", data: {
  channel: regionChannel, direction: "companion-to-page", requestId: initialRequest.requestId,
  status: { regionMode: "mainland", availability: true, health: "healthy", controlOwnership: "owned", signedUrl: "must-not-forward" }
} });
const published = btr.messages.find(item => item.message.channel === btrChannel && item.message.type === "region-state")?.message.payload;
assert.deepEqual(Object.keys(published).sort(), ["availability", "controlOwnership", "health", "regionMode"].sort());
assert.equal(published.regionMode, "mainland");
assert.equal(JSON.stringify(published).includes("must-not-forward"), false);

btr.emit({ source: btr.pageWindow, origin: "https://www.bilibili.com", data: {
  channel: btrChannel, type: "region-set", payload: { regionMode: "hkmt", token: "ignored" }
} });
const setRequest = btr.messages.filter(item => item.message.channel === regionChannel && item.message.operation === "set").at(-1)?.message;
assert.ok(btr.messages.some(item => item.message.channel === btrChannel && item.message.type === "region-pending"));
assert.equal(btr.messages.filter(item => item.message.channel === btrChannel && item.message.type === "region-state").length, 1,
  "the player is not invalidated until the companion acknowledges its effective mode");
assert.equal(setRequest.regionMode, "hkmt");
assert.equal(Object.hasOwn(setRequest, "token"), false);
assert.equal(Object.hasOwn(setRequest, "signedUrl"), false);
btr.emit({ source: btr.pageWindow, origin: "https://www.bilibili.com", data: {
  channel: btrChannel, type: "region-health", payload: { regionMode: "hkmt", health: "healthy", signedUrl: "ignored" }
} });
const healthRequest = btr.messages.filter(item => item.message.channel === regionChannel && item.message.operation === "health").at(-1)?.message;
assert.equal(healthRequest.regionMode, "hkmt");
assert.equal(healthRequest.health, "healthy");
assert.equal(Object.hasOwn(healthRequest, "signedUrl"), false);

const panel = fs.readFileSync(path.join(root, "src/settings-panel.js"), "utf8");
assert.match(panel, /aria-label="地區解鎖"/);
assert.match(panel, /name="region-mode" value="off"/);
assert.match(panel, /name="region-mode" value="hkmt"/);
assert.match(panel, /name="region-mode" value="mainland"/);

console.log("Region bridge allowlist and settings tests passed");
