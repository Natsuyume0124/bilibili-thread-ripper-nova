(function installNovaBufferForecaster(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_BUFFER_FORECASTER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaBufferForecasterModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n2-buffer-0.3.1";
  const REQUEST_CLASSES = new Set(["audio", "video"]);
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g", "unknown"]);
  const MAX_RANGES = 64;
  const RANGE_JOIN_EPSILON = 0.05;

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges) || ranges.length > MAX_RANGES) return null;
    const intervals = [];
    for (const range of ranges) {
      const start = Array.isArray(range) ? finite(range[0], 0, 1e9) : finite(range?.start, 0, 1e9);
      const end = Array.isArray(range) ? finite(range[1], 0, 1e9) : finite(range?.end, 0, 1e9);
      if (start === null || end === null || end < start) return null;
      intervals.push([start, end]);
    }
    intervals.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    return mergeRanges(intervals);
  }

  function mergeRanges(intervals) {
    const merged = [];
    for (const [start, end] of intervals) {
      const last = merged.at(-1);
      if (last && start <= last[1] + RANGE_JOIN_EPSILON) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged;
  }

  function intersectionRanges(left, right) {
    const intersections = [];
    let leftIndex = 0;
    let rightIndex = 0;
    while (leftIndex < left.length && rightIndex < right.length) {
      const start = Math.max(left[leftIndex][0], right[rightIndex][0]);
      const end = Math.min(left[leftIndex][1], right[rightIndex][1]);
      if (end >= start) intersections.push([start, end]);
      if (left[leftIndex][1] < right[rightIndex][1]) leftIndex += 1;
      else rightIndex += 1;
    }
    return mergeRanges(intersections);
  }

  function commonPlayableCoverageSeconds({ audioRanges, videoRanges, positionSeconds } = {}) {
    const position = finite(positionSeconds, 0, 1e9);
    const audio = normalizeRanges(audioRanges);
    const video = normalizeRanges(videoRanges);
    if (position === null || audio === null || video === null) return null;
    const common = intersectionRanges(audio, video);
    for (const [start, end] of common) {
      if (start <= position + RANGE_JOIN_EPSILON && end >= position - RANGE_JOIN_EPSILON) {
        return Math.max(0, end - position);
      }
    }
    return 0;
  }

  function wilsonHalfWidth(successes, total) {
    if (!(total > 0)) return 1;
    const z = 1.96;
    const proportion = successes / total;
    const denominator = 1 + (z * z) / total;
    const half = z * Math.sqrt((proportion * (1 - proportion) + (z * z) / (4 * total)) / total) / denominator;
    return Math.min(1, half);
  }

  function createBufferForecaster({
    clock = defaultClock,
    enabled = false,
    ttlMs = 15 * 60 * 1000,
    maxSamplesPerClass = 200,
    minSamplesPerClass = 8,
    horizonSeconds = 5
  } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = boundedInteger(ttlMs, 15 * 60 * 1000, 1000, 24 * 60 * 60 * 1000);
    const sampleLimit = boundedInteger(maxSamplesPerClass, 200, 8, 1000);
    const required = boundedInteger(minSamplesPerClass, 8, 1, sampleLimit);
    const horizon = finite(horizonSeconds, 0.5, 30) ?? 5;
    const samples = new Map();
    let generation = null;
    let active = enabled === true;
    let lastPlaybackRate = null;

    function cohortKey(requestClass, ect) {
      return `${requestClass}|${ect}`;
    }

    function prune(at = now()) {
      for (const [key, entries] of samples) {
        const fresh = entries.filter((entry) => at - entry.at < ttl);
        if (fresh.length) samples.set(key, fresh);
        else samples.delete(key);
      }
    }

    function beginSession(sessionGeneration) {
      const value = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (generation !== value) {
        samples.clear();
        lastPlaybackRate = null;
      }
      generation = value;
      return true;
    }

    function recordDeliverySample(sample) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      if (!active || !sample || sample.provenance !== "actual_request" || sample.outcome !== "primary_success") return false;
      if (generation === null || sample.sessionGeneration !== generation) return false;
      const requestClass = String(sample.requestClass || "");
      const ect = String(sample.ect || "");
      const durationMs = finite(sample.durationMs, 1, 120000);
      const status = finite(sample.httpStatus, 200, 299);
      if (at === null || !REQUEST_CLASSES.has(requestClass) || !ECTS.has(ect) || durationMs === null || status === null) return false;
      const key = cohortKey(requestClass, ect);
      const entries = samples.get(key) || [];
      entries.push({ durationMs, at });
      while (entries.length > sampleLimit) entries.shift();
      samples.set(key, entries);
      return true;
    }

    function unknown({ reason, commonBufferSeconds = null, playbackRate = null, generationValue = generation, at = now() }) {
      const rate = finite(playbackRate, 0.25, 4);
      const buffer = finite(commonBufferSeconds, 0, 3600);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(generationValue) ? generationValue : null,
        pStallWithinH: null,
        riskKind: "unknown",
        calibrationStatus: "uncalibrated",
        expectedRemainingBufferSeconds: buffer === null || rate === null ? null : Math.max(0, buffer - rate * horizon),
        commonPlayableBufferSeconds: buffer,
        horizonSeconds: horizon,
        uncertainty: null,
        confidence: "low",
        sampleCounts: Object.freeze({ audio: 0, video: 0 }),
        reasonCodes: Object.freeze(["n2.shadow_only", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + 3000,
        mode: "shadow"
      });
    }

    function predict(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      const contextGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const rate = finite(context.playbackRate, 0.25, 4);
      const fallback = (reason, commonBufferSeconds = null) => unknown({ reason, commonBufferSeconds, playbackRate: rate, generationValue: contextGeneration, at });

      if (!active) return fallback("n2.flag_off");
      if (at === null || contextGeneration === null || !Number.isInteger(contextGeneration) || contextGeneration !== generation) {
        return fallback("n2.stale_or_invalid_generation");
      }
      if (context.hidden === true || context.paused === true) return fallback("n2.hidden_or_paused");
      if (context.hidden !== false || context.paused !== false || typeof context.seeking !== "boolean"
        || typeof context.sourceSwitching !== "boolean") return fallback("n2.activity_state_unknown");
      if (context.seeking === true || context.sourceSwitching === true) return fallback("n2.transition_in_progress");
      if (rate === null || !ECTS.has(context.ect)) {
        return fallback("n2.missing_or_invalid_context");
      }
      const position = finite(context.positionSeconds, 0, 1e9);
      if (position === null) return fallback("n2.position_unknown");
      const avOffset = finite(context.audioVideoOffsetSeconds, 0, 3600);
      if (avOffset === null) return fallback("n2.av_alignment_unknown");
      if (avOffset > 0.25) return fallback("n2.av_alignment_out_of_bounds");
      const commonBuffer = commonPlayableCoverageSeconds({
        audioRanges: context.audioRanges,
        videoRanges: context.videoRanges,
        positionSeconds: position
      });
      if (commonBuffer === null) return fallback("n2.missing_or_invalid_context");
      const rateChanged = lastPlaybackRate !== null && Math.abs(lastPlaybackRate - rate) > 0.05;
      lastPlaybackRate = rate;
      if (rateChanged) return fallback("n2.playback_rate_changed");

      const expectedRemainingBufferSeconds = Math.max(0, commonBuffer - rate * horizon);
      const depletionMs = commonBuffer / rate * 1000;
      if (depletionMs > horizon * 1000) {
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration: contextGeneration,
          pStallWithinH: 0,
          riskKind: "known_common_buffer_exceeds_horizon",
          calibrationStatus: "deterministic_bound",
          expectedRemainingBufferSeconds,
          commonPlayableBufferSeconds: commonBuffer,
          horizonSeconds: horizon,
          uncertainty: 0,
          confidence: "deterministic",
          sampleCounts: Object.freeze({ audio: 0, video: 0 }),
          reasonCodes: Object.freeze(["n2.shadow_only", "n2.buffer_covers_horizon"]),
          expiryMonotonicMs: at + 3000,
          mode: "shadow"
        });
      }

      const ect = String(context.ect);
      const audio = samples.get(cohortKey("audio", ect)) || [];
      const video = samples.get(cohortKey("video", ect)) || [];
      const counts = Object.freeze({ audio: audio.length, video: video.length });
      if (audio.length < required || video.length < required) {
        return Object.freeze({
          ...unknown({ reason: "n2.insufficient_delivery_samples", commonBufferSeconds: commonBuffer, playbackRate: rate, generationValue: contextGeneration, at }),
          sampleCounts: counts
        });
      }

      function estimate(entries) {
        const events = entries.reduce((count, entry) => count + Number(entry.durationMs > depletionMs), 0);
        const probability = (events + 0.5) / (entries.length + 1);
        return { probability, uncertainty: wilsonHalfWidth(events, entries.length) };
      }
      const audioRisk = estimate(audio);
      const videoRisk = estimate(video);
      const successDurationProxy = Math.min(1, audioRisk.probability + videoRisk.probability);
      const samplingPrecisionHalfWidth = Math.min(1, Math.max(audioRisk.uncertainty, videoRisk.uncertainty));
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        pStallWithinH: null,
        successDurationProxy,
        riskKind: "uncalibrated_success_duration_proxy",
        calibrationStatus: "uncalibrated",
        expectedRemainingBufferSeconds,
        commonPlayableBufferSeconds: commonBuffer,
        horizonSeconds: horizon,
        uncertainty: null,
        samplingPrecisionHalfWidth,
        confidence: "uncalibrated",
        sampleCounts: counts,
        reasonCodes: Object.freeze(["n2.shadow_only", "n2.audio_video_common_buffer", "n2.success_duration_proxy_uncalibrated"]),
        expiryMonotonicMs: at + 3000,
        mode: "shadow"
      });
    }

    function snapshot() {
      prune();
      return Object.freeze({
        enabled: active,
        sessionGeneration: generation,
        sampleCount: [...samples.values()].reduce((count, entries) => count + entries.length, 0)
      });
    }

    return Object.freeze({
      beginSession,
      recordDeliverySample,
      predict,
      setEnabled(value) { active = value === true; return active; },
      clear() { samples.clear(); lastPlaybackRate = null; },
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, commonPlayableCoverageSeconds, createBufferForecaster });
});
