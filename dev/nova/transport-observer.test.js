"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFeatureFlags } = require("../../src/nova/feature-flags.js");
const { createTelemetry } = require("../../src/nova/telemetry.js");
const { createTransportObserver } = require("../../src/nova/transport-observer.js");

function goldenSmallRangeTrial(trialStates, resolver) {
  // Mirrors the sealed IDM per-resolver small-range trial counter.
  let trialState = trialStates.get(resolver);
  if (!trialState) trialStates.set(resolver, trialState = { waited: 0, cursor: 0 });
  let trials = 0;
  const unknown = ["candidate-a", "candidate-b"];
  const count = 2;
  if (!trials && unknown.length && count >= 2) {
    trialState.waited += 1;
    if (trialState.waited >= 4) trials = 1;
  }
  if (trials) trialState.waited = 0;
  return Object.freeze({ waited: trialState.waited, trials });
}

function makeGoldenHarness(trialStates, seenResolvers) {
  const owner = Object.freeze({
    downloadRange(_range, resolver) {
      seenResolvers.push(resolver);
      return goldenSmallRangeTrial(trialStates, resolver);
    }
  });
  const factory = Object.freeze({
    createDownloader() { return owner; },
    autoConcurrency: Object.freeze({ newSession() { return "baseline-session"; } })
  });
  return { factory, owner };
}

test("R2 OFF→ON→OFF→ON sends the exact resolver identity and preserves Golden WeakMap cadence", () => {
  const resolver = Object.freeze({ success() {}, failure() {} });
  const baselineStates = new WeakMap();
  const baselineSeen = [];
  const baseline = makeGoldenHarness(baselineStates, baselineSeen);
  const expected = Array.from({ length: 4 }, () => baseline.owner.downloadRange({}, resolver));

  const states = new WeakMap();
  const seen = [];
  const golden = makeGoldenHarness(states, seen);
  const root = { __BILI_IDM_DOWNLOADER_FACTORY__: golden.factory };
  const flags = createFeatureFlags();
  const telemetry = createTelemetry({ enabled: false });
  const bridge = createTransportObserver({ root });
  assert.equal(bridge.install(), true);
  const transportSession = bridge.connect({ flags, telemetry });

  const actual = [];
  for (const enabled of [false, true, false, true]) {
    telemetry.setEnabled(enabled);
    const owner = root.__BILI_IDM_DOWNLOADER_FACTORY__.createDownloader({});
    assert.equal(owner, golden.owner);
    actual.push(owner.downloadRange({}, resolver));
  }

  assert.deepEqual(actual, expected);
  assert.ok(seen.every((value) => value === resolver));
  assert.equal(states.get(resolver).waited, baselineStates.get(resolver).waited);
  assert.equal(root.__BILI_IDM_DOWNLOADER_FACTORY__, golden.factory);
  assert.equal(transportSession.snapshot().sessionGeneration, null);
});

test("install registers once with the downloader factory and replaces nothing", () => {
  let reads = 0;
  const registered = [];
  const factory = Object.freeze({ createDownloader() { return {}; }, registerAttemptObserver(observer) { registered.push(observer); return registered.length === 1; } });
  const root = {};
  Object.defineProperty(root, "__BILI_IDM_DOWNLOADER_FACTORY__", {
    configurable: false,
    enumerable: true,
    get() { reads += 1; return factory; }
  });
  const descriptor = Object.getOwnPropertyDescriptor(root, "__BILI_IDM_DOWNLOADER_FACTORY__");
  const bridge = createTransportObserver({ root });

  assert.equal(bridge.install(), true);
  assert.equal(bridge.install(), true);
  assert.equal(reads, 1, "the factory is read once, to register");
  assert.equal(registered.length, 1);
  assert.deepEqual(Object.getOwnPropertyDescriptor(root, "__BILI_IDM_DOWNLOADER_FACTORY__"), descriptor);
  assert.equal(bridge.snapshot().capabilities.transportAttribution, "downloader_attempt");
});

