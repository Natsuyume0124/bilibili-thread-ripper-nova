(function installNovaTelemetry(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_TELEMETRY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaTelemetryModule() {
  "use strict";

  const MAX_BYTES = 10 * 1024 * 1024;
  const MAX_ENTRIES = 2000;
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const EVENT_TYPES = Object.freeze([
    "observer_attached", "observer_detached", "media_load_start", "data_ready", "data_loaded",
    "can_play", "play_requested", "playing", "paused", "rate_changed", "seek_started",
    "seek_completed", "stall_started", "stall_recovered", "media_ended", "media_error",
    "page_hidden", "page_visible", "first_frame_presented", "frame_telemetry_unsupported",
    "network_sample", "network_stalled", "playback_waiting", "stall_interrupted", "media_emptied"
  ]);
  const EVENT_TYPE_SET = new Set(EVENT_TYPES);
  const NETWORK_OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata", "unknown"]);
  const VISIBILITY = new Set(["visible", "hidden"]);
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function finiteRange(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function encodedBytes(text) {
    try { return new TextEncoder().encode(text).byteLength; }
    catch (_error) { return text.length * 2; }
  }

  function defaultClock() {
    try { return Number(globalThis.performance?.now?.()) || 0; }
    catch (_error) { return 0; }
  }

  function createTelemetry(options = {}) {
    const clock = typeof options.clock === "function" ? options.clock : defaultClock;
    const maxEntries = boundedInteger(options.maxEntries, MAX_ENTRIES, 1, MAX_ENTRIES);
    const maxBytes = boundedInteger(options.maxBytes, MAX_BYTES, 256, MAX_BYTES);
    const maxAgeMs = boundedInteger(options.maxAgeMs, MAX_AGE_MS, 1000, MAX_AGE_MS);
    let enabled = options.enabled === true;
    let sequence = 0;
    let storedBytes = 0;
    let startAt = 0;
    let lastNow = 0;
    let entries = new Array(maxEntries);
    let head = 0;
    let count = 0;

    function readNow() {
      let value;
      try { value = Number(clock()); } catch (_error) { value = lastNow; }
      if (!Number.isFinite(value)) value = lastNow;
      lastNow = Math.max(lastNow, value);
      return lastNow;
    }

    startAt = readNow();

    function dropFirst() {
      const entry = entries[head];
      entries[head] = undefined; // Release evicted event immediately.
      head = (head + 1) % maxEntries;
      count -= 1;
      storedBytes = Math.max(0, storedBytes - entry.bytes);
    }

    function prune(now) {
      while (count && now - entries[head].absoluteAt > maxAgeMs) dropFirst();
    }

    function orderedEvents() {
      const events = new Array(count);
      for (let index = 0; index < count; index += 1) events[index] = entries[(head + index) % maxEntries].event;
      return events;
    }

    function copyAllowedFields(input, event) {
      const readyState = finiteRange(input.readyState, 0, 4);
      if (readyState !== null && Number.isInteger(readyState)) event.ready_state = readyState;

      const networkState = finiteRange(input.networkState, 0, 3);
      if (networkState !== null && Number.isInteger(networkState)) event.network_state = networkState;

      const bufferAhead = finiteRange(input.bufferAheadSeconds, 0, 3600);
      if (bufferAhead !== null) event.buffer_ahead_seconds = Math.round(bufferAhead * 1000) / 1000;

      const playbackRate = finiteRange(input.playbackRate, 0.0625, 16);
      if (playbackRate !== null) event.playback_rate = Math.round(playbackRate * 1000) / 1000;

      const duration = finiteRange(input.durationMs, 0, MAX_AGE_MS);
      if (duration !== null) event.duration_ms = Math.round(duration * 1000) / 1000;

      if (typeof input.paused === "boolean") event.paused = input.paused;
      if (VISIBILITY.has(input.visibilityState)) event.visibility = input.visibilityState;

      if (input.type === "network_sample") {
        if (input.provenance !== "actual_request" || typeof input.routeId !== "string" || !ROUTE_ID.test(input.routeId)) return false;
        if (!REQUEST_CLASSES.has(input.requestClass) || !NETWORK_OUTCOMES.has(input.outcome)) return false;
        event.source = "actual_request";
        event.route_id = input.routeId;
        event.request_class = input.requestClass;
        event.outcome = input.outcome;
        const status = finiteRange(input.status, 100, 599);
        if (status !== null && Number.isInteger(status)) event.http_status = status;
        const bytes = finiteRange(input.bytes, 0, Number.MAX_SAFE_INTEGER);
        if (bytes !== null) event.bytes = Math.trunc(bytes);
      }
      return true;
    }

    function record(input) {
      if (!enabled || !input || typeof input !== "object") return false;
      try {
        const type = input.type;
        if (!EVENT_TYPE_SET.has(type)) return false;
        const event = {
          schema_version: 1,
          sequence: sequence + 1,
          at_ms: 0,
          type
        };
        // Validate and copy the complete candidate before mutating the retained ring.
        if (!copyAllowedFields(input, event)) return false;
        const now = readNow();
        event.at_ms = Math.round(Math.max(0, now - startAt) * 1000) / 1000;
        const json = JSON.stringify(event);
        const bytes = encodedBytes(json);
        if (bytes > maxBytes) return false;
        prune(now);
        while (count && (count >= maxEntries || storedBytes + bytes > maxBytes)) dropFirst();
        sequence += 1;
        entries[(head + count) % maxEntries] = { absoluteAt: now, event: Object.freeze(event), bytes };
        count += 1;
        storedBytes += bytes;
        return true;
      } catch (_error) {
        return false;
      }
    }

    function clear() {
      entries = new Array(maxEntries);
      head = 0;
      count = 0;
      storedBytes = 0;
      sequence = 0;
      startAt = readNow();
    }

    function snapshot() {
      prune(readNow());
      return Object.freeze({
        enabled,
        eventCount: count,
        estimatedBytes: storedBytes,
        maxEntries,
        maxBytes,
        maxAgeMs,
        events: Object.freeze(orderedEvents())
      });
    }

    function exportJSONL() {
      prune(readNow());
      return orderedEvents().map((event) => JSON.stringify(event)).join("\n");
    }

    return Object.freeze({
      setEnabled(value) { enabled = value === true; return enabled; },
      isEnabled() { return enabled; },
      record,
      clear,
      snapshot,
      exportJSONL
    });
  }

  return Object.freeze({ MAX_BYTES, MAX_ENTRIES, MAX_AGE_MS, EVENT_TYPES, createTelemetry });
});
