"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const source = file => fs.readFileSync(path.join(root, "src", file), "utf8");

class FakeXHR {
  open() {}
  send() {}
  abort() {}
  setRequestHeader() {}
  getResponseHeader() { return null; }
  getAllResponseHeaders() { return ""; }
}

const listeners = new Map();
const video = {
  currentTime: 19.5, paused: true, volume: 0.4, muted: true, playbackRate: 1.25,
  readyState: 2, ended: false, error: null, videoWidth: 1920, videoHeight: 1080,
  requestVideoFrameCallback() { return 1; }, cancelVideoFrameCallback() {},
  buffered: { length: 1, start: () => 0, end: () => 23 },
  addEventListener() {}
};
let fetchMode = "ok", fetchCalls = 0, onHeldRequest = null;
const TOTAL_MEDIA_BYTES = 4096;
function bytesFor(start, length) {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = (start + index) % 251;
  return bytes;
}
async function pageFetch(input, init = {}) {
  fetchCalls += 1;
  const headers = new Headers(init.headers || {});
  const match = /^bytes=(\d+)-(\d+)$/.exec(headers.get("range") || "");
  assert.ok(match, "compat downloader sends a bounded byte range");
  const start = Number(match[1]), end = Number(match[2]);
  if (fetchMode === "hold") {
    onHeldRequest?.();
    return new Promise((_resolve, reject) => {
      const fail = () => reject(init.signal.reason || new DOMException("aborted", "AbortError"));
      if (init.signal.aborted) fail();
      else init.signal.addEventListener("abort", fail, { once: true });
    });
  }
  if (fetchMode === "fail-once" && fetchCalls === 1) return new Response("", { status: 503 });
  return new Response(bytesFor(start, end - start + 1), { status: 206,
    headers: { "Content-Range": `bytes ${start}-${end}/${TOTAL_MEDIA_BYTES}` } });
}
const dash = {
  getVideoElement: () => video,
  getQualityFor: () => 80,
  getFastSwitchEnabled: () => true,
  getFastSwitchQnV2Enabled: () => false,
  on(name, listener) { const rows = listeners.get(name) || []; rows.push(listener); listeners.set(name, rows); },
  off(name, listener) { listeners.set(name, (listeners.get(name) || []).filter(item => item !== listener)); }
};
const wrapper = { getCorePlayer: () => dash, fire() {}, getQualityChangedData: value => value, qnSwitchingInfo: {} };
const pagePlayer = { __core: () => wrapper, getQuality: () => ({ nowQ: 80, newQ: 80, realQ: 80 }) };
const context = vm.createContext({
  URL, AbortController, DOMException, Headers, Request, Response, ReadableStream, Uint8Array,
  Promise, Map, Set, WeakMap, WeakRef, Object, Number, Math, Array, String, Error, JSON,
  Date, performance, setTimeout, clearTimeout, queueMicrotask, Event, ProgressEvent: class {},
  XMLHttpRequest: FakeXHR, location: { href: "https://www.bilibili.com/video/BV1" },
  player: pagePlayer, fetch: pageFetch,
  console
});
context.globalThis = context;
for (const file of ["range-core.js", "cdn-resolver.js", "idm-downloader.js", "native-range-transport.js"]) {
  vm.runInContext(source(file), context, { filename: file });
}

const playinfo = { data: { dash: { video: [{
  id: 80, bandwidth: 9000000, width: 1920, height: 1080, frameRate: "30",
  mimeType: "video/mp4", codecs: "avc1.640028",
  baseUrl: "https://upos-sz-mirrorali.bilivideo.com/upgcxcode/00/00/1/1-1-30080.m4s?deadline=1&upsig=secret"
}], audio: [] } } };
let playbackSettings = { enabled: true, concurrency: 8, mode: "smart", autoConcurrency: true };
const nativePlayer = context.__BILI_NATIVE_RANGE_PLAYER_FACTORY__.createNativePlayer({
  container: { querySelector: selector => selector === "video" ? video : null },
  identity: { regionMode: "hkmt" }, playinfo,
  getSettings: () => playbackSettings,
  nativeFetch: context.fetch, onState() {}
});

