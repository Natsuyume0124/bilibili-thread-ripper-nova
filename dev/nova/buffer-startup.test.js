"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createFeatureFlags } = require("../../src/nova/feature-flags.js");
const { commonPlayableCoverageSeconds, createBufferForecaster } = require("../../src/nova/buffer-forecaster.js");
const { createStartupPolicy, MIN_TARGET_SECONDS, MAX_TARGET_SECONDS } = require("../../src/nova/startup-policy.js");

function bufferContext(overrides = {}) {
  return {
    sessionGeneration: 4,
    ect: "4g",
    playbackRate: 1,
    paused: false,
    hidden: false,
    seeking: false,
    sourceSwitching: false,
    audioVideoOffsetSeconds: 0,
    positionSeconds: 10,
    audioRanges: [[10, 13]],
    videoRanges: [[10, 12]],
    ...overrides
  };
}

function deliverySample(requestClass, overrides = {}) {
  return {
    provenance: "actual_request",
    outcome: "primary_success",
    sessionGeneration: 4,
    requestClass,
    ect: "4g",
    httpStatus: 206,
    durationMs: 1000,
    ...overrides
  };
}

function readyStartupContext(overrides = {}) {
  const baseForecast = {
    strategyVersion: "nova-n2-buffer-0.3.1",
    sessionGeneration: 9,
    pStallWithinH: 0.8,
    riskKind: "calibrated_stall_probability",
    calibrationStatus: "calibrated",
    calibrationId: "test-calibration-v1",
    calibratedUncertainty: 0.1,
    commonPlayableBufferSeconds: 2,
    confidence: "high",
    expiryMonotonicMs: 2500,
    mode: "shadow"
  };
  return {
    sessionGeneration: 9,
    baselineTargetSeconds: 4,
    audioReady: true,
    videoReady: true,
    playRequested: true,
    hidden: false,
    paused: false,
    seeking: false,
    sourceSwitching: false,
    ...overrides,
    forecast: { ...baseForecast, ...(overrides.forecast || {}) }
  };
}

test("N2 and N3 explicit flags remain shadow-only and leave controlled mode off", () => {
  const flags = createFeatureFlags();
  assert.equal(flags.set("n2BufferForecast", true), true);
  assert.equal(flags.set("n3StartupPolicy", true), true);
  assert.equal(flags.isEnabled("shadowMode"), true);
  assert.equal(flags.isEnabled("controlledMode"), false);
  flags.set("n2BufferForecast", false);
  assert.equal(flags.isEnabled("shadowMode"), true, "N3 remains enabled");
  flags.set("n3StartupPolicy", false);
  assert.equal(flags.isEnabled("shadowMode"), false);
});

test("N2 computes only contiguous audio/video intersection at the requested position", () => {
  assert.equal(commonPlayableCoverageSeconds({
    audioRanges: [[0, 4], [4.03, 8]],
    videoRanges: [[0, 7]],
    positionSeconds: 2
  }), 5);
  assert.equal(commonPlayableCoverageSeconds({
    audioRanges: [[0, 3], [4, 8]],
    videoRanges: [[0, 8]],
    positionSeconds: 2
  }), 1, "a gap in either track ends common playable coverage");
  assert.equal(commonPlayableCoverageSeconds({ audioRanges: [[5, 8]], videoRanges: [[0, 8]], positionSeconds: 2 }), 0);
  assert.equal(commonPlayableCoverageSeconds({ audioRanges: [[0, 8]], videoRanges: null, positionSeconds: 2 }), null);
});

test("F04 accepts two legal 64-range inputs even when their internal intersection expands", () => {
  const audioRanges = Array.from({ length: 64 }, (_, index) => [4 * index, 4 * index + 3]);
  const videoRanges = Array.from({ length: 64 }, (_, index) => [4 * index + 2, 4 * index + 5]);
  assert.equal(commonPlayableCoverageSeconds({
    audioRanges, videoRanges, positionSeconds: 2.5
  }), 0.5);
});

