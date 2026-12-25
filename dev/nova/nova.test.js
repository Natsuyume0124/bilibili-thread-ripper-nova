"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { DEFAULT_FLAGS, createFeatureFlags } = require("../../src/nova/feature-flags.js");
const { createTelemetry, MAX_BYTES, EVENT_TYPES } = require("../../src/nova/telemetry.js");
const { attachVideoObserver, bootstrap, createSession } = require("../../src/nova/legacy-adapter.js");
const { createTransportObserver } = require("../../src/nova/transport-observer.js");
const { parseJSONL, replay } = require("./trace-replay.js");

// The manager signs each command with an HMAC under a per-load key the loader writes into the
// page code (src/nova/command-mac.js, synchronous). The bridge contexts still get the host's
// WebCrypto, which a test below patches to show it plays no part; the manager's saved choices
// arrive a few ticks later, after its storage answers.
const COMMAND_KEY = "0123456789abcdef".repeat(4);
const CRYPTO_GLOBALS = Object.freeze({ crypto: globalThis.crypto, TextEncoder });
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

function fakeVideo() {
  const listeners = new Map();
  let frameCallback = null;
  let currentTime = 10;
  let source = "https://cdn.example/video.m4s?token=not-for-telemetry";
  const video = {
    readyState: 3,
    networkState: 2,
    paused: true,
    playbackRate: 1,
    buffered: { length: 1, start: () => 5, end: () => 20 },
    playCalls: 0,
    pauseCalls: 0,
    timeWrites: 0,
    sourceWrites: 0,
    addEventListener(name, callback) {
      const set = listeners.get(name) || new Set();
      set.add(callback);
      listeners.set(name, set);
    },
    removeEventListener(name, callback) { listeners.get(name)?.delete(callback); },
    emit(name) {
      for (const callback of listeners.get(name) || []) callback({ type: name, target: video });
    },
    requestVideoFrameCallback(callback) { frameCallback = callback; return 7; },
    cancelVideoFrameCallback(id) { if (id === 7) frameCallback = null; },
    presentFrame(at) { const callback = frameCallback; frameCallback = null; callback?.(at, { presentedFrames: 1 }); },
    play() { this.playCalls += 1; return Promise.resolve(); },
    pause() { this.pauseCalls += 1; }
  };
  Object.defineProperties(video, {
    currentTime: { get: () => currentTime, set: (value) => { currentTime = value; video.timeWrites += 1; } },
    src: { get: () => source, set: (value) => { source = value; video.sourceWrites += 1; } }
  });
  return video;
}

test("all systems default off; shadow flags cannot enable controlled mode", () => {
  const flags = createFeatureFlags();
  assert.deepEqual(flags.snapshot(), DEFAULT_FLAGS);
  assert.equal(flags.set("n6VerifiedCache", true), false);
  assert.equal(flags.isEnabled("n6VerifiedCache"), false);
  flags.enableShadowTelemetry();
  assert.equal(flags.isEnabled("n9Telemetry"), true);
  assert.equal(flags.isEnabled("shadowMode"), true);
  for (const name of ["n1RouteIntelligence", "n2BufferForecast", "n3StartupPolicy", "n4RangePolicy", "n5HedgeController", "n6VerifiedCache", "n7FlowPacer", "n8AbrLab", "controlledMode"]) {
    assert.equal(flags.isEnabled(name), false, `${name} remains disabled`);
  }
});

