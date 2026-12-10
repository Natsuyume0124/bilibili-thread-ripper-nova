(function installNovaRouteIntelligence(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_ROUTE_INTELLIGENCE__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaRouteIntelligenceModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n1-range-0.3.0";
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata"]);
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g", "unknown"]);
  const OUTCOMES = new Set([
    "primary_success", "primary_failure", "backup_success", "backup_failure", "hedge_race_win", "serial_failover",
    "cancelled_race", "partial_bytes", "latency_sample", "http_refused", "rate_limited"
  ]);
  const PRIOR_ALPHA = 8;
  const PRIOR_BETA = 2;
  const BACKUP_ROLES = new Set(["hedge", "probe", "retry", "last_chance"]);
  const MIN_BODY_SAMPLE_BYTES = 48 * 1024; // Same transfer-size floor as the downloader's speed meter.

  function finite(value, min, max) {
    if (typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function clampUnit(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0.5;
    return Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, number));
  }

  function createRandomSource(source) {
    return typeof source === "function" ? source : Math.random;
  }

  function sampleNormal(random) {
    const first = clampUnit(random());
    const second = clampUnit(random());
    return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
  }

  function sampleGamma(shape, random) {
    if (!(shape > 0) || !Number.isFinite(shape)) return 1;
    if (shape < 1) return sampleGamma(shape + 1, random) * Math.pow(clampUnit(random()), 1 / shape);

    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const normal = sampleNormal(random);
      const base = 1 + c * normal;
      if (base <= 0) continue;
      const cube = base * base * base;
      const uniform = clampUnit(random());
      if (uniform < 1 - 0.0331 * normal ** 4
        || Math.log(uniform) < 0.5 * normal * normal + d * (1 - cube + Math.log(cube))) {
        return d * cube;
      }
    }
    return shape;
  }

  function sampleBeta(alpha, beta, random) {
    const left = sampleGamma(alpha, random);
    const right = sampleGamma(beta, random);
    const sum = left + right;
    return Number.isFinite(sum) && sum > 0 ? left / sum : alpha / (alpha + beta);
  }

  function createRouteIntelligence({
    clock = defaultClock,
    random = Math.random,
    enabled = false,
    ttlMs = 15 * 60 * 1000,
    maxRecords = 256,
    minSamples = 3,
    proposalTtlMs = 5000,
    explorationBufferFloorSeconds = 8
  } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const rng = createRandomSource(random);
    const maxAge = boundedInteger(ttlMs, 15 * 60 * 1000, 1000, 24 * 60 * 60 * 1000);
    const recordLimit = boundedInteger(maxRecords, 256, 8, 2048);
    const requiredSamples = boundedInteger(minSamples, 3, 1, 100);
    const proposalAge = boundedInteger(proposalTtlMs, 5000, 100, 30000);
    const explorationFloor = finite(explorationBufferFloorSeconds, 0, 600) ?? 8;
    const records = new Map();
    let activeGeneration = null;
    let isEnabled = enabled === true;

    function recordKey(routeId, requestClass, ect) {
      return `${routeId}|${requestClass}|${ect}`;
    }

    function prune(at = now()) {
      for (const [key, record] of records) {
        if (at - record.lastMeasuredAt >= maxAge) records.delete(key);
      }
      while (records.size > recordLimit) records.delete(records.keys().next().value);
    }

    function getRecord(routeId, requestClass, ect, at) {
      const key = recordKey(routeId, requestClass, ect);
      const old = records.get(key) || {
        routeId,
        requestClass,
        ect,
        alpha: PRIOR_ALPHA,
        beta: PRIOR_BETA,
        eligibleSamples: 0,
        primarySuccesses: 0,
        primaryFailures: 0,
        backupSuccesses: 0,
        backupFailures: 0,
        hedgeRaceWins: 0,
        serialFailovers: 0,
        cancelledRaces: 0,
        partialBytes: 0,
        httpRefusals: 0,
        rateLimited: 0,
        ttfbEwmaMs: null,
        jitterEwmaMs: 0,
        goodputEwmaBps: null,
        lastGoodputAt: null,
        lastTtfbMs: null,
        lastMeasuredAt: at
      };
      records.delete(key);
      records.set(key, old);
      return old;
    }

    function updateLatency(record, sample, at, fullSuccess) {
      const ttfbMs = finite(sample.ttfbMs, 0, 120000);
      const durationMs = finite(sample.durationMs, 0, 24 * 60 * 60 * 1000);
      if (ttfbMs !== null && durationMs !== null && ttfbMs > durationMs) return;
      if (ttfbMs !== null) {
        if (record.lastTtfbMs !== null) {
          const delta = Math.abs(ttfbMs - record.lastTtfbMs);
          record.jitterEwmaMs = record.eligibleSamples === 0
            ? delta
            : record.jitterEwmaMs * 0.75 + delta * 0.25;
        }
        record.ttfbEwmaMs = record.ttfbEwmaMs === null
          ? ttfbMs
          : record.ttfbEwmaMs * 0.7 + ttfbMs * 0.3;
        record.lastTtfbMs = ttfbMs;
      }

      // The downloader timestamps response headers. Its elapsedMs includes that latency.
      // A resumed attempt reports only its own Range bytes. Tiny tails, missing headers
      // and sub-millisecond body intervals do not establish sustainable throughput.
      const bytes = finite(sample.bytes, MIN_BODY_SAMPLE_BYTES, 2 ** 31);
      const bodyMs = ttfbMs !== null && durationMs !== null ? durationMs - ttfbMs : 0;
      const measuredGoodput = finite(sample.goodputBytesPerSecond, 1, 2 ** 31)
        ?? (bytes !== null && bodyMs >= 1 ? finite(bytes * 1000 / bodyMs, 1, 2 ** 31) : null);
      if (fullSuccess && measuredGoodput !== null) {
        record.goodputEwmaBps = record.lastGoodputAt === null || at - record.lastGoodputAt >= maxAge
          ? measuredGoodput
          : record.goodputEwmaBps * 0.65 + measuredGoodput * 0.35;
        record.lastGoodputAt = at;
      }
      record.lastMeasuredAt = at;
    }

    function beginSession(generation) {
      const value = finite(generation, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (activeGeneration !== value) records.clear();
      activeGeneration = value;
      return true;
    }

    function recordSample(sample) {
      if (!isEnabled) return false;
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      if (!sample || sample.provenance !== "actual_request") return false;
      if (activeGeneration === null || sample.sessionGeneration !== activeGeneration) return false;
      if (typeof sample.routeId !== "string" || typeof sample.requestClass !== "string"
        || typeof sample.ect !== "string" || typeof sample.outcome !== "string") return false;
      const routeId = sample.routeId;
      const requestClass = sample.requestClass;
      const ect = sample.ect;
      const outcome = sample.outcome;
      if (!ROUTE_ID.test(routeId) || !REQUEST_CLASSES.has(requestClass) || !ECTS.has(ect) || !OUTCOMES.has(outcome)) return false;
      if (at === null) return false;

      const measuredStatus = sample.httpStatus === undefined || sample.httpStatus === null
        ? 0
        : finite(sample.httpStatus, 0, 599);
      if (measuredStatus === null || !Number.isInteger(measuredStatus)) return false;
      const status = measuredStatus;
      const isFailure = outcome === "primary_failure" || outcome === "backup_failure";
      const isSuccess = outcome === "primary_success" || outcome === "backup_success";
      if ((outcome === "backup_failure" || outcome === "backup_success") && !BACKUP_ROLES.has(sample.role)) return false;
      if (outcome === "backup_success" && (status !== 206 || !Number.isSafeInteger(sample.bytes)
        || sample.bytes <= 0 || sample.bytes > 2 ** 31 || sample.bytes !== sample.pieceBytes)) return false;

      // Keep the public N1 API fail-closed: callers cannot turn a refusal, generic
      // abort, or unsupported error into Bayesian route failure by choosing a label.
      if (status === 429 ? outcome !== "rate_limited" : outcome === "rate_limited") return false;
      if (status >= 400 && status < 500 && status !== 429 && outcome !== "http_refused") return false;
      if (outcome === "http_refused" && !(status >= 400 && status < 500 && status !== 429)) return false;
      if (status >= 500 && status <= 599
        && (!isFailure || sample.failureClass !== "http_5xx" || sample.failureEvidence !== "http_status")) return false;
      if (isSuccess && !(status >= 200 && status < 300)) return false;
      if (outcome === "cancelled_race") {
        const winnerCopyIndex = sample.winnerCopyIndex;
        const cancelledCopyIndex = sample.cancelledCopyIndex;
        const copyIndex = sample.copyIndex;
        const hasWinnerEvidence = sample.raceProvenance === "baseline_winner_observed"
          && sample.winnerOutcome === "success"
          && Number.isInteger(winnerCopyIndex) && winnerCopyIndex >= 0
          && sample.isHedge === true
          && Number.isInteger(copyIndex) && copyIndex > 0
          && Number.isInteger(cancelledCopyIndex) && cancelledCopyIndex === copyIndex
          && cancelledCopyIndex !== winnerCopyIndex;
        if (status !== 0 || sample.errorName !== "AbortError" || !hasWinnerEvidence) return false;
      }
      if (isFailure) {
        const failureClass = sample.failureClass;
        const hasTimeoutEvidence = failureClass === "timeout" && status === 0
          && sample.failureEvidence === "timeout_error" && sample.errorName === "TimeoutError";
        const hasNetworkEvidence = failureClass === "network" && status === 0
          && sample.failureEvidence === "fetch_rejection" && sample.errorName === "TypeError";
        const hasHttpEvidence = failureClass === "http_5xx" && status >= 500 && status <= 599
          && sample.failureEvidence === "http_status";
        if (!hasTimeoutEvidence && !hasNetworkEvidence && !hasHttpEvidence) return false;
      }

      const record = getRecord(routeId, requestClass, ect, at);
      record.lastMeasuredAt = at;
      if (status === 429) {
        record.rateLimited += 1;
      } else if ((status >= 400 && status < 500) || outcome === "http_refused") {
        record.httpRefusals += 1;
      } else if (outcome === "hedge_race_win") {
        record.hedgeRaceWins += 1;
      } else if (outcome === "serial_failover") {
        record.serialFailovers += 1;
      } else if (outcome === "cancelled_race") {
        record.cancelledRaces += 1;
      } else if (outcome === "partial_bytes") {
        record.partialBytes += 1;
      } else if (isSuccess) {
        record.alpha += 1;
        if (outcome === "primary_success") record.primarySuccesses += 1;
        else record.backupSuccesses += 1;
        record.eligibleSamples += 1;
        updateLatency(record, sample, at, true);
      } else if (isFailure) {
        record.beta += 1;
        if (outcome === "primary_failure") record.primaryFailures += 1;
        else record.backupFailures += 1;
        record.eligibleSamples += 1;
        record.lastMeasuredAt = at;
      } else if (outcome === "latency_sample") {
        updateLatency(record, sample, at, false);
      }

      prune(at);
      return true;
    }

    function fallbackProposal({ baseline, generation, at, mode, reason }) {
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(generation) ? generation : null,
        orderedApprovedRouteIds: Object.freeze([...baseline]),
        predictedCompletionMs: null,
        confidence: 0,
        confidenceKind: "uncalibrated_sample_support",
        explorationRouteId: null,
        reasonCodes: Object.freeze([mode === "shadow" ? "n1.shadow_only" : "n1.backup_advice", "n1.baseline_ect_fallback", reason]),
        expiryMonotonicMs: (at ?? 0) + proposalAge,
        fallback: "BASELINE_ECT",
        mode
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const generation = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const rawApproved = Array.isArray(context.approvedRouteIds) ? context.approvedRouteIds : [];
      const approved = [...new Set(rawApproved.map((id) => String(id || "")))].filter((id) => ROUTE_ID.test(id)).slice(0, 16);
      const rawBaseline = Array.isArray(context.baselineEctRouteIds) ? context.baselineEctRouteIds : approved;
      const approvedSet = new Set(approved);
      const baseline = [...new Set([...rawBaseline, ...approved].map((id) => String(id || "")))].filter((id) => approvedSet.has(id));
      const requestClass = String(context.requestClass || "");
      const ect = String(context.ect || "");
      const expectedBytes = finite(context.expectedBytes, 1, 2 ** 31);
      const bufferAheadSeconds = finite(context.bufferAheadSeconds, 0, 3600);
      const mode = context.backupAdvice === true ? "backup_advice" : "shadow";
      const keep = reason => fallbackProposal({ baseline, generation, at, mode, reason });

      prune(at ?? 0);
      if (!isEnabled) return keep("n1.flag_off");
      if (at === null || generation === null || !Number.isInteger(generation) || generation !== activeGeneration) {
        return keep("n1.stale_or_invalid_generation");
      }
      if (approved.length === 0 || baseline.length === 0 || !REQUEST_CLASSES.has(requestClass)
        || !ECTS.has(ect) || expectedBytes === null || bufferAheadSeconds === null) {
        return keep("n1.missing_or_invalid_context");
      }

      const routeRecords = new Map();
      let eligibleCount = 0;
      for (const routeId of approved) {
        const record = records.get(recordKey(routeId, requestClass, ect)) || null;
        routeRecords.set(routeId, record);
        eligibleCount += record?.eligibleSamples || 0;
      }
      if (eligibleCount < requiredSamples) {
        return keep("n1.cold_start_or_insufficient_samples");
      }

      const scoreByRoute = new Map();
      const completionByRoute = new Map();
      for (const routeId of approved) {
        const record = routeRecords.get(routeId);
        if (!record || record.eligibleSamples < requiredSamples) continue;
        if (record.primarySuccesses + record.backupSuccesses === 0) {
          scoreByRoute.set(routeId, -Infinity); // Repeated failure may demote, never promote.
          continue;
        }
        if (record.ttfbEwmaMs === null || record.lastGoodputAt === null || at - record.lastGoodputAt >= maxAge) continue;
        const sampledReliability = sampleBeta(record.alpha, record.beta, rng);
        const ttfbMs = record.ttfbEwmaMs;
        const goodput = record.goodputEwmaBps;
        const completionMs = ttfbMs + (expectedBytes / goodput) * 1000 + record.jitterEwmaMs * 2;
        const reliability = Math.max(0.01, Math.min(0.999, sampledReliability));
        const score = Math.log(reliability) - Math.log(Math.max(1, completionMs));
        if (Number.isFinite(score) && Number.isFinite(completionMs)) {
          scoreByRoute.set(routeId, score);
          completionByRoute.set(routeId, completionMs);
        }
      }
      if (completionByRoute.size === 0) {
        return keep("n1.model_unavailable");
      }

      // Cold entries are barriers: moving a measured route across one would rank a pair
      // without comparable evidence. Within a measured run ties retain baseline order.
      const ranked = [...baseline];
      for (let start = 0; start < ranked.length;) {
        if (!scoreByRoute.has(ranked[start])) { start += 1; continue; }
        let end = start + 1;
        while (end < ranked.length && scoreByRoute.has(ranked[end])) end += 1;
        const ordered = ranked.slice(start, end).sort((left, right) => {
          const a = scoreByRoute.get(left), b = scoreByRoute.get(right);
          return a === b ? 0 : b - a;
        });
        ranked.splice(start, ordered.length, ...ordered);
        start = end;
      }

      let explorationRouteId = null;
      if (mode === "shadow" && context.allowExploration === true && bufferAheadSeconds >= explorationFloor && ranked.length > 1) {
        const verifiedPrimary = ranked[0];
        const coldRoute = completionByRoute.has(verifiedPrimary)
          && baseline.find((id) => id !== verifiedPrimary && !routeRecords.get(id));
        if (coldRoute) {
          explorationRouteId = coldRoute;
          ranked.splice(ranked.indexOf(coldRoute), 1);
          ranked.splice(1, 0, coldRoute);
        }
      }

      const support = Math.min(1, eligibleCount / (approved.length * requiredSamples));
      const reasonCodes = [mode === "shadow" ? "n1.shadow_only" : "n1.backup_advice", "n1.thompson_sample_frozen_per_round", "n1.confidence_uncalibrated"];
      if (explorationRouteId) reasonCodes.push("n1.one_bounded_exploration_slot");
      if (bufferAheadSeconds < explorationFloor) reasonCodes.push("n1.exploration_suppressed_low_buffer");

      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: generation,
        orderedApprovedRouteIds: Object.freeze(ranked),
        predictedCompletionMs: completionByRoute.get(ranked[0]) ?? null,
        confidence: support,
        confidenceKind: "uncalibrated_sample_support",
        explorationRouteId,
        reasonCodes: Object.freeze(reasonCodes),
        expiryMonotonicMs: at + proposalAge,
        fallback: "BASELINE_ECT",
        mode
      });
    }

    function snapshot() {
      prune();
      return Object.freeze({
        enabled: isEnabled,
        sessionGeneration: activeGeneration,
        recordCount: records.size,
        records: Object.freeze([...records.values()].map((record) => Object.freeze({ ...record })))
      });
    }

    return Object.freeze({
      beginSession,
      recordSample,
      propose,
      setEnabled(value) {
        isEnabled = value === true;
        if (!isEnabled) records.clear();
        return isEnabled;
      },
      clear() { records.clear(); },
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, createRouteIntelligence });
});
