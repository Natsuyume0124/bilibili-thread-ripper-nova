"use strict";
// From an outside review of 0.7.0 (2026-12-09). Its range-wide 25 s budget, which counted queue
// time and failed whole ranges still downloading at full link speed, was not adopted in 0.7.3; the
// tests that required it are left out. The per-request first-byte, stall and attempt timeouts remain.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const urls = Array.from({ length: 8 }, (_, i) => `https://test${i}.bilivideo.com/file.m4s`);
const range = (start, length) => ({ start, length, end: start + length - 1 });
const resolver = (list = urls) => ({
  urls: () => list, rangeCandidates: () => list.slice(0, 4), rescueCandidates: () => list,
  ordered: () => list, allows: () => true, speed: () => 0, success() {}, failure() {}, firstByte() {}
});
const original = process.env.BTR_TRANSPORT_BUNDLE && fs.readFileSync(process.env.BTR_TRANSPORT_BUNDLE, "utf8");
function source(file) {
  if (!original) return fs.readFileSync(path.join(__dirname, "../../src", file), "utf8");
  const marker = `/* src/${file} */`, end = "\n})(globalThis);";
  const start = original.indexOf(marker), stop = original.indexOf(end, start);
  assert.ok(start >= 0 && stop > start, file);
  return original.slice(start + marker.length, stop + end.length);
}

async function flush() { for (let i = 0; i < 80; i++) await Promise.resolve(); }
function clock() {
  let now = 0, sequence = 0;
  const timers = new Map();
  function set(fn, delay) {
    const id = ++sequence;
    timers.set(id, { at: now + delay, fn });
    return id;
  }
  function next() {
    const [id, timer] = [...timers].sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] || [];
    assert.ok(timer, "operation is pending without a timer");
    now = timer.at;
    timers.delete(id);
    timer.fn();
  }
  return { now: () => now, set, clear: id => timers.delete(id), timers,
    advanceIdle(ms) { assert.equal(timers.size, 0); now += ms; },
    async finish(promise) {
      let settled = false;
      promise.then(() => { settled = true; }, () => { settled = true; });
      for (let steps = 0; steps < 12000; steps++) {
        await flush();
        if (settled) return promise;
        next();
      }
      throw new Error("timer step limit reached");
    }
  };
}
function load(c, extra = {}, compat = false) {
  const ctx = vm.createContext({ URL, Uint8Array, ArrayBuffer, AbortController, DOMException, Error,
    Request, Response, Headers, ReadableStream, Event, performance: { now: c.now }, setTimeout: c.set,
    clearTimeout: c.clear, queueMicrotask, Date: class extends Date { static now() { return c.now(); } },
    location: { href: "https://www.bilibili.com/video/test" }, ...extra });
  for (const file of ["range-core.js", "cdn-resolver.js", "idm-downloader.js", ...(compat ? ["native-range-transport.js"] : [])]) {
    vm.runInContext(source(file), ctx, { filename: file });
  }
  return ctx;
}
function noLeaks(ctx, downloader, c) {
  const diag = downloader.getDiagnostics();
  assert.deepEqual([diag.active, diag.queued, diag.memory.resumePrefixBytes, diag.memory.hedgeLiveBytes,
    diag.memory.outOfOrderBytes, ctx.__BILI_RANGE_CORE__.pieceBufferMemory().activeAssemblyBytes, c.timers.size],
    [0, 0, 0, 0, 0, 0, 0]);
}
function readRange(init) { return new Headers(init.headers).get("Range").slice(6).split("-").map(Number); }
function response(init, body) {
  const [start, end] = readRange(init);
  return new Response(body ?? new Uint8Array(end - start + 1), { status: 206,
    headers: { "Content-Range": `bytes ${start}-${end}/10485760` } });
}
function wait(c, ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = c.set(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    function abort() { c.clear(timer); reject(signal.reason); }
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  });
}
function dripping(c, init, finishAt = Infinity) {
  const [start, end] = readRange(init);
  let timer, sent = 0;
  return response(init, new ReadableStream({
    start(controller) {
      const tick = () => {
        if (c.now() >= finishAt) { controller.enqueue(new Uint8Array(end - start + 1 - sent)); controller.close(); return; }
        controller.enqueue(new Uint8Array(1));
        sent++;
        timer = c.set(tick, Math.min(3000, finishAt - c.now()));
      };
      tick();
    },
    cancel() { c.clear(timer); }
  }));
}
const downloader = (ctx, fetch) => ctx.__BILI_IDM_DOWNLOADER_FACTORY__.createDownloader({
  getSettings: () => ({ concurrency: 8 }), nativeFetch: fetch
});