test("bundle verifies the upstream seal and installs the shadow observer before player capture", async () => {
  const { buildNovaUserscript, NOVA_VERSION } = await import("../../scripts/nova/build.mjs");
  const source = buildNovaUserscript();
  const observer = source.indexOf("/* NOVA transport observer and takeover advisor, fed by the downloader's attempt records */");
  const downloader = source.indexOf("/* src/idm-downloader.js */");
  assert.ok(downloader >= 0 && observer > downloader, "the observer registers after the downloader factory exists");
  const player = source.indexOf("/* src/native-mse-player.js */");
  assert.equal(NOVA_VERSION, "0.8.3-experimental");
  assert.ok(observer >= 0 && player > observer, "factory hook installation precedes frozen native player imports");
  assert.doesNotMatch(source, /__BTR_NOVA_TRANSPORT_BRIDGE__/, "the transport bridge is never put on the page's global object");
  const pageCodeEnd = source.indexOf("/* NOVA per-load command key");
  assert.ok(pageCodeEnd > player && pageCodeEnd < source.indexOf("/* user_scripts/adapter/loader.js */"));
  assert.equal(source.slice(0, pageCodeEnd).split("__BTR_NOVA_COMMAND_KEY__").length - 1, 1, "the page code holds the key placeholder once");
  assert.ok(source.includes('const source = `(${pageCode})();`.split("__BTR_NOVA_COMMAND_KEY__").join(__btrNovaCommandKey);'),
    "the loader writes this page load's command key into the page code it injects");
  assert.match(source, /__BTR_NOVA_TRANSPORT_OBSERVER__/);
  assert.match(source, /NOVA page-realm session and bounded manager bridge/);
  assert.match(source, /NOVA manager-realm preferences and menus/);
  assert.match(source, /BTR NOVA Experimental/);
  assert.doesNotMatch(source, /^\/\/ @(?:require|resource|connect|icon)\b/m);
  const root = "https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest";
  assert.deepEqual(source.match(/^\/\/ @(?:updateURL|downloadURL)\s+.*$/gm),
    ["// @updateURL    " + root + ".meta.js", "// @downloadURL  " + root + ".user.js"]);
});

test("the whole NOVA bundle compiles", async () => {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const vmModule = require("node:vm");
  assert.doesNotThrow(() => new vmModule.Script(buildNovaUserscript(), { filename: "BTR-NOVA.user.js" }));
});

test("same-realm NOVA bridge initializes one session and seven manager menus", async () => {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap } = await import("../../scripts/nova/build.mjs");
  const doc = createBridgeDocument(true);
  const menus = new Map();
  const context = vm.createContext({
    document: doc,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    __BTR_NOVA_FEATURE_FLAGS__: require("../../src/nova/feature-flags.js"),
    __BTR_NOVA_TELEMETRY__: require("../../src/nova/telemetry.js"),
    __BTR_NOVA_COMMAND_MAC__: require("../../src/nova/command-mac.js"),
    GM: { getValue: async () => false, setValue: async () => {} },
    GM_registerMenuCommand(label, callback) { menus.set(label, callback); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/nova/legacy-adapter.js"), "utf8"), context);
  vm.runInContext(buildPageRealmBridgeBootstrap(), context);
  const session = context.__BTR_NOVA_SESSION__;
  vm.runInContext(buildManagerRealmBridgeBootstrap(), context);
  await new Promise((resolve) => setImmediate(resolve));
  vm.runInContext(buildPageRealmBridgeBootstrap(), context);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), context);
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(session, "page realm created NOVA session");
  assert.equal(context.__BTR_NOVA_SESSION__, session, "repeated bridge installation does not create a second session");
  assert.equal(menus.size, 7, "manager realm registered exactly seven commands once");
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "default preference remains off");
  assert.equal(session.flags.isEnabled("controlledMode"), false, "the takeover switch starts off");
});

