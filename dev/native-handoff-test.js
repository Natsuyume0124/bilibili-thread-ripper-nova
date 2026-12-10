"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const ownedFixtures = new Set();
// Even old assertions that throw before destroy must release production intervals.
test.afterEach(() => {
  for (const cleanup of ownedFixtures) cleanup();
  ownedFixtures.clear();
});

const sourceRoot = path.resolve(__dirname, "../src");
const mediaUrl = "https://upos-sz-mirrorali.bilivideo.com/video.m4s";
const playinfo = { data: { dash: {
  duration: 1000,
  video: [{ id: 80, mimeType: "video/mp4", codecs: "avc1.640028", height: 1080, width: 1920, bandwidth: 250000, baseUrl: mediaUrl, segment_base: { initialization: "0-99", index_range: "100-999" } }],
  audio: [{ id: 30280, mimeType: "audio/mp4", codecs: "mp4a.40.2", bandwidth: 64000, baseUrl: "https://upos-sz-mirrorali.bilivideo.com/audio.m4s", segment_base: { initialization: "0-99", index_range: "100-999" } }]
} } };

function fixture({ currentTime = 312, initialTime = 0, readyState = 4, width = 1920, height = 1080, rvfc = true, openMediaSource = false, resetOnLoad = true, initialResume = false, paused = true, playbackRate = 1, createPlayer = true, seeking = false, trackEnds = { video: 1000, audio: 1000 }, declaredDuration = 1000, onCurrentTimeRead = null, metaGateCall = 0, faithfulEvents = false, pauseDelivery = "sync", controlledDeadline = false, appendGate = false, sidxGate = false, missingSidx = false, sourceBufferError = false } = {}) {
  const events = [];
  const fatalErrors = [];
  let clockOffset = 0;
  const deadlineTimers = new Map();
  const pausedEvents = [];
  let releaseAppend, releaseSidx;
  let closed = false;
  const fixturePlayers = new Set();
  const timers = new Set();
  const intervals = new Set();
  const appendPromise = new Promise(resolve => { releaseAppend = resolve; });
  const sidxPromise = new Promise(resolve => { releaseSidx = resolve; });
  const controlledSetTimeout = (callback, ms, ...args) => {
    if (closed) return null;
    if (controlledDeadline && ms >= 19000) { const id = {}; deadlineTimers.set(id, { callback, ms, args }); return id; }
    const id = setTimeout(() => { timers.delete(id); callback(...args); }, ms);
    timers.add(id); return id;
  };
  const controlledClearTimeout = id => { timers.delete(id); if (!deadlineTimers.delete(id)) clearTimeout(id); };
  const controlledSetInterval = (callback, ms, ...args) => {
    if (closed) return null;
    const id = setInterval(callback, ms, ...args); intervals.add(id); return id;
  };
  const controlledClearInterval = id => { intervals.delete(id); clearInterval(id); };
  const callbackHistory = new Map();
  const segmentSelections = [];
  const segmentSelectionRecords = [];
  const createdUrls = [];
  const revokedUrls = [];
  const handoffAborts = [];
  const buffers = [];
  const byteSegments = new WeakMap();
  const mediaSources = [];
  const mutationObservers = [];
  let urlNumber = 0;

  class FakeVideo extends EventTarget {
    constructor() {
      super();
      this._currentTime = currentTime;
      this.currentSrc = "https://www.bilibili.com/native-video.mp4";
      this._src = this.currentSrc;
      this.readyState = readyState;
      this.videoWidth = width;
      this.videoHeight = height;
      this.paused = paused;
      this.seeking = seeking;
      this.volume = 1;
      this.muted = false;
      this.playbackRate = playbackRate;
      this.duration = declaredDuration;
      this.ended = false;
      this.dataset = {};
      this.callbacks = new Map();
      this.callbackCount = 0;
      this.rect = { left: 0, top: 0, width: 800, height: 450 };
    }
    get currentTime() {
      onCurrentTimeRead?.(this, this._currentTime);
      return this._currentTime;
    }
    set currentTime(value) { this._currentTime = Number(value) || 0; }
    get src() { return this._src; }
    set src(value) {
      this._src = String(value || "");
      this.currentSrc = this._src;
      events.push("src");
      queueMicrotask(() => mutationObservers.forEach((observer) => observer.active && observer.callback()));
    }
    getAttribute(name) { return name === "src" ? this._src : null; }
    setAttribute(name, value) { if (name === "src") this.src = value; }
    removeAttribute(name) { if (name === "src") this.src = ""; }
    pause() {
      const wasPaused = this.paused;
      this.paused = true; events.push("pause");
      if (faithfulEvents && wasPaused) return;
      const fire = () => this.dispatchEvent(new Event("pause"));
      if (pauseDelivery === "deferred") pausedEvents.push(fire);
      else fire();
    }
    userSeek(value) { this.currentTime = value; this.seeking = true; this.dispatchEvent(new Event("seeking")); this.seeking = false; }
    flushPauseEvents() { while (pausedEvents.length) pausedEvents.shift()(); }
    play() {
      this.paused = false;
      events.push("play");
      if (faithfulEvents) queueMicrotask(() => this.dispatchEvent(new Event("play")));
      else this.dispatchEvent(new Event("play"));
      queueMicrotask(() => this.dispatchEvent(new Event("playing")));
      return Promise.resolve();
    }
    load() {
      events.push("load");
      if (pauseDelivery === "discard") pausedEvents.length = 0;
      if (resetOnLoad) this.currentTime = 0;
      this.dispatchEvent(new Event("loadstart"));
    }
    getBoundingClientRect() { return this.rect; }
    requestVideoFrameCallback(callback) {
      const id = ++this.callbackCount;
      this.callbacks.set(id, callback);
      callbackHistory.set(id, callback);
      return id;
    }
    cancelVideoFrameCallback(id) { this.callbacks.delete(id); }
    fireFrame(mediaTime = this.currentTime) {
      const item = this.callbacks.entries().next().value;
      if (!item) return false;
      const [id, callback] = item;
      this.callbacks.delete(id);
      callback(performance.now(), { mediaTime });
      return true;
    }
    fireHistoricalFrame(id, mediaTime = this.currentTime) {
      callbackHistory.get(id)?.(performance.now(), { mediaTime });
    }
  }

  class FakeSourceBuffer extends EventTarget {
    constructor(kind) {
      super();
      this.kind = kind;
      this.updating = false;
      this.ranges = [];
      buffers.push(this);
    }
    get buffered() {
      const ranges = this.ranges;
      return { length: ranges.length, start: (index) => ranges[index][0], end: (index) => ranges[index][1] };
    }
    appendBuffer(bytes) {
      this.updating = true;
      const segment = byteSegments.get(bytes);
      const doAppend = () => {
        if (sourceBufferError) { this.updating = false; this.dispatchEvent(new Event("error")); return; }
        if (segment) {
          const last = this.ranges.at(-1);
          if (last && Math.abs(last[1] - segment.startTime) < 0.01) last[1] = segment.endTime;
          else this.ranges.push([segment.startTime, segment.endTime]);
        }
        this.updating = false;
        this.dispatchEvent(new Event("updateend"));
      };
      if (appendGate) appendPromise.then(() => setTimeout(doAppend, 0));
      else setTimeout(doAppend, 0);
    }
    remove(start, end) {
      this.updating = true;
      setTimeout(() => {
        this.ranges = this.ranges.map(([from, to]) => to <= start || from >= end ? [from, to] : null).filter(Boolean);
        this.updating = false;
        this.dispatchEvent(new Event("updateend"));
      }, 0);
    }
    abort() { this.updating = false; }
  }

  class FakeMediaSource extends EventTarget {
    static isTypeSupported() { return true; }
    constructor() {
      super();
      this.readyState = openMediaSource ? "open" : "closed";
      this.duration = NaN;
      this.sourceBuffers = new EventTarget();
      this.sourceBuffers.length = 0;
      mediaSources.push(this);
    }
    addSourceBuffer(mime) {
      this.sourceBuffers.length += 1;
      return new FakeSourceBuffer(mime.startsWith("audio") ? "audio" : "video");
    }
    endOfStream() { this.readyState = "ended"; }
  }

  class FakeURL extends URL {}
  FakeURL.createObjectURL = () => {
    const url = `blob:btr-test-${++urlNumber}`;
    createdUrls.push(url);
    return url;
  };
  FakeURL.revokeObjectURL = (url) => { revokedUrls.push(String(url)); };

  const video = new FakeVideo();
  const canvasNodes = [];
  const appendCanvas = (canvas) => { canvas.isConnected = true; canvasNodes.push(canvas); events.push("shield"); };
  const document = {
    body: { append: appendCanvas },
    head: { append() {} },
    documentElement: { append() {} },
    getElementById() { return null; },
    querySelector() { return null; },
    createElement(name) {
      if (name === "canvas") {
        return {
          style: {}, dataset: {}, isConnected: false,
          getContext() { return { drawImage() { events.push("draw"); } }; },
          remove() { this.isConnected = false; events.push("shield-remove"); }
        };
      }
      return { style: {}, append() {}, remove() {}, dataset: {} };
    }
  };
  class FakeMutationObserver {
    constructor(callback) { this.callback = callback; this.active = false; mutationObservers.push(this); }
    observe() { this.active = true; }
    disconnect() { this.active = false; }
  }

  const context = vm.createContext({
    console, URL: FakeURL, URLSearchParams, Event, EventTarget, AbortController, DOMException,
    performance: { now: () => performance.now() + clockOffset }, setTimeout: controlledSetTimeout, clearTimeout: controlledClearTimeout, setInterval: controlledSetInterval, clearInterval: controlledClearInterval, requestAnimationFrame: (callback) => queueMicrotask(callback),
    document, navigator: { userAgent: "Chrome/130", userAgentData: { brands: [{ brand: "Chromium" }] } },
    location: { origin: "https://www.bilibili.com", hostname: "www.bilibili.com" },
    MutationObserver: FakeMutationObserver, addEventListener() {}, removeEventListener() {},
    MediaSource: FakeMediaSource
  });
  context.globalThis = context;

  let parseSequence = 0;
  let metaCallCount = 0;
  let releaseMetaGate;
  const metaGate = new Promise((resolve) => { releaseMetaGate = resolve; });
  context.__BILI_RANGE_CORE__ = {
    normalizeSettings(settings = {}) { return { mode: "mainland", customHosts: [], autoConcurrency: false, bufferAheadSeconds: 24, ...settings }; },
    parseByteRange(value) {
      const [start, end] = String(value).split("-").map(Number);
      return { start, end, length: end - start + 1 };
    },
    pieceBufferMemory: () => "unavailable"
  };
  context.__BILI_SIDX__ = {
    parseSidx: () => {
      const kind = parseSequence++ % 2 === 0 ? "video" : "audio";
      const endTime = Number(trackEnds[kind]);
      const segments = [];
      for (let startTime = 0, index = 0; startTime < endTime; index += 1) {
        const next = Math.min(endTime, startTime + 4);
        segments.push({ index, kind, start: 1000 + index * 1000, end: 1999 + index * 1000, length: 1000,
          startTime, endTime: next, durationSeconds: next - startTime });
        startTime = next;
      }
      return { segments };
    },
    segmentIndexAt(segments, seconds) {
      segmentSelections.push(Number(seconds));
      segmentSelectionRecords.push({ kind: segments[0]?.kind || "unknown", seconds: Number(seconds) });
      return Math.max(0, Math.min(segments.length - 1, Math.floor(Number(seconds) / 4)));
    }
  };
  const resolver = { status: () => [], urls: () => [], ordered: () => [], rescueCandidates: () => [], rangeCandidates: () => [], allows: () => true, success() {}, failure() {} };
  context.__BILI_CDN_RESOLVER_FACTORY__ = { createResolver: () => resolver, routeCacheDiagnostics: () => [] };
  context.__BILI_IDM_DOWNLOADER_FACTORY__ = {
    autoConcurrency: { newSession() {}, buffer() {}, stall() {} },
    createDownloader: () => ({
      getDiagnostics: () => ({ memory: {} }),
      async downloadRange(range, _resolver, options) {
        if (options.kind === "meta") {
          metaCallCount += 1;
          if (metaGateCall && metaCallCount === metaGateCall) await metaGate;
          if (sidxGate && range.start === 100) await sidxPromise;
          if (missingSidx && range.start === 100) throw new Error("missing SIDX");
        }
        const bytes = new Uint8Array(8);
        if (options.kind === "meta") return { bytes, byteLength: 8, pieceCount: 1, streamed: false, hosts: [] };
        byteSegments.set(bytes, range);
        options.onStartupScheduled?.();
        return { bytes, byteLength: range.length || 8, pieceCount: 1, streamed: false, hosts: [] };
      }
    })
  };
  vm.runInContext(fs.readFileSync(path.join(sourceRoot, "native-mse-player.js"), "utf8"), context, { filename: "native-mse-player.js" });
  if (!rvfc) video.requestVideoFrameCallback = undefined;
  const container = Object.assign(new EventTarget(), { dataset: {}, querySelector: () => video, querySelectorAll: () => [] });
  const settings = { enabled: true, mode: "mainland", concurrency: 4, bufferAheadSeconds: 24 };
  const configuredPlayinfo = { data: { dash: { ...playinfo.data.dash, duration: declaredDuration } } };
  const create = (overrides = {}) => {
    const player = context.__BILI_NATIVE_MSE_PLAYER_FACTORY__.createNativePlayer({
    container, playinfo: configuredPlayinfo, initialTime, initialResume,
    getSettings: () => settings,
    onNativeSourceChange() { events.push("native-source-change"); },
    onFatal(error, domain) { fatalErrors.push({ name: error.name, message: error.message, domain }); },
    onHandoffAbort(detail) { handoffAborts.push(detail); events.push(`handoff-abort:${detail?.reason || "unknown"}`); },
    ...overrides
    });
    fixturePlayers.add(player); return player;
  };
  ownedFixtures.add(() => {
    try { for (const player of fixturePlayers) player.destroy({ resumeNative: false }); }
    finally {
      closed = true;
      releaseMetaGate(); releaseSidx(); releaseAppend();
      for (const id of timers) clearTimeout(id);
      for (const id of intervals) clearInterval(id);
      timers.clear(); intervals.clear(); deadlineTimers.clear();
    }
  });
  const player = createPlayer ? create() : null;
  return { context, video, player, create, fatalErrors, deadlineTimers, advanceClock: ms => { clockOffset += ms; }, expireDeadlines: () => { clockOffset += 20000; for (const [id, t] of [...deadlineTimers]) { deadlineTimers.delete(id); t.callback(...t.args); } }, releaseAppend, releaseSidx, events, callbackHistory, canvasNodes, segmentSelections, segmentSelectionRecords, buffers, mediaSources, container, createdUrls, revokedUrls, handoffAborts, getMetaCallCount: () => metaCallCount, getParsedIndexCount: () => parseSequence, releaseMetaGate };
}

