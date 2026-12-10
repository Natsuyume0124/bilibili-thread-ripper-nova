"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const rootPath = process.env.BTR_REPAIR_SOURCE_ROOT || path.resolve(__dirname, "../..");
const { createRouteIntelligence } = require(path.join(rootPath, "src/nova/route-intelligence.js"));
const { createTransportObserver } = require(path.join(rootPath, "src/nova/transport-observer.js"));

function harness() {
  let accept, advise, n1, attempt = 0;
  const work = [];
  const video = { currentTime: 1, readyState: 4, paused: false, seeking: false, playbackRate: 1,
    buffered: { length: 1, start: () => 0, end: () => 2 } };
  const root = {
    document: { querySelector: () => video, visibilityState: "visible" },
    __BILI_IDM_DOWNLOADER_FACTORY__: {
      registerAttemptObserver(fn) { accept = fn; return true; },
      registerRouteAdvisor(fn) { advise = fn; return true; }
    }
  };
  const observer = createTransportObserver({
    root, schedule: fn => work.push(fn), clock: () => 1000, random: () => 0.5,
    routeIntelligence: { createRouteIntelligence(options) { n1 = createRouteIntelligence(options); return n1; } }
  });
  observer.install();
  const session = observer.connect({ flags: { isEnabled: name => name === "controlledMode" } });
  const bytes = 256 * 1024;
  function emit(host, elapsedMs, kind = "video", generation = 1) {
    accept({ attempt: ++attempt, generation, kind, role: "primary", host: host + ".example",
      status: 206, outcome: "success", errorName: "", bytes, pieceBytes: bytes, firstByteMs: 10, elapsedMs });
  }
  function train(rounds, leftMs, rightMs, audioMs = null, generation = 1) {
    for (let i = 0; i < rounds; i++) {
      emit("left", leftMs, "video", generation);
      emit("right", rightMs, "video", generation);
      if (audioMs !== null) emit("left", audioMs, "audio", generation);
    }
  }
  const order = (generation = 1, hosts = ["left.example", "right.example"]) =>
    advise({ generation, kind: "video", pieceBytes: bytes, hosts });
  return { root, session, train, emit, order, flush: () => work.splice(0).forEach(fn => fn()), records: () => n1.snapshot().records };
}

test("missing, unreadable and nonstandard Network Information API values all train an independent unknown cohort", () => {
  for (const [description, navigator] of [
    ["missing navigator", undefined], ["missing connection", {}], ["missing effectiveType", { connection: {} }],
    ["null", { connection: { effectiveType: null } }], ["unrecognized", { connection: { effectiveType: "5g" } }],
    ["non-string", { connection: { effectiveType: { toString() { throw Error("no coercion"); } } } }],
    ["connection getter denied", { get connection() { throw Error("unavailable"); } }],
    ["effectiveType getter denied", { connection: { get effectiveType() { throw Error("unavailable"); } } }]
  ]) {
    const h = harness();
    if (navigator !== undefined) h.root.navigator = navigator;
    h.train(3, 1500, 100);
    h.flush();
    assert.deepEqual(h.order(), [1, 0], description);
    assert.deepEqual(h.records().map(r => r.ect), ["unknown", "unknown"], description);
    const snapshot = h.session.snapshot();
    assert.equal(snapshot.ectBucket, "unknown", description);
    assert.equal(snapshot.counts.n1Accepted, 6, description);
    assert.equal(snapshot.counts.n1NoEct, 6, description);
    assert.equal(snapshot.counts.n2Accepted, 6, description);
    assert.deepEqual(snapshot.bufferForecast.now.sampleCounts, { audio: 0, video: 6 }, description);
    assert.ok(snapshot.bufferForecast.now.reasonCodes.includes("n2.insufficient_delivery_samples"), description);
  }
});

test("each reported standard ECT retains its own route ordering and audio/video delivery cohort", () => {
  const h = harness();
  for (const ect of ["slow-2g", "2g", "3g", "4g"]) {
    h.root.navigator = { connection: { effectiveType: ect } };
    h.train(3, 1500, 100);
    h.flush();
    assert.deepEqual(h.order(), [1, 0], ect);
    assert.equal(h.records().filter(r => r.ect === ect).length, 2);
    const snapshot = h.session.snapshot();
    assert.equal(snapshot.counts.n1NoEct, 0);
    assert.deepEqual(snapshot.bufferForecast.now.sampleCounts, { audio: 0, video: 6 });
  }
  assert.equal(h.records().length, 8);
});

test("unknown and 4g samples survive a network change before async ingestion without crossing cohorts", () => {
  const h = harness();
  h.train(8, 1500, 100, 90); // Completes with no browser ECT.
  h.root.navigator = { connection: { effectiveType: "4g" } };
  h.flush();
  assert.equal(h.order(), null, "current 4g bucket has never been trained");
  assert.deepEqual(h.session.snapshot().bufferForecast.now.sampleCounts, { audio: 0, video: 0 });
  h.train(8, 120, 2200, 2000); // Opposite route on 4g. Flush after ECT becomes unknown.
  delete h.root.navigator;
  h.flush();
  assert.deepEqual(h.order(), [1, 0]);
  const unknown = h.session.snapshot().bufferForecast.now;
  assert.equal(unknown.riskKind, "uncalibrated_success_duration_proxy");
  assert.deepEqual(unknown.sampleCounts, { audio: 8, video: 16 });
  h.root.navigator = { connection: { effectiveType: "4g" } };
  assert.deepEqual(h.order(), [0, 1]);
  const known = h.session.snapshot().bufferForecast.now;
  assert.deepEqual(known.sampleCounts, { audio: 8, video: 16 });
  assert.ok(known.successDurationProxy > unknown.successDurationProxy);
  assert.equal(h.session.snapshot().counts.n1NoEct, 24);
});

test("unknown ECT preserves stale-generation, alias, and duplicate-host protections", () => {
  const h = harness();
  h.train(3, 2000, 100);
  h.flush();
  assert.deepEqual(h.order(), [1, 0]);
  assert.equal(h.order(2), null);
  assert.equal(h.order(1, ["left.example", "left.example", "right.example"]), null);
  h.emit("left", 120, "video", 2);
  h.emit("right", 100, "video", 1);
  h.flush();
  assert.equal(h.order(2), null);
  assert.equal(h.order(1), null);
  const snapshot = h.session.snapshot();
  assert.equal(snapshot.counts.late, 1);
  assert.equal(snapshot.routeIntelligence.recordCount, 1);
  assert.equal(snapshot.bufferForecast.sampleCount, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /\.example/);
});