async function main() {
assert.equal(nativePlayer.nativeTransport, true);
assert.equal(nativePlayer.video, video, "Compatibility leaves Bilibili's video element in place");
const debug = nativePlayer.getDebug();
assert.equal(debug.architecture, "native-player-range-transport");
assert.equal(debug.regionMode, "hkmt");
assert.ok(Array.isArray(debug.routeMetrics));
assert.equal(debug.sourceBufferMetrics, "unavailable", "Compat does not invent Full MSE counters");
assert.equal(debug.mseAhead, "unavailable", "Compat does not label native buffered ranges as SourceBuffer data");
assert.equal(debug.nativeBufferedAhead, 3.5, "native video buffered range is reported separately");
assert.equal(debug.heldSegmentBytes, "unavailable", "Compat does not infer held MSE append memory");
assert.equal(typeof debug.memory.resumePrefixBytes, "number");
assert.equal(typeof debug.memory.hedgeLiveBytes, "number");
assert.equal(typeof debug.memory.outOfOrderBytes, "number");
assert.equal(debug.memory.heldSegmentBytes, "unavailable");

const mediaUrl = playinfo.data.dash.video[0].baseUrl;
const response = await context.fetch(mediaUrl, { headers: { Range: "bytes=137-200" } });
assert.equal(response.status, 206);
assert.equal(response.headers.get("content-length"), "64");
assert.equal(response.headers.get("content-range"), `bytes 137-200/${TOTAL_MEDIA_BYTES}`);
assert.equal(response.url, mediaUrl, "synthetic response preserves the requested signed URL without logging it");
assert.deepEqual(Array.from(new Uint8Array(await response.arrayBuffer())), Array.from(bytesFor(137, 64)), "compat assembles exact Range bytes in order");

// Force a single safe candidate so an immediate server refusal takes the ordinary bounded
// retry path, then verify that no assembly wrapper remains after the recovered response.
playbackSettings = { ...playbackSettings, mode: "custom", customHosts: ["upos-sz-mirrorali.bilivideo.com"] };
fetchMode = "fail-once"; fetchCalls = 0;
const retriedResponse = await context.fetch(mediaUrl, { headers: { Range: "bytes=5-20" } });
assert.equal(retriedResponse.status, 206, "a transient media transport failure is retried in Compat");
assert.ok(nativePlayer.getDebug().downloader.pieceRetryRounds >= 1);
assert.equal(nativePlayer.getDebug().pieceBufferMemory.activeAssemblyBytes, 0, "retried compatibility assembly releases its PieceBuffer wrapper");

let heldRequestStarted;
const held = new Promise(resolve => { heldRequestStarted = resolve; });
onHeldRequest = heldRequestStarted; fetchMode = "hold";
const abortController = new AbortController();
const abortedResponse = context.fetch(mediaUrl, { headers: { Range: "bytes=32-63" }, signal: abortController.signal });
await held;
abortController.abort();
await assert.rejects(abortedResponse, error => error?.name === "AbortError");
assert.equal(nativePlayer.getDebug().pieceBufferMemory.activeAssemblyBytes, 0, "player cancellation releases partial compat assemblies");
assert.equal(nativePlayer.getDebug().memory.resumePrefixBytes, 0);
assert.equal(nativePlayer.getDebug().memory.hedgeLiveBytes, 0);

assert.equal(typeof debug.activeSubrequests, "number");
assert.equal(typeof debug.queuedSubrequests, "number");
assert.equal(typeof debug.concurrency, "number");
assert.equal(typeof debug.downloader.hedgeStarted, "number");
assert.equal(typeof debug.downloader.partialResumeBytes, "number");
assert.equal(typeof debug.pieceBufferMemory.activeAssemblyBytes, "number");
assert.match(source("native-range-transport.js"), /resolvers\.createResolver/);
assert.match(source("native-range-transport.js"), /downloaders\.createDownloader/);
assert.doesNotMatch(source("native-range-transport.js"), /new MediaSource\s*\(/);
nativePlayer.destroy();

console.log("Compatibility transport ownership and diagnostics parity tests passed");
}

main().catch(error => { console.error(error); process.exitCode = 1; });