function waitFor(predicate, timeoutMs = 1200) {
  const end = performance.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (predicate()) return resolve();
      if (performance.now() >= end) return reject(new Error("timed out waiting for production player state"));
      setTimeout(poll, 5);
    };
    poll();
  });
}

function playinfoVariant(index) {
  return { data: { dash: {
    ...playinfo.data.dash,
    video: [{ ...playinfo.data.dash.video[0], baseUrl: `https://upos-sz-mirrorali.bilivideo.com/video-${index}.m4s` }],
    audio: [{ ...playinfo.data.dash.audio[0], baseUrl: `https://upos-sz-mirrorali.bilivideo.com/audio-${index}.m4s` }]
  } } };
}

async function commitInitialOwner(h) {
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, 1);
  return h.video.src;
}

async function beginReplacement(h, index) {
  h.video.currentTime = 312;
  h.video.paused = false;
  const promise = h.player.updatePlayinfo(playinfoVariant(index));
  await waitFor(() => h.createdUrls.length > index);
  return promise;
}

test("01 early zero is superseded by the late native resume position", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: false });
  const oldSource = h.video.src;
  await waitFor(() => h.video.src !== oldSource);
  const debug = h.player.getDebug();
  assert.equal(debug.nativeHandoff.earlyTime, 0);
  assert.ok(Math.abs(debug.nativeHandoff.selectedTime - 312) < 0.01);
  assert.ok(Math.abs(debug.sessionStartTime - 312) < 0.01);
  h.player.destroy({ resumeNative: false });
});

test("02 asynchronous history restore during native settle is sampled before takeover", async () => {
  const h = fixture({ currentTime: 0, initialTime: 0, rvfc: false, createPlayer: false });
  const nativeSource = new h.context.MediaSource();
  nativeSource.readyState = "open";
  const nativeUrl = h.context.URL.createObjectURL(nativeSource);
  h.video.src = nativeUrl;
  const oldSource = h.video.src;
  const player = h.create({ initialTime: 0, initialResume: false });
  h.video.currentTime = 312;
  nativeSource.sourceBuffers.length = 2;
  nativeSource.sourceBuffers.dispatchEvent(new Event("addsourcebuffer"));
  await waitFor(() => h.video.src !== oldSource);
  assert.ok(Math.abs(player.getDebug().nativeHandoff.liveTime - 312) < 0.01);
  assert.ok(Math.abs(player.getDebug().sessionStartTime - 312) < 0.01);
  player.destroy({ resumeNative: false });
});

test("03 readyState and dimensions alone do not satisfy the RVFC presentation gate", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, readyState: 4, rvfc: true });
  const oldSource = h.video.src;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.video.src, oldSource);
  assert.equal(h.canvasNodes.length, 0);
  assert.ok(h.video.callbacks.size > 0);
  h.video.fireFrame(0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(h.video.src, oldSource, "a callback for the obsolete zero position is rejected");
  assert.equal(h.canvasNodes.length, 0);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== oldSource);
  h.player.destroy({ resumeNative: false });
});

test("04 a matching RVFC frame is shielded before source replacement and load", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const oldSource = h.video.src;
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== oldSource);
  const shieldAt = h.events.indexOf("shield");
  const sourceAt = h.events.indexOf("src");
  const loadAt = h.events.indexOf("load");
  assert.ok(shieldAt >= 0 && shieldAt < sourceAt && sourceAt < loadAt, h.events.join(","));
  assert.equal(h.player.getDebug().nativeHandoff.presentedFrameConfirmed, true);
  assert.equal(h.player.getDebug().nativeHandoff.shieldCaptured, true);
  h.player.destroy({ resumeNative: false });
});

test("05 RVFC timeout during an active seek continues without a shield", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, seeking: true });
  const oldSource = h.video.src;
  const started = performance.now();
  await waitFor(() => h.video.src !== oldSource, 900);
  const elapsed = performance.now() - started;
  const debug = h.player.getDebug();
  assert.ok(elapsed >= 190 && elapsed <= 600, `handoff gate elapsed ${elapsed.toFixed(1)}ms`);
  assert.equal(debug.nativeHandoff.timeout, true);
  assert.equal(debug.nativeHandoff.shieldCaptured, false);
  assert.equal(h.events.includes("shield"), false);
  h.player.destroy({ resumeNative: false });
});

test("06 a callback retained after player destruction performs no later mutation", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const [id] = h.callbackHistory.keys();
  assert.ok(id);
  h.player.destroy({ resumeNative: false });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const eventsBefore = h.events.slice();
  const debugBefore = JSON.stringify(h.player.getDebug());
  h.video.fireHistoricalFrame(id, 312);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(h.events, eventsBefore);
  assert.equal(JSON.stringify(h.player.getDebug()), debugBefore);
});

test("06b a superseded start cancels its queued RVFC before the new handoff", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const [oldId] = h.callbackHistory.keys();
  const nextPlayinfo = { data: { dash: {
    ...playinfo.data.dash,
    video: [{ ...playinfo.data.dash.video[0], baseUrl: "https://upos-sz-mirrorali.bilivideo.com/next.m4s" }]
  } } };
  h.player.updatePlayinfo(nextPlayinfo);
  await waitFor(() => h.player.getDebug().sessionStarts === 2 && h.video.callbacks.size > 0);
  const sourceBeforeOldCallback = h.video.src;
  const eventCountBeforeOldCallback = h.events.length;
  h.video.fireHistoricalFrame(oldId, 312);
  assert.equal(h.video.src, sourceBeforeOldCallback);
  assert.equal(h.events.length, eventCountBeforeOldCallback);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== "https://www.bilibili.com/native-video.mp4");
  h.player.destroy({ resumeNative: false });
});

test("07 a native source change while waiting invalidates the old handoff", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const oldSource = h.video.src;
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.video.currentSrc = "https://www.bilibili.com/replaced-native-source.mp4";
  h.video.dispatchEvent(new Event("loadstart"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(h.video.src, oldSource);
  assert.equal(h.events.includes("shield"), false);
  assert.equal(h.events.includes("load"), false, "uncommitted cleanup does not destructively reload native media");
  assert.equal(h.events.filter((event) => event === "native-source-change").length, 1);
  assert.equal(h.player.getDebug().nativeHandoff.abortedReason, "source_changed");
  h.player.destroy({ resumeNative: false });
});

test("08 cold start does not request a frame or pay the resume gate timeout", async () => {
  const h = fixture({ currentTime: 0, initialTime: 0, readyState: 0, width: 0, height: 0, rvfc: true });
  const oldSource = h.video.src;
  const started = performance.now();
  await waitFor(() => h.video.src !== oldSource);
  const elapsed = performance.now() - started;
  assert.equal(h.video.callbackCount, 0);
  assert.equal(h.player.getDebug().nativeHandoff.waitedForPresentedFrame, false);
  assert.ok(elapsed < 150, `cold handoff took ${elapsed.toFixed(1)}ms`);
  h.player.destroy({ resumeNative: false });
});

test("09 the frozen resume position survives load reset and selects resume-area segments", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, openMediaSource: true, rvfc: true, resetOnLoad: true });
  const oldSource = h.video.src;
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== oldSource);
  await waitFor(() => h.segmentSelections.length >= 2);
  await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.video.currentTime, 312, "activated startup restores the frozen value after load reset");
  assert.ok(h.segmentSelections.length >= 2);
  assert.ok(h.segmentSelections.every((seconds) => Math.abs(seconds - 312) < 0.01));
  assert.ok(h.player.getDebug().sessionStartTime >= 312);
  h.player.destroy({ resumeNative: false });
});

test("10 the shield stays visible until the BTR frame callback releases it", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const oldSource = h.video.src;
  await new Promise((resolve) => setTimeout(resolve, 10));
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== oldSource);
  const shield = h.canvasNodes[0];
  assert.equal(shield.isConnected, true);
  h.video.currentTime = 312;
  h.video.dispatchEvent(new Event("playing"));
  assert.equal(shield.isConnected, true, "playback notification alone keeps the shield");
  assert.ok(h.video.callbacks.size > 0, "BTR presentation callback is pending");
  h.video.fireFrame(312);
  assert.equal(shield.isConnected, false, "the confirmed BTR frame releases the shield");
  h.player.destroy({ resumeNative: false });
});