test("F04 external abort cancels readers, queued twins and timers, preserving caller reason", async () => {
  const c = clock(), ctx = load(c), owner = new AbortController(), reason = new DOMException("seek", "AbortError");
  const d = downloader(ctx, async (url, init) => dripping(c, init));
  const jobs = Array.from({ length: 3 }, (_, i) => d.downloadRange(range(i * 4096, 1024), resolver(),
    { kind: "video", parallel: false, signal: owner.signal }));
  c.set(() => owner.abort(reason), 2500);
  const results = await c.finish(Promise.allSettled(jobs));
  assert.ok(results.every(item => item.reason === reason));
  assert.equal(c.now(), 2500);
  noLeaks(ctx, d, c);
});

test("F04 final ordered consumer can complete after 25 s once all transport bytes are verified", async () => {
  for (const startup of [false, true]) {
    const c = clock(), ctx = load(c);
    const d = downloader(ctx, async (url, init) => response(init));
    let count = 0;
    const result = await c.finish(d.downloadRange(range(0, 1024), resolver(), { kind: "video", startup,
      onOrderedChunk() { count++; return new Promise(resolve => c.set(resolve, 30000)); } }));
    assert.equal(count, 1);
    assert.equal(result.byteLength, 1024);
    assert.equal(c.now(), 30000);
    noLeaks(ctx, d, c);
  }
});

test("F07 headers, short successes and stale EWMAs cannot revive independent measurements", () => {
  const c = clock(), ctx = load(c);
  const api = ctx.__BILI_CDN_RESOLVER_FACTORY__, origin = urls[0];
  const r = api.createResolver({ baseUrl: origin }, () => "smart");
  const metrics = () => r.status().find(row => row.host === new URL(origin).hostname);
  c.advanceIdle(1000);
  r.success(origin, 1e6, 65536);
  r.firstByte(origin, 500);
  assert.equal(r.speed(origin), 1e6);
  c.advanceIdle(90000);
  r.firstByte(origin, 100);
  r.success(origin, 0, 64);
  assert.equal(r.speed(origin), 0);
  assert.equal(metrics().bps, 0);
  assert.equal(metrics().ttfb, 100);
  assert.equal(api.routeCacheDiagnostics()[0].bpsEwma, 0);
  r.success(origin, 100000, 65536);
  assert.equal(r.speed(origin), 100000);
  c.advanceIdle(90000);
  r.sample(origin, 200000);
  assert.equal(metrics().ttfb, 0);
  assert.equal(metrics().bps, 200000);
});

test("F09 cold probe race retains all bytes and reports only probe starts, wins and losses", async t => {
  const c = clock(), ctx = load(c), ranges = [];
  const d = downloader(ctx, async (url, init) => {
    ranges.push(readRange(init));
    await wait(c, 30, init.signal);
    return response(init);
  });
  const output = [];
  const actual = ctx.__BILI_CDN_RESOLVER_FACTORY__.createResolver({ baseUrl: urls[0] }, () => "smart");
  const result = await c.finish(d.downloadRange(range(0, 262144), actual, { kind: "video", startup: true,
    onOrderedChunk(bytes) { output.push(bytes.length); } }));
  const diag = d.getDiagnostics();
  t.diagnostic(JSON.stringify({ requests: ranges.length, probeStarted: diag.probeStarted, probeWon: diag.probeWon,
    probeLost: diag.probeLost, hedgeStarted: diag.hedgeStarted, hedgeLost: diag.hedgeLost }));
  assert.equal(result.byteLength, output.reduce((s, n) => s + n, 0));
  assert.equal(ranges.filter(([start, end]) => !start && end === 65535).length, 8);
  assert.deepEqual([diag.hedgeStarted, diag.hedgeLost, diag.hedgeWon, diag.hedgeBytesWasted, diag.hedgeHosts.length], [0, 0, 0, 0, 0]);
  assert.deepEqual([diag.probeStarted, diag.probeWon, diag.probeLost, diag.probeCanceled], [8, 1, 7, 0]);
  noLeaks(ctx, d, c);
});

