(function installTakeoverBreaker(root) {
  "use strict";

  const DEFAULT_COOLDOWNS_MS = Object.freeze([30000, 60000, 120000, 300000]);
  const PROBE_STABLE_MS = 5000;
  const PROBE_LEASE_MS = 45000;
  const FATAL_DOMAINS = new Set(["transport", "integration", "mse"]);
  const NON_FAILURE_NAMES = new Set(["AbortError", "CanceledError", "CancelledError"]);

  function createTakeoverBreakerRegistry({
    now = () => Date.now(),
    threshold = 2,
    cooldowns = DEFAULT_COOLDOWNS_MS,
    probeStableMs = PROBE_STABLE_MS,
    probeLeaseMs = PROBE_LEASE_MS,
    maxEntries = 32
  } = {}) {
    const states = new Map();
    let probeSequence = 1;

    function touch(identity) {
      let state = states.get(identity);
      if (!state) state = { state: "CLOSED", failures: 0, cooldownIndex: 0, openUntil: 0, lastDomain: "", probe: null };
      states.delete(identity);
      states.set(identity, state);
      while (states.size > Math.max(1, maxEntries)) states.delete(states.keys().next().value);
      return state;
    }

    function updateState(state) {
      if (state.state === "OPEN" && now() >= state.openUntil) {
        state.state = "HALF_OPEN";
        state.probe = null;
      }
      if (state.state === "HALF_OPEN" && state.probe && now() - state.probe.startedAt > probeLeaseMs) state.probe = null;
      return state;
    }

    function snapshot(identity) {
      const state = states.get(identity);
      if (!state) return { state: "CLOSED", failures: 0, cooldownIndex: 0, retryAfterMs: 0, probeInFlight: false };
      states.delete(identity);
      states.set(identity, state);
      updateState(state);
      return {
        state: state.state,
        failures: state.failures,
        cooldownIndex: state.cooldownIndex,
        retryAfterMs: state.state === "OPEN" ? Math.max(0, state.openUntil - now()) : 0,
        probeInFlight: Boolean(state.probe),
        lastDomain: state.lastDomain
      };
    }

    function open(state, escalate) {
      if (escalate) state.cooldownIndex = Math.min(state.cooldownIndex + 1, cooldowns.length - 1);
      state.state = "OPEN";
      state.openUntil = now() + cooldowns[Math.max(0, Math.min(state.cooldownIndex, cooldowns.length - 1))];
      state.probe = null;
    }

    function recordFailure(identity, { domain = "", errorName = "", cancelled = false, probeId = "" } = {}) {
      if (!FATAL_DOMAINS.has(domain) || cancelled || NON_FAILURE_NAMES.has(errorName)) {
        return { counted: false, ...snapshot(identity) };
      }
      const state = updateState(touch(identity));
      if (state.state === "HALF_OPEN") {
        if (!probeId || !state.probe || state.probe.id !== probeId) return { counted: false, ...snapshot(identity) };
        open(state, true);
        return { counted: true, reopened: true, ...snapshot(identity) };
      }
      if (state.state === "OPEN") return { counted: false, ...snapshot(identity) };
      state.failures += 1;
      state.lastDomain = domain;
      if (state.failures >= Math.max(1, threshold)) open(state, false);
      return { counted: true, reopened: false, ...snapshot(identity) };
    }

    function acquireProbe(identity) {
      const state = updateState(touch(identity));
      if (state.state === "OPEN") return { allowed: false, probeId: null, ...snapshot(identity) };
      if (state.state === "CLOSED") return { allowed: true, probeId: null, ...snapshot(identity) };
      if (state.probe) return { allowed: false, probeId: null, ...snapshot(identity) };
      const probeId = `p${probeSequence++}`;
      state.probe = { id: probeId, startedAt: now(), created: false, mediaRange: false, ready: false };
      return { allowed: true, probeId, ...snapshot(identity) };
    }

    function markProbe(identity, probeId, phase) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      if (phase === "created") state.probe.created = true;
      else if (phase === "media-range") state.probe.mediaRange = true;
      else if (phase === "ready") state.probe.ready = true;
      else return false;
      return true;
    }

    function probeSuccess(identity, probeId, stableMs) {
      const state = states.get(identity);
      const probe = state?.probe;
      if (!state || state.state !== "HALF_OPEN" || probe?.id !== probeId
        || !probe.created || !probe.mediaRange || !probe.ready || stableMs < probeStableMs) return false;
      state.state = "CLOSED";
      state.failures = 0;
      state.cooldownIndex = 0;
      state.openUntil = 0;
      state.probe = null;
      return true;
    }

    function probeFailure(identity, probeId) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      open(state, true);
      return true;
    }

    function cancelProbe(identity, probeId) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      state.probe = null;
      return true;
    }

    return Object.freeze({ snapshot, recordFailure, acquireProbe, markProbe, probeSuccess, probeFailure, cancelProbe,
      get size() { return states.size; }, probeStableMs });
  }

  root.__BTR_TAKEOVER_BREAKER__ = Object.freeze({ createTakeoverBreakerRegistry, DEFAULT_COOLDOWNS_MS, PROBE_STABLE_MS });
})(globalThis);