test("Golden owner receives the raw resolver and original options; callback return and throw pass through", () => {
  const callbackValue = Object.freeze({ marker: "callback-return" });
  const resolver = Object.freeze({ success() {}, failure() {} });
  const startError = new Error("baseline start callback error");
  const rangeError = new Error("baseline range error");
  const calls = [];
  const callback = (event) => {
    calls.push(event);
    if (event.phase === "throw") throw startError;
    return callbackValue;
  };
  const options = Object.freeze({ onTransfer: callback, marker: "options-identity" });
  let received;
  const owner = Object.freeze({
    downloadRange(...args) {
      received = args;
      if (args[2].throwRange) throw rangeError;
      return args[2].onTransfer({ phase: "start" });
    }
  });
  const factory = Object.freeze({ createDownloader() { return owner; } });
  const root = { __BILI_IDM_DOWNLOADER_FACTORY__: factory };
  const bridge = createTransportObserver({ root });
  bridge.install();
  bridge.connect({ telemetry: createTelemetry({ enabled: true }) });

  assert.equal(root.__BILI_IDM_DOWNLOADER_FACTORY__, factory);
  assert.equal(factory.createDownloader({}), owner);
  assert.equal(owner.downloadRange({}, resolver, options), callbackValue);
  assert.equal(received[1], resolver);
  assert.equal(received[2], options);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].phase, "start");

  const throwingOptions = Object.freeze({
    throwRange: false,
    onTransfer(event) { if (event.phase === "throw") throw startError; return callbackValue; }
  });
  const throwingOwner = Object.freeze({
    downloadRange(_range, passedResolver, passedOptions) {
      assert.equal(passedResolver, resolver);
      return passedOptions.onTransfer({ phase: "throw" });
    }
  });
  const throwingFactory = Object.freeze({ createDownloader() { return throwingOwner; } });
  root.__BILI_IDM_DOWNLOADER_FACTORY__ = throwingFactory;
  bridge.install();
  const secondOwner = root.__BILI_IDM_DOWNLOADER_FACTORY__.createDownloader();
  assert.throws(() => secondOwner.downloadRange({}, resolver, throwingOptions), (error) => error === startError);
  assert.throws(() => owner.downloadRange({}, resolver, Object.freeze({ ...options, throwRange: true })),
    (error) => error === rangeError);
});

test("resolver properties are not inspected or wrapped", () => {
  let reads = 0;
  const resolver = new Proxy({}, {
    get(_target, key) { reads += 1; throw new Error(`unexpected resolver read: ${String(key)}`); }
  });
  let received;
  const success = function success() {};
  const rawResolver = Object.freeze({ success });
  const owner = Object.freeze({ downloadRange(_range, value) { received = value; return "baseline"; } });
  const factory = Object.freeze({ createDownloader() { return owner; } });
  const root = { __BILI_IDM_DOWNLOADER_FACTORY__: factory };
  const bridge = createTransportObserver({ root });
  bridge.install();
  bridge.connect({ telemetry: createTelemetry({ enabled: true }) });

  assert.equal(owner.downloadRange({}, resolver), "baseline");
  assert.equal(received, resolver);
  assert.equal(reads, 0);
  assert.equal(rawResolver.success, success);
  assert.equal(owner.downloadRange, Object.getOwnPropertyDescriptor(owner, "downloadRange").value);
});

test("returned thenables are passed through without Promise inspection", () => {
  let thenReads = 0;
  const thenable = Object.defineProperty({}, "then", {
    get() { thenReads += 1; throw new Error("then must stay untouched"); }
  });
  const owner = Object.freeze({ downloadRange() { return thenable; } });
  const factory = Object.freeze({ createDownloader() { return owner; } });
  const root = { __BILI_IDM_DOWNLOADER_FACTORY__: factory };
  const bridge = createTransportObserver({ root });
  bridge.install();
  bridge.connect({ telemetry: createTelemetry({ enabled: true }) });

  assert.equal(owner.downloadRange({}, Object.freeze({})), thenable);
  assert.equal(thenReads, 0);
});

