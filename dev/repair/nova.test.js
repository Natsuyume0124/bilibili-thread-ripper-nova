"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const sourceRoot = process.env.BTR_REPAIR_SOURCE_ROOT || path.resolve(__dirname, "../..");
const load = name => require(path.join(sourceRoot, name));
const routes = load("src/nova/route-intelligence.js");
const { createTransportObserver } = load("src/nova/transport-observer.js");
const { createTelemetry } = load("src/nova/telemetry.js");
const { attachVideoObserver } = load("src/nova/legacy-adapter.js");
const { parseJSONL, replay } = load("dev/nova/trace-replay.js");
const bytes = 1024 * 1024;

const downloader = fs.readFileSync(path.join(sourceRoot, "src/idm-downloader.js"), "utf8");
const start = downloader.indexOf("    function adviseOrder(");
const end = downloader.indexOf("    function pieceCandidates(", start);
assert.ok(start >= 0 && end > start);
const actualOrder = new vm.Script(downloader.slice(start, end) + "\n adviseOrder;");

function transport(proposalOverride) {
  let observer, routeAdvisor, engine, attempt = 0, now = 1000;
  const root = {
    navigator: { connection: { effectiveType: "4g" } },
    document: { querySelector: () => null },
    __BILI_IDM_DOWNLOADER_FACTORY__: {
      registerAttemptObserver(fn) { observer = fn; return true; },
      registerRouteAdvisor(fn) { routeAdvisor = fn; return true; }
    }
  };
  const flags = { isEnabled: name => name === "controlledMode" };
  const bridge = createTransportObserver({ root, schedule: fn => fn(), clock: () => now, random: () => 0.5,
    routeIntelligence: { createRouteIntelligence(options) {
      engine = routes.createRouteIntelligence(options);
      return proposalOverride ? { ...engine, propose: proposalOverride } : engine;
    } }
  });
  bridge.install();
  const session = bridge.connect({ flags });
  const applyOrder = actualOrder.runInNewContext({ routeAdvisor, attemptGeneration: 1, attemptHost: url => new URL(url).hostname });
  const url = (id, index) => "https://" + id + ".example/range?private=" + index;
  return {
    emit(id, overrides = {}) {
      now += 50;
      observer({ generation: 1, attempt: ++attempt, kind: "video", role: "primary", host: id + ".example",
        status: 206, outcome: "success", errorName: "", bytes, pieceBytes: bytes,
        firstByteMs: 20, elapsedMs: 100, ...overrides });
    },
    records: () => engine.snapshot().records,
    stats: () => session.snapshot(),
    advance: ms => { now += ms; },
    order(ids) { return Array.from(applyOrder(ids.map(url), "video", bytes)); },
    urls: ids => ids.map(url)
  };
}

test("F03 complete hedge ranges outrank repeated attributable timeouts, including after baseline cooldown", () => {
  const h = transport();
  for (let i = 0; i < 3; i++) {
    h.emit("fast", { role: "hedge" });
    h.emit("stalling", { role: "hedge", outcome: "timeout", errorName: "TimeoutError", bytes: 65536, elapsedMs: 5000 });
  }
  h.advance(60001);
  const baseline = h.urls(["primary", "fast", "stalling"]);
  assert.deepEqual(h.order(["primary", "fast", "stalling"]), baseline);
  const reverse = h.urls(["primary", "stalling", "fast"]);
  assert.deepEqual(h.order(["primary", "stalling", "fast"]), [reverse[0], reverse[2], reverse[1]]);
  const [fast, slow] = h.records();
  assert.equal(fast.backupSuccesses, 3);
  assert.equal(fast.primarySuccesses, 0);
  assert.equal(fast.eligibleSamples, 3);
  assert.equal(slow.backupFailures, 3);
  assert.equal(slow.primaryFailures, 0);
  assert.equal(slow.goodputEwmaBps, null);
});

