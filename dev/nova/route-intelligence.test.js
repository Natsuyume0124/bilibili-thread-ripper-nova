"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFeatureFlags } = require("../../src/nova/feature-flags.js");
const { createRouteIntelligence } = require("../../src/nova/route-intelligence.js");

function makeEngine(options = {}) {
  const engine = createRouteIntelligence({ clock: () => 1000, enabled: true, random: () => 0.5, ...options });
  assert.equal(engine.beginSession(7), true);
  return engine;
}

function sample(routeId, overrides = {}) {
  return {
    provenance: "actual_request",
    sessionGeneration: 7,
    routeId,
    requestClass: "video",
    ect: "4g",
    outcome: "primary_success",
    httpStatus: 206,
    ttfbMs: 100,
    bytes: 512 * 1024,
    durationMs: 1000,
    ...overrides
  };
}

function train(engine, routeId, count, overrides = {}) {
  for (let index = 0; index < count; index += 1) {
    assert.equal(engine.recordSample(sample(routeId, overrides)), true);
  }
}

function context(overrides = {}) {
  return {
    sessionGeneration: 7,
    approvedRouteIds: ["route_1", "route_2", "route_3"],
    baselineEctRouteIds: ["route_1", "route_2", "route_3"],
    requestClass: "video",
    ect: "4g",
    expectedBytes: 2 * 1024 * 1024,
    bufferAheadSeconds: 12,
    ...overrides
  };
}

test("N1 can be explicitly enabled in shadow mode while controlled mode stays off", () => {
  const flags = createFeatureFlags();
  assert.equal(flags.isEnabled("n1RouteIntelligence"), false);
  assert.equal(flags.set("n1RouteIntelligence", true), true);
  assert.equal(flags.isEnabled("n1RouteIntelligence"), true);
  assert.equal(flags.isEnabled("shadowMode"), true);
  assert.equal(flags.isEnabled("controlledMode"), false);
  flags.set("n9Telemetry", true);
  flags.set("n1RouteIntelligence", false);
  assert.equal(flags.isEnabled("shadowMode"), true, "N9 keeps shadow mode enabled");
  flags.set("n9Telemetry", false);
  assert.equal(flags.isEnabled("shadowMode"), false);
});

test("flag-off, cold start, missing context, and stale generations return only baseline approved routes", () => {
  const engine = makeEngine();
  engine.setEnabled(false);
  let proposal = engine.propose(context({ approvedRouteIds: ["route_1", "route_2", "https://cdn.example/x"], baselineEctRouteIds: ["route_2", "route_1", "route_99"] }));
  assert.deepEqual(proposal.orderedApprovedRouteIds, ["route_2", "route_1"]);
  assert.equal(proposal.fallback, "BASELINE_ECT");

  engine.setEnabled(true);
  proposal = engine.propose(context());
  assert.ok(proposal.reasonCodes.includes("n1.cold_start_or_insufficient_samples"));
  assert.deepEqual(proposal.orderedApprovedRouteIds, ["route_1", "route_2", "route_3"]);
  proposal = engine.propose(context({ sessionGeneration: 8 }));
  assert.ok(proposal.reasonCodes.includes("n1.stale_or_invalid_generation"));
  proposal = engine.propose(context({ expectedBytes: Number.NaN }));
  assert.ok(proposal.reasonCodes.includes("n1.missing_or_invalid_context"));
  assert.deepEqual(proposal.orderedApprovedRouteIds, ["route_1", "route_2", "route_3"]);
});

test("only actual approved route IDs and matching generation samples enter the model", () => {
  const engine = makeEngine();
  assert.equal(engine.recordSample(sample("route_1", { provenance: "counterfactual" })), false);
  assert.equal(engine.recordSample(sample("route_1", { sessionGeneration: 6 })), false);
  assert.equal(engine.recordSample(sample("https://cdn.example/x?token=secret")), false);
  assert.equal(engine.recordSample(sample("route_1000")), false);
  assert.equal(engine.snapshot().records.length, 0);
});

test("N1 rejects ingestion while disabled and clears retained measurements on disable", () => {
  const engine = createRouteIntelligence({ clock: () => 1000, enabled: false });
  assert.equal(engine.beginSession(7), true);
  assert.equal(engine.recordSample(sample("route_1")), false);
  assert.equal(engine.snapshot().recordCount, 0);

  engine.setEnabled(true);
  assert.equal(engine.recordSample(sample("route_1")), true);
  assert.equal(engine.snapshot().recordCount, 1);
  engine.setEnabled(false);
  assert.equal(engine.recordSample(sample("route_1")), false);
  assert.equal(engine.snapshot().recordCount, 0);
});