function connectedHarness({ ect = "4g", n9 = true, takeover = false } = {}) {
  let observer = null;
  let advisor = null;
  const factory = Object.freeze({
    registerAttemptObserver(fn) { if (observer) return false; observer = fn; return true; },
    registerRouteAdvisor(fn) { if (advisor) return false; advisor = fn; return true; }
  });
  const connection = { effectiveType: ect };
  const root = { __BILI_IDM_DOWNLOADER_FACTORY__: factory, navigator: { connection }, document: null };
  const flags = createFeatureFlags();
  if (n9) flags.set("n9Telemetry", true);
  if (takeover) flags.setControlledMode(true);
  const telemetry = createTelemetry({ enabled: n9 });
  // A fixed draw keeps N1's Thompson sampling at the middle of each posterior.
  const bridge = createTransportObserver({ root, schedule: (callback) => callback(), random: () => 0.5 });
  bridge.install();
  const session = bridge.connect({ flags, telemetry });
  assert.equal(bridge.connect({ flags: { isEnabled: () => true }, telemetry }), null, "connect works once");
  const advise = (request) => advisor(Object.freeze({ generation: 1, kind: "video", pieceBytes: 524288, ...request }));
  const send = (record) => observer(Object.freeze({
    generation: 1, attempt: 1, kind: "video", role: "primary", copyIndex: 0, host: "upos-sz-mirrorali.bilivideo.com",
    status: 206, outcome: "success", errorName: "", bytes: 524288, pieceBytes: 524288, firstByteMs: 80, elapsedMs: 200, ...record
  }));
  return { session, telemetry, flags, send, advise, connection };
}

test("downloader attempts reach N9 as route aliases and teach N1, in shadow only", () => {
  const { session, telemetry, send } = connectedHarness();
  const fast = "upos-sz-mirrorali.bilivideo.com", slow = "upos-sz-mirrorhw.bilivideo.com";
  let attempt = 0;
  for (let round = 0; round < 6; round += 1) {
    send({ attempt: ++attempt, host: fast, elapsedMs: 150 });
    send({ attempt: ++attempt, host: slow, elapsedMs: 900 });
  }
  send({ attempt: ++attempt, host: slow, status: 403, outcome: "http-refused", bytes: 0, firstByteMs: 40 });
  send({ attempt: ++attempt, host: slow, status: 429, outcome: "http-refused", bytes: 0, firstByteMs: 40 });
  send({ attempt: ++attempt, host: fast, status: 0, outcome: "timeout", errorName: "TimeoutError", bytes: 0, firstByteMs: null });
  send({ attempt: ++attempt, host: fast, status: 0, outcome: "network-error", errorName: "TypeError", bytes: 0, firstByteMs: null });
  send({ attempt: ++attempt, host: fast, role: "hedge", copyIndex: 1, status: 206 });
  send({ attempt: ++attempt, host: slow, role: "hedge", copyIndex: 1, outcome: "abort", errorName: "AbortError", status: 0, bytes: 1000 });

  const snapshot = session.snapshot();
  assert.equal(snapshot.connected, true);
  assert.equal(snapshot.active, true);
  assert.equal(snapshot.routeCount, 2);
  assert.equal(snapshot.transferCount, attempt);
  assert.ok(snapshot.routeIntelligence.recordCount > 0, "N1 accepted real-shaped attempts");
  assert.equal(snapshot.counts.n1Accepted, attempt - 1, "only the cut-off hedge copy stays out of N1");
  assert.ok(snapshot.n1Comparison.modelProposals > 0, "N1 proposed once it had samples");
  assert.ok(snapshot.n1Comparison.agreements + snapshot.n1Comparison.disagreements === snapshot.n1Comparison.modelProposals);
  const events = telemetry.snapshot().events.filter((event) => event.type === "network_sample");
  assert.equal(events.length, attempt);
  assert.deepEqual([...new Set(events.map((event) => event.route_id))].sort(), ["route_1", "route_2"]);
  const exported = telemetry.exportJSONL() + JSON.stringify(snapshot);
  assert.doesNotMatch(exported, /bilivideo|mirror|upos|https?:/, "no host or address leaves the observer");
  assert.deepEqual(Object.keys(session).sort(), ["clear", "snapshot", "sync"], "the page cannot feed evidence in");
});

