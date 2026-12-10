"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFeatureFlags } = require("../../src/nova/feature-flags.js");
const { createRangePolicy, MAX_FRAGMENT_BYTES, HARD_BUFFER_BYTES, HIGH_WATERMARK_BYTES } = require("../../src/nova/range-policy.js");
const { createHedgePolicy, MAX_EXTRA_BYTES, MAX_PER_SEGMENT, MAX_ACTIVE_HEDGES } = require("../../src/nova/hedge-policy.js");
const { createFlowPacer, MAX_INFLIGHT_BYTES, MAX_INFLIGHT_REQUESTS, MAX_DELAY_MS } = require("../../src/nova/flow-pacer.js");

function rangeContext(overrides = {}) {
  return {
    sessionGeneration: 3,
    trackKind: "video",
    startup: false,
    deadlineMonotonicMs: 5000,
    goodputBytesPerSecond: 1024 * 1024,
    taskAgeMs: 100,
    bufferedBytes: 1024 * 1024,
    inFlightBytes: 512 * 1024,
    audioBufferAheadSeconds: 12,
    commonBufferAheadSeconds: 10,
    expectedRemainingBytes: 512 * 1024,
    baselineQueueClass: "normal",
    baselineQueueOrder: ["background", "normal", "deadline", "startup", "audio-critical"],
    ...overrides
  };
}

function hedgeContext(overrides = {}) {
  return {
    sessionGeneration: 6,
    primaryState: "pending",
    failureClass: "",
    httpStatus: 0,
    aborted: false,
    segmentBytes: 512 * 1024,
    deadlineSlackMs: 500,
    primaryRemainingMs: 1000,
    alternateRemainingMs: 200,
    commonBufferAheadSeconds: 2,
    extraBytesUsed: 0,
    extraBytesBudget: 1024 * 1024,
    attemptsForSegment: 0,
    activeHedges: 0,
    alternateApproved: true,
    primaryFailureDomain: "edge-a",
    alternateFailureDomain: "edge-b",
    ...overrides
  };
}

function pacerContext(overrides = {}) {
  return {
    sessionGeneration: 8,
    routeId: "route_1",
    requestClass: "video",
    nextRequestBytes: 1024 * 1024,
    deadlineSlackMs: 10000,
    commonBufferAheadSeconds: 20,
    audioBufferAheadSeconds: 20,
    audioStarvation: false,
    ...overrides
  };
}

test("N4/N5/N7 can be explicitly enabled only as shadow flags", () => {
  const flags = createFeatureFlags();
  assert.equal(flags.set("n4RangePolicy", true), true);
  assert.equal(flags.set("n5HedgeController", true), true);
  assert.equal(flags.set("n7FlowPacer", true), true);
  assert.equal(flags.isEnabled("shadowMode"), true);
  assert.equal(flags.isEnabled("controlledMode"), false);
  assert.equal(flags.set("n6VerifiedCache", true), false);
  assert.equal(flags.set("n8AbrLab", true), false);
  flags.set("n4RangePolicy", false);
  flags.set("n5HedgeController", false);
  flags.set("n7FlowPacer", false);
  assert.equal(flags.isEnabled("shadowMode"), false);
});

test("N4 falls back by default and promotes audio-starved work without touching in-flight range bounds", () => {
  let now = 1000;
  const policy = createRangePolicy({ clock: () => now });
  policy.beginSession(3);
  let proposal = policy.propose(rangeContext());
  assert.ok(proposal.reasonCodes.includes("n4.flag_off"));
  policy.setEnabled(true);
  proposal = policy.propose(rangeContext({ trackKind: "audio", audioBufferAheadSeconds: 1.2 }));
  assert.equal(proposal.priorityClass, "audio-critical");
  assert.equal(proposal.activeRangeMutation, false);
  assert.equal(Object.hasOwn(proposal, "rangeStart"), false);
  assert.equal(Object.hasOwn(proposal, "rangeEnd"), false);
  assert.ok(proposal.reasonCodes.includes("n4.audio_starvation_priority"));
  assert.ok(proposal.fragmentSizeBytes <= MAX_FRAGMENT_BYTES);
  assert.ok(proposal.fragmentSizeBytes <= rangeContext().expectedRemainingBytes);
  assert.ok(proposal.expiryMonotonicMs <= proposal.deadlineMonotonicMs);
  now += 10;
});

