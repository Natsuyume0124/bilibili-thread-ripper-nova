(function installNovaRangePolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_RANGE_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaRangePolicyModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n4-range-shadow-0.4.1";
  const MIN_FRAGMENT_BYTES = 16 * 1024;
  const MAX_FRAGMENT_BYTES = 1024 * 1024;
  const HARD_BUFFER_BYTES = 8 * 1024 * 1024;
  const HIGH_WATERMARK_BYTES = 7 * 1024 * 1024;
  const AUDIO_CRITICAL_SECONDS = 2.5;

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function int(value, min, max) {
    const number = finite(value, min, max);
    return number === null || !Number.isSafeInteger(number) ? null : number;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function createRangePolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 2500, ageingMs = 2000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = int(proposalTtlMs, 100, 10000) ?? 2500;
    const ageing = int(ageingMs, 100, 30000) ?? 2000;
    let generation = null;
    let active = enabled === true;
    let decision = 0;

    function beginSession(value) {
      const next = int(value, 0, Number.MAX_SAFE_INTEGER);
      if (next === null) return false;
      if (generation !== next) decision = 0;
      generation = next;
      return true;
    }

    function fallback(context, reason, at = now()) {
      const contextGeneration = int(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const time = finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        decisionId: null,
        priorityClass: null,
        fragmentSizeBytes: null,
        deadlineMonotonicMs: null,
        yieldToAudio: false,
        activeRangeMutation: false,
        reasonCodes: Object.freeze(["n4.shadow_only", "n4.baseline_scheduler_fallback", reason]),
        expiryMonotonicMs: time + ttl,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const contextGeneration = int(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const baselineOrder = Array.isArray(context.baselineQueueOrder) ? context.baselineQueueOrder : [];
      const trackKind = typeof context.trackKind === "string" ? context.trackKind : "";
      const deadline = finite(context.deadlineMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      const goodput = finite(context.goodputBytesPerSecond, 1, 2 ** 31);
      const ageMs = finite(context.taskAgeMs, 0, 60 * 60 * 1000);
      const bufferBytes = int(context.bufferedBytes, 0, 64 * 1024 * 1024);
      const inFlightBytes = int(context.inFlightBytes, 0, 64 * 1024 * 1024);
      const audioAhead = finite(context.audioBufferAheadSeconds, 0, 3600);
      const commonAhead = finite(context.commonBufferAheadSeconds, 0, 3600);
      if (!active) return fallback(context, "n4.flag_off", at);
      if (at === null || contextGeneration === null || contextGeneration !== generation) return fallback(context, "n4.stale_generation", at);
      if (deadline === null || deadline <= at || goodput === null || ageMs === null || bufferBytes === null || inFlightBytes === null
        || audioAhead === null || commonAhead === null || !["audio", "video"].includes(trackKind)) {
        return fallback(context, "n4.missing_or_invalid_context", at);
      }

      const headroom = Math.max(0, HARD_BUFFER_BYTES - bufferBytes - inFlightBytes);
      if (bufferBytes >= HIGH_WATERMARK_BYTES || headroom < MIN_FRAGMENT_BYTES) {
        return fallback(context, "n4.buffer_budget_reached", at);
      }

      const slackMs = deadline - at;
      const expectedRemaining = finite(context.expectedRemainingBytes, 1, 2 ** 31);
      const predictedTransferMs = Math.max(1, (expectedRemaining ?? MIN_FRAGMENT_BYTES) / goodput * 1000);
      const agePromoted = ageMs >= ageing;
      const yieldToAudio = trackKind === "video" && audioAhead <= AUDIO_CRITICAL_SECONDS;
      let priorityClass = trackKind === "audio" && audioAhead <= AUDIO_CRITICAL_SECONDS
        ? "audio-critical"
        : context.startup === true ? "startup"
          : slackMs <= predictedTransferMs ? "deadline" : "normal";
      if (agePromoted && priorityClass === "normal") priorityClass = "deadline";
      if (yieldToAudio && priorityClass !== "audio-critical") priorityClass = "background";

      const targetTransferMs = Math.max(50, Math.min(300, slackMs / (priorityClass === "deadline" ? 1.5 : 3)));
      const desired = Math.max(MIN_FRAGMENT_BYTES, Math.min(MAX_FRAGMENT_BYTES, Math.floor(goodput * targetTransferMs / 1000)));
      const remaining = expectedRemaining;
      if (remaining === null) return fallback(context, "n4.invalid_remaining_bytes", at);
      const fragmentSizeBytes = Math.max(1, Math.min(desired, remaining, headroom));
      const baselineRank = baselineOrder.indexOf(context.baselineQueueClass);
      const reasonCodes = ["n4.shadow_only", "n4.in_flight_range_unchanged"];
      if (priorityClass === "audio-critical") reasonCodes.push("n4.audio_starvation_priority");
      if (priorityClass === "deadline") reasonCodes.push("n4.deadline_slack_priority");
      if (agePromoted) reasonCodes.push("n4.ageing_promotion");
      if (yieldToAudio) reasonCodes.push("n4.video_yields_to_audio");
      if (baselineRank >= 0) reasonCodes.push("n4.baseline_queue_class_present");
      decision += 1;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        decisionId: `n4-${contextGeneration}-${decision}`,
        priorityClass,
        fragmentSizeBytes,
        deadlineMonotonicMs: deadline,
        yieldToAudio,
        activeRangeMutation: false,
        hardLimits: Object.freeze({ maxFragmentBytes: MAX_FRAGMENT_BYTES, maxBufferBytes: HARD_BUFFER_BYTES, highWatermarkBytes: HIGH_WATERMARK_BYTES }),
        reasonCodes: Object.freeze(reasonCodes),
        expiryMonotonicMs: Math.min(at + ttl, deadline),
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { decision = 0; },
      limits: Object.freeze({ minFragmentBytes: MIN_FRAGMENT_BYTES, maxFragmentBytes: MAX_FRAGMENT_BYTES, hardBufferBytes: HARD_BUFFER_BYTES, highWatermarkBytes: HIGH_WATERMARK_BYTES })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MIN_FRAGMENT_BYTES, MAX_FRAGMENT_BYTES, HARD_BUFFER_BYTES, HIGH_WATERMARK_BYTES, createRangePolicy });
});
