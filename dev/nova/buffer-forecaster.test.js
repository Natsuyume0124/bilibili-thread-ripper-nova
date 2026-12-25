"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { commonPlayableCoverageSeconds, createBufferForecaster } = require("../../src/nova/buffer-forecaster.js");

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