test("N4 yields video to audio, honors deadline/ageing, and preserves the 8 MiB/7 MiB bounds", () => {
  const policy = createRangePolicy({ clock: () => 1000, ageingMs: 1000 });
  policy.beginSession(3);
  policy.setEnabled(true);
  let proposal = policy.propose(rangeContext({ audioBufferAheadSeconds: 1.5 }));
  assert.equal(proposal.yieldToAudio, true);
  assert.equal(proposal.priorityClass, "background");
  proposal = policy.propose(rangeContext({ deadlineMonotonicMs: 1200, taskAgeMs: 1500 }));
  assert.equal(proposal.priorityClass, "deadline");
  assert.ok(proposal.reasonCodes.includes("n4.ageing_promotion"));
  assert.equal(proposal.hardLimits.maxBufferBytes, HARD_BUFFER_BYTES);
  assert.equal(proposal.hardLimits.highWatermarkBytes, HIGH_WATERMARK_BYTES);
  assert.ok(proposal.fragmentSizeBytes <= MAX_FRAGMENT_BYTES);
  assert.ok(proposal.fragmentSizeBytes <= HARD_BUFFER_BYTES - rangeContext().bufferedBytes - rangeContext().inFlightBytes);

  const atWatermark = policy.propose(rangeContext({ bufferedBytes: HIGH_WATERMARK_BYTES }));
  assert.ok(atWatermark.reasonCodes.includes("n4.buffer_budget_reached"));
  const noHeadroom = policy.propose(rangeContext({ bufferedBytes: HARD_BUFFER_BYTES - 8192 }));
  assert.ok(noHeadroom.reasonCodes.includes("n4.buffer_budget_reached"));
});

test("N4 rejects invalid and stale generations with a baseline-scheduler fallback", () => {
  const policy = createRangePolicy({ clock: () => 1000, enabled: true });
  policy.beginSession(3);
  assert.equal(policy.beginSession(3.9), false);
  let proposal = policy.propose(rangeContext({ sessionGeneration: 4 }));
  assert.equal(proposal.fallback, "BASELINE_SCHEDULER");
  assert.ok(proposal.reasonCodes.includes("n4.stale_generation"));
  proposal = policy.propose(rangeContext({ goodputBytesPerSecond: Number.NaN }));
  assert.ok(proposal.reasonCodes.includes("n4.missing_or_invalid_context"));
  for (const override of [
    { sessionGeneration: null }, { sessionGeneration: false }, { sessionGeneration: "" },
    { sessionGeneration: 3.9 }, { deadlineMonotonicMs: null }, { goodputBytesPerSecond: false },
    { taskAgeMs: "" }, { bufferedBytes: 1.5 }, { inFlightBytes: null },
    { audioBufferAheadSeconds: "" }, { commonBufferAheadSeconds: false }
  ]) {
    proposal = policy.propose(rangeContext(override));
    assert.equal(proposal.fallback, "BASELINE_SCHEDULER", JSON.stringify(override));
    assert.equal(proposal.decisionId, null, JSON.stringify(override));
  }
});

test("N5 hedges only a predicted deadline miss with an approved faster alternate and a full byte budget", () => {
  const policy = createHedgePolicy({ clock: () => 100 });
  policy.beginSession(6);
  policy.setEnabled(true);
  const proposal = policy.propose(hedgeContext());
  assert.equal(proposal.action, "hedge");
  assert.equal(proposal.maxExtraBytes, hedgeContext().segmentBytes);
  assert.equal(proposal.hardCaps.maxExtraBytes, MAX_EXTRA_BYTES);
  assert.equal(proposal.hardCaps.maxPerSegment, MAX_PER_SEGMENT);
  assert.equal(proposal.hardCaps.maxActiveHedges, MAX_ACTIVE_HEDGES);
  assert.ok(proposal.reasonCodes.includes("n5.distinct_failure_domain"));
  assert.equal(proposal.mode, "shadow");
});

test("N5 avoids hedges when they cannot improve the deadline or violate failure-domain/budget caps", () => {
  const policy = createHedgePolicy({ clock: () => 100, enabled: true });
  policy.beginSession(6);
  for (const override of [
    { primaryRemainingMs: 2000, deadlineSlackMs: 3000 },
    { alternateRemainingMs: 1200 },
    { alternateFailureDomain: "edge-a" },
    { extraBytesBudget: 128 * 1024 },
    { extraBytesUsed: MAX_EXTRA_BYTES },
    { attemptsForSegment: 1 },
    { activeHedges: 2 },
    { commonBufferAheadSeconds: 12 },
    { alternateApproved: false }
  ]) {
    const proposal = policy.propose(hedgeContext(override));
    assert.equal(proposal.action, "none");
    assert.equal(proposal.maxExtraBytes, 0);
  }
});

test("N5 keeps cancellation and HTTP refusal separate; a real primary failure proposes serial failover", () => {
  const policy = createHedgePolicy({ clock: () => 100, enabled: true });
  policy.beginSession(6);
  for (const override of [
    { aborted: true, failureClass: "abort" },
    { httpStatus: 403 }, { httpStatus: 412 }, { httpStatus: 429 }
  ]) {
    assert.equal(policy.propose(hedgeContext(override)).action, "none");
  }
  const failover = policy.propose(hedgeContext({ primaryState: "failed", failureClass: "timeout" }));
  assert.equal(failover.action, "serial_failover");
  assert.equal(failover.maxExtraBytes, 0);
  assert.ok(failover.reasonCodes.includes("n5.no_parallel_duplicate_bytes"));
});