test("N2 uses the common buffer to prove a short-horizon safety bound without single-track substitution", () => {
  let now = 100;
  const forecaster = createBufferForecaster({ enabled: true, clock: () => now, horizonSeconds: 5 });
  forecaster.beginSession(4);
  let prediction = forecaster.predict(bufferContext({ audioRanges: [[10, 20]], videoRanges: [[10, 18]] }));
  assert.equal(prediction.commonPlayableBufferSeconds, 8);
  assert.equal(prediction.pStallWithinH, 0);
  assert.equal(prediction.riskKind, "known_common_buffer_exceeds_horizon");
  assert.equal(prediction.expectedRemainingBufferSeconds, 3);

  prediction = forecaster.predict(bufferContext({ videoRanges: null }));
  assert.equal(prediction.pStallWithinH, null);
  assert.ok(prediction.reasonCodes.includes("n2.missing_or_invalid_context"));
});

test("N2 records only actual successful audio/video deliveries for the current ECT and generation", () => {
  const forecaster = createBufferForecaster({ enabled: true, minSamplesPerClass: 2, clock: () => 0 });
  forecaster.beginSession(4);
  assert.equal(forecaster.recordDeliverySample(deliverySample("audio", { provenance: "counterfactual" })), false);
  assert.equal(forecaster.recordDeliverySample(deliverySample("audio", { sessionGeneration: 3 })), false);
  assert.equal(forecaster.recordDeliverySample(deliverySample("metadata")), false);
  assert.equal(forecaster.recordDeliverySample(deliverySample("video", { httpStatus: 429 })), false);
  assert.equal(forecaster.snapshot().sampleCount, 0);
});

test("F03 keeps success-duration proxies uncalibrated and separate from stall probability", () => {
  const forecaster = createBufferForecaster({ enabled: true, minSamplesPerClass: 200, clock: () => 0, horizonSeconds: 5 });
  forecaster.beginSession(4);
  for (let index = 0; index < 200; index += 1) {
    assert.equal(forecaster.recordDeliverySample(deliverySample("audio", { durationMs: 500 })), true);
    assert.equal(forecaster.recordDeliverySample(deliverySample("video", { durationMs: 500 })), true);
  }
  let rejectedFailures = 0;
  for (let index = 0; index < 2000; index += 1) {
    for (const requestClass of ["audio", "video"]) {
      if (!forecaster.recordDeliverySample(deliverySample(requestClass, {
        outcome: "primary_failure", httpStatus: 503, durationMs: 10000
      }))) rejectedFailures += 1;
    }
  }
  const prediction = forecaster.predict(bufferContext());
  assert.equal(rejectedFailures, 4000);
  assert.equal(prediction.pStallWithinH, null);
  assert.ok(prediction.successDurationProxy < 0.01);
  assert.equal(prediction.riskKind, "uncalibrated_success_duration_proxy");
  assert.equal(prediction.calibrationStatus, "uncalibrated");
  assert.deepEqual(prediction.sampleCounts, { audio: 200, video: 200 });
  assert.equal(prediction.confidence, "uncalibrated");
  assert.equal(prediction.uncertainty, null);
  assert.ok(prediction.samplingPrecisionHalfWidth > 0 && prediction.samplingPrecisionHalfWidth < 0.1);
  assert.ok(prediction.reasonCodes.includes("n2.success_duration_proxy_uncalibrated"));
});