test("11 a post-activation user seek is not forced back to the initial resume time", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, openMediaSource: true, rvfc: false, initialResume: true });
  try {
    await waitFor(() => h.player.getDebug().playbackActivated, 2500);
    const startCount = h.player.getDebug().sessionStarts;
    h.video.currentTime = 700;
    h.video.dispatchEvent(new Event("seeking"));
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(h.player.getDebug().playbackActivated, true);
    assert.equal(h.player.getDebug().sessionStarts, startCount);
    assert.equal(h.player.getDebug().currentTime, 700, "the public seeking path leaves the requested playhead in place");
  } finally {
    h.player.destroy({ resumeNative: false });
  }
});

test("A history restore in the preparation-to-commit await gap is adopted before source replacement", async () => {
  let queued = false;
  let h;
  h = fixture({
    currentTime: 0,
    initialTime: 0,
    rvfc: true,
    onCurrentTimeRead(video) {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { video.currentTime = 312; });
    }
  });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  assert.equal(h.video.src, nativeSource, "the first final-read detects the late resume and does not swap from zero");
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  const debug = h.player.getDebug().nativeHandoff;
  assert.ok(debug.commitRetries >= 1);
  assert.ok(Math.abs(debug.selectedTime - 312) < 0.01);
  h.player.destroy({ resumeNative: false });
});

test("B final commit is synchronous and orders final reads, optional shield, pause, src, and load", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: false });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource);
  const eventOrder = h.events.filter((event) => ["draw", "shield", "pause", "src", "load"].includes(event));
  assert.deepEqual(eventOrder.slice(-5), ["draw", "shield", "pause", "src", "load"]);

  const source = fs.readFileSync(path.join(sourceRoot, "native-mse-player.js"), "utf8");
  const begin = source.indexOf("function commitNativeHandoffSync(");
  const end = source.indexOf("async function prepareAndCommitNativeHandoff(", begin);
  assert.ok(begin >= 0 && end > begin);
  const commit = source.slice(begin, end);
  assert.doesNotMatch(commit, /\bawait\b|new Promise\s*\(|setTimeout\s*\(|requestAnimationFrame\s*\(|video\.requestVideoFrameCallback\s*\(/);
  const liveRead = commit.indexOf("const position = ownerPosition()");
  const sourceRead = commit.indexOf("video.currentSrc || video.src");
  const freeze = commit.indexOf("candidate.startTime = handoffTime");
  const capture = commit.indexOf("captureHandoffShield(candidate)");
  const pause = commit.indexOf("pauseForInternalReason(candidate, true);");
  const assign = commit.indexOf("video.src = objectUrl;");
  const load = commit.indexOf("video.load();");
  assert.ok(liveRead >= 0 && liveRead < sourceRead && sourceRead < freeze && freeze < capture && capture < pause && pause < assign && assign < load);
  h.player.destroy({ resumeNative: false });
});

test("C late 0 to 312 position returns RETRY_REQUIRED before it can commit", async () => {
  let queued = false;
  const h = fixture({
    currentTime: 0,
    initialTime: 0,
    rvfc: true,
    onCurrentTimeRead(video) {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { video.currentTime = 312; });
    }
  });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  assert.equal(h.video.src, nativeSource);
  assert.equal(h.player.getDebug().nativeHandoff.commitRetries, 1);
  assert.equal(h.player.getDebug().nativeHandoff.commitStatus, "RETRY_REQUIRED");
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  assert.ok(Math.abs(h.player.getDebug().nativeHandoff.selectedTime - 312) < 0.01);
  h.player.destroy({ resumeNative: false });
});

test("D small natural position drift does not trigger another commit attempt", async () => {
  const h = fixture({ currentTime: 312.10, initialTime: 0, rvfc: true });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312.10);
  h.video.currentTime = 312.22;
  await waitFor(() => h.video.src !== nativeSource);
  const debug = h.player.getDebug().nativeHandoff;
  assert.equal(debug.commitAttempts, 1);
  assert.equal(debug.commitRetries, 0);
  assert.ok(Math.abs(debug.selectedTime - 312.22) < 0.01);
  h.player.destroy({ resumeNative: false });
});

test("E RVFC timeout captures a stable current frame at the single handoff deadline", async () => {
  const started = performance.now();
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource, 800);
  const elapsed = performance.now() - started;
  const debug = h.player.getDebug().nativeHandoff;
  assert.ok(elapsed >= 190 && elapsed < 500, `handoff took ${elapsed.toFixed(1)}ms`);
  assert.equal(debug.timeout, true);
  assert.equal(debug.stableFrameFallback, true);
  assert.equal(debug.shieldCaptured, true);
  assert.ok(h.events.indexOf("shield") < h.events.indexOf("src"));
  h.player.destroy({ resumeNative: false });
});

test("F RVFC timeout with seeking or a recent material jump does not capture a stable fallback", async () => {
  const seeking = fixture({ currentTime: 312, initialTime: 0, rvfc: true, seeking: true });
  const seekingNativeSource = seeking.video.src;
  await waitFor(() => seeking.video.src !== seekingNativeSource, 800);
  assert.equal(seeking.player.getDebug().nativeHandoff.shieldCaptured, false);
  assert.equal(seeking.player.getDebug().nativeHandoff.stableFrameFallback, false);
  seeking.player.destroy({ resumeNative: false });

  const moving = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const movingNativeSource = moving.video.src;
  setTimeout(() => {
    moving.video.currentTime = 600;
    moving.video.dispatchEvent(new Event("timeupdate"));
  }, 205);
  await waitFor(() => moving.video.src !== movingNativeSource, 800);
  const debug = moving.player.getDebug().nativeHandoff;
  assert.equal(debug.selectedTime, 600);
  assert.equal(debug.stableFrameFallback, false, "a late jump must stabilize before timeout fallback can shield it");
  assert.equal(debug.shieldCaptured, false);
  moving.player.destroy({ resumeNative: false });
});

test("G commit retries share one total 225ms preparation deadline", async () => {
  const started = performance.now();
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312);
  queueMicrotask(() => { h.video.currentTime = 600; });
  await waitFor(() => h.video.callbacks.size > 0 && h.video.currentTime === 600);
  h.video.fireFrame(600);
  queueMicrotask(() => { h.video.currentTime = 900; });
  await waitFor(() => h.video.callbacks.size > 0 && h.video.currentTime === 900);
  assert.equal(h.player.getDebug().nativeHandoff.commitRetries, 2);
  await waitFor(() => h.video.src !== nativeSource, 800);
  const elapsed = performance.now() - started;
  const debug = h.player.getDebug().nativeHandoff;
  assert.ok(elapsed < 500, `handoff exceeded one deadline: ${elapsed.toFixed(1)}ms`);
  assert.ok(debug.waitMs <= 300, `recorded total wait ${debug.waitMs}ms`);
  assert.equal(debug.commitAttempts, 3);
  assert.equal(debug.commitRetries, 2);
  assert.equal(debug.commitStatus, "COMMITTED");
  h.player.destroy({ resumeNative: false });
});

test("H cold start still commits immediately without RVFC or resume wait", async () => {
  const h = fixture({ currentTime: 0, initialTime: 0, readyState: 0, width: 0, height: 0, rvfc: true });
  const nativeSource = h.video.src;
  const started = performance.now();
  await waitFor(() => h.video.src !== nativeSource);
  const elapsed = performance.now() - started;
  const debug = h.player.getDebug().nativeHandoff;
  assert.equal(h.video.callbackCount, 0);
  assert.equal(debug.waitedForPresentedFrame, false);
  assert.equal(debug.commitAttempts, 1);
  assert.ok(elapsed < 150, `cold handoff took ${elapsed.toFixed(1)}ms`);
  h.player.destroy({ resumeNative: false });
});

test("I a request superseded immediately before commit aborts the stale candidate", async () => {
  let queued = false;
  let h;
  const nextPlayinfo = { data: { dash: {
    ...playinfo.data.dash,
    video: [{ ...playinfo.data.dash.video[0], baseUrl: "https://upos-sz-mirrorali.bilivideo.com/commit-race.m4s" }]
  } } };
  h = fixture({
    currentTime: 0,
    initialTime: 0,
    rvfc: false,
    onCurrentTimeRead() {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { h.player.updatePlayinfo(nextPlayinfo).catch(() => {}); });
    }
  });
  await waitFor(() => h.player.getDebug().sessionStarts === 2 && h.events.includes("src"));
  assert.equal(h.events.filter((event) => event === "src").length, 1, "only the current request replaces the native source");
  assert.equal(h.player.getDebug().nativeHandoff.commitStatus, "COMMITTED");
  h.player.destroy({ resumeNative: false });
});

test("J a native source change immediately before commit aborts the stale handoff", async () => {
  let queued = false;
  const h = fixture({
    currentTime: 0,
    initialTime: 0,
    rvfc: false,
    onCurrentTimeRead(video) {
      if (queued) return;
      queued = true;
      queueMicrotask(() => { video.currentSrc = "https://www.bilibili.com/new-native-source.mp4"; });
    }
  });
  await waitFor(() => h.events.includes("native-source-change"));
  assert.equal(h.events.includes("src"), false, "the obsolete candidate never takes over the new native source");
  assert.equal(h.player.getDebug().nativeHandoff.abortedReason, "source_changed");
  h.player.destroy({ resumeNative: false });
});

test("15 forceNoWait adopts 312 to 600 to 900 to zero without selecting stale startup segments", async (t) => {
  let h;
  let injected = false;
  let inspecting = false;
  h = fixture({
    currentTime: 312,
    initialTime: 0,
    rvfc: true,
    openMediaSource: true,
    onCurrentTimeRead(video) {
      if (!h || inspecting || injected) return;
      inspecting = true;
      const attempts = h.player.getDebug().nativeHandoff?.commitAttempts || 0;
      inspecting = false;
      // Emulate a native reset landing at the final synchronous read after the three
      // prepared positions have already consumed the shared retry budget.
      if (attempts === 3) {
        injected = true;
        video._currentTime = 0;
      }
    }
  });
  t.after(() => h?.player?.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312);
  queueMicrotask(() => { h.video.currentTime = 600; });
  await waitFor(() => h.video.callbacks.size > 0 && h.video.currentTime === 600);
  h.video.fireFrame(600);
  queueMicrotask(() => { h.video.currentTime = 900; });
  await waitFor(() => h.video.callbacks.size > 0 && h.video.currentTime === 900);
  h.video.fireFrame(900);
  await waitFor(() => h.video.src !== nativeSource);
  await waitFor(() => h.segmentSelections.length >= 2);
  const debug = h.player.getDebug();
  assert.equal(injected, true);
  assert.equal(debug.nativeHandoff.commitStatus, "COMMITTED");
  assert.equal(debug.nativeHandoff.positionResetToStart, true);
  assert.equal(debug.nativeHandoff.selectedTime, 0);
  assert.equal(debug.sessionStartTime, 0);
  assert.ok(h.segmentSelections.every((time) => time === 0), `startup selection times: ${h.segmentSelections.join(",")}`);
  h.player.destroy({ resumeNative: false });
});

test("16 a reset to zero is a valid final target rather than a stale-position abort", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, createPlayer: false });
  const nativeSource = h.video.src;
  const player = h.create({
    onHandoffAbort(detail) {
      h.handoffAborts.push(detail);
    }
  });
  t.after(() => player.destroy({ resumeNative: false }));
  const candidateUrl = h.createdUrls[0];
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.currentTime = 0;
  h.video.dispatchEvent(new Event("timeupdate"));
  await waitFor(() => h.video.src !== nativeSource);
  assert.equal(h.handoffAborts.length, 0);
  assert.equal(h.video.src, candidateUrl);
  assert.equal(player.getDebug().nativeHandoff.selectedTime, 0);
  assert.equal(player.getDebug().sessionStartTime, 0);
  assert.equal(h.revokedUrls.includes(candidateUrl), false, "the committed zero-position owner remains attached");
  assert.equal(player.getDebug().handoffOwnership.committedOwnerPresent, true);
  player.destroy({ resumeNative: false });
});