test("primary success/failure update bounded Bayesian reliability; hedge and failover labels stay separate", () => {
  const engine = makeEngine();
  train(engine, "route_1", 3, { ttfbMs: 400, goodputBytesPerSecond: 128 * 1024 });
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "timeout", failureEvidence: "timeout_error",
    errorName: "TimeoutError", httpStatus: 0
  })), true);
  assert.equal(engine.recordSample(sample("route_1", { outcome: "hedge_race_win" })), true);
  assert.equal(engine.recordSample(sample("route_1", { outcome: "serial_failover" })), true);
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "cancelled_race", errorName: "AbortError", raceProvenance: "baseline_winner_observed",
    winnerOutcome: "success", winnerCopyIndex: 0, cancelledCopyIndex: 1,
    isHedge: true, copyIndex: 1, httpStatus: 0
  })), true);
  assert.equal(engine.recordSample(sample("route_1", { outcome: "partial_bytes" })), true);
  assert.equal(engine.recordSample(sample("route_1", { outcome: "latency_sample", ttfbMs: 800 })), true);
  const record = engine.snapshot().records[0];
  assert.equal(record.alpha, 11);
  assert.equal(record.beta, 3);
  assert.equal(record.eligibleSamples, 4);
  assert.equal(record.hedgeRaceWins, 1);
  assert.equal(record.serialFailovers, 1);
  assert.equal(record.cancelledRaces, 1);
  assert.equal(record.partialBytes, 1);
  assert.ok(record.jitterEwmaMs > 0);
});

test("all HTTP 4xx refusals and 429 stay outside ordinary route failure counts", () => {
  const engine = makeEngine();
  for (const status of [400, 403, 404, 412, 418, 499]) {
    assert.equal(engine.recordSample(sample("route_1", { outcome: "http_refused", httpStatus: status })), true);
  }
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "http_5xx", failureEvidence: "http_status",
    errorName: "Error", httpStatus: 404
  })), false, "a caller cannot relabel a 404 as route failure");
  assert.equal(engine.recordSample(sample("route_1", { outcome: "http_refused", httpStatus: 429 })), false,
    "429 must retain the dedicated rate-limited label");
  assert.equal(engine.recordSample(sample("route_1", { outcome: "rate_limited", httpStatus: 429 })), true);
  const [record] = engine.snapshot().records;
  assert.equal(record.alpha, 8);
  assert.equal(record.beta, 2);
  assert.equal(record.primaryFailures, 0);
  assert.equal(record.httpRefusals, 6);
  assert.equal(record.rateLimited, 1);
  assert.equal(record.eligibleSamples, 0);
});

test("cancelled_race requires positive winner provenance, not hedge membership or AbortError alone", () => {
  const engine = makeEngine();
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "cancelled_race", errorName: "AbortError", httpStatus: 0
  })), false);
  assert.equal(engine.snapshot().recordCount, 0);
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "cancelled_race", errorName: "AbortError", raceProvenance: "hedge_copy", httpStatus: 0
  })), false, "hedge participation alone cannot prove another copy won");
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "cancelled_race", errorName: "AbortError", raceProvenance: "baseline_winner_observed",
    winnerOutcome: "success", winnerCopyIndex: 0, cancelledCopyIndex: 1,
    isHedge: true, copyIndex: 1, httpStatus: 0
  })), true, "distinct baseline-observed winner and loser copies are accepted");
  assert.equal(engine.snapshot().records[0].cancelledRaces, 1);
  assert.equal(engine.snapshot().records[0].beta, 2);
});

