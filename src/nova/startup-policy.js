(function installNovaStartupPolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_STARTUP_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaStartupPolicyModule() {
  "use strict";

const STRATEGY_VERSION = "nova-n3-startup-shadow-0.3.1";
const MIN_TARGET_SECONDS = 2.5;
const MAX_TARGET_SECONDS = 12;
const N2_RISK_KINDS = new Set(["calibrated_stall_probability", "known_common_buffer_exceeds_horizon"]);

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function clampTarget(value) {
    return Math.max(MIN_TARGET_SECONDS, Math.min(MAX_TARGET_SECONDS, value));
  }

  function createStartupPolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 3000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = finite(proposalTtlMs, 100, 30000) ?? 3000;
    let generation = null;
    let active = enabled === true;
    let decisionSequence = 0;

    function beginSession(sessionGeneration) {
      const value = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (generation !== value) decisionSequence = 0;
      generation = value;
      return true;
    }

    function fallback(context, baseTarget, reason) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER) ?? 0;
      const sessionGeneration = finite(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const forecastExpiry = finite(context?.forecast?.expiryMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: sessionGeneration !== null && Number.isInteger(sessionGeneration) ? sessionGeneration : null,
        decisionId: null,
        baselineTargetSeconds: baseTarget,
        startupTargetSeconds: baseTarget,
        finalTargetSeconds: baseTarget,
        reasonCodes: Object.freeze(["n3.shadow_only", "n3.baseline_fallback", reason]),
        expiryMonotonicMs: forecastExpiry === null ? at + ttl : Math.min(at + ttl, forecastExpiry),
        fallback: "BASELINE_STARTUP_TARGET",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const base = finite(context.baselineTargetSeconds, 0, 60);
      const baseline = base === null ? MIN_TARGET_SECONDS : clampTarget(base);
      if (!active) return fallback(context, baseline, "n3.flag_off");
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) {
        return fallback(context, baseline, "n3.stale_or_invalid_generation");
      }
      if (base === null || base < MIN_TARGET_SECONDS || base > MAX_TARGET_SECONDS) {
        return fallback(context, baseline, "n3.baseline_target_out_of_bounds");
      }
      if (context.audioReady !== true || context.videoReady !== true || context.playRequested !== true) {
        return fallback(context, baseline, "n3.common_readiness_or_play_intent_not_met");
      }
      if (context.hidden === true || context.paused === true || context.seeking === true || context.sourceSwitching === true) {
        return fallback(context, baseline, "n3.inactive_or_transitioning_context");
      }
      if (context.hidden !== false || context.paused !== false || context.seeking !== false || context.sourceSwitching !== false) {
        return fallback(context, baseline, "n3.activity_state_unknown");
      }

      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const forecast = context.forecast;
      const forecastGeneration = finite(forecast?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const forecastExpiry = finite(forecast?.expiryMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      const risk = finite(forecast?.pStallWithinH, 0, 1);
      const calibratedUncertainty = finite(forecast?.calibratedUncertainty, 0, 1);
      const commonBuffer = finite(forecast?.commonPlayableBufferSeconds, 0, 3600);
      const calibrationId = typeof forecast?.calibrationId === "string" && /^[a-z\d._:-]{1,80}$/i.test(forecast.calibrationId)
        ? forecast.calibrationId : null;
      const calibratedEvidence = forecast?.riskKind === "calibrated_stall_probability"
        && forecast.calibrationStatus === "calibrated" && calibrationId !== null && calibratedUncertainty !== null;
      const deterministicBound = forecast?.riskKind === "known_common_buffer_exceeds_horizon"
        && forecast.calibrationStatus === "deterministic_bound" && risk === 0;
      if (at === null || forecast?.strategyVersion !== "nova-n2-buffer-0.3.1" || forecast?.mode !== "shadow"
        || forecastGeneration !== sessionGeneration || forecastExpiry === null || forecastExpiry <= at
        || !N2_RISK_KINDS.has(forecast?.riskKind) || risk === null || commonBuffer === null
        || (!calibratedEvidence && !deterministicBound)) {
        return fallback(context, baseline, "n3.missing_or_invalid_forecast");
      }

      // Only an explicitly calibrated risk can raise the proposal. Uncalibrated data never
      // pushes startup below the existing baseline; the final target stays within 8.0 bounds.
      const canRaise = forecast.riskKind === "calibrated_stall_probability"
        && calibratedEvidence && forecast.confidence === "high" && calibratedUncertainty <= 0.2 && risk >= 0.5;
      const increase = canRaise ? Math.min(3, Math.max(0.5, risk * 4)) : 0;
      const finalTarget = clampTarget(baseline + increase);
      decisionSequence += 1;
      const reasons = ["n3.shadow_only", "n3.single_final_target"];
      if (canRaise) reasons.push("n3.high_confidence_stall_risk");
      else reasons.push("n3.keep_baseline_target");
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        decisionId: `n3-${sessionGeneration}-${decisionSequence}`,
        baselineTargetSeconds: baseline,
        startupTargetSeconds: finalTarget,
        finalTargetSeconds: finalTarget,
        calibrationId: calibratedEvidence ? calibrationId : null,
        reasonCodes: Object.freeze(reasons),
        expiryMonotonicMs: Math.min(at + ttl, forecastExpiry),
        fallback: "BASELINE_STARTUP_TARGET",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { decisionSequence = 0; },
      limits: Object.freeze({ minSeconds: MIN_TARGET_SECONDS, maxSeconds: MAX_TARGET_SECONDS })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MIN_TARGET_SECONDS, MAX_TARGET_SECONDS, createStartupPolicy });
});