test("17 source_changed and request/session replacement revoke only abandoned candidates", async (t) => {
  const sourceChanged = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => sourceChanged.player.destroy({ resumeNative: false }));
  const sourceUrl = sourceChanged.createdUrls[0];
  await waitFor(() => sourceChanged.video.callbacks.size > 0);
  sourceChanged.video.currentSrc = "https://www.bilibili.com/replaced-native.mp4";
  sourceChanged.video.dispatchEvent(new Event("loadstart"));
  await waitFor(() => sourceChanged.revokedUrls.includes(sourceUrl));
  assert.equal(sourceChanged.revokedUrls.filter((url) => url === sourceUrl).length, 1);
  assert.equal(sourceChanged.events.includes("src"), false);
  sourceChanged.player.destroy({ resumeNative: false });

  const replaced = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => replaced.player.destroy({ resumeNative: false }));
  const firstUrl = replaced.createdUrls[0];
  await waitFor(() => replaced.video.callbacks.size > 0);
  const nextPlayinfo = { data: { dash: {
    ...playinfo.data.dash,
    video: [{ ...playinfo.data.dash.video[0], baseUrl: "https://upos-sz-mirrorali.bilivideo.com/replacement.m4s" }]
  } } };
  replaced.player.updatePlayinfo(nextPlayinfo);
  await waitFor(() => replaced.createdUrls.length === 2 && replaced.video.callbacks.size > 0);
  assert.equal(replaced.revokedUrls.filter((url) => url === firstUrl).length, 1);
  assert.equal(replaced.revokedUrls.includes(replaced.createdUrls[1]), false);
  replaced.video.fireFrame(312);
  await waitFor(() => replaced.video.src === replaced.createdUrls[1]);
  replaced.player.destroy({ resumeNative: false });
});

test("18 final native Pause and Play intent is frozen at the atomic commit", async (t) => {
  const pause = fixture({ currentTime: 312, initialTime: 0, paused: false, initialResume: true, rvfc: true, openMediaSource: true });
  t.after(() => pause.player.destroy({ resumeNative: false }));
  const pauseNative = pause.video.src;
  await waitFor(() => pause.video.callbacks.size > 0);
  pause.video.paused = true;
  pause.video.fireFrame(312);
  await waitFor(() => pause.video.src !== pauseNative);
  await waitFor(() => pause.player.getDebug().playbackActivated, 2500);
  assert.equal(pause.player.getDebug().resumeWanted, false);
  assert.equal(pause.events.includes("play"), false, "final paused intent suppresses autoplay attempt");
  pause.player.destroy({ resumeNative: false });

  const play = fixture({ currentTime: 312, initialTime: 0, paused: true, initialResume: false, rvfc: true, openMediaSource: true });
  t.after(() => play.player.destroy({ resumeNative: false }));
  const playNative = play.video.src;
  await waitFor(() => play.video.callbacks.size > 0);
  play.video.paused = false;
  play.video.fireFrame(312);
  await waitFor(() => play.video.src !== playNative);
  await waitFor(() => play.player.getDebug().playbackActivated, 2500);
  await waitFor(() => play.events.includes("play"), 500);
  assert.equal(play.player.getDebug().resumeWanted, true);
  play.player.destroy({ resumeNative: false });
});

// Bilibili's core sometimes installs a new source while BTR plays, during a seek for one.
// The element's load pauses it without a pause event, so by the time the source change is
// seen the element reads paused. The callback carries what the viewer wanted before that,
// and BTR's retake resumes from it instead of leaving the video paused.
test("18b a native source change reports the intent to play from before the element reset", async (t) => {
  for (const viewerPaused of [false, true]) {
    const changes = [];
    const h = fixture({ currentTime: 312, initialTime: 0, paused: true, initialResume: false, rvfc: true, openMediaSource: true, createPlayer: false });
    h.player = h.create({ onNativeSourceChange(detail) { changes.push(detail); } });
    t.after(() => h.player.destroy({ resumeNative: false }));
    const nativeSrc = h.video.src;
    await waitFor(() => h.video.callbacks.size > 0);
    h.video.paused = false;
    h.video.fireFrame(312);
    await waitFor(() => h.video.src !== nativeSrc);
    await waitFor(() => h.player.getDebug().playbackActivated, 2500);
    await waitFor(() => h.events.includes("play"), 500);
    if (viewerPaused) h.video.pause();
    // What load() does: paused, no event, new source.
    h.video.paused = true;
    h.video.src = "https://www.bilibili.com/replaced-native.mp4";
    await waitFor(() => changes.length === 1);
    assert.equal(changes[0].resume, !viewerPaused, `viewer paused: ${viewerPaused}`);
    h.player.destroy({ resumeNative: false });
  }
});

test("19 near-end and beyond-duration targets clamp once and activate from a reachable tail", async (t) => {
  for (const requested of [999.95, 1200]) {
    const h = fixture({ currentTime: requested, initialTime: requested, rvfc: false, openMediaSource: true, initialResume: true });
    t.after(() => h.player.destroy({ resumeNative: false }));
    const nativeSource = h.video.src;
    await waitFor(() => h.video.src !== nativeSource);
    await waitFor(() => h.player.getDebug().playbackActivated, 2500);
    const debug = h.player.getDebug();
    assert.ok(debug.sessionStartTime <= 999.9 && debug.sessionStartTime >= 999.89, `requested ${requested}, start ${debug.sessionStartTime}`);
    assert.ok(h.segmentSelections.length >= 2);
    assert.ok(h.segmentSelections.every((time) => time <= 999.9), `unclamped segment selection: ${h.segmentSelections.join(",")}`);
    assert.equal(debug.playbackActivated, true);
    h.player.destroy({ resumeNative: false });
  }
});

test("20 normal 312-second startup selection is unchanged", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: false, openMediaSource: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource);
  await waitFor(() => h.segmentSelections.length >= 2);
  assert.deepEqual(h.segmentSelections.slice(0, 2), [312, 312]);
  assert.equal(h.player.getDebug().sessionStartTime, 312);
  h.player.destroy({ resumeNative: false });
});

test("21 playback-rate handoff tolerances retain normal rates and cap at 8x and 16x", async (t) => {
  const expected = new Map([[1, [0.35, 1]], [2, [0.7, 1.5]], [8, [1.25, 1.5]], [16, [1.25, 1.5]]]);
  for (const [rate, [drift, frame]] of expected) {
    const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, playbackRate: rate });
    t.after(() => h.player.destroy({ resumeNative: false }));
    await waitFor(() => h.video.callbacks.size > 0);
    const telemetry = h.player.getDebug().nativeHandoff;
    assert.equal(telemetry.commitDriftToleranceSeconds, drift, `${rate}x commit drift cap`);
    assert.equal(telemetry.frameTargetToleranceSeconds, frame, `${rate}x frame target cap`);
    if (rate >= 8) {
      h.video.fireFrame(314);
      await new Promise((resolve) => setTimeout(resolve, 0));
      assert.equal(h.video.src, "https://www.bilibili.com/native-video.mp4", `${rate}x stale frame exceeds cap`);
      h.video.fireFrame(312);
    } else {
      h.video.fireFrame(rate === 1 ? 312.9 : 313.4);
    }
    await waitFor(() => h.video.src !== "https://www.bilibili.com/native-video.mp4");
    h.player.destroy({ resumeNative: false });
  }
});

test("22 committed owner A survives B/C/D provisional chain and changes only when D commits", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const ownerAUrl = await commitInitialOwner(h);
  const ownerAId = h.player.getDebug().handoffOwnership.activeCommittedSessionId;

  beginReplacement(h, 1).catch(() => {});
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateBUrl = h.createdUrls[1];
  assert.equal(h.video.src, ownerAUrl);
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, ownerAId);
  assert.equal(h.revokedUrls.includes(ownerAUrl), false);

  beginReplacement(h, 2).catch(() => {});
  await waitFor(() => h.createdUrls.length === 3 && h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  assert.equal(h.video.src, ownerAUrl);
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, ownerAId);
  assert.equal(h.revokedUrls.filter((url) => url === candidateBUrl).length, 1);
  assert.equal(h.revokedUrls.includes(ownerAUrl), false);

  const candidateCUrl = h.createdUrls[2];
  beginReplacement(h, 3).catch(() => {});
  await waitFor(() => h.createdUrls.length === 4 && h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateDUrl = h.createdUrls[3];
  assert.equal(h.video.src, ownerAUrl);
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, ownerAId);
  assert.equal(h.revokedUrls.filter((url) => url === candidateCUrl).length, 1);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src === candidateDUrl);
  await waitFor(() => h.revokedUrls.includes(ownerAUrl));
  const ownership = h.player.getDebug().handoffOwnership;
  assert.notEqual(ownership.activeCommittedSessionId, ownerAId);
  assert.equal(ownership.pendingSessionId, null);
  assert.equal(ownership.sourceOwnershipState, "BTR_COMMITTED");
  assert.equal(h.revokedUrls.filter((url) => url === candidateDUrl).length, 0);
  assert.equal(h.revokedUrls.filter((url) => url === ownerAUrl).length, 1);
});

test("23 source change aborts pending C while preserving attached committed A", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const ownerAUrl = await commitInitialOwner(h);
  const ownerAId = h.player.getDebug().handoffOwnership.activeCommittedSessionId;
  beginReplacement(h, 1).catch(() => {});
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  beginReplacement(h, 2).catch(() => {});
  await waitFor(() => h.createdUrls.length === 3 && h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateCUrl = h.createdUrls[2];
  h.video.currentSrc = "https://www.bilibili.com/native-selected-resource.mp4";
  h.video.dispatchEvent(new Event("loadstart"));
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId === null);
  assert.equal(h.video.src, ownerAUrl, "the committed source attribute is still A");
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, ownerAId);
  assert.equal(h.revokedUrls.filter((url) => url === candidateCUrl).length, 1);
  assert.equal(h.revokedUrls.includes(ownerAUrl), false);
  assert.equal(h.player.getDebug().handoffOwnership.sourceOwnershipState, "BTR_COMMITTED");
});

test("24 A to B/C/D provisional chain aborts coherently when an external source replaces A", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const ownerAUrl = await commitInitialOwner(h);
  beginReplacement(h, 1).catch(() => {});
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateBUrl = h.createdUrls[1];
  beginReplacement(h, 2).catch(() => {});
  await waitFor(() => h.createdUrls.length === 3 && h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateCUrl = h.createdUrls[2];
  beginReplacement(h, 3).catch(() => {});
  await waitFor(() => h.createdUrls.length === 4 && h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateDUrl = h.createdUrls[3];
  assert.equal(h.revokedUrls.filter((url) => url === candidateBUrl).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateCUrl).length, 1);
  assert.equal(h.video.src, ownerAUrl);
  h.video.src = "https://www.bilibili.com/external-next-video.mp4";
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId === null);
  await waitFor(() => h.revokedUrls.includes(ownerAUrl) && h.revokedUrls.includes(candidateDUrl));
  const ownership = h.player.getDebug().handoffOwnership;
  assert.equal(h.video.src, "https://www.bilibili.com/external-next-video.mp4");
  assert.equal(ownership.activeCommittedSessionId, null);
  assert.equal(ownership.pendingSessionId, null);
  assert.equal(ownership.sourceOwnershipState, "NATIVE_OR_UNASSIGNED");
  assert.equal(h.revokedUrls.filter((url) => url === ownerAUrl).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateBUrl).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateCUrl).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateDUrl).length, 1);
});