test("cross-realm NOVA bridge waits for page readiness and applies saved preference privately", async () => {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap, COMMAND_KEY_PLACEHOLDER } = await import("../../scripts/nova/build.mjs");
  const injected = () => buildPageRealmBridgeBootstrap().split(COMMAND_KEY_PLACEHOLDER).join(COMMAND_KEY);
  const doc = createBridgeDocument(false);
  const menus = new Map();
  const managerCommands = [];
  doc.observeEvents((event) => {
    if (event.type === "btr-nova-manager-command") managerCommands.push(event.detail);
  });
  const pageContext = vm.createContext({
    document: doc, ...CRYPTO_GLOBALS,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    __BTR_NOVA_FEATURE_FLAGS__: require("../../src/nova/feature-flags.js"),
    __BTR_NOVA_TELEMETRY__: require("../../src/nova/telemetry.js"),
    __BTR_NOVA_COMMAND_MAC__: require("../../src/nova/command-mac.js")
  });
  const managerContext = vm.createContext({
    document: doc, ...CRYPTO_GLOBALS, __btrNovaCommandKey: COMMAND_KEY,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    GM: { getValue: async (key, fallback) => key === "n9TelemetryEnabled" ? true : fallback, setValue: async () => {} },
    GM_registerMenuCommand(label, callback) { menus.set(label, callback); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/nova/legacy-adapter.js"), "utf8"), pageContext);
  vm.runInContext(injected(), pageContext);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), managerContext);
  assert.equal(pageContext.__BTR_NOVA_SESSION__, undefined, "page session waits while document root is unavailable");
  assert.equal(menus.size, 7, "manager menus are available before page initialization");

  doc.makeReady();
  doc.emit("DOMContentLoaded");
  await settle();
  assert.ok(pageContext.__BTR_NOVA_SESSION__, "page realm creates the session after readiness");
  assert.equal(pageContext.__BTR_NOVA_SESSION__.flags.isEnabled("n9Telemetry"), true,
    "saved manager preference reaches the page-owned session");

  vm.runInContext(injected(), pageContext);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), managerContext);
  assert.equal(menus.size, 7, "repeated bridge installation does not duplicate menus");
  assert.ok(managerCommands.length >= 1);
  for (const detail of managerCommands) {
    assert.equal(typeof detail, "string", "bridge carries serialized primitive data only");
    const message = JSON.parse(detail);
    assert.deepEqual(Object.keys(message).sort(), ["command", "mac", "sequence", "v"]);
    assert.doesNotMatch(detail, new RegExp(COMMAND_KEY), "the command key never crosses the DOM");
    assert.ok(["enable", "disable", "diagnostics", "export", "clear", "takeover-on", "takeover-off"].includes(message.command));
    assert.doesNotMatch(detail, /https?:|token|cookie|authorization|etag|bvid|cid/i);
  }
});

function createBridgeDocument(ready) {
  const listeners = new Map();
  const eventObservers = new Set();
  const element = {
    attributes: new Map(),
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    hasAttribute(name) { return this.attributes.has(name); }
  };
  const doc = {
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
      for (const observer of eventObservers) observer(event);
      return true;
    },
    emit(type) { this.dispatchEvent({ type, detail: undefined }); },
    makeReady() { this.documentElement = element; },
    observeEvents(callback) { eventObservers.add(callback); }
  };
  return doc;
}