test("F02 rejects null, boolean, empty, and malformed position/alignment/generation before deterministic bounds", () => {
  const forecaster = createBufferForecaster({ enabled: true, clock: () => 100 });
  forecaster.beginSession(4);
  const invalidContexts = [
    { audioVideoOffsetSeconds: null }, { audioVideoOffsetSeconds: false },
    { audioVideoOffsetSeconds: "" }, { audioVideoOffsetSeconds: "bad" },
    { positionSeconds: null }, { positionSeconds: true }, { positionSeconds: "" }, { positionSeconds: "bad" },
    { sessionGeneration: null }, { sessionGeneration: false }, { sessionGeneration: "" },
    { sessionGeneration: 4.9 }
  ];
  for (const override of invalidContexts) {
    const prediction = forecaster.predict(bufferContext({
      audioRanges: [[10, 30]], videoRanges: [[10, 30]], ...override
    }));
    assert.equal(prediction.pStallWithinH, null, JSON.stringify(override));
    assert.equal(prediction.confidence, "low", JSON.stringify(override));
    assert.notEqual(prediction.riskKind, "known_common_buffer_exceeds_horizon");
  }
});

test("N2 returns unknown for hidden, paused, transition, alignment, or incomplete activity state", () => {
  const forecaster = createBufferForecaster({ enabled: true, clock: () => 100 });
  forecaster.beginSession(4);
  for (const override of [
    { hidden: true }, { paused: true }, { seeking: true }, { sourceSwitching: true },
    { audioVideoOffsetSeconds: 0.4 }, { hidden: undefined }
  ]) {
    const prediction = forecaster.predict(bufferContext(override));
    assert.equal(prediction.pStallWithinH, null);
    assert.equal(prediction.confidence, "low");
  }
  forecaster.predict(bufferContext());
  const changedRate = forecaster.predict(bufferContext({ playbackRate: 1.5 }));
  assert.equal(changedRate.pStallWithinH, null, "a playback-rate transition lowers confidence");
  assert.ok(changedRate.reasonCodes.includes("n2.playback_rate_changed"));
});

test("N2 expires samples and resets them on a new session generation", () => {
  let now = 0;
  const forecaster = createBufferForecaster({ enabled: true, minSamplesPerClass: 1, ttlMs: 1000, clock: () => now });
  forecaster.beginSession(4);
  forecaster.recordDeliverySample(deliverySample("audio"));
  forecaster.recordDeliverySample(deliverySample("video"));
  assert.equal(forecaster.snapshot().sampleCount, 2);
  forecaster.beginSession(5);
  assert.equal(forecaster.snapshot().sampleCount, 0);
  forecaster.beginSession(4);
  forecaster.recordDeliverySample(deliverySample("audio"));
  forecaster.recordDeliverySample(deliverySample("video"));
  now = 1000;
  assert.equal(forecaster.snapshot().sampleCount, 0);
});

test("N3 is a bounded advisory target only when its forecast carries explicit calibration evidence", () => {
  const policy = createStartupPolicy({ enabled: true, clock: () => 500 });
  policy.beginSession(9);
  const proposal = policy.propose(readyStartupContext());
  assert.equal(proposal.baselineTargetSeconds, 4);
  assert.equal(proposal.startupTargetSeconds, 7);
  assert.equal(proposal.finalTargetSeconds, 7);
  assert.equal(proposal.fallback, "BASELINE_STARTUP_TARGET");
  assert.ok(proposal.reasonCodes.includes("n3.single_final_target"));
  assert.equal(proposal.expiryMonotonicMs, 2500, "the proposal cannot outlive its forecast evidence");
  assert.equal(Object.hasOwn(proposal, "play"), false);
  assert.ok(proposal.startupTargetSeconds >= MIN_TARGET_SECONDS && proposal.startupTargetSeconds <= MAX_TARGET_SECONDS);
});