test("25 route/player teardown with provisional B revokes B and detaches committed A once", async () => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  const ownerAUrl = await commitInitialOwner(h);
  beginReplacement(h, 1).catch(() => {});
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId !== null);
  const candidateBUrl = h.createdUrls[1];
  h.player.destroy({ resumeNative: false });
  await waitFor(() => h.revokedUrls.includes(ownerAUrl) && h.revokedUrls.includes(candidateBUrl));
  h.video.src = "https://www.bilibili.com/new-route-video.mp4";
  assert.equal(h.video.src, "https://www.bilibili.com/new-route-video.mp4", "new route source remains after the old BTR lifecycle ends");
  assert.equal(h.events.filter((event) => event === "load").length, 2, "one source load committed A and one intentionally detaches A on destroy; pending B never loads");
  assert.equal(h.revokedUrls.filter((url) => url === ownerAUrl).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateBUrl).length, 1);
  assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, null);
  assert.equal(h.player.getDebug().handoffOwnership.pendingSessionId, null);
  assert.equal(h.player.getDebug().handoffOwnership.sourceOwnershipState, "NATIVE_OR_UNASSIGNED");
});

test("26 final live targets preserve zero, sub-second positions, and the one-second boundary", async (t) => {
  for (const target of [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01]) {
    const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, openMediaSource: true });
    t.after(() => h.player.destroy({ resumeNative: false }));
    const nativeSource = h.video.src;
    await waitFor(() => h.video.callbacks.size > 0);
    h.video.fireFrame(312);
    h.video.currentTime = 600;
    await waitFor(() => h.video.callbacks.size > 0);
    h.video.fireFrame(600);
    h.video.currentTime = 900;
    await waitFor(() => h.video.callbacks.size > 0);
    h.video.fireFrame(900);
    h.video.currentTime = target;
    await waitFor(() => h.video.src !== nativeSource);
    await waitFor(() => h.segmentSelectionRecords.length >= 2);
    assert.equal(h.player.getDebug().nativeHandoff.selectedTime, target, `target ${target}`);
    assert.equal(h.player.getDebug().sessionStartTime, target, `session target ${target}`);
    assert.deepEqual(h.segmentSelectionRecords.slice(0, 2).map((entry) => entry.seconds), [target, target]);
  }
});

test("27 invalid live positions fall back to the most recent valid prepared target", async (t) => {
  for (const invalid of [NaN, Infinity, -Infinity, -1]) {
    const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, openMediaSource: true });
    t.after(() => h.player.destroy({ resumeNative: false }));
    const nativeSource = h.video.src;
    await waitFor(() => h.video.callbacks.size > 0);
    h.video.fireFrame(312);
    h.video._currentTime = invalid;
    await waitFor(() => h.video.src !== nativeSource);
    await waitFor(() => h.segmentSelectionRecords.length >= 2);
    assert.equal(h.player.getDebug().nativeHandoff.selectedTime, 312);
    assert.ok(h.segmentSelectionRecords.slice(0, 2).every((entry) => entry.seconds === 312));
  }
});

test("28 final live mute, volume, rate, and pause intent override constructor snapshots", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, volume: 1, muted: false, playbackRate: 1, initialResume: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.volume = 0.3;
  h.video.muted = true;
  h.video.playbackRate = 2;
  h.video.paused = true;
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  const handoff = h.player.getDebug().nativeHandoff;
  assert.equal(h.video.volume, 0.3);
  assert.equal(h.video.muted, true);
  assert.equal(h.video.playbackRate, 2);
  assert.equal(h.player.getDebug().resumeWanted, false);
  assert.equal(h.player.getDebug().handoffOwnership.finalPaused, true);
  assert.equal(h.player.getDebug().handoffOwnership.finalVolume, 0.3);
  assert.equal(h.player.getDebug().handoffOwnership.finalMuted, true);
  assert.equal(h.player.getDebug().handoffOwnership.finalPlaybackRate, 2);
  assert.equal(handoff.resumeWanted, false);
});

test("29 all required tracks select one finalized target and activate across legal end skews", async (t) => {
  const ends = [
    [1000, 1000], [1000.05, 1000], [1000, 1000.05], [1000.5, 999.7], [999.7, 1000.5]
  ];
  const starts = [998, 999, 999.5, 999.9, 999.95, 1000, 1000.2];
  for (const [videoEnd, audioEnd] of ends) {
    for (const start of starts) {
      const h = fixture({
        currentTime: start, initialTime: 0, initialResume: true, rvfc: false, openMediaSource: true,
        trackEnds: { video: videoEnd, audio: audioEnd }, declaredDuration: Math.max(videoEnd, audioEnd)
      });
      t.after(() => h.player.destroy({ resumeNative: false }));
      const nativeSource = h.video.src;
      await waitFor(() => h.video.src !== nativeSource);
      await waitFor(() => h.player.getDebug().playbackActivated, 2500);
      const debug = h.player.getDebug();
      const commonEnd = Math.min(videoEnd, audioEnd);
      assert.ok(debug.sessionStartTime < commonEnd, `${videoEnd}/${audioEnd} at ${start} -> ${debug.sessionStartTime}`);
      assert.deepEqual(h.segmentSelectionRecords.slice(0, 2).map((entry) => entry.seconds), [debug.sessionStartTime, debug.sessionStartTime]);
      assert.ok(debug.startupTimeline.activationRequiredEnd.video <= videoEnd + 1e-6);
      assert.ok(debug.startupTimeline.activationRequiredEnd.audio <= audioEnd + 1e-6);
      assert.equal(debug.playbackActivated, true);
    }
  }
});

test("30 declared duration remains provisional until actual SIDX track timing is known", async (t) => {
  const h = fixture({ currentTime: 999.8, initialTime: 0, rvfc: false, openMediaSource: true, declaredDuration: 999, trackEnds: { video: 1000, audio: 1000 } });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource);
  await waitFor(() => h.segmentSelectionRecords.length >= 2);
  assert.ok(h.player.getDebug().sessionStartTime >= 999.8, `actual SIDX timeline should supersede stale declared duration, got ${h.player.getDebug().sessionStartTime}`);
  assert.deepEqual(h.segmentSelectionRecords.slice(0, 2).map((entry) => entry.seconds), [999.8, 999.8]);
});

test("31 live or infinite duration does not apply a VOD tail clamp", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: false, openMediaSource: true, declaredDuration: Infinity, trackEnds: { video: 400, audio: 400 } });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource);
  await waitFor(() => h.segmentSelectionRecords.length >= 2);
  await waitFor(() => h.player.getDebug().playbackActivated, 2500);
  assert.equal(h.player.getDebug().sessionStartTime, 312);
  assert.deepEqual(h.segmentSelectionRecords.slice(0, 2).map((entry) => entry.seconds), [312, 312]);
  assert.ok(Number.isFinite(h.player.getDebug().startupTimeline.canonicalStartTime));
  assert.ok(h.player.getDebug().startupTimeline.activationRequiredEnd.video <= 400);
  assert.ok(h.player.getDebug().startupTimeline.activationRequiredEnd.audio <= 400);
});

function regionTools() {
  const context = vm.createContext({ URL, URLSearchParams, AbortController, DOMException, Object, Map, Set, Error, TypeError, String, Number, Boolean, Array, RegExp, Promise });
  context.globalThis = context;
  vm.runInContext(fs.readFileSync(path.join(sourceRoot, "region-resolver.js"), "utf8"), context);
  return context.__BTR_REGION_RESOLVER__;
}

test("12 same BVID and part with CID 0 to known CID remains metadata enrichment", () => {
  const region = regionTools();
  const cid0 = region.parseContentIdentity("https://www.bilibili.com/video/BV1ResumeTest?p=1&cid=0");
  const known = region.parseContentIdentity("https://www.bilibili.com/video/BV1ResumeTest?p=1&cid=312");
  assert.equal(region.classifyContentIdentityTransition(cid0, known), "METADATA_ENRICHMENT");
  const pageHook = fs.readFileSync(path.join(sourceRoot, "page-hook.js"), "utf8");
  assert.match(pageHook, /if \(transition === "METADATA_ENRICHMENT"\)[\s\S]*?else if \(transition !== "SAME"\)[\s\S]*?restartPlayer\(true\)/);
});

test("13 a BVID change is content-changing and reaches one Region restart call site", () => {
  const region = regionTools();
  const a = region.parseContentIdentity("https://www.bilibili.com/video/BV1RouteA?p=1&cid=11");
  const b = region.parseContentIdentity("https://www.bilibili.com/video/BV1RouteB?p=1&cid=22");
  assert.equal(region.classifyContentIdentityTransition(a, b), "CONTENT_CHANGE");
  const pageHook = fs.readFileSync(path.join(sourceRoot, "page-hook.js"), "utf8");
  const transitionAt = pageHook.indexOf("const transition = regionResolver?.classifyContentIdentityTransition");
  const restartAt = pageHook.indexOf("restartPlayer(true)", transitionAt);
  const transitionEnd = pageHook.indexOf("updateNativeInfoPanel();", transitionAt);
  assert.ok(transitionAt >= 0 && restartAt > transitionAt && restartAt < transitionEnd);
  assert.equal((pageHook.slice(transitionAt, transitionEnd).match(/restartPlayer\(true\)/g) || []).length, 1);
});

test("14 changing parts for one BVID is content-changing and restart-worthy", () => {
  const region = regionTools();
  const part1 = region.parseContentIdentity("https://www.bilibili.com/video/BV1RouteA?p=1&cid=11");
  const part2 = region.parseContentIdentity("https://www.bilibili.com/video/BV1RouteA?p=2&cid=22");
  assert.notEqual(region.semanticContentKey(part1), region.semanticContentKey(part2));
  assert.equal(region.classifyContentIdentityTransition(part1, part2), "CONTENT_CHANGE");
});

test("32 quality change B then codec change C then reset-to-zero commits only the newest candidate", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, createPlayer: false });
  const nativePlayinfo = playinfoVariant(300);
  nativePlayinfo.data.dash.video = [
    { ...playinfo.data.dash.video[0], id: 80, height: 1080, codecs: "avc1.640028", baseUrl: "https://upos-sz-mirrorali.bilivideo.com/owner-a.m4s" },
    { ...playinfo.data.dash.video[0], id: 64, height: 720, codecs: "avc1.64001f", baseUrl: "https://upos-sz-mirrorali.bilivideo.com/quality-b.m4s" },
    { ...playinfo.data.dash.video[0], id: 64, height: 720, codecs: "hev1.1.6.L120.B0", baseUrl: "https://upos-sz-mirrorali.bilivideo.com/codec-c.m4s" }
  ];
  const player = h.create({ playinfo: nativePlayinfo, preferredCodec: "avc" });
  t.after(() => player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  const ownerA = h.video.src;
  h.video.currentTime = 312;
  const beforeQuality = h.createdUrls.length;
  const qualityPromise = player.setQuality(64);
  await waitFor(() => h.createdUrls.length === beforeQuality + 1 && h.video.callbacks.size > 0);
  const candidateB = h.createdUrls.at(-1);
  const codecPromise = player.setCodec("hevc");
  await waitFor(() => h.createdUrls.length === beforeQuality + 2 && h.video.callbacks.size > 0);
  const candidateC = h.createdUrls.at(-1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateB).length, 1);
  assert.equal(h.revokedUrls.includes(ownerA), false);
  assert.equal(h.video.src, ownerA);
  h.video.currentTime = 0;
  h.video.dispatchEvent(new Event("timeupdate"));
  await waitFor(() => h.video.src === candidateC);
  const ownership = player.getDebug().handoffOwnership;
  assert.equal(ownership.sourceOwnershipState, "BTR_COMMITTED");
  assert.equal(ownership.pendingSessionId, null);
  assert.equal(player.getDebug().nativeHandoff.selectedTime, 0);
  assert.equal(player.getDebug().sessionStartTime, 0);
  assert.equal(h.revokedUrls.filter((url) => url === ownerA).length, 1);
  assert.equal(h.revokedUrls.filter((url) => url === candidateC).length, 0);
});