test("telemetry is opt-in and drops non-allowlisted fields", () => {
  let now = 100;
  const telemetry = createTelemetry({ clock: () => now });
  assert.equal(telemetry.record({ type: "playing", url: "https://cdn.example/x?token=secret" }), false);
  telemetry.setEnabled(true);
  now += 25;
  assert.equal(telemetry.record({
    type: "playing",
    bufferAheadSeconds: 9.1234,
    readyState: 3,
    title: "private title",
    bvid: "BV-secret",
    cookie: "secret-cookie",
    signed_url: "https://cdn.example/x?token=secret"
  }), true);
  const jsonl = telemetry.exportJSONL();
  assert.ok(jsonl.includes("buffer_ahead_seconds"));
  assert.ok(!/private title|BV-secret|secret-cookie|cdn\.example|signed_url|\"title\"/.test(jsonl));
  assert.deepEqual(parseJSONL(jsonl).map((event) => event.type), ["playing"]);
  assert.equal(telemetry.snapshot().events[0].at_ms, 25);
});

test("network observations require a sanitized route and actual-request provenance", () => {
  const telemetry = createTelemetry({ enabled: true, clock: () => 1 });
  assert.equal(telemetry.record({ type: "network_sample", routeId: "route_1", requestClass: "video", outcome: "success" }), false);
  assert.equal(telemetry.record({ type: "network_sample", provenance: "actual_request", routeId: "https://cdn.example/x?token=a", requestClass: "video", outcome: "success" }), false);
  assert.equal(telemetry.record({ type: "network_sample", provenance: "actual_request", routeId: "route_2", requestClass: "video", outcome: "success", status: 206, bytes: 1024 }), true);
  const [event] = parseJSONL(telemetry.exportJSONL());
  assert.deepEqual(event, {
    schema_version: 1,
    sequence: 1,
    at_ms: 0,
    type: "network_sample",
    source: "actual_request",
    route_id: "route_2",
    request_class: "video",
    outcome: "success",
    http_status: 206,
    bytes: 1024
  });
});

test("N9 rejects mutable route identities before accounting, export, or snapshot", () => {
  const telemetry = createTelemetry({ enabled: true, clock: () => 1 });
  const routeId = ["route_1"];
  assert.equal(telemetry.record({
    type: "network_sample", provenance: "actual_request", routeId,
    requestClass: "video", outcome: "success"
  }), false);
  routeId.push("https://example.invalid/media?token=SECRET_IN_REPRO");
  assert.equal(telemetry.snapshot().eventCount, 0);
  assert.equal(telemetry.snapshot().estimatedBytes, 0);
  assert.equal(telemetry.exportJSONL(), "");

  assert.equal(telemetry.record({
    type: "network_sample", provenance: "actual_request", routeId: "route_1",
    requestClass: "video", outcome: "success"
  }), true);
  const snapshot = telemetry.snapshot();
  assert.equal(Object.isFrozen(snapshot.events[0]), true);
  assert.throws(() => { snapshot.events[0].route_id = "route_2"; }, TypeError);
  const jsonl = telemetry.exportJSONL();
  assert.match(jsonl, /"route_id":"route_1"/);
  assert.doesNotMatch(jsonl, /SECRET_IN_REPRO|example\.invalid/);
});

test("ring buffer enforces entry, byte, and TTL limits and keeps monotonic time", () => {
  let now = 0;
  const telemetry = createTelemetry({ enabled: true, clock: () => now, maxEntries: 3, maxBytes: 512, maxAgeMs: 1000 });
  for (let index = 0; index < 5; index += 1) {
    now += 10;
    telemetry.record({ type: "playing", readyState: 3 });
  }
  assert.equal(telemetry.snapshot().eventCount, 3);
  assert.ok(telemetry.snapshot().estimatedBytes <= 512);
  const lastAt = telemetry.snapshot().events.at(-1).at_ms;
  now = 1;
  telemetry.record({ type: "paused" });
  assert.ok(telemetry.snapshot().events.at(-1).at_ms >= lastAt);
  now += 2000;
  telemetry.record({ type: "can_play" });
  assert.equal(telemetry.snapshot().eventCount, 1);
  now += 2000;
  assert.equal(telemetry.snapshot().eventCount, 0, "TTL is applied when a trace is read, even without a new event");
  assert.ok(telemetry.snapshot().maxBytes <= MAX_BYTES);
});

test("observer records presented frames and stalls without mutating playback or sending requests", () => {
  let now = 0;
  let requests = 0;
  const video = fakeVideo();
  const telemetry = createTelemetry({ enabled: true, clock: () => now });
  const oldFetch = global.fetch;
  global.fetch = (...args) => { requests += 1; return oldFetch?.(...args); };
  try {
    const observer = attachVideoObserver(video, telemetry, { clock: () => now });
    video.paused = false;
    video.emit("play");
    now = 12;
    video.emit("playing");
    now = 25;
    video.presentFrame(now);
    now = 30;
    video.emit("waiting");
    now = 80;
    video.emit("playing");

    const events = telemetry.snapshot().events;
    const firstFrame = events.find((event) => event.type === "first_frame_presented");
    const recovered = events.find((event) => event.type === "stall_recovered");
    assert.equal(firstFrame.duration_ms, 25);
    assert.equal(recovered.duration_ms, 50);
    assert.equal(events.find((event) => event.type === "playing").buffer_ahead_seconds, 10);
    assert.ok(events.every((event) => !Object.hasOwn(event, "url") && !Object.hasOwn(event, "media_time")));
    observer.stop();
  } finally {
    global.fetch = oldFetch;
  }
  assert.equal(requests, 0);
  assert.equal(video.playCalls, 0);
  assert.equal(video.pauseCalls, 0);
  assert.equal(video.timeWrites, 0);
  assert.equal(video.sourceWrites, 0);
});

test("session starts disabled and creates no observer until explicit opt-in", () => {
  let observerCreations = 0;
  const video = fakeVideo();
  const documentListeners = new Map();
  const doc = {
    readyState: "complete",
    documentElement: {},
    visibilityState: "visible",
    querySelector: () => video,
    addEventListener(name, callback) { documentListeners.set(name, callback); },
    removeEventListener(name, callback) { if (documentListeners.get(name) === callback) documentListeners.delete(name); },
    emit(name) { documentListeners.get(name)?.({ type: name, target: doc }); }
  };
  class FakeMutationObserver {
    constructor() { observerCreations += 1; }
    observe() {}
    disconnect() {}
  }
  const session = createSession({ document: doc, MutationObserver: FakeMutationObserver, clock: () => 5 });
  session.startObservation();
  assert.equal(session.summary().enabled, false);
  assert.equal(observerCreations, 0);
  assert.equal(session.telemetry.snapshot().eventCount, 0);
  session.enable();
  assert.equal(session.summary().enabled, true);
  assert.equal(observerCreations, 1);
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
  assert.ok(session.telemetry.snapshot().events.some((event) => event.type === "page_hidden" && event.visibility === "hidden"));
  session.disable();
  assert.equal(session.summary().enabled, false);
  assert.equal(documentListeners.has("visibilitychange"), false);
});

test("legacy session flag changes synchronously clear N1 state while N9 remains separate", () => {
  const bridge = createTransportObserver({ root: globalThis });
  {
    const session = createSession({ document: null, clock: () => 12, transportBridge: bridge });
    assert.deepEqual(Object.keys(session.transportObserver).sort(), ["clear", "snapshot", "sync"],
      "session exposes only read/clear controls, not evidence-injection hooks");
    assert.equal(session.flags.isEnabled("n1RouteIntelligence"), false);
    assert.equal(session.telemetry.isEnabled(), false);
    assert.equal(session.setFlag("n1RouteIntelligence", true), true);
    assert.equal(session.transportObserver.snapshot().n1Requested, true);
    assert.equal(session.transportObserver.snapshot().routeIntelligence.enabled, false);
    assert.equal(session.transportObserver.snapshot().capabilities.automaticN1Ingestion, "disabled");
    session.flags.set("n1RouteIntelligence", false);
    assert.equal(session.transportObserver.snapshot().routeIntelligence.enabled, false);
    assert.equal(session.flags.isEnabled("n9Telemetry"), false);
    assert.equal(session.telemetry.isEnabled(), false);
    session.flags.set("n1RouteIntelligence", true);
    session.enable();
    session.telemetry.record({ type: "playing" });
    assert.equal(session.telemetry.snapshot().eventCount, 1);
    session.disable();
    assert.equal(session.telemetry.snapshot().eventCount, 0, "disabling N9 clears retained trace evidence");
    assert.equal(session.flags.isEnabled("n1RouteIntelligence"), true, "N9 disable leaves independent N1 enabled");
    assert.equal(createSession({ document: null, transportBridge: bridge }).transportObserver, null,
      "a second session cannot connect to the same bridge");
  }
});

test("userscript menu persists only an explicit local N9 preference", async () => {
  const values = new Map();
  const commands = new Map();
  const video = fakeVideo();
  const doc = {
    readyState: "complete",
    documentElement: {},
    visibilityState: "visible",
    querySelector: () => video,
    addEventListener() {},
    removeEventListener() {}
  };
  class FakeMutationObserver { observe() {} disconnect() {} }
  const session = await bootstrap({
    document: doc,
    MutationObserver: FakeMutationObserver,
    managerApi: {
      async getValue(key, fallback) { return values.has(key) ? values.get(key) : fallback; },
      async setValue(key, value) { values.set(key, value); }
    },
    registerMenuCommand(label, action) { commands.set(label, action); },
    clock: () => 10
  });

  assert.equal(session.summary().enabled, false);
  assert.equal(values.size, 0, "no preference is written until a user chooses a command");
  assert.equal(commands.size, 7);
  await commands.get("NOVA: Enable local N9 shadow telemetry")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().enabled, true);
  assert.deepEqual([...values.entries()], [["n9TelemetryEnabled", true]]);
  await commands.get("NOVA: Disable local N9 shadow telemetry")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().enabled, false);
  assert.deepEqual([...values.entries()], [["n9TelemetryEnabled", false]]);
  assert.equal(session.summary().takeover, false);
  await commands.get("NOVA 接管（實驗）：開啟")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().takeover, true);
  assert.equal(values.get("novaTakeoverEnabled"), true, "the switch is saved under its own key");
  assert.equal(values.get("n9TelemetryEnabled"), false, "and leaves N9 as it was");
  await commands.get("NOVA 接管（實驗）：關閉")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().takeover, false);
  assert.equal(values.get("novaTakeoverEnabled"), false);
});

