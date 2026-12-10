(function installNovaHedgePolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_HEDGE_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaHedgePolicyModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n5-hedge-shadow-0.4.0";
  const MAX_EXTRA_BYTES = 2 * 1024 * 1024;
  const MAX_PER_SEGMENT = 1;
  const MAX_ACTIVE_HEDGES = 2;
  const MAX_HEDGE_BUFFER_SECONDS = 8;
  const NON_DEGRADATION_STATUS = new Set([403, 412, 429]);

  function finite(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function createHedgePolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 1500 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = Math.max(100, Math.min(10000, Number(proposalTtlMs) || 1500));
    let generation = null;
    let active = enabled === true;
    let sequence = 0;

    function beginSession(value) {
      const next = finite(value, 0, Number.MAX_SAFE_INTEGER);
      if (next === null || !Number.isInteger(next)) return false;
      if (generation !== next) sequence = 0;
      generation = next;
      return true;
    }

    function fallback(context, reason, at = now()) {
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(context?.sessionGeneration) ? context.sessionGeneration : null,
        decisionId: null,
        action: "none",
        maxExtraBytes: 0,
        reasonCodes: Object.freeze(["n5.shadow_only", "n5.baseline_hedge_fallback", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + ttl,
        fallback: "BASELINE_BUFFER_AWARE_HEDGE",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (!active) return fallback(context, "n5.flag_off", at);
      if (at === null || sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) {
        return fallback(context, "n5.stale_generation", at);
      }

      const status = finite(context.httpStatus, 0, 599) ?? 0;
      const failureClass = String(context.failureClass || "");
      const primaryState = String(context.primaryState || "pending");
      const segmentBytes = finite(context.segmentBytes, 1, 2 ** 31);
      const slackMs = finite(context.deadlineSlackMs, 0, 24 * 60 * 60 * 1000);
      const primaryRemainingMs = finite(context.primaryRemainingMs, 0, 24 * 60 * 60 * 1000);
      const alternateRemainingMs = finite(context.alternateRemainingMs, 0, 24 * 60 * 60 * 1000);
      const bufferAhead = finite(context.commonBufferAheadSeconds, 0, 3600);
      const usedBytes = finite(context.extraBytesUsed, 0, Number.MAX_SAFE_INTEGER);
      const configuredBudget = finite(context.extraBytesBudget, 0, Number.MAX_SAFE_INTEGER);
      const attempts = finite(context.attemptsForSegment, 0, 100);
      const activeHedges = finite(context.activeHedges, 0, 100);
      if (segmentBytes === null || slackMs === null || primaryRemainingMs === null || alternateRemainingMs === null
        || bufferAhead === null || usedBytes === null || configuredBudget === null || attempts === null || activeHedges === null
        || context.alternateApproved !== true || typeof context.alternateFailureDomain !== "string") {
        return fallback(context, "n5.missing_or_invalid_context", at);
      }
      if (status === 429 || context.outcome === "rate_limited") return fallback(context, "n5.rate_limit_is_not_route_degradation", at);
      if (NON_DEGRADATION_STATUS.has(status)) return fallback(context, "n5.http_refusal_is_not_route_degradation", at);
      if (context.aborted === true || failureClass === "abort") return fallback(context, "n5.user_or_session_cancel", at);
      if (context.alternateFailureDomain === String(context.primaryFailureDomain || "")) {
        return fallback(context, "n5.same_failure_domain", at);
      }
      if (attempts >= MAX_PER_SEGMENT) return fallback(context, "n5.per_segment_attempt_cap", at);
      if (activeHedges >= MAX_ACTIVE_HEDGES) return fallback(context, "n5.concurrent_hedge_cap", at);
      if (bufferAhead > MAX_HEDGE_BUFFER_SECONDS) return fallback(context, "n5.buffer_sufficient", at);

      const remainingBudget = Math.max(0, Math.min(MAX_EXTRA_BYTES - usedBytes, configuredBudget - usedBytes));
      const budgetCanCoverSegment = segmentBytes <= remainingBudget;
      const deadlineLikelyMissed = primaryRemainingMs > slackMs;
      if (primaryState === "failed") {
        if (!["timeout", "network", "http_5xx"].includes(failureClass) || context.alternateFailureDomain === "") {
          return fallback(context, "n5.primary_failure_not_eligible", at);
        }
        sequence += 1;
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration,
          decisionId: `n5-${sessionGeneration}-${sequence}`,
          action: "serial_failover",
          maxExtraBytes: 0,
          reasonCodes: Object.freeze(["n5.shadow_only", "n5.primary_failed", "n5.no_parallel_duplicate_bytes"]),
          expiryMonotonicMs: at + ttl,
          fallback: "BASELINE_BUFFER_AWARE_HEDGE",
          mode: "shadow"
        });
      }
      if (primaryState !== "pending" || !deadlineLikelyMissed || alternateRemainingMs >= primaryRemainingMs || !budgetCanCoverSegment) {
        return fallback(context, !budgetCanCoverSegment ? "n5.extra_bytes_budget_exhausted" : "n5.hedge_not_justified", at);
      }

      sequence += 1;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        decisionId: `n5-${sessionGeneration}-${sequence}`,
        action: "hedge",
        maxExtraBytes: segmentBytes,
        hardCaps: Object.freeze({ maxExtraBytes: MAX_EXTRA_BYTES, maxPerSegment: MAX_PER_SEGMENT, maxActiveHedges: MAX_ACTIVE_HEDGES }),
        reasonCodes: Object.freeze(["n5.shadow_only", "n5.deadline_miss_predicted", "n5.alternate_faster", "n5.distinct_failure_domain", "n5.duplicate_bytes_budgeted"]),
        expiryMonotonicMs: at + ttl,
        fallback: "BASELINE_BUFFER_AWARE_HEDGE",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { sequence = 0; },
      limits: Object.freeze({ maxExtraBytes: MAX_EXTRA_BYTES, maxPerSegment: MAX_PER_SEGMENT, maxActiveHedges: MAX_ACTIVE_HEDGES })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MAX_EXTRA_BYTES, MAX_PER_SEGMENT, MAX_ACTIVE_HEDGES, createHedgePolicy });
});