test("F05 caps a calibrated proposal at source expiry and keeps an uncalibrated source shadow-only", () => {
  const policy = createStartupPolicy({ enabled: true, clock: () => 500 });
  policy.beginSession(9);
  const sourceExpiry = 501;
  const calibrated = policy.propose(readyStartupContext({ forecast: { expiryMonotonicMs: sourceExpiry } }));
  assert.ok(calibrated.decisionId);
  assert.equal(calibrated.expiryMonotonicMs, sourceExpiry);

  const uncalibrated = policy.propose(readyStartupContext({ forecast: {
    expiryMonotonicMs: sourceExpiry,
    riskKind: "uncalibrated_success_duration_proxy",
    calibrationStatus: "uncalibrated",
    calibrationId: undefined,
    calibratedUncertainty: undefined
  } }));
  assert.equal(uncalibrated.decisionId, null);
  assert.equal(uncalibrated.startupTargetSeconds, 4);
  assert.equal(uncalibrated.expiryMonotonicMs, sourceExpiry);
});

test("N3 falls back for missing readiness, user intent, hidden/transition state, and stale generations", () => {
  const policy = createStartupPolicy({ enabled: true, clock: () => 500 });
  policy.beginSession(9);
  for (const override of [
    { audioReady: false }, { videoReady: false }, { playRequested: false },
    { hidden: true }, { paused: true }, { seeking: true }, { sourceSwitching: true },
    { hidden: undefined }, { sessionGeneration: 8 }, { forecast: { pStallWithinH: Number.NaN } }
  ]) {
    const proposal = policy.propose(readyStartupContext(override));
    assert.equal(proposal.startupTargetSeconds, 4);
    assert.equal(proposal.decisionId, null);
    assert.equal(proposal.fallback, "BASELINE_STARTUP_TARGET");
  }
});

test("N3 cannot lower the baseline in good conditions and stays inside 2.5–12 seconds", () => {
  const policy = createStartupPolicy({ enabled: true, clock: () => 500 });
  policy.beginSession(9);
  const lowRisk = policy.propose(readyStartupContext({
    baselineTargetSeconds: 6,
    forecast: { pStallWithinH: 0.01, uncertainty: 0.01 }
  }));
  assert.equal(lowRisk.startupTargetSeconds, 6);
  const highRiskAtMaximum = policy.propose(readyStartupContext({ baselineTargetSeconds: 11.5 }));
  assert.equal(highRiskAtMaximum.startupTargetSeconds, 12);
  const invalidLowBaseline = policy.propose(readyStartupContext({ baselineTargetSeconds: 1.2 }));
  assert.equal(invalidLowBaseline.startupTargetSeconds, 2.5);
  assert.equal(invalidLowBaseline.decisionId, null, "out-of-contract baseline target falls back instead of being adjusted");
});

test("N3 does not promote the uncalibrated N2 success-duration proxy", () => {
  const forecaster = createBufferForecaster({ enabled: true, minSamplesPerClass: 200, clock: () => 0 });
  forecaster.beginSession(4);
  for (let index = 0; index < 200; index += 1) {
    forecaster.recordDeliverySample(deliverySample("audio", { sessionGeneration: 4, durationMs: 3000 }));
    forecaster.recordDeliverySample(deliverySample("video", { sessionGeneration: 4, durationMs: 3000 }));
  }
  const forecast = forecaster.predict(bufferContext({
    sessionGeneration: 4,
    audioRanges: [[10, 12]],
    videoRanges: [[10, 12]]
  }));
  assert.equal(forecast.confidence, "uncalibrated");
  assert.equal(forecast.pStallWithinH, null);
  const policy = createStartupPolicy({ enabled: true, clock: () => 0 });
  policy.beginSession(4);
  const proposal = policy.propose(readyStartupContext({ sessionGeneration: 4, forecast }));
  assert.equal(proposal.startupTargetSeconds, 4);
  assert.equal(proposal.decisionId, null);
  assert.ok(proposal.reasonCodes.includes("n3.missing_or_invalid_forecast"));

  const staleForecast = policy.propose(readyStartupContext({
    sessionGeneration: 4,
    forecast: { ...forecast, sessionGeneration: 3 }
  }));
  assert.equal(staleForecast.decisionId, null);
  assert.ok(staleForecast.reasonCodes.includes("n3.missing_or_invalid_forecast"));
});