test("33 a delayed shield-release RVFC from owner A is cancelled when owner B commits", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.callbacks.size > 0);
  h.video.fireFrame(312);
  await waitFor(() => h.video.src !== nativeSource);
  const ownerA = h.video.src;
  const shieldA = h.canvasNodes[0];
  h.video.dispatchEvent(new Event("playing"));
  await waitFor(() => h.video.callbacks.size > 0);
  const staleReleaseId = [...h.callbackHistory.keys()].at(-1);
  assert.ok(staleReleaseId);

  h.video.currentTime = 312;
  const replacement = h.player.updatePlayinfo(playinfoVariant(333));
  replacement.catch(() => {});
  await waitFor(() => h.createdUrls.length === 2 && h.video.callbacks.size > 0);
  const ownerB = h.createdUrls[1];
  h.video.fireFrame(312);
  await waitFor(() => h.video.src === ownerB);
  assert.equal(h.video.src === ownerA, false);
  assert.equal(shieldA.isConnected, false, "disposing owner A removes its shield synchronously");
  assert.equal(h.player.getDebug().handoffOwnership.pendingShieldReleases, 0);
  const eventsBefore = h.events.slice();
  const debugBefore = JSON.stringify(h.player.getDebug());
  h.video.fireHistoricalFrame(staleReleaseId, 312);
  assert.deepEqual(h.events, eventsBefore);
  assert.equal(JSON.stringify(h.player.getDebug()), debugBefore);
});

test("34 a seek between required video and audio indexes selects both startup tracks from the newest target", async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: false, openMediaSource: true, metaGateCall: 4 });
  t.after(() => h.player.destroy({ resumeNative: false }));
  const nativeSource = h.video.src;
  await waitFor(() => h.video.src !== nativeSource);
  await waitFor(() => h.getMetaCallCount() === 4 && h.getParsedIndexCount() === 1);
  assert.equal(h.segmentSelections.length, 0, "video startup segment is not selected before audio index is ready");
  h.video.currentTime = 600;
  h.video.dispatchEvent(new Event("seeking"));
  await new Promise((resolve) => setTimeout(resolve, 160));
  h.releaseMetaGate();
  await waitFor(() => h.segmentSelectionRecords.length >= 2);
  assert.deepEqual(h.segmentSelectionRecords.slice(0, 2).map((item) => item.seconds), [600, 600]);
  assert.equal(h.player.getDebug().sessionStartTime, 600);
  assert.equal(h.player.getDebug().startupTimeline.canonicalStartTime, 600);
});

test("STRESS 1000 superseded ownership chains and 1000 final target commits preserve exact URL accounting", {
  skip: process.env.BTR_NATIVE_HANDOFF_STRESS !== "1"
}, async (t) => {
  const h = fixture({ currentTime: 312, initialTime: 0, rvfc: true, createPlayer: true });
  t.after(() => h.player?.destroy({ resumeNative: false }));
  const waitStage = async (predicate, label, index) => {
    try { await waitFor(predicate, 5000); }
    catch (error) { throw new Error(`${label} at stress index ${index}; URLs=${h.createdUrls.length}, pending=${JSON.stringify(h.player.getDebug().handoffOwnership)}; ${error.message}`); }
  };
  const ownerA = await commitInitialOwner(h);
  for (let index = 0; index < 1000; index += 1) {
    h.video.currentTime = 312;
    const first = h.player.updatePlayinfo(playinfoVariant(10000 + index * 2));
    first.catch(() => {});
    await waitStage(() => h.createdUrls.length >= 2 + index * 2 && h.video.callbacks.size > 0, "candidate B pending", index);
    const candidateB = h.createdUrls.at(-1);
    const second = h.player.updatePlayinfo(playinfoVariant(10001 + index * 2));
    second.catch(() => {});
    await waitStage(() => h.createdUrls.length >= 3 + index * 2 && h.video.callbacks.size > 0, "candidate C pending", index);
    const candidateC = h.createdUrls.at(-1);
    assert.equal(h.revokedUrls.filter((url) => url === candidateB).length, 1);
    h.video.currentSrc = `https://www.bilibili.com/next-${index}.mp4`;
    h.video.dispatchEvent(new Event("loadstart"));
    await waitStage(() => h.player.getDebug().handoffOwnership.pendingSessionId === null
      && h.revokedUrls.filter((url) => url === candidateC).length === 1);
    assert.equal(h.video.src, ownerA);
    assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, 1);
    assert.equal(h.revokedUrls.filter((url) => url === ownerA).length, 0);
    h.video.currentSrc = h.video.src;
  }

  let previousOwner = ownerA;
  const targets = [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01, 312];
  for (let index = 0; index < 1000; index += 1) {
    const target = targets[index % targets.length];
    h.video.currentTime = 312;
    const promise = h.player.updatePlayinfo(playinfoVariant(30000 + index));
    promise.catch(() => {});
    const nextUrl = h.createdUrls.at(-1);
    await waitStage(() => h.video.callbacks.size > 0, "position-change frame callback pending", index);
    for (const intermediate of [600, 900, target]) {
      h.video.currentTime = intermediate;
      h.video.dispatchEvent(new Event("timeupdate"));
    }
    if (target >= 1) {
      await waitStage(() => h.video.callbacks.size > 0, "frame callback pending", index);
      h.video.fireFrame(target);
    }
    await waitStage(() => h.video.src === nextUrl, "candidate committed", index);
    const handoff = h.player.getDebug().nativeHandoff;
    assert.equal(handoff.selectedTime, target);
    assert.equal(h.revokedUrls.filter((url) => url === previousOwner).length, 1);
    assert.equal(h.revokedUrls.filter((url) => url === nextUrl).length, 0);
    previousOwner = nextUrl;
  }
  const ownership = h.player.getDebug().handoffOwnership;
  assert.equal(ownership.pendingSessionId, null);
  assert.equal(ownership.activeCommittedSessionId, 3001);
  assert.equal(ownership.sourceOwnershipState, "BTR_COMMITTED");
  assert.equal(h.revokedUrls.includes(previousOwner), false);
  h.player.destroy({ resumeNative: false });
  assert.equal(h.revokedUrls.filter((url) => url === previousOwner).length, 1);
  assert.equal(h.createdUrls.length, h.revokedUrls.length);
  assert.equal(h.revokedUrls.length, new Set(h.revokedUrls).size, "every created object URL is revoked exactly once");
  const finalOwnership = h.player.getDebug().handoffOwnership;
  assert.equal(finalOwnership.activeCommittedSessionId, null);
  assert.equal(finalOwnership.pendingSessionId, null);
  assert.equal(finalOwnership.activeObjectUrls, 0);
  assert.equal(finalOwnership.attachedBtrUrls.length, 0);
  assert.equal(finalOwnership.pendingRvfcCallbacks, 0);
  assert.equal(finalOwnership.pendingHandoffWaits, 0);
  assert.equal(finalOwnership.pendingShieldReleases, 0);
  assert.equal(finalOwnership.shieldActive, false);
  assert.equal(h.video.callbacks.size, 0, "destroy cancels every pending video-frame callback");
  assert.equal(h.canvasNodes.filter((canvas) => canvas.isConnected).length, 0, "destroy removes all active handoff shields");
  assert.equal(h.createdUrls.length, 3001);
  console.log("STRESS_RESOURCE_ACCOUNTING " + JSON.stringify({ created: h.createdUrls.length, revoked: h.revokedUrls.length,
    uniqueRevocations: new Set(h.revokedUrls).size, activeUrls: finalOwnership.activeObjectUrls,
    pendingFrames: finalOwnership.pendingRvfcCallbacks, pendingHandoffWaits: finalOwnership.pendingHandoffWaits,
    pendingShields: finalOwnership.pendingShieldReleases, sourceopenWaits: h.player.getDebug().sourceOpen.pendingWaits }));
});