function compatFixture(c) {
  class Xhr {
    open() {} send() {} abort() {} setRequestHeader() {} getResponseHeader() {} getAllResponseHeaders() {}
  }
  const starts = [], probeOffsets = [];
  const video = Object.assign(new EventTarget(), {
    currentTime: 9, readyState: 3, paused: false, ended: false, playbackRate: 2,
    buffered: { length: 1, start: () => 0, end: () => 19 }, requestVideoFrameCallback() {}
  });
  const dash = { getVideoElement: () => video, getQualityFor: () => 80, on() {}, off() {} };
  const wrapper = { getCorePlayer: () => dash, fire() {}, getQualityChangedData() {} };
  const ctx = load(c, {
    player: { __core: () => wrapper }, XMLHttpRequest: Xhr,
    fetch: async (url, init) => {
      if (starts.at(-1)?.probe) probeOffsets.push(readRange(init)[0]);
      await wait(c, 30, init.signal);
      const [start, end] = readRange(init);
      return response(init, Uint8Array.from({ length: end - start + 1 }, (_, i) => (i + start) % 251));
    }
  }, true);
  const reps = [80, 64].map(id => ({
    id, baseUrl: `https://test0.bilivideo.com/${id}.m4s?sig=a`, codecs: "avc1",
    segmentBase: { Initialization: "0-31", indexRange: "32-63" }
  }));
  const player = ctx.__BILI_NATIVE_RANGE_PLAYER_FACTORY__.createNativePlayer({
    container: { querySelector: () => video }, getSettings: () => ({ enabled: true, concurrency: 8 }),
    playinfo: { dash: { video: reps } }, onTransfer(event) { if (event.phase === "start") starts.push(event); }
  });
  async function request(rep, start, length, query) {
    const url = query ? rep.baseUrl.replace("sig=a", query) : rep.baseUrl;
    const res = await ctx.fetch(url, { headers: { Range: `bytes=${start}-${start + length - 1}` } });
    const bytes = new Uint8Array(await res.arrayBuffer());
    assert.equal(bytes.length, length);
    assert.ok(bytes.every((value, i) => value === (start + i) % 251));
  }
  return { player, starts, reps, request, video, ctx, probeOffsets };
}

test("F05 compat media coalesces cold probes; later ranges stay warm until seek, rendition change or idle expiry", async t => {
  const c = clock(), f = compatFixture(c), [a, b] = f.reps;
  const probes = () => f.starts.filter(row => row.probe).length;
  const req = (rep, start, query) => f.request(rep, start, 262144, query);
  try {
    await c.finish(Promise.all([req(a, 64), req(a, 262208)]));
    const afterConcurrent = probes();
    assert.ok(afterConcurrent > 0 && afterConcurrent <= 8);
    assert.deepEqual([...new Set(f.probeOffsets)], [64], "two simultaneous cold ranges share one probe reservation");
    await c.finish(req(a, 524352, "sig=b"));
    assert.equal(probes(), afterConcurrent, "signed URL rotation retains the same rendition");
    const nativeDeadline = f.starts.find(row => !row.probe && row.deadlineAt != null);
    assert.ok(nativeDeadline && nativeDeadline.deadlineAt >= 5000 && nativeDeadline.deadlineAt < 5300,
      "10 s actual buffered at playbackRate=2 becomes a 5 s scheduling deadline");
    f.video.dispatchEvent(new Event("seeking"));
    await c.finish(req(a, 786496));
    assert.ok(probes() > afterConcurrent);
    const afterSeek = probes();
    await c.finish(req(b, 64));
    assert.ok(probes() > afterSeek);
    const afterSwitch = probes();
    await c.finish(req(b, 262208));
    assert.equal(probes(), afterSwitch);
    c.advanceIdle(90000);
    await c.finish(req(b, 524352));
    assert.ok(probes() > afterSwitch);
    t.diagnostic(JSON.stringify({ afterConcurrent, afterSeek, afterSwitch, afterIdle: probes() }));
  } finally { f.player.destroy(); }
  assert.equal(c.timers.size, 0);
  assert.equal(f.ctx.__BILI_RANGE_CORE__.pieceBufferMemory().activeAssemblyBytes, 0);
});

