(function installNovaFlowPacer(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_FLOW_PACER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaFlowPacerModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n7-flow-shadow-0.4.1";
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata"]);
  const MAX_INFLIGHT_BYTES = 8 * 1024 * 1024;
  const SOFT_INFLIGHT_BYTES = 4 * 1024 * 1024;
  const MAX_INFLIGHT_REQUESTS = 64;
  const MAX_DELAY_MS = 250;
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

  function createFlowPacer({ clock = defaultClock, enabled = false, measurementTtlMs, reservationTtlMs = 120000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    // Legacy reservationTtlMs is retained as a measurement-freshness setting only. It never
    // releases ownership of a real request or frees its hard-budget reservation.
    const measurementTtl = int(measurementTtlMs ?? reservationTtlMs, 1000, 30 * 60 * 1000) ?? 120000;
    const reservations = new Map();
    let generation = null;
    let active = enabled === true;
    let nextToken = 0;
    let approvedRoutes = new Set();

    function totalsForRoute(routeId) {
      let bytes = 0;
      let requests = 0;
      for (const reservation of reservations.values()) {
        if (reservation.routeId !== routeId) continue;
        bytes += reservation.bytes;
        requests += 1;
      }
      return { bytes, requests };
    }

    function totals() {
      let bytes = 0;
      for (const reservation of reservations.values()) bytes += reservation.bytes;
      return { bytes, requests: reservations.size };
    }

    function beginSession(sessionGeneration, approvedRouteIds) {
      const next = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (next === null || !Number.isInteger(next) || !Array.isArray(approvedRouteIds)) return false;
      const routes = new Set(approvedRouteIds.filter((id) => typeof id === "string" && ROUTE_ID.test(id)).slice(0, 16));
      if (routes.size === 0) return false;
      generation = next;
      approvedRoutes = routes;
      return true;
    }

    function registerRequest(request) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      if (!active || !request || request.provenance !== "actual_request" || generation === null
        || request.sessionGeneration !== generation) return null;
      const routeId = typeof request.routeId === "string" ? request.routeId : "";
      const requestClass = typeof request.requestClass === "string" ? request.requestClass : "";
      const bytes = int(request.expectedBytes, 1, MAX_INFLIGHT_BYTES);
      if (at === null || !ROUTE_ID.test(routeId) || !approvedRoutes.has(routeId) || !REQUEST_CLASSES.has(requestClass) || bytes === null) return null;
      if (reservations.size >= MAX_INFLIGHT_REQUESTS) return null;
      if (totals().bytes + bytes > MAX_INFLIGHT_BYTES) return null;
      nextToken += 1;
      const token = `n7-${generation}-${nextToken}`;
      reservations.set(token, { routeId, requestClass, bytes, startedAt: at });
      return token;
    }

    function completeRequest(token) {
      return typeof token === "string" && reservations.delete(token);
    }

    function confirmCancellation(token) {
      return typeof token === "string" && reservations.delete(token);
    }

    function fallback(context, reason, at = now()) {
      const sessionGeneration = finite(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: sessionGeneration !== null && Number.isInteger(sessionGeneration) ? sessionGeneration : null,
        routeId: null,
        pacingDelayMs: 0,
        yieldToBaseline: true,
        inFlightBytes: 0,
        reasonCodes: Object.freeze(["n7.shadow_only", "n7.baseline_scheduler_fallback", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + 1000,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const routeId = typeof context.routeId === "string" ? context.routeId : "";
      const requestClass = typeof context.requestClass === "string" ? context.requestClass : "";
      const nextBytes = int(context.nextRequestBytes, 1, MAX_INFLIGHT_BYTES);
      const deadlineSlackMs = finite(context.deadlineSlackMs, 0, 24 * 60 * 60 * 1000);
      const commonBuffer = finite(context.commonBufferAheadSeconds, 0, 3600);
      const audioAhead = finite(context.audioBufferAheadSeconds, 0, 3600);
      if (!active) return fallback(context, "n7.flag_off", at);
      if (at === null || sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) return fallback(context, "n7.stale_generation", at);
      if (!ROUTE_ID.test(routeId) || !approvedRoutes.has(routeId) || !REQUEST_CLASSES.has(requestClass)
        || nextBytes === null || deadlineSlackMs === null || commonBuffer === null || audioAhead === null) {
        return fallback(context, "n7.missing_or_invalid_context", at);
      }

      const global = totals();
      const route = totalsForRoute(routeId);
      const urgent = context.audioStarvation === true || (requestClass === "audio" && audioAhead <= AUDIO_CRITICAL_SECONDS)
        || deadlineSlackMs <= 250 || commonBuffer <= AUDIO_CRITICAL_SECONDS;
      if (urgent) {
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration,
          routeId,
          pacingDelayMs: 0,
          yieldToBaseline: true,
          inFlightBytes: route.bytes,
          reasonCodes: Object.freeze(["n7.shadow_only", "n7.no_starvation", "n7.urgent_audio_or_deadline_bypasses_pacing"]),
          expiryMonotonicMs: at + 1000,
          fallback: "BASELINE_SCHEDULER",
          mode: "shadow"
        });
      }

      const projectedBytes = global.bytes + nextBytes;
      const pressure = Math.max(0, projectedBytes - SOFT_INFLIGHT_BYTES);
      const delay = Math.min(MAX_DELAY_MS, Math.max(0, Math.ceil(pressure / SOFT_INFLIGHT_BYTES * 100)));
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        routeId,
        pacingDelayMs: delay,
        yieldToBaseline: false,
        inFlightBytes: route.bytes,
        globalInFlightBytes: global.bytes,
        inFlightRequests: global.requests,
        hardCaps: Object.freeze({ maxInFlightBytes: MAX_INFLIGHT_BYTES, maxInFlightRequests: MAX_INFLIGHT_REQUESTS, maxDelayMs: MAX_DELAY_MS }),
        reasonCodes: Object.freeze(delay > 0 ? ["n7.shadow_only", "n7.application_layer_pacing_suggestion"] : ["n7.shadow_only", "n7.no_pacing_pressure"]),
        expiryMonotonicMs: at + 1000,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function snapshot() {
      const measuredAt = finite(now(), 0, Number.MAX_SAFE_INTEGER) ?? 0;
      let staleMeasurementCount = 0;
      for (const reservation of reservations.values()) {
        if (measuredAt - reservation.startedAt >= measurementTtl) staleMeasurementCount += 1;
      }
      const byRoute = Object.create(null);
      for (const routeId of approvedRoutes) byRoute[routeId] = Object.freeze(totalsForRoute(routeId));
      for (const reservation of reservations.values()) {
        if (!Object.hasOwn(byRoute, reservation.routeId)) byRoute[reservation.routeId] = Object.freeze(totalsForRoute(reservation.routeId));
      }
      return Object.freeze({
        enabled: active,
        sessionGeneration: generation,
        total: Object.freeze(totals()),
        byRoute: Object.freeze(byRoute),
        measurementTtlMs: measurementTtl,
        staleMeasurementCount
      });
    }

    return Object.freeze({
      beginSession,
      registerRequest,
      completeRequest,
      confirmCancellation,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() {
        if (reservations.size > 0) return false;
        generation = null;
        approvedRoutes = new Set();
        return true;
      },
      limits: Object.freeze({ maxInFlightBytes: MAX_INFLIGHT_BYTES, maxInFlightRequests: MAX_INFLIGHT_REQUESTS, maxDelayMs: MAX_DELAY_MS }),
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MAX_INFLIGHT_BYTES, SOFT_INFLIGHT_BYTES, MAX_INFLIGHT_REQUESTS, MAX_DELAY_MS, createFlowPacer });
});
