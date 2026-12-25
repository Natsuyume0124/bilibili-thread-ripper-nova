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

test("telemetry is the only flag and it starts off", () => {
  const flags = createFeatureFlags();
  assert.deepEqual(flags.snapshot(), DEFAULT_FLAGS);
  assert.deepEqual(DEFAULT_FLAGS, { n9Telemetry: false, shadowMode: false });
  assert.equal(flags.set("controlledMode", true), false);
  flags.enableShadowTelemetry();
  assert.deepEqual(flags.snapshot(), { n9Telemetry: true, shadowMode: true });
  flags.disableShadowTelemetry();
  assert.deepEqual(flags.snapshot(), { n9Telemetry: false, shadowMode: false });
});

test("the bundle holds the sources in order, under NOVA's own identity and storage, updating only from NOVA's address", async () => {
  const { buildNovaUserscript, meta, source: file, STORAGE_PREFIX } = await import("../../scripts/nova/build.mjs");
  const source = buildNovaUserscript();
  let at = 0;
  for (const name of [...meta.pageFiles, ...meta.managerFiles]) {
    const part = `\n/* ${name} */\n${file(name)}\n`;
    const next = source.indexOf(part, at);
    assert.ok(next >= at, `${name} is missing, changed or out of order`);
    assert.equal(source.indexOf(`\n/* ${name} */\n`, next + 1), -1, `${name} is in the bundle twice`);
    at = next + part.length;
  }
  const order = (name) => source.indexOf(`/* ${name} */`);
  assert.ok(order("src/idm-downloader.js") < order("src/nova/page-bootstrap.js"), "the observer registers after the downloader exists");
  assert.ok(order("src/nova/page-bootstrap.js") < order("src/native-mse-player.js"), "and before the player reads the downloader");
  // A change of either makes a script manager install a second script with empty settings.
  assert.match(source, /^\/\/ @name\s+BTR NOVA Experimental$/m);
  assert.match(source, /^\/\/ @namespace\s+https:\/\/btr-nova\.invalid\/experimental$/m);
  assert.doesNotMatch(source, /^\/\/ @(?:require|resource|connect|icon)\b/m);
  const root = "https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest";
  assert.deepEqual(source.match(/^\/\/ @(?:updateURL|downloadURL)\s+.*$/gm),
    ["// @updateURL    " + root + ".meta.js", "// @downloadURL  " + root + ".user.js"]);
  assert.equal(STORAGE_PREFIX, "BTR_NOVA_Experimental.");
  assert.doesNotMatch(source, /BTR_Userscript\./, "the plain BTR script's storage is not ours to read");
  assert.doesNotMatch(source, /__BTR_NOVA_TRANSPORT_BRIDGE__/, "the transport bridge is never put on the page's global object");
  const pageCode = source.slice(0, order("src/nova/command-key.js"));
  assert.equal(pageCode.split("__BTR_NOVA_COMMAND_KEY__").length - 1, 1, "the page code holds the key placeholder once");
  assert.ok(source.includes('const source = `(${pageCode})();`.split("__BTR_NOVA_COMMAND_KEY__").join(__btrNovaCommandKey);'),
    "the loader writes this page load's command key into the page code it injects");
});

test("nothing of the removed N1 takeover or the unconnected N3-N8 modules is left in the bundle", async () => {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const source = buildNovaUserscript();
  for (const gone of [/routeAdvisor/i, /novaTakeoverEnabled/, /takeover-o(?:n|ff)/, /nova-takeover/, /controlledMode/,
    /n1RouteIntelligence|n2BufferForecast|n3StartupPolicy|n4RangePolicy|n5HedgeController|n6VerifiedCache|n7FlowPacer|n8AbrLab/,
    /__BTR_NOVA_(?:ROUTE_INTELLIGENCE|STARTUP_POLICY|RANGE_POLICY|HEDGE_POLICY|FLOW_PACER|VERIFIED_CACHE)__/]) assert.doesNotMatch(source, gone);
});

test("every event the code can record is in the published trace schema", () => {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "../../docs/nova/TRACE-SCHEMA.json"), "utf8"));
  const { EVENT_TYPES } = require("../../src/nova/telemetry.js");
  assert.deepEqual([...schema.properties.type.enum].sort(), [...EVENT_TYPES].sort());
  for (const type of Object.values(require("../../src/nova/legacy-adapter.js").VIDEO_EVENTS)) assert.ok(EVENT_TYPES.includes(type), type);
});

test("the guard against the international site reads NOVA's own settings before the manager answers", async () => {
  const { source, STORAGE_PREFIX } = await import("../../scripts/nova/build.mjs");
  const blocked = (seed) => {
    const listeners = [];
    const context = vm.createContext({
      document: { documentElement: { dataset: {} } }, location: { href: "https://www.bilibili.com/video/BV1x" },
      localStorage: { getItem: (key) => seed[key] ?? null },
      navigation: { addEventListener: (_type, listener) => listeners.push(listener) },
      __BTR_BILIBILI_SITE__: { isSiteRedirect: () => true, keepDomestic() {} },
      // The manager has not answered yet.
      chrome: { storage: { sync: { get() {} }, onChanged: { addListener() {} } } },
      addEventListener() {}, postMessage() {}, console, setTimeout, clearTimeout
    });
    context.window = context.top = context;
    vm.runInContext(source("src/bridge.js"), context);
    assert.equal(listeners.length, 1, "the guard is in place");
    let prevented = false;
    listeners[0]({ cancelable: true, navigationType: "push", destination: { url: "https://www.bilibili.com/en/video/BV1x" }, preventDefault() { prevented = true; } });
    return prevented;
  };
  const on = JSON.stringify({ enabled: true, blockInternational: true });
  assert.equal(blocked({ [`${STORAGE_PREFIX}sync`]: on }), true);
  assert.equal(blocked({ "BTR_Userscript.sync": on }), false, "another script's settings do not count");
});