// 0.7.5 direct-production regressions. Lifecycle signals, not sleeps, gate assertions.
async function awaitCommitted(h, id) {
  await waitFor(() => h.player.getDebug().handoffOwnership.activeCommittedSessionId === id);
  assert.equal(h.player.getDebug().handoffOwnership.sourceOwnershipState, 'BTR_COMMITTED');
}
function openLatest(h) {
  const source = h.mediaSources.at(-1); source.readyState = 'open'; source.dispatchEvent(new Event('sourceopen'));
}
function assertOwnerResources(h) {
  const d = h.player.getDebug();
  assert.equal(d.handoffOwnership.activeObjectUrls, 0);
  assert.equal(d.handoffOwnership.pendingSessionId, null);
  assert.equal(d.handoffOwnership.pendingRvfcCallbacks, 0);
  assert.equal(d.sourceOpen.pendingWaits, 0);
  assert.equal(h.createdUrls.length, h.revokedUrls.length);
  assert.equal(new Set(h.revokedUrls).size, h.revokedUrls.length);
  assert.equal(h.deadlineTimers.size, 0);
}
for (const stage of ['sourceopen', 'metadata', 'sidx', 'sourcebuffer', 'restored']) {
  test(`P075 position authority preserves 312 during ${stage} replacement`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true, openMediaSource: stage !== 'sourceopen', metaGateCall: stage === 'metadata' ? 4 : 0,
      sidxGate: stage === 'sidx', appendGate: stage === 'sourcebuffer' });
    t.after(() => { h.releaseMetaGate(); h.releaseSidx(); h.releaseAppend(); h.player.destroy({ resumeNative: false }); });
    await awaitCommitted(h, 1);
    if (stage === 'metadata') await waitFor(() => h.getMetaCallCount() >= 4);
    if (stage === 'sidx') await waitFor(() => h.getMetaCallCount() >= 3);
    if (stage === 'sourcebuffer') await waitFor(() => h.segmentSelectionRecords.length >= 2);
    if (stage === 'restored') await waitFor(() => h.player.getDebug().playbackActivated);
    else assert.equal(h.video.currentTime, 0, 'physical internal-reset window is actually reproduced');
    const a = h.player.getDebug(); assert.equal(a.positionAuthority.time, 312);
    const promise = h.player.updatePlayinfo(playinfoVariant(750));
    await awaitCommitted(h, 2); const b = h.player.getDebug();
    assert.equal(b.nativeHandoff.selectedTime, 312); assert.equal(b.sessionStartTime, 312);
    assert.equal(b.positionAuthority.time, 312); assert.notEqual(b.positionAuthority.generation, a.positionAuthority.generation);
    assert.equal(b.handoffOwnership.pendingSessionId, null);
    if (stage === 'sourceopen') openLatest(h);
    h.releaseMetaGate(); h.releaseSidx(); h.releaseAppend(); await promise;
    await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.currentTime, 312);
    assert.ok(h.segmentSelectionRecords.slice(-2).every(e => e.seconds === 312));
    h.player.destroy({ resumeNative: false }); assertOwnerResources(h);
  });
}
for (const target of [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01, 900]) {
  test(`P075 deliberate seek ${target} overrides 312 during load-reset replacement`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true }); t.after(() => h.player.destroy({ resumeNative: false }));
    await awaitCommitted(h, 1); assert.equal(h.video.currentTime, 0);
    h.video.userSeek(target); assert.equal(h.player.getDebug().positionAuthority.time, target);
    const promise = h.player.updatePlayinfo(playinfoVariant(751));
    await awaitCommitted(h, 2); assert.equal(h.player.getDebug().nativeHandoff.selectedTime, target);
    openLatest(h); await promise; await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.currentTime, target); assert.equal(h.player.getDebug().sessionStartTime, target);
    assert.ok(h.segmentSelectionRecords.slice(0, 2).every(e => e.seconds === target));
  });
}
for (const seek of [false, true]) {
  test(`P075 A B C rapid committed replacement ${seek ? 'with explicit zero seek' : 'without seek'}`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true }); t.after(() => h.player.destroy({ resumeNative: false }));
    await awaitCommitted(h, 1);
    const b = h.player.updatePlayinfo(playinfoVariant(752)); await awaitCommitted(h, 2);
    if (seek) h.video.userSeek(0);
    const c = h.player.updatePlayinfo(playinfoVariant(753)); await awaitCommitted(h, 3);
    assert.equal(h.player.getDebug().sessionStartTime, seek ? 0 : 312);
    openLatest(h); await Promise.all([b, c]); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.currentTime, seek ? 0 : 312);
    h.player.destroy({ resumeNative: false }); assertOwnerResources(h);
  });
}
for (const invalid of [NaN, Infinity, -Infinity, -1]) {
  test(`P075 invalid physical ${invalid} cannot overwrite valid committed authority`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true }); t.after(() => h.player.destroy({ resumeNative: false }));
    await awaitCommitted(h, 1); h.video._currentTime = invalid;
    const b = h.player.updatePlayinfo(playinfoVariant(754)); await awaitCommitted(h, 2);
    assert.equal(h.player.getDebug().sessionStartTime, 312); openLatest(h); await b;
    await waitFor(() => h.player.getDebug().playbackActivated); assert.equal(h.video.currentTime, 312);
  });
}
for (const target of [0, 0.01, 0.25, 0.5, 0.99, 1, 312]) {
  for (const pausedIntent of [false, true]) {
    test(`P075 native hand-back at ${target} preserves ${pausedIntent ? 'Pause' : 'Play'}`, async t => {
      const h = fixture({ currentTime: target, initialTime: target, paused: pausedIntent, initialResume: !pausedIntent,
        rvfc: false, openMediaSource: true, faithfulEvents: true });
      t.after(() => h.player.destroy({ resumeNative: false }));
      await waitFor(() => h.player.getDebug().playbackActivated);
      if (pausedIntent) h.video.pause(); else await h.video.play();
      await Promise.resolve();
      h.player.destroy(); assert.equal(h.video.currentTime, target); assert.equal(h.video.paused, pausedIntent);
      assert.equal(h.createdUrls.length, h.revokedUrls.length);
    });
  }
}
for (const delivery of ['sync', 'deferred', 'discard']) {
  for (const sequence of ['none', 'play-pause', 'play-pause-play', 'pause-play-pause']) {
    test(`P075 ${delivery} internal pause delivery with ${sequence} startup intent`, async t => {
      const h = fixture({ paused: false, initialResume: true, rvfc: false, controlledDeadline: true, faithfulEvents: true, pauseDelivery: delivery });
      t.after(() => h.player.destroy({ resumeNative: false })); await awaitCommitted(h, 1);
      if (sequence !== 'none') for (const action of sequence.split('-')) {
        if (action === 'play') await h.video.play(); else h.video.pause();
        await Promise.resolve();
      }
      h.video.flushPauseEvents(); await Promise.resolve();
      const wanted = sequence === 'none' || sequence.endsWith('play');
      assert.equal(h.player.wantsToPlay(), wanted);
      openLatest(h); await waitFor(() => h.player.getDebug().playbackActivated);
      assert.equal(h.video.paused, !wanted); assert.equal(h.player.wantsToPlay(), wanted);
    });
  }
}
for (const mode of ['immediate', 'delayed', 'just-before-deadline', 'timeout', 'error', 'destroy', 'external', 'superseded', 'stale-timeout', 'stale-destroy']) {
  test(`P075 bounded owned sourceopen ${mode}`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true }); t.after(() => h.player.destroy({ resumeNative: false }));
    await awaitCommitted(h, 1); await waitFor(() => h.player.getDebug().sourceOpen.pendingWaits === 1);
    const old = h.mediaSources[0];
    if (['immediate', 'delayed', 'just-before-deadline'].includes(mode)) {
      if (mode === 'delayed') h.advanceClock(10000);
      if (mode === 'just-before-deadline') h.advanceClock(19999);
      openLatest(h); await waitFor(() => h.player.getDebug().playbackActivated);
      assert.equal(h.player.getDebug().sourceOpen.status, 'OPEN'); assert.equal(h.fatalErrors.length, 0);
    } else if (mode === 'error') {
      old.dispatchEvent(new Event('error')); await waitFor(() => h.fatalErrors.length === 1);
      assert.equal(h.player.getDebug().sourceOpen.status, 'ERROR');
    } else if (mode === 'superseded') {
      const promise = h.player.updatePlayinfo(playinfoVariant(755)); await awaitCommitted(h, 2);
      old.readyState = 'open'; old.dispatchEvent(new Event('sourceopen'));
      assert.equal(old.sourceBuffers.length, 0); openLatest(h); await promise;
      await waitFor(() => h.player.getDebug().playbackActivated);
      assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, 2);
    } else if (mode === 'external') {
      h.video.src = 'https://www.bilibili.com/new-route.mp4'; await Promise.resolve();
      old.readyState = 'open'; old.dispatchEvent(new Event('sourceopen')); await Promise.resolve();
      assert.equal(old.sourceBuffers.length, 0); assert.equal(h.video.src, 'https://www.bilibili.com/new-route.mp4');
      assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, null);
    } else if (['timeout', 'stale-timeout'].includes(mode)) {
      h.expireDeadlines(); await waitFor(() => h.fatalErrors.length === 1);
      assert.equal(h.fatalErrors[0].name, 'TimeoutError'); assert.equal(h.player.getDebug().sourceOpen.status, 'TIMEOUT');
      if (mode === 'stale-timeout') { old.readyState = 'open'; old.dispatchEvent(new Event('sourceopen')); }
      await Promise.resolve(); assert.equal(old.sourceBuffers.length, 0); assert.equal(h.fatalErrors.length, 1);
      assert.equal(h.player.getDebug().handoffOwnership.sourceOwnershipState, 'BTR_COMMITTED');
    } else {
      h.player.destroy({ resumeNative: false }); old.readyState = 'open'; old.dispatchEvent(new Event('sourceopen'));
      assert.equal(old.sourceBuffers.length, 0); assertOwnerResources(h);
    }
    h.player.destroy({ resumeNative: false }); assertOwnerResources(h);
  });
}
test('P075 repeated sourceopen timeouts and route teardown release all resources', async () => {
  let created = 0, revoked = 0;
  for (let i = 0; i < 40; i++) {
    const h = fixture({ rvfc: false, currentTime: 0, controlledDeadline: true });
    try {
      await awaitCommitted(h, 1); await waitFor(() => h.player.getDebug().sourceOpen.pendingWaits === 1);
      if (i % 2) h.player.destroy({ resumeNative: false }); else { h.expireDeadlines(); await waitFor(() => h.fatalErrors.length === 1); h.player.destroy(); }
      h.video.src = `https://www.bilibili.com/route-${i}.mp4`; h.mediaSources[0].dispatchEvent(new Event('sourceopen'));
      assert.equal(h.video.src, `https://www.bilibili.com/route-${i}.mp4`); assertOwnerResources(h); created += h.createdUrls.length; revoked += h.revokedUrls.length;
    } finally { h.player.destroy({ resumeNative: false }); }
  }
  assert.equal(created, 40); assert.equal(revoked, 40);
  console.log('SOURCEOPEN_RESOURCE_ACCOUNTING ' + JSON.stringify({ cycles: 40, timeouts: 20, aborts: 20, created, revoked, remaining: 0 }));
});
for (const variant of ['missing-SIDX', 'SourceBuffer-error', 'zero-duration']) {
  test(`P075 failure cleanup ${variant}`, async t => {
    const h = fixture({ rvfc: false, controlledDeadline: true, openMediaSource: true, missingSidx: variant === 'missing-SIDX',
      sourceBufferError: variant === 'SourceBuffer-error', declaredDuration: variant === 'zero-duration' ? 0 : 1000 });
    t.after(() => h.player.destroy({ resumeNative: false }));
    if (variant === 'zero-duration') { await waitFor(() => h.player.getDebug().playbackActivated); assert.equal(h.player.getDebug().sessionStartTime, 312); }
    else { await waitFor(() => h.fatalErrors.length === 1); assert.equal(h.player.getDebug().playbackActivated, false); }
    h.player.destroy({ resumeNative: false }); assertOwnerResources(h);
  });
}


test('P075 explicit control Pause during internally paused startup remains authoritative', async t => {
  const h = fixture({ paused: false, initialResume: true, rvfc: false, faithfulEvents: true, pauseDelivery: 'deferred', controlledDeadline: true });
  t.after(() => h.player.destroy({ resumeNative: false })); await awaitCommitted(h, 1);
  assert.equal(h.video.paused, true); assert.equal(h.player.wantsToPlay(), true);
  const click = new Event('click'); Object.defineProperty(click, 'target', { value: h.video });
  h.container.dispatchEvent(click); h.video.pause(); // no pause transition/event when already paused
  h.video.flushPauseEvents(); assert.equal(h.player.wantsToPlay(), false);
  openLatest(h); await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.video.paused, true); assert.equal(h.events.filter(e => e === 'play').length, 0);
});
test('P075 delayed internal pause after supersession and destroy cannot change newer source', async t => {
  const h = fixture({ paused: false, initialResume: true, rvfc: false, faithfulEvents: true, pauseDelivery: 'deferred', controlledDeadline: true });
  t.after(() => h.player.destroy({ resumeNative: false })); await awaitCommitted(h, 1);
  const b = h.player.updatePlayinfo(playinfoVariant(756)); await awaitCommitted(h, 2);
  h.video.flushPauseEvents(); assert.equal(h.player.wantsToPlay(), true);
  openLatest(h); await b; await waitFor(() => h.player.getDebug().playbackActivated);
  h.player.destroy({ resumeNative: false }); h.video.src = 'https://www.bilibili.com/next-route.mp4';
  h.video.flushPauseEvents(); assert.equal(h.video.src, 'https://www.bilibili.com/next-route.mp4'); assertOwnerResources(h);
});

for (const explicitPause of [false, true]) {
  test(`P075 cold native autoplay policy ${explicitPause ? 'yielding to explicit Pause' : 'without intervention'}`, async t => {
    const h = fixture({ currentTime: 0, initialTime: 0, paused: true, initialResume: true, rvfc: false, openMediaSource: true, faithfulEvents: true });
    t.after(() => h.player.destroy({ resumeNative: false }));
    if (explicitPause) { const e = new Event('click'); Object.defineProperty(e, 'target', { value: h.video }); h.container.dispatchEvent(e); }
    await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, explicitPause); assert.equal(h.player.wantsToPlay(), !explicitPause);
  });
}