test("N7 tracks in-flight bytes per approved route and refuses unapproved or counterfactual requests", () => {
  let now = 0;
  const pacer = createFlowPacer({ enabled: true, clock: () => now });
  pacer.beginSession(8, ["route_1", "route_2"]);
  assert.equal(pacer.registerRequest({ provenance: "counterfactual", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 1 }), null);
  assert.equal(pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_9", requestClass: "video", expectedBytes: 1 }), null);
  const first = pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 4 * 1024 * 1024 });
  const second = pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_2", requestClass: "audio", expectedBytes: 3 * 1024 * 1024 });
  assert.ok(first);
  assert.ok(second);
  assert.equal(pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 2 * 1024 * 1024 }), null);
  const snapshot = pacer.snapshot();
  assert.deepEqual(snapshot.byRoute.route_1, { bytes: 4 * 1024 * 1024, requests: 1 });
  assert.deepEqual(snapshot.byRoute.route_2, { bytes: 3 * 1024 * 1024, requests: 1 });
  assert.equal(snapshot.total.bytes, 7 * 1024 * 1024);
  assert.equal(pacer.limits.maxInFlightBytes, MAX_INFLIGHT_BYTES);
  assert.equal(pacer.limits.maxInFlightRequests, MAX_INFLIGHT_REQUESTS);
});

test("N7 pacing delay is bounded and route-local counters do not mix CDN in-flight bytes", () => {
  const pacer = createFlowPacer({ enabled: true, clock: () => 0 });
  pacer.beginSession(8, ["route_1", "route_2"]);
  pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 4 * 1024 * 1024 });
  pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_2", requestClass: "video", expectedBytes: 3 * 1024 * 1024 });
  const routeOne = pacer.propose(pacerContext());
  const routeTwo = pacer.propose(pacerContext({ routeId: "route_2" }));
  assert.equal(routeOne.inFlightBytes, 4 * 1024 * 1024);
  assert.equal(routeTwo.inFlightBytes, 3 * 1024 * 1024);
  assert.equal(routeOne.globalInFlightBytes, 7 * 1024 * 1024);
  assert.ok(routeOne.pacingDelayMs <= MAX_DELAY_MS);
  assert.ok(routeOne.pacingDelayMs > 0);
});

test("N7 yields immediately for audio starvation, low buffer, and urgent deadlines", () => {
  const pacer = createFlowPacer({ enabled: true, clock: () => 0 });
  pacer.beginSession(8, ["route_1"]);
  for (const override of [
    { audioStarvation: true },
    { requestClass: "audio", audioBufferAheadSeconds: 1 },
    { commonBufferAheadSeconds: 2 },
    { deadlineSlackMs: 200 }
  ]) {
    const proposal = pacer.propose(pacerContext(override));
    assert.equal(proposal.pacingDelayMs, 0);
    assert.equal(proposal.yieldToBaseline, true);
    assert.ok(proposal.reasonCodes.includes("n7.no_starvation"));
  }
});

test("F08 N7 age and session changes never release active hard-budget reservations", () => {
  let now = 0;
  const pacer = createFlowPacer({ enabled: true, clock: () => now, reservationTtlMs: 1000 });
  pacer.beginSession(8, ["route_1"]);
  const first = pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 8 * 1024 * 1024 });
  assert.ok(first);
  now = 1001;
  assert.equal(pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 8, routeId: "route_1", requestClass: "video", expectedBytes: 8 * 1024 * 1024 }), null);
  let snapshot = pacer.snapshot();
  assert.equal(snapshot.total.bytes, 8 * 1024 * 1024);
  assert.equal(snapshot.total.requests, 1);
  assert.equal(snapshot.byRoute.route_1.bytes, 8 * 1024 * 1024);
  assert.equal(snapshot.staleMeasurementCount, 1);

  assert.equal(pacer.beginSession(9, ["route_2"]), true);
  snapshot = pacer.snapshot();
  assert.equal(snapshot.sessionGeneration, 9);
  assert.equal(snapshot.total.bytes, 8 * 1024 * 1024);
  assert.equal(snapshot.byRoute.route_1.bytes, 8 * 1024 * 1024, "old-session ownership remains visible by route");
  assert.equal(pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 9, routeId: "route_2", requestClass: "video", expectedBytes: 1 }), null);
  assert.equal(pacer.clear(), false, "administrative clear cannot erase active resource ownership");

  assert.equal(pacer.completeRequest({ toString: () => first }), false, "settlement tokens must be primitive strings");
  assert.equal(pacer.confirmCancellation(first), true, "explicit cancellation confirmation settles the reservation");
  assert.equal(pacer.confirmCancellation(first), false);
  const afterCancellation = pacer.registerRequest({ provenance: "actual_request", sessionGeneration: 9, routeId: "route_2", requestClass: "video", expectedBytes: 8 * 1024 * 1024 });
  assert.ok(afterCancellation);
  assert.equal(pacer.completeRequest(afterCancellation), true);
  assert.equal(pacer.completeRequest(afterCancellation), false);
  assert.equal(pacer.snapshot().total.bytes, 0);
  assert.equal(pacer.clear(), true);
});