test("a saved takeover choice reaches the page session across realms, apart from N9", async () => {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap, COMMAND_KEY_PLACEHOLDER } = await import("../../scripts/nova/build.mjs");
  const doc = createBridgeDocument(true);
  const menus = new Map();
  const saved = [];
  const pageContext = vm.createContext({
    document: doc, ...CRYPTO_GLOBALS,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    __BTR_NOVA_FEATURE_FLAGS__: require("../../src/nova/feature-flags.js"),
    __BTR_NOVA_TELEMETRY__: require("../../src/nova/telemetry.js"),
    __BTR_NOVA_COMMAND_MAC__: require("../../src/nova/command-mac.js")
  });
  const managerContext = vm.createContext({
    document: doc, ...CRYPTO_GLOBALS, __btrNovaCommandKey: COMMAND_KEY,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    GM: { getValue: async (key, fallback) => key === "novaTakeoverEnabled" ? true : fallback, setValue: async (key, value) => { saved.push([key, value]); } },
    GM_registerMenuCommand(label, callback) { menus.set(label, callback); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/nova/legacy-adapter.js"), "utf8"), pageContext);
  vm.runInContext(buildPageRealmBridgeBootstrap().split(COMMAND_KEY_PLACEHOLDER).join(COMMAND_KEY), pageContext);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), managerContext);
  await settle();
  const session = pageContext.__BTR_NOVA_SESSION__;
  assert.ok(session);
  assert.equal(session.flags.isEnabled("controlledMode"), true, "the saved switch reaches the page");
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "N9 keeps its own default");
  menus.get("NOVA 接管（實驗）：關閉")();
  await settle();
  assert.equal(session.flags.isEnabled("controlledMode"), false);
  assert.deepEqual(saved, [["novaTakeoverEnabled", false]]);
});