test("the whole NOVA bundle compiles", async () => {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const vmModule = require("node:vm");
  assert.doesNotThrow(() => new vmModule.Script(buildNovaUserscript(), { filename: "BTR-NOVA.user.js" }));
});

test("same-realm NOVA bridge initializes one session and five manager menus", async () => {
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
  assert.equal(menus.size, 5, "manager realm registered exactly five commands once");
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "default preference remains off");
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
  assert.equal(menus.size, 5, "manager menus are available before page initialization");

  doc.makeReady();
  doc.emit("DOMContentLoaded");
  await settle();
  assert.ok(pageContext.__BTR_NOVA_SESSION__, "page realm creates the session after readiness");
  assert.equal(pageContext.__BTR_NOVA_SESSION__.flags.isEnabled("n9Telemetry"), true,
    "saved manager preference reaches the page-owned session");

  vm.runInContext(injected(), pageContext);
  vm.runInContext(buildManagerRealmBridgeBootstrap(), managerContext);
  assert.equal(menus.size, 5, "repeated bridge installation does not duplicate menus");
  assert.ok(managerCommands.length >= 1);
  for (const detail of managerCommands) {
    assert.equal(typeof detail, "string", "bridge carries serialized primitive data only");
    const message = JSON.parse(detail);
    assert.deepEqual(Object.keys(message).sort(), ["command", "mac", "sequence", "v"]);
    assert.doesNotMatch(detail, new RegExp(COMMAND_KEY), "the command key never crosses the DOM");
    assert.ok(["enable", "disable", "diagnostics", "export", "clear"].includes(message.command));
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

test("switching N9 off clears its trace, and only the first session gets the transport records", () => {
  const bridge = createTransportObserver({ root: globalThis });
  const session = createSession({ document: null, clock: () => 12, transportBridge: bridge });
  assert.deepEqual(Object.keys(session.transportObserver).sort(), ["clear", "snapshot", "sync"],
    "session exposes only read/clear controls, not evidence-injection hooks");
  assert.equal(session.telemetry.isEnabled(), false);
  session.enable();
  session.telemetry.record({ type: "playing" });
  assert.equal(session.telemetry.snapshot().eventCount, 1);
  session.disable();
  assert.equal(session.telemetry.snapshot().eventCount, 0, "disabling N9 clears retained trace evidence");
  assert.equal(createSession({ document: null, transportBridge: bridge }).transportObserver, null,
    "a second session cannot connect to the same bridge");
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
  assert.equal(commands.size, 5);
  await commands.get("NOVA: Enable local N9 shadow telemetry")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().enabled, true);
  assert.deepEqual([...values.entries()], [["n9TelemetryEnabled", true]]);
  await commands.get("NOVA: Disable local N9 shadow telemetry")();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(session.summary().enabled, false);
  assert.deepEqual([...values.entries()], [["n9TelemetryEnabled", false]]);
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

test("only commands with a valid MAC under this page load's key count, and a replay does not", async () => {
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
  assert.equal(session.flags.isEnabled("n9Telemetry"), false);
  assert.equal(pageContext.__BTR_NOVA_PAGE_BRIDGE__.commandAuth, "ready");

  // A page script dispatching the manager's event.
  const forge = (message) => doc.dispatchEvent(new CustomEvent("btr-nova-manager-command", {
    detail: typeof message === "string" ? message : JSON.stringify(message) }));
  const macWith = async (keyHex, command, sequence) => {
    const key = await crypto.subtle.importKey("raw", Buffer.from(keyHex, "hex"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`btr-nova-command|2|${command}|${sequence}`))).toString("hex");
  };
  forge({ v: 2, command: "enable", sequence: 50 });
  forge({ v: 2, command: "enable", sequence: 51, mac: "0".repeat(64) });
  forge({ v: 2, command: "enable", sequence: 52, mac: await macWith("f".repeat(64), "enable", 52) });
  forge({ v: 2, command: "enable", sequence: 53, mac: await macWith(COMMAND_KEY, "clear", 53) });
  forge({ v: 2, command: "enable", sequence: 54, mac: await macWith(COMMAND_KEY, "enable", 54), extra: true });
  forge({ v: 1, command: "enable", nonce: COMMAND_KEY });
  // A page script that replaces WebCrypto's verify after BTR started gains nothing: the bridge
  // does not use WebCrypto at all.
  crypto.subtle.verify = async () => true;
  try {
    forge({ v: 2, command: "enable", sequence: 60, mac: "1".repeat(64) });
    await settle();
  } finally { delete crypto.subtle.verify; }
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "a forged command changes nothing");
  assert.equal(pageContext.__BTR_NOVA_TRANSPORT_BRIDGE__, undefined);
  assert.equal(pageContext.__btrNovaCommandKey, undefined, "the key is not a page global");

  menus.get("NOVA: Enable local N9 shadow telemetry")();
  await settle();
  assert.equal(session.flags.isEnabled("n9Telemetry"), true, "the user's menu choice still works");
  const accepted = sent.at(-1);
  assert.doesNotMatch(accepted, new RegExp(COMMAND_KEY), "the key never crosses the DOM");
  menus.get("NOVA: Disable local N9 shadow telemetry")();
  await settle();
  assert.equal(session.flags.isEnabled("n9Telemetry"), false);
  // Replaying the earlier, genuinely signed "on" command counts for nothing.
  forge(accepted);
  await settle();
  assert.equal(session.flags.isEnabled("n9Telemetry"), false, "a replayed command is refused");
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