test("F03 preserve unknown and low-support pairwise ordering plus ambiguous duplicate-host URL positions", () => {
  const h = transport();
  for (let i = 0; i < 3; i++) {
    h.emit("slow", { elapsedMs: 2000 });
    h.emit("fast");
    h.emit("bad", { role: "retry", status: 503, outcome: "http-refused", bytes: 0, firstByteMs: null });
  }
  h.emit("once");
  for (const backup of [["cold", "bad"], ["slow", "cold", "fast"], ["slow", "once", "fast"], ["slow", "cold", "slow", "fast"]]) {
    const ids = ["primary", ...backup];
    assert.deepEqual(h.order(ids), h.urls(ids));
  }
  const ids = ["primary", "cold", "slow", "fast"];
  const input = h.urls(ids);
  assert.deepEqual(h.order(ids), [input[0], input[1], input[3], input[2]]);
  assert.doesNotMatch(JSON.stringify(h.stats()), /\.example|private=/);
});

test("F03 incomplete responses and canceled copies never train; resumed ranges use only their downloaded body", () => {
  const h = transport();
  for (const role of ["hedge", "probe", "retry", "last_chance", "startup_meta", "primary"]) {
    const host = role.replace("_", "-");
    h.emit(host, { role, bytes: 65536, pieceBytes: 65536, elapsedMs: 150, firstByteMs: 50 });
    h.emit(host, { role, bytes: 100, pieceBytes: 65536 });
    h.emit(host, { role, outcome: "abort", bytes: 65000, errorName: "AbortError" });
    h.emit(host, { role, status: 200 });
  }
  assert.equal(h.records().length, 6);
  for (const record of h.records()) {
    assert.equal(record.eligibleSamples, 1);
    assert.equal(record.alpha, 9);
    assert.equal(record.beta, 2);
    assert.equal(record.goodputEwmaBps, 655360);
  }
});

test("F06 header latency plus body transfer reconstructs measured completion and ranks both directions", () => {
  const h = transport();
  for (let i = 0; i < 3; i++) {
    h.emit("fast", { elapsedMs: 1500, firstByteMs: 1000 });
    h.emit("slow", { elapsedMs: 1800, firstByteMs: 100 });
  }
  const modelTimes = h.records().map(r => Math.round(r.ttfbEwmaMs + bytes * 1000 / r.goodputEwmaBps));
  assert.deepEqual(modelTimes, [1500, 1800]);
  const ids = ["primary", "slow", "fast"];
  const input = h.urls(ids);
  assert.deepEqual(h.order(ids), [input[0], input[2], input[1]]);
});

test("F06 unknown headers, degenerate timings and tiny suffixes do not invent a body rate", () => {
  const h = transport();
  for (const [id, fields] of [
    ["missing", { firstByteMs: null }], ["clock", { firstByteMs: 101, elapsedMs: 100 }],
    ["zero", { firstByteMs: 100, elapsedMs: 100 }], ["tail", { bytes: 40, pieceBytes: 40 }]
  ]) h.emit(id, fields);
  for (const record of h.records()) assert.equal(record.goodputEwmaBps, null);
  assert.equal(h.records()[0].ttfbEwmaMs, null);
  assert.equal(h.stats().routes[0].meanFirstByteMs, null);
});

test("F03 unrecognized, duplicate and missing proposal aliases preserve the exact URL array", () => {
  for (const ordered of [["route_2"], ["route_2", "route_2"], ["route_2", "route_99"]]) {
    const h = transport(() => ({ orderedApprovedRouteIds: ordered, reasonCodes: [] }));
    h.emit("left"); h.emit("right");
    const ids = ["primary", "left", "right"];
    assert.deepEqual(h.order(ids), h.urls(ids));
  }
});