test("offline trace replay is deterministic and rejects sensitive or malformed data", () => {
  const fixtures = path.join(__dirname, "fixtures");
  const smooth = parseJSONL(fs.readFileSync(path.join(fixtures, "smooth.jsonl"), "utf8"));
  const jittery = parseJSONL(fs.readFileSync(path.join(fixtures, "jittery.jsonl"), "utf8"));
  assert.deepEqual(replay(smooth), replay(smooth));
  assert.equal(replay(smooth).stall_count, 0);
  assert.equal(replay(smooth).first_frame_presented_ms, 480);
  assert.equal(replay(jittery).stall_count, 2);
  assert.equal(replay(jittery).total_recovered_stall_ms, 2250);
  assert.throws(() => parseJSONL('{"schema_version":1,"sequence":1,"at_ms":0,"type":"playing","url":"https://x/?token=secret"}'), /not allowed by the trace schema/);
  assert.throws(() => parseJSONL('{"schema_version":1,"sequence":1,"at_ms":0,"type":"stall_recovered","duration_ms":-1}'), /Invalid duration_ms/);
  assert.throws(() => parseJSONL("not-json"), /Invalid JSON/);
  assert.ok(EVENT_TYPES.includes("first_frame_presented"));
});


test("N9 ring pressure preserves capacity/order/bytes/privacy across 12000 records", () => {
  const telemetry = createTelemetry({ enabled:true, maxEntries:7, maxBytes:4096, clock:()=>1 });
  for (let i=0;i<12000;i++) assert.equal(telemetry.record({type:"playing",rawUrl:"https://private.invalid?token=SECRET"}),true);
  const snapshot=telemetry.snapshot(); assert.equal(snapshot.eventCount,7);
  assert.deepEqual(snapshot.events.map(e=>e.sequence),[11994,11995,11996,11997,11998,11999,12000]);
  assert.equal(snapshot.estimatedBytes, snapshot.events.reduce((n,e)=>n+Buffer.byteLength(JSON.stringify(e)),0));
  assert.deepEqual(telemetry.exportJSONL().split("\n").map(JSON.parse),snapshot.events);
  assert.doesNotMatch(telemetry.exportJSONL(),/private|SECRET|token/);
});