test("nothing is kept while N9 is off, a late attempt from the previous player is not learned, and turning N9 off forgets", () => {
  const off = connectedHarness({ n9: false });
  off.send({});
  assert.equal(off.session.snapshot().transferCount, 0);
  assert.equal(off.telemetry.snapshot().eventCount, 0);

  const { session, flags, send } = connectedHarness();
  send({ generation: 2, attempt: 1 });
  const learned = session.snapshot().counts.n1Accepted;
  send({ generation: 1, attempt: 9 });
  assert.equal(session.snapshot().counts.n1Accepted, learned);
  assert.equal(session.snapshot().counts.late, 1);
  send({ generation: 2, attempt: 2, host: "Bad Host/with?query" });
  assert.equal(session.snapshot().transferCount, 2, "a malformed record is ignored");
  flags.set("n9Telemetry", false);
  session.sync();
  assert.equal(session.snapshot().transferCount, 0);
  assert.equal(session.snapshot().routeCount, 0);
});

test("without a known network type N1 learns in its own unknown group and N9 still records", () => {
  const { session, telemetry, send } = connectedHarness({ ect: null });
  send({});
  assert.equal(session.snapshot().counts.n1NoEct, 1, "counted as observed without a network type");
  assert.equal(session.snapshot().ectBucket, "unknown");
  assert.equal(session.snapshot().routeIntelligence.recordCount, 1, "and still learned");
  assert.equal(telemetry.snapshot().events.filter((event) => event.type === "network_sample").length, 1);
});

test("N9 invalid network record cannot evict a full ring", () => {
  const telemetry = createTelemetry({ enabled: true, maxEntries: 2, clock: () => 5 });
  assert.equal(telemetry.record({ type: "playing" }), true);
  assert.equal(telemetry.record({ type: "paused" }), true);
  const before = telemetry.snapshot();

  assert.equal(telemetry.record({
    type: "network_sample",
    provenance: "actual_request",
    routeId: "https://cdn.invalid/path?token=synthetic",
    requestClass: "video",
    outcome: "success",
    status: 206,
    bytes: 128
  }), false);

  const after = telemetry.snapshot();
  assert.deepEqual(after.events, before.events);
  assert.equal(after.eventCount, 2);
  assert.equal(after.estimatedBytes, before.estimatedBytes);
  assert.deepEqual(after.events.map((event) => event.sequence), [1, 2]);
});
test("with the takeover switch on, N1 orders the routes after a piece's first from what it learned, even with N9 off", () => {
  const { session, telemetry, send, advise } = connectedHarness({ n9: false, takeover: true });
  const fast = "upos-sz-mirrorali.bilivideo.com", slow = "upos-sz-mirrorhw.bilivideo.com", unseen = "upos-sz-mirrorcos.bilivideo.com";
  assert.equal(advise({ hosts: [slow, fast] }), null, "nothing learned yet keeps BTR's order");
  let attempt = 0;
  for (let round = 0; round < 6; round += 1) {
    send({ attempt: ++attempt, host: fast, elapsedMs: 150 });
    send({ attempt: ++attempt, host: slow, elapsedMs: 900 });
  }
  assert.deepEqual(advise({ hosts: [slow, fast] }), [1, 0], "the faster route goes first");
  assert.deepEqual(advise({ hosts: [fast, slow] }), [0, 1], "an order N1 agrees with stays as it is");
  // An unmeasured route is a barrier: N1 has nothing to compare it with, so no measured route
  // moves past it, while measured routes on one side of it are still ordered among themselves.
  assert.deepEqual(advise({ hosts: [slow, unseen, fast] }), [0, 1, 2], "no measured route moves past an unmeasured one");
  assert.deepEqual(advise({ hosts: [slow, fast, unseen] }), [1, 0, 2], "measured routes before it are still ordered");
  const snapshot = session.snapshot();
  assert.equal(snapshot.takeover.enabled, true);
  assert.equal(snapshot.takeover.available, true);
  assert.equal(snapshot.takeover.asked, 5);
  assert.equal(snapshot.takeover.applied, 2);
  assert.equal(snapshot.takeover.unchanged, 2);
  assert.equal(snapshot.takeover.hedgeTargetChanged, 2);
  assert.equal(snapshot.takeover.fallbacks.not_learned_yet, 1);
  assert.equal(snapshot.capabilities.routeOrderControl, "takeover_switch");
  assert.equal(snapshot.byRole.primary.attempts, 12);
  assert.equal(snapshot.byRole.primary.meanSuccessMs, 525);
  assert.ok(snapshot.bufferForecast.sampleCount > 0, "N2 learned delivery times from the same attempts");
  assert.equal(telemetry.snapshot().eventCount, 0, "with N9 off nothing is kept for export");
  assert.doesNotMatch(JSON.stringify(snapshot), /bilivideo|mirror|upos|https?:/);
});