test('P075 real seek to zero is not swallowed by a recent internal sub-second restore', async t => {
 const h = fixture({ currentTime: 0.01, initialTime: 0.01, rvfc: false, openMediaSource: true, faithfulEvents: true });
 t.after(() => h.player.destroy({ resumeNative: false }));
 await waitFor(() => h.player.getDebug().playbackActivated);
 assert.equal(h.video.currentTime, 0.01);
 h.video.userSeek(0);
 assert.equal(h.player.getDebug().positionAuthority.time, 0);
 const b = h.player.updatePlayinfo(playinfoVariant(757)); await awaitCommitted(h, 2); await b;
 await waitFor(() => h.player.getDebug().playbackActivated);
 assert.equal(h.player.getDebug().sessionStartTime, 0); assert.equal(h.video.currentTime, 0);
});
test('P075 superseded sourceopen owner retains a deadline if replacement aborts', async t => {
 const h = fixture({ rvfc: true, controlledDeadline: true }); t.after(() => h.player.destroy({ resumeNative: false }));
 await waitFor(() => h.video.callbacks.size > 0); h.video.fireFrame(312); await awaitCommitted(h, 1);
 await waitFor(() => h.player.getDebug().sourceOpen.pendingWaits === 1);
 const oldUrl = h.video.src;
 const b = h.player.updatePlayinfo(playinfoVariant(758));
 await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId !== null);
 h.video.currentSrc = 'https://www.bilibili.com/external-presentation.mp4'; h.video.fireFrame(312);
 await b;
 assert.equal(h.player.getDebug().handoffOwnership.activeCommittedSessionId, 1);
 h.video.currentSrc = oldUrl;
 assert.equal(h.player.getDebug().sourceOpen.pendingWaits, 0); assert.equal(h.deadlineTimers.size, 1);
 h.expireDeadlines(); await waitFor(() => h.fatalErrors.length === 1);
 assert.equal(h.fatalErrors[0].name, 'TimeoutError');
 h.mediaSources[0].readyState = 'open'; h.mediaSources[0].dispatchEvent(new Event('sourceopen'));
 assert.equal(h.mediaSources[0].sourceBuffers.length, 0);
 h.player.destroy({ resumeNative: false }); assertOwnerResources(h);
});
for (const target of [0, 0.01, 0.25, 0.5, 0.99, 1, 312]) {
 for (const intent of [false, true]) {
  test(`P075 timeout fallback at ${target} preserves ${intent ? 'Play' : 'Pause'}`, async t => {
   const h = fixture({ currentTime: target, initialTime: target, paused: !intent, initialResume: intent, rvfc: false, controlledDeadline: true, createPlayer: false, faithfulEvents: true });
   h.player = h.create({ onFatal(error) { h.fatalErrors.push({ name: error.name }); h.player.destroy(); } });
   t.after(() => h.player.destroy({ resumeNative: false }));
   await awaitCommitted(h, 1); await waitFor(() => h.player.getDebug().sourceOpen.pendingWaits === 1);
   h.expireDeadlines(); await waitFor(() => h.fatalErrors.length === 1);
   assert.equal(h.video.currentTime, target); assert.equal(h.video.paused, !intent); assertOwnerResources(h);
  });
 }
}
for (const target of [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01, 900]) {
 for (const intent of [false, true]) {
  test(`P075 replacement seek ${target} with explicit ${intent ? 'Play' : 'Pause'} intent`, async t => {
   const h = fixture({ paused: false, initialResume: true, rvfc: false, controlledDeadline: true, faithfulEvents: true });
   t.after(() => h.player.destroy({ resumeNative: false })); await awaitCommitted(h, 1);
   h.video.userSeek(target); await h.video.play(); if (!intent) h.video.pause();
   await Promise.resolve(); assert.equal(h.player.wantsToPlay(), intent);
   const b = h.player.updatePlayinfo(playinfoVariant(759)); await awaitCommitted(h, 2);
   const before = h.player.getDebug(); assert.equal(before.nativeHandoff.selectedTime, target);
   assert.equal(before.positionAuthority.time, target); assert.equal(before.handoffOwnership.pendingSessionId, null);
   assert.equal(before.positionAuthority.ownerId, 2); assert.equal(before.resumeWanted, intent);
   openLatest(h); await b; await waitFor(() => h.player.getDebug().playbackActivated);
   assert.equal(h.video.currentTime, target); assert.equal(h.video.paused, !intent);
   assert.ok(h.segmentSelectionRecords.slice(0, 2).every(e => e.seconds === target));
  });
 }
}

// 0.7.6: hold a real production nativeSourceSettled await with no BTR owner.
function settlingFixture(position = 0, options = {}) {
  const h = fixture({ createPlayer: false, currentTime: position, initialTime: position,
    paused: false, initialResume: true, openMediaSource: true, rvfc: false, faithfulEvents: true, ...options });
  const native = new h.context.MediaSource(); native.readyState = 'open';
  native.addSourceBuffer('video/mp4').ranges = [[0, 1000]];
  const nativeUrl = h.context.URL.createObjectURL(native); h.video.src = nativeUrl;
  h.player = h.create(options.playerOptions || {});
  const d = h.player.getDebug();
  assert.equal(d.handoffOwnership.activeCommittedSessionId, null);
  assert.equal(d.handoffOwnership.pendingSessionId, null);
  assert.equal(d.startupHandoffExperiment.nativeSettleWaitCount, 0);
  h.releaseNative = () => { native.sourceBuffers.length = 2; native.sourceBuffers.dispatchEvent(new Event('addsourcebuffer')); };
  ownedFixtures.add(() => h.context.URL.revokeObjectURL(nativeUrl));
  return h;
}
for (const position of [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01, 312]) {
  test(`P076 pre-candidate Pause at ${position} survives native settle and hand-back`, async () => {
    const h = settlingFixture(position);
    h.video.pause();
    assert.equal(h.player.getDebug().playbackIntent.source, 'EXPLICIT_PAUSE');
    assert.equal(h.player.wantsToPlay(), false);
    assert.equal(h.player.getDebug().handoffOwnership.pendingSessionId, null);
    h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, true); assert.equal(h.video.currentTime, position);
    assert.equal(h.player.getDebug().resumeWanted, false);
    h.player.destroy();
    assert.equal(h.video.paused, true); assert.equal(h.video.currentTime, position);
  });
}
for (const sequence of ['Play', 'PlayPause', 'PausePlay']) {
  test(`P076 pre-candidate ${sequence} latest intent wins`, async () => {
    const h = settlingFixture(0.25, { paused: sequence === 'Play' });
    if (sequence === 'PausePlay') h.video.pause();
    await h.video.play();
    if (sequence === 'PlayPause') h.video.pause();
    // play events are asynchronous and observe the actual final media state.
    await Promise.resolve();
    const playing = sequence !== 'PlayPause';
    assert.equal(h.player.getDebug().playbackIntent.source, playing ? 'EXPLICIT_PLAY' : 'EXPLICIT_PAUSE');
    h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, !playing); assert.equal(h.player.wantsToPlay(), playing);
  });
}
for (const autoplay of [true, false]) {
  test(`P076 no explicit action preserves configured autoplay ${autoplay}`, async () => {
    const h = settlingFixture(0, { paused: true, playerOptions: { initialResume: undefined, autoplay } });
    h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, !autoplay);
    assert.equal(h.player.getDebug().playbackIntent.source, 'INITIAL_POLICY');
  });
}
test('P076 source change during settle preserves explicit Pause', async () => {
  const h = settlingFixture(0.5); h.video.pause();
  h.video.src = 'https://www.bilibili.com/new-native.mp4';
  h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.video.paused, true); assert.equal(h.player.wantsToPlay(), false);
});
test('P076 native settle deadline after Pause preserves intent', async () => {
  const h = settlingFixture(0.01); h.video.pause();
  // Exercise the existing one-second settle deadline, not a guessed sleep.
  await waitFor(() => h.player.getDebug().playbackActivated, 1800);
  assert.equal(h.player.getDebug().startupHandoffExperiment.nativeSettleWaitCount, 1);
  assert.equal(h.video.paused, true); assert.equal(h.player.getDebug().playbackIntent.playing, false);
});
test('P076 destroy during settle cannot create or resume a later candidate', async () => {
  const h = settlingFixture(0.99); h.video.pause(); h.player.destroy({ resumeNative: false });
  h.releaseNative(); await Promise.resolve(); await Promise.resolve();
  assert.equal(h.player.getDebug().sessionStarts, 0);
  assert.equal(h.player.getDebug().handoffOwnership.pendingSessionId, null);
  assert.equal(h.video.paused, true); assert.equal(h.player.getDebug().playbackIntent.playing, false);
});
test('P076 pending supersession after pre-candidate Pause inherits player intent', async () => {
  const h = settlingFixture(312, { rvfc: true }); h.video.pause(); h.releaseNative();
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId === 1);
  const replacement = h.player.updatePlayinfo(playinfoVariant(760));
  await waitFor(() => h.player.getDebug().handoffOwnership.pendingSessionId === 2);
  h.video.fireFrame(312); await replacement; await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.video.paused, true); assert.equal(h.player.wantsToPlay(), false);
  assert.equal(h.player.getDebug().playbackIntent.source, 'EXPLICIT_PAUSE');
});
for (const failure of ['assertion', 'wait-timeout']) {
  test(`P076 fixture ${failure} cleanup terminates a failing child`, () => {
    const { spawnSync } = require('node:child_process');
    const prefix = fs.readFileSync(__filename, 'utf8').split('test("01 early zero')[0];
    const fault = failure === 'assertion' ? 'assert.fail("owned-fixture-fault")' : 'await waitFor(() => false, 10)';
    const child = spawnSync(process.execPath, ['-e', prefix + `\ntest('fault', async () => { const h=fixture({rvfc:false,openMediaSource:true}); await waitFor(()=>h.player.getDebug().playbackActivated); ${fault}; });`],
      { cwd: __dirname, encoding: 'utf8', timeout: 5000 });
    assert.equal(child.error, undefined, child.error?.message);
    assert.equal(child.status, 1, child.stdout + child.stderr);
    assert.match(child.stdout + child.stderr, failure === 'assertion' ? /owned-fixture-fault/ : /timed out waiting/);
  });
}
for (const position of [0, 0.01, 0.25, 0.5, 0.99, 1, 1.01, 312]) {
  test(`P076 queued native Pause at ${position} delivered before candidate is retained`, async () => {
    const h = settlingFixture(position, { pauseDelivery: 'deferred' });
    h.video.pause(); assert.equal(h.video.paused, true);
    assert.equal(h.player.getDebug().playbackIntent.source, 'INITIAL_POLICY');
    h.video.flushPauseEvents();
    assert.equal(h.player.getDebug().handoffOwnership.pendingSessionId, null);
    assert.equal(h.player.getDebug().playbackIntent.source, 'EXPLICIT_PAUSE');
    h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, true); assert.equal(h.player.wantsToPlay(), false);
  });
}
for (const control of ['click', 'keydown']) {
  test(`P076 pre-candidate ${control} Pause survives discarded media event`, async () => {
    const h = settlingFixture(0.25, { pauseDelivery: 'deferred' });
    const e = new Event(control);
    if (control === 'click') Object.defineProperty(e, 'target', { value: h.video });
    else Object.defineProperty(e, 'code', { value: 'Space' });
    h.container.dispatchEvent(e); h.video.pause();
    assert.equal(h.player.getDebug().playbackIntent.source, 'EXPLICIT_PAUSE');
    // Never deliver the queued pause; authoritative control intent already exists.
    h.releaseNative(); await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.video.paused, true); assert.equal(h.player.wantsToPlay(), false);
  });
}
test('P076 rejected internal autoplay cannot consume the next genuine Play intent', async () => {
  const h = fixture({ currentTime: 0, initialTime: 0, paused: true, initialResume: true, rvfc: false,
    controlledDeadline: true, faithfulEvents: true });
  await awaitCommitted(h, 1);
  const play = h.video.play.bind(h.video);
  h.video.play = () => Promise.reject(new Error('controlled autoplay rejection'));
  openLatest(h); await waitFor(() => h.player.getDebug().playbackActivated);
  await Promise.resolve(); assert.equal(h.video.paused, true);
  assert.equal(h.player.getDebug().playbackIntent.source, 'INITIAL_POLICY');
  h.video.play = play; await h.video.play(); await Promise.resolve();
  assert.equal(h.player.getDebug().playbackIntent.source, 'EXPLICIT_PLAY');
  assert.equal(h.player.wantsToPlay(), true);
});