test("F05 compat declared init+index is a metadata race and leaves first media startup available", async () => {
  const c = clock(), f = compatFixture(c);
  try {
    await c.finish(f.request(f.reps[0], 0, 64));
    assert.ok(f.starts.some(row => row.startupMeta));
    assert.equal(f.starts.filter(row => row.probe).length, 0);
    await c.finish(f.request(f.reps[0], 64, 262144));
    assert.equal(f.starts.filter(row => row.probe).length, 8);
  } finally { f.player.destroy(); }
});

test("F09 real hedge resumes verified prefix, wins and keeps the primary out of per-host hedge losses", async () => {
  const c = clock(), ctx = load(c), size = 131072, prefix = size / 2, calls = [];
  const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
  const d = downloader(ctx, async (url, init) => {
    const [start, end] = readRange(init);
    calls.push([url, start, end]);
    return response(init, url === urls[0]
      ? new ReadableStream({ start(writer) { writer.enqueue(bytes.subarray(0, prefix)); } })
      : bytes.subarray(start, end + 1));
  });
  const result = await c.finish(d.downloadRange(range(0, size), resolver(urls.slice(0, 2)),
    { kind: "video", maxConcurrency: 1 }));
  assert.deepEqual(result.bytes, bytes);
  assert.deepEqual(calls, [[urls[0], 0, size - 1], [urls[1], prefix, size - 1]]);
  const diag = d.getDiagnostics();
  assert.deepEqual([diag.hedgeStarted, diag.hedgeWon, diag.hedgeLost, diag.hedgeBytesUseful, diag.hedgeBytesWasted],
    [1, 1, 0, size - prefix, 0]);
  assert.deepEqual(Array.from(diag.hedgeHosts, item => [item.host, item.starts, item.wins, item.losses]),
    [[new URL(urls[1]).hostname, 1, 1, 0]]);
  noLeaks(ctx, d, c);
});

// 0.7.3 review of F07: speed and first-byte freshness are kept apart, but a node that answered
// and then stalled must not count as never tried. Treated as unmeasured, it took the
// exploration place in every segment; the simulated "one node stops mid-transfer" download
// lost about 10%.
test("a node that answers and then stalls stays among the measured, while a silent node is still explored", () => {
  const context = vm.createContext({ URL, Date, console });
  context.globalThis = context;
  for (const file of ["range-core.js", "cdn-resolver.js"]) vm.runInContext(source(file), context, { filename: file });
  const hosts = Array.from({ length: 8 }, (_, i) => `https://upos-check${i}.bilivideo.com/media.m4s`);
  const resolver = context.__BILI_CDN_RESOLVER_FACTORY__.createResolver({ baseUrl: hosts[0], backupUrl: hosts.slice(1) }, () => "mainland");
  resolver.rangeCandidates();
  const all = resolver.urls();
  const [stalled, silent] = [all[1], all[2]];
  for (const url of all) {
    if (url === silent) continue;
    resolver.firstByte(url, 80);
    if (url !== stalled) resolver.success(url, 2e6, 1 << 20);
  }
  assert.equal(resolver.speed(stalled), 0, "a first byte gives no speed");
  let stalledPicks = 0, silentPicks = 0;
  for (let round = 0; round < 20; round += 1) {
    const picked = resolver.rangeCandidates();
    if (picked.includes(stalled)) stalledPicks += 1;
    if (picked.includes(silent)) silentPicks += 1;
  }
  assert.equal(stalledPicks, 0, "the stalling node is not explored again and again");
  assert.ok(silentPicks > 0, "a node that never answered still gets tried");
});