test("the takeover advisor answers nothing while the switch is off and keeps BTR's order for anything it cannot use", () => {
  const off = connectedHarness();
  off.send({});
  assert.equal(off.advise({ hosts: ["a.example", "b.example"] }), null);
  assert.equal(off.session.snapshot().takeover.asked, 0, "the switch off asks N1 nothing");

  const { session, send, advise, flags } = connectedHarness({ takeover: true });
  const fast = "upos-sz-mirrorali.bilivideo.com", slow = "upos-sz-mirrorhw.bilivideo.com";
  for (let attempt = 1; attempt <= 8; attempt += 1) send({ attempt, host: attempt % 2 ? fast : slow, elapsedMs: attempt % 2 ? 150 : 900 });
  assert.equal(advise({ generation: 2, hosts: [slow, fast] }), null);
  assert.equal(advise({ hosts: [slow, "bad host/x?y=1"] }), null);
  assert.equal(advise({ hosts: [slow, slow] }), null);
  assert.equal(advise({ kind: "meta", hosts: [slow, fast] }), null);
  const fallbacks = session.snapshot().takeover.fallbacks;
  assert.equal(fallbacks.other_player, 1);
  assert.equal(fallbacks.invalid_request, 2);
  assert.equal(fallbacks.single_route, 1);
  assert.deepEqual(advise({ hosts: [slow, fast] }), [1, 0]);
  flags.setControlledMode(false);
  session.sync();
  assert.equal(session.snapshot().takeover.enabled, false);
  assert.equal(advise({ hosts: [slow, fast] }), null, "turning the switch off returns at once to BTR's order");
  assert.ok(session.snapshot().transferCount > 0, "N9 still on keeps what was learned");
  flags.set("n9Telemetry", false);
  session.sync();
  assert.equal(session.snapshot().transferCount, 0, "with both off everything learned is forgotten");
});

test("without a network type the switch orders from the unknown group, which never mixes with 4g", () => {
  const { session, send, advise, connection } = connectedHarness({ ect: null, takeover: true });
  const fast = "upos-sz-mirrorali.bilivideo.com", slow = "upos-sz-mirrorhw.bilivideo.com";
  let attempt = 0;
  for (let round = 0; round < 6; round += 1) {
    send({ attempt: ++attempt, host: fast, elapsedMs: 150 });
    send({ attempt: ++attempt, host: slow, elapsedMs: 900 });
  }
  assert.deepEqual(advise({ hosts: [slow, fast] }), [1, 0], "learned without a network type, used without one");
  connection.effectiveType = "4g";
  assert.equal(advise({ hosts: [slow, fast] }), null, "a 4g group with nothing learned keeps BTR's order");
  assert.equal(session.snapshot().takeover.fallbacks.no_ect, undefined, "a missing type is no longer a reason to stop");
});

