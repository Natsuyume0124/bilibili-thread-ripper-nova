(function installNovaTransportObserver(root, factory) {
  "use strict";
  const commonJs = typeof module === "object" && module.exports;
  const bufferApi = commonJs ? require("./buffer-forecaster.js") : root?.__BTR_NOVA_BUFFER_FORECASTER__;
  const api = factory(root, bufferApi);
  if (commonJs) module.exports = api;
  if (root) root.__BTR_NOVA_TRANSPORT_OBSERVER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaTransportObserverModule(defaultRoot, defaultBufferApi) {
  "use strict";

  // Connects NOVA to the downloader's own per-attempt records (registerAttemptObserver in
  // idm-downloader.js). Each record names its downloader (one per player, the generation) and
  // its attempt, so nothing has to be inferred from URLs, timing or callback order. N9 keeps
  // local samples and N2 learns delivery times, only while N9 is on. Nothing here reaches the
  // download: BTR alone decides the order of nodes (the N1 takeover was removed in 0.9.0).
  const CAPABILITIES = Object.freeze({
    transportAttribution: "downloader_attempt",
    asyncRequestProvenance: "downloader_attempt_id"
  });
  const OFF_CAPABILITIES = Object.freeze({
    transportAttribution: "unavailable",
    asyncRequestProvenance: "unavailable"
  });
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g"]);
  const OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
  const ROLES = new Set(["primary", "hedge", "probe", "last_chance", "startup_meta", "retry"]);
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

  function createTransportObserver({ root = defaultRoot, bufferForecaster = defaultBufferApi, schedule = null, clock = null } = {}) {
    if (!root) return null;
    let installed = false;
    let registered = false;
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
    const capabilities = () => (registered ? CAPABILITIES : OFF_CAPABILITIES);

    // Reads the downloader factory once to register; replaces nothing and wraps nothing.
    function install() {
      if (installed) return true;
      installed = true;
      let factory = null;
      try { factory = root.__BILI_IDM_DOWNLOADER_FACTORY__; } catch (_error) { factory = null; }
      try { registered = factory?.registerAttemptObserver?.(onAttempt) === true; }
      catch (_error) { registered = false; }
      return true;
    }

    // One session only: a second caller, such as a page script, gets nothing and cannot take
    // over the records.
    function connect({ flags, telemetry } = {}) {
      if (currentSession) return null;
      const queue = [];
      let flushScheduled = false;
      let generation = null;
      let n2 = null;
      const aliases = new Map();
      const routes = new Map();
      const roles = new Map();
      const counts = { attempts: 0, dropped: 0, late: 0, n9Samples: 0, n2Accepted: 0 };
      const active = () => {
        try { return flags?.isEnabled?.("n9Telemetry") === true; }
        catch (_error) { return false; }
      };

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

        try {
          if (telemetry?.record?.({
            type: "network_sample", provenance: "actual_request", routeId, requestClass: item.kind,
            outcome: item.outcome, status: item.status >= 100 ? item.status : undefined, bytes: item.bytes, durationMs: item.elapsedMs
          })) counts.n9Samples += 1;
        } catch (_error) {}

        // One generation per player: a seek keeps what N2 learned, a new video or part starts
        // afresh, and an attempt still finishing for the previous player is not counted.
        if (generation === null || item.generation > generation) {
          generation = item.generation;
          try { ensureN2()?.beginSession(generation); } catch (_error) {}
        } else if (item.generation < generation) {
          counts.late += 1;
          return;
        }
        if (item.outcome === "success" && (item.kind === "video" || item.kind === "audio")
          && (item.role === "primary" || item.role === "startup_meta")) {
          try {
            if (ensureN2()?.recordDeliverySample({
              provenance: "actual_request", outcome: "primary_success", sessionGeneration: generation,
              requestClass: item.kind, ect: item.ect, durationMs: item.elapsedMs, httpStatus: item.status
            }) === true) counts.n2Accepted += 1;
          } catch (_error) {}
        }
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
        try { n2?.clear?.(); } catch (_error) {}
        for (const key of Object.keys(counts)) counts[key] = 0;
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
        // A flag change: with N9 off, everything learned is forgotten.
        sync() {
          if (!active()) reset();
          return true;
        },
        snapshot() {
          const isActive = active();
          const ectBucket = isActive ? readEct(root) : null;
          return Object.freeze({
            sessionGeneration: generation,
            ectBucket,
            routeCount: routes.size,
            transferCount: counts.attempts,
            pendingTransferCount: queue.length,
            connected: registered,
            active: isActive,
            capabilities: capabilities(),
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
            })))
          });
        }
      });
      currentSession = session;
      currentAccept = accept;
      return session;
    }

    return Object.freeze({
      install,
      connect,
      snapshot() {
        return currentSession?.snapshot() || Object.freeze({ sessionGeneration: null, routeCount: 0, transferCount: 0, pendingTransferCount: 0, connected: registered, active: false, capabilities: capabilities() });
      }
    });
  }

  return Object.freeze({ createTransportObserver, CAPABILITIES });
});