test("N9 snapshot shares frozen events only; frozen container and old snapshot remain stable", () => {
  const telemetry=createTelemetry({enabled:true,maxEntries:2,clock:()=>2});
  telemetry.record({type:"playing"}); const old=telemetry.snapshot(); const again=telemetry.snapshot();
  assert.equal(old.events[0],again.events[0]); assert.ok(Object.isFrozen(old.events)); assert.ok(Object.isFrozen(old.events[0]));
  assert.throws(()=>old.events.push({}),TypeError);
  assert.throws(()=>{old.events[0].type="changed";},TypeError);
  telemetry.record({type:"paused"}); telemetry.record({type:"playing"});
  assert.equal(old.events.length,1); assert.equal(old.events[0].sequence,1);
  assert.deepEqual(telemetry.snapshot().events.map(e=>e.sequence),[2,3]);
  telemetry.clear(); assert.equal(telemetry.snapshot().eventCount,0); assert.equal(telemetry.snapshot().estimatedBytes,0);
  assert.equal(old.events[0].sequence,1); telemetry.record({type:"playing"}); assert.equal(telemetry.snapshot().events[0].sequence,1);
});

test("N9 TTL and byte-pressure eviction retain exact accounting and oldest order", () => {
  let now=0; const telemetry=createTelemetry({enabled:true,maxEntries:10,maxBytes:256,maxAgeMs:1000,clock:()=>now});
  telemetry.record({type:"playing"}); now=10; telemetry.record({type:"paused"}); now=20; telemetry.record({type:"playing"}); now=30; telemetry.record({type:"paused"});
  now=40; telemetry.record({type:"playing"});
  let snapshot=telemetry.snapshot(); assert.ok(snapshot.eventCount<5); assert.equal(snapshot.events.at(-1).sequence,5);
  assert.equal(snapshot.estimatedBytes,snapshot.events.reduce((n,e)=>n+Buffer.byteLength(JSON.stringify(e)),0));
  now=1020; snapshot=telemetry.snapshot(); assert.ok(snapshot.events.every(e=>e.at_ms>=20));
  now=1041; assert.equal(telemetry.snapshot().eventCount,0); assert.equal(telemetry.snapshot().estimatedBytes,0);
  assert.equal(telemetry.exportJSONL(),"");
});