test("N2 forecasts from the page's video element and the delivery times it learned", () => {
  let observer = null;
  const video = { paused: false, seeking: false, readyState: 4, playbackRate: 1, currentTime: 10,
    buffered: { length: 1, start: () => 0, end: () => 12 } };
  const root = {
    __BILI_IDM_DOWNLOADER_FACTORY__: Object.freeze({ registerAttemptObserver(fn) { observer = fn; return true; } }),
    navigator: { connection: { effectiveType: "4g" } },
    document: { visibilityState: "visible", querySelector: (selector) => selector === "video" ? video : null }
  };
  const flags = createFeatureFlags();
  flags.set("n9Telemetry", true);
  const bridge = createTransportObserver({ root, schedule: (callback) => callback() });
  bridge.install();
  const session = bridge.connect({ flags, telemetry: createTelemetry({ enabled: true }) });
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    observer(Object.freeze({ generation: 1, attempt, kind: attempt % 2 ? "video" : "audio", role: "primary", copyIndex: 0,
      host: "upos-sz-mirrorali.bilivideo.com", status: 206, outcome: "success", errorName: "", bytes: 1000, pieceBytes: 1000, firstByteMs: 50, elapsedMs: 300 }));
  }
  const forecast = session.snapshot().bufferForecast;
  assert.equal(forecast.sampleCount, 20);
  assert.equal(forecast.now.commonPlayableBufferSeconds, 2);
  assert.equal(forecast.now.riskKind, "uncalibrated_success_duration_proxy", "2 s of buffer is inside the 5 s horizon, so the learned times decide");
  assert.equal(forecast.now.successDurationProxy, (0.5 / 11) * 2 > 1 ? 1 : Math.round((0.5 / 11) * 2 * 1000) / 1000);
  assert.equal(snapshotCapabilities(session), "unavailable", "an older downloader without the advisor cannot be taken over");
  video.paused = true;
  assert.ok(session.snapshot().bufferForecast.now.reasonCodes.includes("n2.hidden_or_paused"));
});

function snapshotCapabilities(session) {
  return session.snapshot().capabilities.routeOrderControl;
}

test("a second connect, such as from a page script, gets nothing and leaves the first session fed", () => {
  const { session, send } = connectedHarness();
  send({});
  assert.equal(session.snapshot().transferCount, 1);
});

test("a hedge or retry that times out, fails to connect or gets a 5xx teaches N1 its route failed", () => {
  const { session, send } = connectedHarness({ takeover: true });
  send({ attempt: 1 });
  const before = session.snapshot().counts;
  send({ attempt: 2, role: "hedge", copyIndex: 1, status: 0, outcome: "timeout", errorName: "TimeoutError", bytes: 0, firstByteMs: null });
  send({ attempt: 3, role: "retry", status: 0, outcome: "network-error", errorName: "TypeError", bytes: 0, firstByteMs: null });
  send({ attempt: 4, role: "last_chance", status: 503, outcome: "http-refused", bytes: 0 });
  send({ attempt: 5, role: "hedge", copyIndex: 1, status: 0, outcome: "abort", errorName: "AbortError", bytes: 0, firstByteMs: null });
  send({ attempt: 6, role: "retry", elapsedMs: 300 });
  const after = session.snapshot().counts;
  assert.equal(after.n1Accepted - before.n1Accepted, 4, "three failures and the retry's timing; the cut-off copy stays out");
  assert.equal(after.n1Rejected, before.n1Rejected);
  assert.equal(after.n2Accepted, before.n2Accepted, "a retry's time is not a first delivery for N2");
  assert.equal(session.snapshot().byRole.retry.attempts, 2);
});
