(function installNovaTransportObserver(root, factory) {
  "use strict";
  const commonJs = typeof module === "object" && module.exports;
  const routeApi = commonJs ? require("./route-intelligence.js") : root?.__BTR_NOVA_ROUTE_INTELLIGENCE__;
  const bufferApi = commonJs ? require("./buffer-forecaster.js") : root?.__BTR_NOVA_BUFFER_FORECASTER__;
  const api = factory(root, routeApi, bufferApi);
  if (commonJs) module.exports = api;
  if (root) root.__BTR_NOVA_TRANSPORT_OBSERVER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaTransportObserverModule(defaultRoot, defaultRouteApi, defaultBufferApi) {
  "use strict";

  // 0.7.0 connects NOVA to the downloader's own per-attempt records (registerAttemptObserver in
  // idm-downloader.js). Each record names its downloader (one per player, the generation) and
  // its attempt, so nothing has to be inferred from URLs, timing or callback order, which is
  // why 0.6.0 had to leave this unavailable. N9 keeps local samples, N1 learns route order and
  // N2 learns delivery times. Nothing reaches the download unless the takeover switch is on
  // (controlledMode, off by default): then N1 orders the routes a piece tries after its first,
  // through the downloader's registerRouteAdvisor, which uses only an exact reordering.
  const CAPABILITIES = Object.freeze({
    transportAttribution: "downloader_attempt",
    asyncRequestProvenance: "downloader_attempt_id",
    automaticN1Ingestion: "shadow",
    resolverOutcomeObservation: "disabled"
  });
  const OFF_CAPABILITIES = Object.freeze({
    transportAttribution: "unavailable",
    asyncRequestProvenance: "unavailable",
    automaticN1Ingestion: "disabled",
    resolverOutcomeObservation: "disabled"
  });
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g"]);
  const OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
  const ROLES = new Set(["primary", "hedge", "probe", "last_chance", "startup_meta", "retry"]);
  const MAX_ADVISED_HOSTS = 16;
  const MAX_ROUTES = 999;
  const MAX_QUEUE = 512;

  const finite = (value, min, max) => {
    if (typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  };

  function readEct(root) {
    try {
      const value = root?.navigator?.connection?.effectiveType;
      return ECTS.has(value) ? value : "unknown";
    } catch (_error) { return "unknown"; }
  }

  function readBufferAhead(root) {
    try {
      const video = root?.document?.querySelector?.("video");
      if (!video) return null;
      const playhead = Number(video.currentTime);
      const ranges = video.buffered;
      if (!Number.isFinite(playhead) || !ranges) return null;
      for (let index = 0; index < Math.min(128, ranges.length); index += 1) {
        if (ranges.start(index) <= playhead && playhead <= ranges.end(index)) return Math.min(3600, ranges.end(index) - playhead);
      }
      return 0;
    } catch (_error) { return null; }
  }

  // What N2 needs from the page's video element. The element's buffered ranges are already the
  // intersection of its audio and video source buffers, so they serve as both, aligned.
  function readPlaybackContext(root) {
    try {
      const doc = root?.document;
      const video = doc?.querySelector?.("video");
      if (!video) return null;
      const ranges = [];
      const buffered = video.buffered;
      for (let index = 0; index < Math.min(64, buffered?.length || 0); index += 1) ranges.push([buffered.start(index), buffered.end(index)]);
      return {
        hidden: doc.visibilityState === "hidden",
        paused: video.paused === true,
        seeking: video.seeking === true,
        sourceSwitching: !(Number(video.readyState) >= 3),
        playbackRate: Number(video.playbackRate),
        positionSeconds: Number(video.currentTime),
        audioRanges: ranges,
        videoRanges: ranges,
        audioVideoOffsetSeconds: 0
      };
    } catch (_error) { return null; }
  }

  // Only the fields the downloader is known to send, checked one by one.
  function readRecord(record) {
    if (!record || typeof record !== "object") return null;
    const generation = finite(record.generation, 1, Number.MAX_SAFE_INTEGER);
    const attempt = finite(record.attempt, 1, Number.MAX_SAFE_INTEGER);
    if (generation === null || !Number.isInteger(generation) || attempt === null || !Number.isInteger(attempt)) return null;
    const kind = record.kind === "video" || record.kind === "audio" ? record.kind : record.kind === "meta" ? "metadata" : null;
    if (!kind || !ROLES.has(record.role) || !OUTCOMES.has(record.outcome)) return null;
    const host = typeof record.host === "string" && /^[a-z0-9.-]{1,253}$/i.test(record.host) ? record.host.toLowerCase() : null;
    if (!host) return null;
    const status = finite(record.status, 0, 599);
    return {
      generation, kind, host,
      role: record.role,
      outcome: record.outcome,
      status: status !== null && Number.isInteger(status) ? status : 0,
      errorName: typeof record.errorName === "string" ? record.errorName.slice(0, 40) : "",
      bytes: finite(record.bytes, 0, 2 ** 31) ?? 0,
      pieceBytes: finite(record.pieceBytes, 0, 2 ** 31) ?? 0,
      firstByteMs: finite(record.firstByteMs, 0, 120000),
      elapsedMs: finite(record.elapsedMs, 0, 24 * 60 * 60 * 1000) ?? 0
    };
  }

  // N1's own validation is strict and fail-closed; this builds only samples it can accept.
  // Copies cut off after another copy won carry no winner evidence here, so they stay in N9.
  // A timeout, a rejected fetch or a 5xx is the route's own failure whichever copy met it, so
  // hedges and retries count too: BTR reacts to every failure, and N1 must not lag behind it.
  // A completed backup Range counts on the same terms, including a resumed suffix. The
  // downloader supplies the *requested suffix* length, never the inherited prefix length.
  function n1Sample(item, routeId, ect) {
    const base = { provenance: "actual_request", sessionGeneration: item.generation, routeId, requestClass: item.kind, ect, httpStatus: item.status, role: item.role };
    const firstTry = item.role === "primary" || item.role === "startup_meta";
    const failure = firstTry ? "primary_failure" : "backup_failure";
    if (item.outcome === "success") {
      if (item.status !== 206 || !Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes !== item.pieceBytes) return null;
      return { ...base, outcome: firstTry ? "primary_success" : "backup_success",
        ttfbMs: item.firstByteMs, bytes: item.bytes, pieceBytes: item.pieceBytes, durationMs: item.elapsedMs };
    }
    if (item.outcome === "http-refused") {
      if (item.status === 429) return { ...base, outcome: "rate_limited" };
      if (item.status >= 400 && item.status < 500) return { ...base, outcome: "http_refused" };
      if (item.status >= 500) return { ...base, outcome: failure, failureClass: "http_5xx", failureEvidence: "http_status" };
      return null;
    }
    if (item.outcome === "timeout" && item.errorName === "TimeoutError") {
      return { ...base, httpStatus: 0, outcome: failure, failureClass: "timeout", failureEvidence: "timeout_error", errorName: "TimeoutError" };
    }
    if (item.outcome === "network-error" && item.errorName === "TypeError") {
      return { ...base, httpStatus: 0, outcome: failure, failureClass: "network", failureEvidence: "fetch_rejection", errorName: "TypeError" };
    }
    return null;
  }

  function createTransportObserver({ root = defaultRoot, routeIntelligence = defaultRouteApi, bufferForecaster = defaultBufferApi, schedule = null, clock = null, random = null } = {}) {
    if (!root) return null;
    let installed = false;
    let registered = false;
    let advising = false;
    let currentAdvise = null;
    let currentSession = null;
    // Kept out of the session object, which the page can reach: nothing but the downloader's
    // registered observer can feed evidence in.
    let currentAccept = null;
    const later = typeof schedule === "function" ? schedule
      : typeof root.setTimeout === "function" ? (callback) => root.setTimeout(callback, 0)
        : (callback) => Promise.resolve().then(callback);

    function onAttempt(record) {
      currentAccept?.(record);
    }
    function onAdvise(request) {
      return currentAdvise ? currentAdvise(request) : null;
    }
    const capabilities = () => (registered
      ? Object.freeze({ ...CAPABILITIES, routeOrderControl: advising ? "takeover_switch" : "unavailable" })
      : Object.freeze({ ...OFF_CAPABILITIES, routeOrderControl: "unavailable" }));

    // Reads the downloader factory once to register; replaces nothing and wraps nothing.
    function install() {
      if (installed) return true;
      installed = true;
      let factory = null;
      try { factory = root.__BILI_IDM_DOWNLOADER_FACTORY__; } catch (_error) { factory = null; }
      try { registered = factory?.registerAttemptObserver?.(onAttempt) === true; }
      catch (_error) { registered = false; }
      try { advising = registered && factory?.registerRouteAdvisor?.(onAdvise) === true; }
      catch (_error) { advising = false; }
      return true;
    }

    // One session only: a second caller, such as a page script, gets nothing and cannot take
    // over the records or the advice.
    function connect({ flags, telemetry } = {}) {
      if (currentSession) return null;
      const queue = [];
      let flushScheduled = false;
      let generation = null;
      let n1 = null;
      let n2 = null;
      const aliases = new Map();
      const routes = new Map();
      const roles = new Map();
      const counts = { attempts: 0, dropped: 0, late: 0, n9Samples: 0, n1Accepted: 0, n1Rejected: 0, n1NoEct: 0, n2Accepted: 0 };
      const takeover = { asked: 0, applied: 0, unchanged: 0, hedgeTargetChanged: 0, fallbacks: Object.create(null) };
      const comparison = { proposals: 0, modelProposals: 0, agreements: 0, disagreements: 0, agreeAbsErrorMs: 0, disagreeActualMs: 0, disagreePredictedMs: 0, timedAgreements: 0, timedDisagreements: 0 };

      const flag = (name) => {
        try { return flags?.isEnabled?.(name) === true; }
        catch (_error) { return false; }
      };
      const n9On = () => flag("n9Telemetry");
      const takeoverOn = () => flag("controlledMode");
      // Learning runs while either is on: the switch needs N1's samples even with N9 off.
      const active = () => n9On() || takeoverOn();

      function ensureN1() {
        if (n1 || typeof routeIntelligence?.createRouteIntelligence !== "function") return n1;
        try {
          n1 = routeIntelligence.createRouteIntelligence({
            enabled: true, ...(typeof clock === "function" ? { clock } : {}), ...(typeof random === "function" ? { random } : {})
          });
        }
        catch (_error) { n1 = null; }
        return n1;
      }

      function ensureN2() {
        if (n2 || typeof bufferForecaster?.createBufferForecaster !== "function") return n2;
        try { n2 = bufferForecaster.createBufferForecaster({ enabled: true, ...(typeof clock === "function" ? { clock } : {}) }); }
        catch (_error) { n2 = null; }
        return n2;
      }

      function alias(host) {
        let id = aliases.get(host);
        if (!id && aliases.size < MAX_ROUTES) {
          id = `route_${aliases.size + 1}`;
          aliases.set(host, id);
        }
        return id || null;
      }

      function routeStats(routeId) {
        let stats = routes.get(routeId);
        if (!stats) {
          stats = { routeId, attempts: 0, successes: 0, refused: 0, timeouts: 0, networkErrors: 0, aborts: 0, rangeMismatches: 0, hedges: 0, bytes: 0, successMs: 0, successBytes: 0, firstByteMsTotal: 0, firstByteCount: 0 };
          routes.set(routeId, stats);
        }
        return stats;
      }

      function compare(engine, item, routeId, ect) {
        const approved = [...new Set([routeId, ...[...routes.keys()]])];
        let proposal = null;
        try {
          proposal = engine.propose({
            sessionGeneration: generation, approvedRouteIds: approved, baselineEctRouteIds: approved,
            requestClass: item.kind, ect, expectedBytes: Math.max(1, item.pieceBytes), bufferAheadSeconds: readBufferAhead(root) ?? 0
          });
        } catch (_error) { return; }
        if (!proposal) return;
        comparison.proposals += 1;
        if (proposal.reasonCodes?.includes?.("n1.baseline_ect_fallback")) return;
        comparison.modelProposals += 1;
        const pick = proposal.orderedApprovedRouteIds?.[0];
        const predicted = finite(proposal.predictedCompletionMs, 0, 24 * 60 * 60 * 1000);
        const timed = item.outcome === "success" && predicted !== null && item.elapsedMs > 0;
        if (pick === routeId) {
          comparison.agreements += 1;
          if (timed) { comparison.timedAgreements += 1; comparison.agreeAbsErrorMs += Math.abs(predicted - item.elapsedMs); }
        } else {
          comparison.disagreements += 1;
          if (timed) { comparison.timedDisagreements += 1; comparison.disagreeActualMs += item.elapsedMs; comparison.disagreePredictedMs += predicted; }
        }
      }

      function ingest(item) {
        const routeId = alias(item.host);
        if (!routeId) return;
        counts.attempts += 1;
        const stats = routeStats(routeId);
        stats.attempts += 1;
        stats.bytes += item.bytes;
        if (item.role === "hedge") stats.hedges += 1;
        if (item.outcome === "success") {
          stats.successes += 1;
          stats.successMs += item.elapsedMs;
          stats.successBytes += item.bytes;
        } else if (item.outcome === "http-refused") stats.refused += 1;
        else if (item.outcome === "timeout") stats.timeouts += 1;
        else if (item.outcome === "network-error") stats.networkErrors += 1;
        else if (item.outcome === "abort") stats.aborts += 1;
        else if (item.outcome === "range-mismatch") stats.rangeMismatches += 1;
        if (item.firstByteMs !== null) { stats.firstByteMsTotal += item.firstByteMs; stats.firstByteCount += 1; }
        let role = roles.get(item.role);
        if (!role) { role = { attempts: 0, successes: 0, successMs: 0, successBytes: 0, firstByteMsTotal: 0, firstByteCount: 0 }; roles.set(item.role, role); }
        role.attempts += 1;
        if (item.outcome === "success") { role.successes += 1; role.successMs += item.elapsedMs; role.successBytes += item.bytes; }
        if (item.firstByteMs !== null) { role.firstByteMsTotal += item.firstByteMs; role.firstByteCount += 1; }

        if (n9On()) try {
          if (telemetry?.record?.({
            type: "network_sample", provenance: "actual_request", routeId, requestClass: item.kind,
            outcome: item.outcome, status: item.status >= 100 ? item.status : undefined, bytes: item.bytes, durationMs: item.elapsedMs
          })) counts.n9Samples += 1;
        } catch (_error) {}

        // One generation per player: a seek keeps what N1 learned, a new video or part starts
        // afresh, and an attempt still finishing for the previous player is not counted.
        const engine = ensureN1();
        if (!engine) return;
        if (generation === null || item.generation > generation) {
          generation = item.generation;
          engine.beginSession(generation);
          try { ensureN2()?.beginSession(generation); } catch (_error) {}
        } else if (item.generation < generation) {
          counts.late += 1;
          return;
        }
        const ect = item.ect;
        if (ect === "unknown") counts.n1NoEct += 1; // Observed without a browser ECT label; still eligible.
        if (item.outcome === "success" && (item.kind === "video" || item.kind === "audio")
          && (item.role === "primary" || item.role === "startup_meta")) {
          try {
            if (ensureN2()?.recordDeliverySample({
              provenance: "actual_request", outcome: "primary_success", sessionGeneration: generation,
              requestClass: item.kind, ect, durationMs: item.elapsedMs, httpStatus: item.status
            }) === true) counts.n2Accepted += 1;
          } catch (_error) {}
        }
        const sample = n1Sample(item, routeId, ect);
        if (!sample) return;
        if (item.role === "primary") compare(engine, item, routeId, ect);
        let accepted = false;
        try { accepted = engine.recordSample(sample) === true; } catch (_error) {}
        if (accepted) counts.n1Accepted += 1;
        else counts.n1Rejected += 1;
      }

      function flush() {
        flushScheduled = false;
        const batch = queue.splice(0);
        if (!active()) return;
        for (const record of batch) {
          try { ingest(record); } catch (_error) {}
        }
      }

      function reset() {
        queue.length = 0;
        aliases.clear();
        routes.clear();
        roles.clear();
        generation = null;
        try { n1?.clear?.(); } catch (_error) {}
        try { n2?.clear?.(); } catch (_error) {}
        for (const key of Object.keys(counts)) counts[key] = 0;
        for (const key of Object.keys(comparison)) comparison[key] = 0;
        takeover.asked = takeover.applied = takeover.unchanged = takeover.hedgeTargetChanged = 0;
        for (const key of Object.keys(takeover.fallbacks)) delete takeover.fallbacks[key];
      }

      // The takeover switch. The downloader asks with the hosts a piece would try after its
      // first, in its own order; N1 answers with an order of those indices, or null to keep
      // BTR's. Hosts stay inside this observer: N1 sees route aliases only.
      function advise(request) {
        if (!takeoverOn()) return null;
        takeover.asked += 1;
        const keep = (reason) => {
          takeover.fallbacks[reason] = (takeover.fallbacks[reason] || 0) + 1;
          return null;
        };
        const engine = n1;
        if (!engine || generation === null) return keep("not_learned_yet");
        if (!request || request.generation !== generation) return keep("other_player");
        const kind = request.kind === "video" || request.kind === "audio" ? request.kind : null;
        const hosts = Array.isArray(request.hosts) ? request.hosts : null;
        if (!kind || !hosts || hosts.length < 2 || hosts.length > MAX_ADVISED_HOSTS) return keep("invalid_request");
        const ids = [];
        for (const host of hosts) {
          const clean = typeof host === "string" && /^[a-z0-9.-]{1,253}$/i.test(host) ? host.toLowerCase() : null;
          const id = clean ? alias(clean) : null;
          if (!id) return keep("invalid_request");
          ids.push(id);
        }
        const unique = [...new Set(ids)];
        if (unique.length < 2) return keep("single_route");
        if (unique.length !== ids.length) return keep("ambiguous_same_host");
        const expectedBytes = finite(request.pieceBytes, 1, 2 ** 31);
        if (expectedBytes === null) return keep("invalid_request");
        const ect = readEct(root);
        let proposal = null;
        try {
          proposal = engine.propose({
            sessionGeneration: generation, approvedRouteIds: unique, baselineEctRouteIds: unique, requestClass: kind, ect,
            expectedBytes, bufferAheadSeconds: readBufferAhead(root) ?? 0, allowExploration: false, backupAdvice: true
          });
        } catch (_error) { return keep("n1_error"); }
        const ordered = proposal?.orderedApprovedRouteIds;
        if (!Array.isArray(ordered) || proposal.reasonCodes?.includes?.("n1.baseline_ect_fallback")) {
          const reason = proposal?.reasonCodes?.find?.((code) => code !== "n1.baseline_ect_fallback" && code !== "n1.shadow_only" && code !== "n1.backup_advice");
          return keep(typeof reason === "string" ? reason.replace(/^n1\./, "") : "n1_fallback");
        }
        if (ordered.length !== ids.length || new Set(ordered).size !== ids.length || !ordered.every(id => ids.includes(id))) {
          return keep("invalid_proposal");
        }
        const order = ordered.map(id => ids.indexOf(id));
        if (order.every((value, index) => value === index)) takeover.unchanged += 1;
        else {
          takeover.applied += 1;
          if (ids[order[0]] !== ids[0]) takeover.hedgeTargetChanged += 1;
        }
        return order;
      }

      function forecast(ect) {
        if (!n2 || generation === null) return null;
        const context = readPlaybackContext(root);
        if (!context) return null;
        try {
          const result = n2.predict({ ...context, sessionGeneration: generation, ect });
          return Object.freeze({
            riskKind: result.riskKind,
            commonPlayableBufferSeconds: result.commonPlayableBufferSeconds === null ? null : Math.round(result.commonPlayableBufferSeconds * 10) / 10,
            expectedRemainingBufferSeconds: result.expectedRemainingBufferSeconds === null ? null : Math.round(result.expectedRemainingBufferSeconds * 10) / 10,
            successDurationProxy: typeof result.successDurationProxy === "number" ? Math.round(result.successDurationProxy * 1000) / 1000 : null,
            sampleCounts: result.sampleCounts,
            reasonCodes: result.reasonCodes
          });
        } catch (_error) { return null; }
      }

      function accept(record) {
        if (!active()) return;
        const item = readRecord(record);
        if (!item) return;
        if (queue.length >= MAX_QUEUE) { counts.dropped += 1; return; }
        // Capture the cohort at attempt completion; a connection change before flush
        // must not relabel the measurements already waiting in this queue.
        item.ect = readEct(root);
        queue.push(item);
        if (!flushScheduled) {
          flushScheduled = true;
          try { later(flush); } catch (_error) { flushScheduled = false; }
        }
      }

      const session = Object.freeze({
        clear() { reset(); },
        // A flag change: with N9 and the takeover switch both off, everything learned is forgotten.
        sync() {
          if (!active()) reset();
          return true;
        },
        snapshot() {
          const n1Snapshot = (() => { try { return n1?.snapshot?.() || null; } catch (_error) { return null; } })();
          const isActive = active();
          const ectBucket = isActive ? readEct(root) : null;
          return Object.freeze({
            sessionGeneration: generation,
            ectBucket,
            routeCount: routes.size,
            transferCount: counts.attempts,
            pendingTransferCount: queue.length,
            n1Requested: (() => { try { return flags?.isEnabled?.("n1RouteIntelligence") === true; } catch (_error) { return false; } })(),
            connected: registered,
            active: isActive,
            capabilities: capabilities(),
            takeover: Object.freeze({
              enabled: takeoverOn(),
              available: advising,
              asked: takeover.asked,
              applied: takeover.applied,
              unchanged: takeover.unchanged,
              hedgeTargetChanged: takeover.hedgeTargetChanged,
              fallbacks: Object.freeze({ ...takeover.fallbacks })
            }),
            byRole: Object.freeze(Object.fromEntries([...roles].map(([name, stats]) => [name, Object.freeze({
              attempts: stats.attempts, successes: stats.successes,
              meanSuccessMs: stats.successes ? Math.round(stats.successMs / stats.successes) : null,
              meanMBps: stats.successMs > 0 ? Math.round(stats.successBytes / stats.successMs * 1000 / 1048576 * 100) / 100 : null,
              meanFirstByteMs: stats.firstByteCount ? Math.round(stats.firstByteMsTotal / stats.firstByteCount) : null
            })]))),
            bufferForecast: Object.freeze({
              sampleCount: (() => { try { return n2?.snapshot?.().sampleCount || 0; } catch (_error) { return 0; } })(),
              now: forecast(ectBucket)
            }),
            counts: Object.freeze({ ...counts }),
            routes: Object.freeze([...routes.values()].map((stats) => Object.freeze({
              routeId: stats.routeId, attempts: stats.attempts, successes: stats.successes, refused: stats.refused,
              timeouts: stats.timeouts, networkErrors: stats.networkErrors, aborts: stats.aborts, rangeMismatches: stats.rangeMismatches,
              hedges: stats.hedges, bytes: stats.bytes,
              meanMBps: stats.successMs > 0 ? Math.round(stats.successBytes / stats.successMs * 1000 / 1048576 * 100) / 100 : null,
              meanFirstByteMs: stats.firstByteCount ? Math.round(stats.firstByteMsTotal / stats.firstByteCount) : null
            }))),
            routeIntelligence: Object.freeze({ enabled: Boolean(n1Snapshot?.enabled), recordCount: n1Snapshot?.recordCount || 0 }),
            n1Comparison: Object.freeze({
              proposals: comparison.proposals,
              modelProposals: comparison.modelProposals,
              agreements: comparison.agreements,
              disagreements: comparison.disagreements,
              meanAbsErrorMsWhenAgreeing: comparison.timedAgreements ? Math.round(comparison.agreeAbsErrorMs / comparison.timedAgreements) : null,
              meanActualMsWhenDisagreeing: comparison.timedDisagreements ? Math.round(comparison.disagreeActualMs / comparison.timedDisagreements) : null,
              meanPredictedMsForN1PickWhenDisagreeing: comparison.timedDisagreements ? Math.round(comparison.disagreePredictedMs / comparison.timedDisagreements) : null
            })
          });
        }
      });
      currentSession = session;
      currentAccept = accept;
      currentAdvise = advise;
      return session;
    }

    return Object.freeze({
      install,
      connect,
      snapshot() {
        return currentSession?.snapshot() || Object.freeze({ sessionGeneration: null, routeCount: 0, transferCount: 0, pendingTransferCount: 0, n1Requested: false, connected: registered, active: false, capabilities: capabilities(), routeIntelligence: Object.freeze({ enabled: false, recordCount: 0 }) });
      }
    });
  }

  return Object.freeze({ createTransportObserver, CAPABILITIES });
});