test("timeout, network, and HTTP 5xx failures need matching baseline evidence", () => {
  const engine = makeEngine();
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "timeout", httpStatus: 0, errorName: "AbortError"
  })), false, "AbortError alone does not prove a timeout");
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "network", httpStatus: 0,
    failureEvidence: "fetch_rejection", errorName: "Error"
  })), false, "a generic Error is not fetch network evidence");
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "http_5xx", httpStatus: 503,
    failureEvidence: "timeout_error", errorName: "TimeoutError"
  })), false, "HTTP status and failure class must agree");

  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "timeout", httpStatus: 0,
    failureEvidence: "timeout_error", errorName: "TimeoutError"
  })), true);
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "network", httpStatus: 0,
    failureEvidence: "fetch_rejection", errorName: "TypeError"
  })), true);
  assert.equal(engine.recordSample(sample("route_1", {
    outcome: "primary_failure", failureClass: "http_5xx", httpStatus: 503,
    failureEvidence: "http_status", errorName: "Error"
  })), true);
  const [record] = engine.snapshot().records;
  assert.equal(record.beta, 5);
  assert.equal(record.primaryFailures, 3);
  assert.equal(record.eligibleSamples, 3);
});

test("one frozen Thompson sample per observed route determines a proposal without comparator randomness", () => {
  let randomCalls = 0;
  const engine = makeEngine({ random() { randomCalls += 1; return 0.5; } });
  train(engine, "route_1", 3, { ttfbMs: 500, goodputBytesPerSecond: 64 * 1024 });
  train(engine, "route_2", 6, { ttfbMs: 80, goodputBytesPerSecond: 1024 * 1024 });
  randomCalls = 0;
  const proposal = engine.propose(context());
  assert.equal(randomCalls, 12, "each of two known routes is sampled once; sort comparisons consume no randomness");
  assert.equal(proposal.orderedApprovedRouteIds[0], "route_2");
  assert.deepEqual([...proposal.orderedApprovedRouteIds].sort(), ["route_1", "route_2", "route_3"]);
  assert.equal(proposal.mode, "shadow");
  assert.equal(proposal.fallback, "BASELINE_ECT");
  assert.ok(proposal.predictedCompletionMs > 0);
  assert.equal(proposal.confidenceKind, "uncalibrated_sample_support");
  assert.ok(proposal.expiryMonotonicMs > 1000);
});

test("exploration is limited to one approved route and suppressed below the buffer floor", () => {
  const engine = makeEngine();
  train(engine, "route_1", 3);
  let proposal = engine.propose(context({ allowExploration: true, bufferAheadSeconds: 2 }));
  assert.equal(proposal.explorationRouteId, null);
  assert.ok(proposal.reasonCodes.includes("n1.exploration_suppressed_low_buffer"));
  proposal = engine.propose(context({ allowExploration: true, bufferAheadSeconds: 12 }));
  assert.equal(proposal.explorationRouteId, "route_2");
  assert.equal(proposal.orderedApprovedRouteIds.filter((id) => id === proposal.explorationRouteId).length, 1);
  assert.deepEqual(proposal.orderedApprovedRouteIds, ["route_1", "route_2", "route_3"]);
});

test("session generation change clears prior route evidence and TTL expires stale records", () => {
  let now = 0;
  const engine = makeEngine({ clock: () => now, ttlMs: 1000 });
  train(engine, "route_1", 3);
  assert.equal(engine.beginSession(8), true);
  assert.equal(engine.snapshot().records.length, 0);
  assert.equal(engine.beginSession(7), true);
  train(engine, "route_1", 3);
  now = 1000;
  assert.equal(engine.snapshot().records.length, 0);
});

test("bounded memory and five independent random seeds keep proposals finite and allowlist-safe", () => {
  const bounded = makeEngine({ maxRecords: 8 });
  for (let index = 1; index <= 20; index += 1) {
    bounded.recordSample(sample(`route_${index}`, { ect: "4g" }));
  }
  assert.ok(bounded.snapshot().recordCount <= 8);

  for (const seed of [11, 23, 37, 53, 71]) {
    let state = seed;
    const random = () => {
      state = (state * 48271) % 2147483647;
      return state / 2147483647;
    };
    const engine = makeEngine({ random });
    train(engine, "route_1", 4, { ttfbMs: 120, goodputBytesPerSecond: 640 * 1024 });
    train(engine, "route_2", 4, { ttfbMs: 180, goodputBytesPerSecond: 512 * 1024 });
    const proposal = engine.propose(context({ allowExploration: true }));
    assert.ok(proposal.orderedApprovedRouteIds.every((id) => context().approvedRouteIds.includes(id)));
    assert.ok(proposal.orderedApprovedRouteIds.every((id) => Number.isFinite(id.length)));
    assert.ok(Number.isFinite(proposal.confidence));
    assert.ok(proposal.expiryMonotonicMs > 1000);
  }
});