function media() {
  let now = 0, nextFrame = 0;
  const frames = new Map(), cancelled = new Set();
  const video = Object.assign(new EventTarget(), { currentTime: 0, paused: true, seeking: false, ended: false,
    readyState: 4, networkState: 2, playbackRate: 1, ahead: 60,
    buffered: { length: 1, start: () => 0, end: () => video.currentTime + video.ahead },
    requestVideoFrameCallback(fn) { frames.set(++nextFrame, fn); return nextFrame; },
    cancelVideoFrameCallback(id) { cancelled.add(id); }
  });
  const telemetry = createTelemetry({ enabled: true, clock: () => now });
  const observer = attachVideoObserver(video, telemetry, { clock: () => now });
  return {
    fire(type, at, props = {}) { now = at; Object.assign(video, props); video.dispatchEvent(new Event(type)); },
    events: type => telemetry.snapshot().events.filter(e => e.type === type),
    // Intentionally deliver a stale callback even after cancellation.
    frame(id, at) { now = at; frames.get(id)?.(at); },
    cancelled, jsonl: () => telemetry.exportJSONL(), stop: () => observer.stop()
  };
}

test("F08 high-buffer network stalled and a 30s user pause never report playback rebuffer", () => {
  const h = media();
  h.fire("play", 0, { paused: false }); h.fire("playing", 1);
  h.fire("stalled", 2); h.fire("pause", 100, { paused: true });
  h.fire("play", 30100, { paused: false }); h.fire("playing", 30110);
  assert.equal(h.events("stall_started").length, 0);
  assert.equal(h.events("stall_recovered").length, 0);
  assert.equal(h.events("network_stalled").length, 1);
});

test("F08 active playback wait closes on progress or playing, and interruptions close without counting pause or seek", () => {
  const h = media();
  h.fire("play", 0, { paused: false });
  h.fire("waiting", 5, { readyState: 2, ahead: 0 });
  h.fire("playing", 10);
  h.fire("waiting", 12); h.fire("waiting", 13);
  h.fire("timeupdate", 17);
  h.fire("timeupdate", 23, { currentTime: 0.01 });
  h.fire("playing", 25);
  h.fire("waiting", 30); h.fire("playing", 35);
  h.fire("waiting", 40); h.fire("pause", 48, { paused: true });
  h.fire("play", 3048, { paused: false }); h.fire("playing", 3055);
  h.fire("waiting", 3100); h.fire("seeking", 3108, { seeking: true });
  h.fire("waiting", 3130); h.fire("seeked", 3140, { seeking: false });
  h.fire("playing", 3150); h.fire("waiting", 3200); h.fire("loadstart", 3210);
  h.fire("playing", 3300);
  assert.equal(h.events("stall_started").length, 5);
  assert.deepEqual(h.events("stall_recovered").map(e => e.duration_ms), [11, 5]);
  assert.deepEqual(h.events("stall_interrupted").map(e => e.duration_ms), [8, 8, 10]);
  const summary = replay(parseJSONL(h.jsonl()));
  assert.equal(summary.unresolved_stall_count, 0);
  assert.equal(summary.total_recovered_stall_ms, 16);
});

test("F08 first frame belongs to the observed first play of each load even when old callbacks run late", () => {
  const h = media();
  h.fire("play", 0, { paused: false }); h.fire("playing", 8); h.frame(1, 12);
  h.fire("pause", 20, { paused: true }); h.fire("play", 1000, { paused: false }); h.fire("playing", 1010); h.frame(2, 1012);
  assert.deepEqual(h.events("first_frame_presented").map(e => e.duration_ms), [12]);
  h.fire("loadstart", 1100); h.fire("play", 1105);
  h.fire("emptied", 1110); h.fire("loadstart", 1112); h.fire("play", 1120);
  h.fire("playing", 1122); h.frame(2, 1123); h.frame(3, 1129);
  assert.ok(h.cancelled.has(2));
  assert.deepEqual(h.events("first_frame_presented").map(e => e.duration_ms), [12, 9]);
  h.fire("loadstart", 1200); h.fire("play", 1201); h.fire("seeking", 1202, { seeking: true });
  h.fire("seeked", 1300, { seeking: false }); h.fire("playing", 1302); h.frame(4, 1303);
  h.stop();
  assert.equal(h.events("first_frame_presented").length, 2);
});
