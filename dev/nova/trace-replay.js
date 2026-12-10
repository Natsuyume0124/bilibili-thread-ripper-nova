"use strict";

const { EVENT_TYPES } = require("../../src/nova/telemetry.js");
const ALLOWED = new Set(EVENT_TYPES);
const ALLOWED_FIELDS = new Set([
  "schema_version", "sequence", "at_ms", "type", "ready_state", "network_state",
  "buffer_ahead_seconds", "playback_rate", "duration_ms", "paused", "visibility",
  "source", "route_id", "request_class", "outcome", "http_status", "bytes"
]);
const OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
const REQUEST_CLASSES = new Set(["audio", "video", "metadata", "unknown"]);

function parseJSONL(text) {
  if (typeof text !== "string") throw new TypeError("Trace must be JSONL text");
  const events = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    let event;
    try { event = JSON.parse(line); }
    catch (_error) { throw new Error(`Invalid JSON on line ${index + 1}`); }
    validateEvent(event, index + 1);
    events.push(event);
  }
  return events;
}

function validateEvent(event, lineNumber = 0) {
  const label = lineNumber ? ` on line ${lineNumber}` : "";
  if (!event || typeof event !== "object" || Array.isArray(event)) throw new TypeError(`Trace event must be an object${label}`);
  for (const key of Object.keys(event)) if (!ALLOWED_FIELDS.has(key)) throw new Error(`Field is not allowed by the trace schema: ${key}${label}`);
  if (event.schema_version !== 1 || !Number.isSafeInteger(event.sequence) || event.sequence < 1
      || !Number.isFinite(event.at_ms) || event.at_ms < 0 || !ALLOWED.has(event.type)) {
    throw new Error(`Invalid trace schema${label}`);
  }
  const numericBounds = {
    ready_state: [0, 4, true],
    network_state: [0, 3, true],
    buffer_ahead_seconds: [0, 3600, false],
    playback_rate: [0.0625, 16, false],
    duration_ms: [0, 24 * 60 * 60 * 1000, false],
    http_status: [100, 599, true],
    bytes: [0, Number.MAX_SAFE_INTEGER, true]
  };
  for (const [field, [min, max, integer]] of Object.entries(numericBounds)) {
    if (!(field in event)) continue;
    const value = event[field];
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      throw new Error(`Invalid ${field}${label}`);
    }
  }
  if ("paused" in event && typeof event.paused !== "boolean") throw new Error(`Invalid paused${label}`);
  if ("visibility" in event && !["visible", "hidden"].includes(event.visibility)) throw new Error(`Invalid visibility${label}`);
  if (event.type === "network_sample") {
    if (event.source !== "actual_request" || !/^route_[1-9]\d{0,2}$/.test(String(event.route_id || ""))
        || !REQUEST_CLASSES.has(event.request_class) || !OUTCOMES.has(event.outcome)) {
      throw new Error(`Invalid network sample provenance${label}`);
    }
  } else if ("source" in event || "route_id" in event || "request_class" in event || "outcome" in event) {
    throw new Error(`Network fields are only valid for actual request samples${label}`);
  }
  return event;
}

function replay(events) {
  if (!Array.isArray(events)) throw new TypeError("Trace events must be an array");
  let previousSequence = 0;
  let previousAt = -Infinity;
  let stallCount = 0;
  let recoveredCount = 0;
  let interruptedCount = 0;
  let totalStallMs = 0;
  let firstFramePresentedMs = null;

  for (const event of events) {
    validateEvent(event);
    if (event.sequence <= previousSequence || event.at_ms < previousAt) throw new Error("Trace order must be monotonic");
    previousSequence = event.sequence;
    previousAt = event.at_ms;
    if (event.type === "stall_started") stallCount += 1;
    if (event.type === "stall_interrupted") interruptedCount += 1;
    if (event.type === "stall_recovered" && Number.isFinite(event.duration_ms)) {
      recoveredCount += 1;
      totalStallMs += event.duration_ms;
    }
    if (event.type === "first_frame_presented" && firstFramePresentedMs === null && Number.isFinite(event.duration_ms)) {
      firstFramePresentedMs = event.duration_ms;
    }
  }

  return Object.freeze({
    schema_version: 1,
    provenance: "trace_replay",
    event_count: events.length,
    stall_count: stallCount,
    recovered_stall_count: recoveredCount,
    interrupted_stall_count: interruptedCount,
    unresolved_stall_count: Math.max(0, stallCount - recoveredCount - interruptedCount),
    total_recovered_stall_ms: Math.round(totalStallMs * 1000) / 1000,
    first_frame_presented_ms: firstFramePresentedMs
  });
}

if (require.main === module) {
  const fs = require("node:fs");
  const path = require("node:path");
  const input = process.argv[2];
  if (!input) {
    process.stderr.write("Usage: node dev/nova/trace-replay.js <local-trace.jsonl>\n");
    process.exitCode = 2;
  } else {
    try {
      const trace = parseJSONL(fs.readFileSync(path.resolve(input), "utf8"));
      process.stdout.write(`${JSON.stringify(replay(trace), null, 2)}\n`);
    } catch (error) {
      process.stderr.write(`${String(error?.message || error)}\n`);
      process.exitCode = 1;
    }
  }
}

module.exports = Object.freeze({ parseJSONL, validateEvent, replay });