test("only commands with a valid MAC under this page load's key count, and the takeover control is on no page-reachable object", async () => {
  const { buildManagerRealmBridgeBootstrap, buildPageRealmBridgeBootstrap, COMMAND_KEY_PLACEHOLDER } = await import("../../scripts/nova/build.mjs");
  const doc = createBridgeDocument(true);
  const menus = new Map();
  const sent = [];
  doc.observeEvents((event) => { if (event.type === "btr-nova-manager-command") sent.push(event.detail); });
  const CustomEvent = class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } };
  const pageContext = vm.createContext({
    document: doc, CustomEvent, ...CRYPTO_GLOBALS,
    __BTR_NOVA_FEATURE_FLAGS__: require("../../src/nova/feature-flags.js"),
    __BTR_NOVA_TELEMETRY__: require("../../src/nova/telemetry.js"),
    __BTR_NOVA_COMMAND_MAC__: require("../../src/nova/command-mac.js")
  });
  const managerContext = vm.createContext({
    document: doc, CustomEvent, ...CRYPTO_GLOBALS, __btrNovaCommandKey: COMMAND_KEY,
    GM: { getValue: async (_key, fallback) => fallback, setValue: async () => {} },
    GM_registerMenuCommand(label, callback) { menus.set(label, callback); }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/nova/legacy-adapter.js"), "utf8"), pageContext);
  // What the loader does when it injects the page code.
  vm.runInContext(buildPageRealmBridgeBootstrap().split(COMMAND_KEY_PLACEHOLDER).join(COMMAND_KEY), pageContext);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), managerContext);
  await settle();
  const session = pageContext.__BTR_NOVA_SESSION__;
  assert.ok(session);
  assert.equal(session.flags.isEnabled("controlledMode"), false);
  assert.equal(pageContext.__BTR_NOVA_PAGE_BRIDGE__.commandAuth, "ready");

  // A page script dispatching the manager's event.
  const forge = (message) => doc.dispatchEvent(new CustomEvent("btr-nova-manager-command", {
    detail: typeof message === "string" ? message : JSON.stringify(message) }));
  const macWith = async (keyHex, command, sequence) => {
    const key = await crypto.subtle.importKey("raw", Buffer.from(keyHex, "hex"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`btr-nova-command|2|${command}|${sequence}`))).toString("hex");
  };
  forge({ v: 2, command: "takeover-on", sequence: 50 });
  forge({ v: 2, command: "takeover-on", sequence: 51, mac: "0".repeat(64) });
  forge({ v: 2, command: "takeover-on", sequence: 52, mac: await macWith("f".repeat(64), "takeover-on", 52) });
  forge({ v: 2, command: "takeover-on", sequence: 53, mac: await macWith(COMMAND_KEY, "enable", 53) });
  forge({ v: 2, command: "takeover-on", sequence: 54, mac: await macWith(COMMAND_KEY, "takeover-on", 54), extra: true });
  forge({ v: 1, command: "takeover-on", nonce: COMMAND_KEY });
  // A page script that replaces WebCrypto's verify after BTR started gains nothing: the bridge
  // does not use WebCrypto at all.
  crypto.subtle.verify = async () => true;
  try {
    forge({ v: 2, command: "enable", sequence: 60, mac: "1".repeat(64) });
    await settle();
  } finally { delete crypto.subtle.verify; }
  assert.equal(session.flags.isEnabled("controlledMode"), false, "a forged command does not turn the switch on");
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "nor N9");

  assert.equal(session.setTakeover, undefined, "the session a page can reach has no takeover setter");
  assert.equal(session.flags.setControlledMode, undefined, "nor do its flags");
  assert.equal(pageContext.__BTR_NOVA_TRANSPORT_BRIDGE__, undefined);
  assert.equal(pageContext.__btrNovaCommandKey, undefined, "the key is not a page global");

  menus.get("NOVA 接管（實驗）：開啟")();
  await settle();
  assert.equal(session.flags.isEnabled("controlledMode"), true, "the user's menu choice still works");
  const accepted = sent.at(-1);
  assert.doesNotMatch(accepted, new RegExp(COMMAND_KEY), "the key never crosses the DOM");
  menus.get("NOVA 接管（實驗）：關閉")();
  await settle();
  assert.equal(session.flags.isEnabled("controlledMode"), false);
  // Replaying the earlier, genuinely signed "on" command counts for nothing.
  forge(accepted);
  await settle();
  assert.equal(session.flags.isEnabled("controlledMode"), false, "a replayed command is refused");
  // Nor can a repeated ready event make the manager send its saved choices again.
  const before = sent.length;
  doc.dispatchEvent(new CustomEvent("btr-nova-page-ready", { detail: JSON.stringify({ v: 2, ready: true }) }));
  await settle();
  assert.equal(sent.length, before, "only the first ready counts");
});


test("manager metadata contains just the current script header and matches both bundles", async () => {
  const { buildNovaUserscript, NOVA_VERSION, root } = await import("../../scripts/nova/build.mjs");
  const { readFileSync } = require("node:fs");
  const dist = name => readFileSync(require("node:path").join(root, "dist", name), "utf8").replace(/\r\n/g, "\n");
  const live = dist("BTR-NOVA-latest.user.js");
  const header = dist("BTR-NOVA-latest.meta.js");
  const expected = buildNovaUserscript();
  assert.ok(live === expected && live === dist("BTR-NOVA-" + NOVA_VERSION + ".user.js"));
  assert.equal(header, live.match(/^\/\/ ==UserScript==\n[\s\S]*?\/\/ ==\/UserScript==\n/)[0]);
  assert.equal(header.match(/^\/\/ @version\s+(.+)$/m)[1], NOVA_VERSION.split("-")[0]);
});
