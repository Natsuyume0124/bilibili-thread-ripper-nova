"use strict";
// Deterministic route, startup-race, bounded-rescue and ordered-append tests.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SOURCE = path.join(__dirname, "../src");
function load() {
  const context = vm.createContext({
    URL, AbortController, DOMException, Response, ReadableStream, Headers,
    Uint8Array, Promise, setTimeout, clearTimeout, performance, console, WeakRef,
    Map, Set, WeakMap, Object, Number, Math, Array, Error, JSON, String
  });
  context.globalThis = context;
  context.__now = 1e12;
  vm.runInContext("Date.now=()=>globalThis.__now", context);
  for (const file of ["range-core.js", "cdn-resolver.js", "idm-downloader.js"])
    vm.runInContext(fs.readFileSync(path.join(SOURCE, file), "utf8"), context, { filename: file });
  return { core: context.__BILI_RANGE_CORE__, cdn: context.__BILI_CDN_RESOLVER_FACTORY__, idm: context.__BILI_IDM_DOWNLOADER_FACTORY__, advance: ms => { context.__now += ms; } };
}

const mediaUrl = host => `https://${host}/upgcxcode/00/00/1/1-1-30080.m4s?deadline=1&os=x`;
const ok = (start, end, total) => new Response(new Uint8Array(end - start + 1), {
  status: 206,
  headers: { "Content-Range": `bytes ${start}-${end}/${total}` }
});
const rangeOf = init => {
  const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
  return { start, end, length: end - start + 1 };
};

test("Smart CDN uses region-neutral deterministic cold routes and promotes stable measured ECT over peak Mbps", () => {
  const { core, cdn } = load();
  assert.equal(core.normalizeSettings({}).mode, "smart");
  assert.equal(Object.hasOwn(cdn, "SMART_COLD_START_HOSTS"), false);
  const stable = "upos-sz-mirroraliov.bilivideo.com";
  const spiky = "upos-sz-mirrorhw.bilivideo.com";
  const resolver = cdn.createResolver({ baseUrl: mediaUrl(stable), backupUrl: [mediaUrl(spiky)] }, () => "smart");
  assert.deepEqual(Array.from(resolver.startupCandidates(), url => new URL(url).hostname).slice(0, 4), [
    stable, spiky, "upos-sz-mirrorcosov.bilivideo.com", "cn-hk-eq-01-01.bilivideo.com"
  ]);

  resolver.firstByte(mediaUrl(stable), 120);
  resolver.success(mediaUrl(stable), 50e6, 8e6);
  resolver.firstByte(mediaUrl(spiky), 80);
  resolver.success(mediaUrl(spiky), 500e6, 8e6);
  resolver.failure(mediaUrl(spiky), new DOMException("zero byte timeout", "TimeoutError"), 0);
  assert.ok(resolver.expectedCompletionMs(mediaUrl(stable), 4 * 1024 * 1024, "media")
    < resolver.expectedCompletionMs(mediaUrl(spiky), 4 * 1024 * 1024, "media"));
  assert.ok(resolver.schedulingScore(mediaUrl(stable), 4 * 1024 * 1024)
    > resolver.schedulingScore(mediaUrl(spiky), 4 * 1024 * 1024), "primary assignment uses ECT and reliability, not peak bps alone");
  assert.equal(new URL(resolver.rangeCandidates()[0]).hostname, stable);
  assert.ok(resolver.rangeCandidates().length <= 3, "two measured routes plus at most one exploration route");
  assert.ok(cdn.routeCacheDiagnostics().every(item => !("url" in item) && !("path" in item) && !("query" in item)));
});

test("a fully cold Smart resolver prioritizes the server address then rotates a bounded exploration set", () => {
  const { cdn } = load();
  const original = mediaUrl("video-origin.mountaintoys.cn");
  const resolver = cdn.createResolver({ baseUrl: original }, () => "smart");
  const first = resolver.rangeCandidates().map(url => new URL(url).hostname);
  const second = resolver.rangeCandidates().map(url => new URL(url).hostname);
  assert.equal(first[0], "video-origin.mountaintoys.cn", "the PlayURL server address gets the first cold-start slot");
  assert.ok(first.length <= 4 && second.length <= 4, "cold work remains bounded to four candidates");
  assert.equal(new Set(first.slice(1).concat(second.slice(1))).size, first.length - 1 + second.length - 1,
    "synthetic exploration rotates deterministically instead of repeatedly measuring only the first hosts");
  assert.deepEqual(Array.from(resolver.startupCandidates(), url => new URL(url).hostname).slice(0, 4), [
    "video-origin.mountaintoys.cn", "upos-sz-mirrorcosov.bilivideo.com", "upos-sz-mirroraliov.bilivideo.com", "cn-hk-eq-01-01.bilivideo.com"
  ]);
});

test("short-lived route cache classifies failures, expires, degrades and stays bounded", () => {
  const { cdn, advance } = load();
  let now = 1000;
  const cache = cdn.createRoutePerformanceCache({ now: () => now, maxHosts: 4, ttlMs: 1000 });
  const host = "upos-sz-mirrorali.bilivideo.com";
  cache.failure(host, new DOMException("cancel", "AbortError"), 0);
  cache.failure(host, Object.assign(new Error("403"), { status: 403 }), 0);
  cache.failure(host, Object.assign(new Error("429"), { status: 429 }), 0);
  assert.equal(cache.read(host), null, "cancellation, signed-address 403 and pushback do not poison host health");
  cache.ttfb(host, 200);
  cache.success(host, { bps: 30e6, bytes: 1024 * 1024 });
  cache.failure(host, new DOMException("zero byte timeout", "TimeoutError"), 0);
  cache.failure(host, new DOMException("mid transfer stop", "TimeoutError"), 64 * 1024);
  const item = cache.read(host);
  assert.ok(item.zeroByteFailureRate > 0);
  assert.ok(item.midTransferStallRate > 0);
  assert.equal(item.host, host);
  assert.ok(!("path" in item) && !("query" in item) && !("url" in item));
  const confidence = item.confidence;
  cache.degrade(0.5);
  assert.ok(cache.read(host).confidence < confidence);
  for (let index = 0; index < 10; index += 1) cache.success(`route${index}.bilivideo.com`, { bps: 1e6, bytes: 65536 });
  assert.ok(cache.size <= 4);
  now += 1001;
  assert.equal(cache.read(host), null, "expired route measurements are removed");
  advance(1);
});

test("Range mismatch is banned for the failing host/address pair without poisoning the host cache", () => {
  const { cdn } = load();
  const failingHost = "upos-sz-mirrorali.bilivideo.com";
  const workingHost = "upos-sz-mirrorhw.bilivideo.com";
  const badAddress = mediaUrl(failingHost);
  const otherAddressOnSameHost = badAddress.replace("1-1-30080", "1-1-30280");
  const sameAddressOnOtherHost = mediaUrl(workingHost);
  const bans = cdn.createBanList();
  const cache = cdn.createRoutePerformanceCache();
  bans.success(otherAddressOnSameHost);
  bans.success(sameAddressOnOtherHost);
  const mismatch = Object.assign(new Error("Range mismatch"), { status: 206, rangeMismatch: true });
  bans.record(badAddress, 0, mismatch);
  bans.record(badAddress, 0, mismatch);
  cache.failure(failingHost, mismatch, 0);
  assert.equal(bans.allowsNode(badAddress), true);
  assert.equal(bans.allowsAddress(badAddress), true);
  assert.equal(bans.allows(badAddress), false, "only the proven failing pair is rejected");
  assert.equal(cache.read(failingHost), null, "an address correctness failure is not a host health sample");
});

test("META has its own timeout profile and a 200 ms route wins without waiting for a dead first candidate", { timeout: 5000 }, async () => {
  const { core, idm } = load();
  const media = core.normalizeSettings({});
  const meta = idm.timeoutProfile(media, "meta");
  assert.deepEqual([meta.firstByteTimeoutMs, meta.stallTimeoutMs, meta.attemptTimeoutMs], [2200, 1800, 5000]);
  assert.deepEqual([media.firstByteTimeoutMs, media.stallTimeoutMs, media.attemptTimeoutMs], [5500, 4000, 15000]);

  const first = "upos-sz-mirroraliov.bilivideo.com";
  const second = "upos-sz-mirrorhw.bilivideo.com";
  const candidates = [first, second, "upos-sz-mirrorali.bilivideo.com", "upos-sz-mirrorcosov.bilivideo.com", "upos-sz-mirrorbos.bilivideo.com"].map(mediaUrl);
  const started = [];
  const resolver = {
    startupCandidates: () => candidates,
    urls: () => candidates,
    ordered: () => candidates,
    allows: () => true,
    firstByte() {}, success() {}, failure() {}
  };
  const downloader = idm.createDownloader({
    getSettings: () => ({ concurrency: 4, mode: "smart" }),
    nativeFetch(url, init) {
      const host = new URL(url).hostname;
      started.push({ host, at: performance.now() });
      if (host === first) return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
      return Promise.resolve(ok(0, 16383, 32768));
    }
  });
  const at = performance.now();
  const result = await downloader.downloadRange({ start: 0, end: 16383, length: 16384 }, resolver, { kind: "meta" });
  assert.ok(performance.now() - at < 700, "the first 5.5 s media timeout is not used for metadata");
  assert.equal(new URL(result.hosts[0] ? `https://${result.hosts[0]}` : candidates[1]).hostname, second);
  assert.ok(started.some(item => item.host === second));
  assert.ok(started.every(item => item.host !== candidates[4].split("/")[2]), "the race is bounded to four candidates");
  const race = downloader.getDiagnostics().lastStartupMetaRace;
  assert.equal(race.winnerHost, second);
  assert.ok(race.winnerLatencyMs < 700);
  assert.equal(race.candidateCount, 4);
});

test("startup meta candidates are staggered and the fourth candidate is the hard race limit", { timeout: 5000 }, async () => {
  const { idm } = load();
  const hosts = ["upos-sz-mirroraliov", "upos-sz-mirrorhw", "upos-sz-mirrorali", "upos-sz-mirrorcosov", "upos-sz-mirrorbos"].map(name => `${name}.bilivideo.com`);
  const candidates = hosts.map(mediaUrl);
  const started = [];
  const resolver = { startupCandidates: () => candidates, urls: () => candidates, ordered: () => candidates, allows: () => true, firstByte() {}, success() {}, failure() {} };
  const downloader = idm.createDownloader({ getSettings: () => ({ concurrency: 4 }), nativeFetch(url, init) {
    const host = new URL(url).hostname;
    started.push({ host, at: performance.now() });
    if (host === hosts[3]) return Promise.resolve(ok(0, 1023, 4096));
    return Promise.resolve(new Response("", { status: 503 }));
  } });
  const before = performance.now();
  await downloader.downloadRange({ start: 0, end: 1023, length: 1024 }, resolver, { kind: "meta" });
  assert.equal(started.length, 4);
  assert.ok(started[3].at - started[0].at >= 550, "candidate four starts only after the earlier routes are still pending/failed");
  assert.ok(performance.now() - before < 1500);
  assert.ok(!started.some(item => item.host === hosts[4]));
});

test("HOL gap rescue promotes the missing ordered piece and still appends bytes in order", { timeout: 5000 }, async () => {
  const { idm } = load();
  const hosts = ["upos-sz-mirrorali.bilivideo.com", "upos-sz-mirrorhw.bilivideo.com"];
  const base = 512 * 1024;
  const starts = [];
  const resolver = {
    urls: () => hosts.map(mediaUrl),
    rangeCandidates: () => hosts.map(mediaUrl),
    rescueCandidates: () => hosts.map(mediaUrl),
    ordered: () => hosts.map(mediaUrl),
    allows: () => true, speed: () => 0, firstByte() {}, success() {}, failure() {}
  };
  const downloader = idm.createDownloader({ getSettings: () => ({ concurrency: 4, minChunkBytes: 64 * 1024, hedgeDelayMs: 900 }), nativeFetch(url, init) {
    const { start, end } = rangeOf(init);
    const host = new URL(url).hostname;
    starts.push({ start, host, at: performance.now() });
    const pieceIndex = Math.floor(start / (base / 4));
    if (pieceIndex === 1 && starts.filter(item => item.start === start).length === 1) {
      return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
    }
    return Promise.resolve(ok(start, end, base));
  } });
  const appended = [];
  const startedAt = performance.now();
  const result = await downloader.downloadRange({ start: 0, end: base - 1, length: base }, resolver, {
    kind: "video", parallel: true,
    onOrderedChunk: async (_bytes, piece) => { appended.push(piece.index); }
  });
  assert.equal(result.streamed, true);
  assert.deepEqual(appended, [0, 1, 2, 3]);
  const headAttempts = starts.filter(item => item.start === base / 4);
  assert.ok(headAttempts.length >= 2);
  assert.ok(headAttempts[1].at - startedAt < 700, "HOL rescue starts before the normal 900 ms hedge delay");
  const metrics = downloader.getDiagnostics();
  assert.equal(metrics.holGapEvents, 1);
  assert.equal(metrics.holGapRescues, 1);
  assert.equal(metrics.hedgeWon, 1);
  assert.ok(metrics.holGapSavedMs > 0);
});

test("progressive out-of-order work reserves at most the 7 MiB scheduling watermark", { timeout: 8000 }, async () => {
  const { idm } = load();
  const hosts = ["upos-sz-mirrorali.bilivideo.com", "upos-sz-mirrorhw.bilivideo.com"];
  const headBytes = 64 * 1024, segmentBytes = 1024 * 1024;
  const starts = [];
  const perRange = new Map();
  const resolver = {
    urls: () => hosts.map(mediaUrl), rangeCandidates: () => hosts.map(mediaUrl),
    rescueCandidates: () => hosts.map(mediaUrl), ordered: () => hosts.map(mediaUrl),
    allows: () => true, speed: () => 0, firstByte() {}, success() {}, failure() {}
  };
  const downloader = idm.createDownloader({ getSettings: () => ({ concurrency: 32, minChunkBytes: 64 * 1024 }), nativeFetch(url, init) {
    const { start, end } = rangeOf(init);
    starts.push({ start, host: new URL(url).hostname, at: performance.now() });
    if (start === headBytes) {
      const count = (perRange.get(start) || 0) + 1;
      perRange.set(start, count);
      if (count === 1) return new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }));
      return Promise.resolve(ok(start, end, 32 * 1024 * 1024));
    }
    if (start === 0) return Promise.resolve(ok(start, end, 32 * 1024 * 1024));
    return new Promise((resolve) => setTimeout(() => resolve(ok(start, end, 32 * 1024 * 1024)), 150));
  } });
  const pending = downloader.downloadRange({ start: 0, end: 24 * 1024 * 1024, length: 24 * 1024 * 1024 + 1 }, resolver, {
    kind: "video", parallel: true, startup: true, onOrderedChunk: async () => {}
  });
  await new Promise((resolve) => setTimeout(resolve, 70));
  const laterStarted = starts.filter((item) => item.start > 0).length;
  assert.ok(laterStarted <= 8, `one missing head plus at most seven 1 MiB out-of-order reservations; got ${laterStarted}`);
  const result = await pending;
  assert.equal(result.streamed, true);
});

test("last-chance original resumes after the verified 700 KiB prefix instead of downloading the whole piece", { timeout: 8000 }, async () => {
  const { idm } = load();
  const synthetic = "upos-sz-mirrorali.bilivideo.com";
  const original = "upos-sz-mirrorhw.bilivideo.com";
  const length = 1024 * 1024;
  const prefixBytes = 700 * 1024;
  const requests = [];
  const resolver = {
    urls: () => [mediaUrl(synthetic)],
    rangeCandidates: () => [mediaUrl(synthetic)],
    rescueCandidates: () => [mediaUrl(synthetic)],
    originalCandidates: () => [mediaUrl(original)],
    ordered: () => [mediaUrl(synthetic)],
    allows: () => true, speed: () => 0, firstByte() {}, success() {}, failure() {}
  };
  const downloader = idm.createDownloader({ getSettings: () => ({ concurrency: 1, minChunkBytes: 64 * 1024 }), nativeFetch(url, init) {
    const host = new URL(url).hostname;
    const { start, end } = rangeOf(init);
    requests.push({ host, start, end });
    if (host === original) return Promise.resolve(ok(start, end, length));
    const partialLength = Math.min(prefixBytes, end - start + 1);
    return Promise.resolve(new Response(new ReadableStream({ start(controller) {
      controller.enqueue(new Uint8Array(partialLength));
      // Let reader.read() observe the queued bytes before this deterministic stall.
      setTimeout(() => controller.error(new DOMException("mid-transfer stall", "TimeoutError")), 5);
    } }), { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${length}` } }));
  } });
  const result = await downloader.downloadRange({ start: 0, end: length - 1, length }, resolver, { kind: "video", parallel: false });
  assert.equal(result.bytes.byteLength, length);
  const rescue = requests.filter(item => item.host === original);
  assert.equal(rescue.length, 1);
  assert.equal(rescue[0].start, prefixBytes);
  assert.equal(rescue[0].end, length - 1);
  const metrics = downloader.getDiagnostics();
  assert.equal(metrics.lastChanceOriginalAttempts, 1);
  assert.equal(metrics.lastChanceOriginalSuccesses, 1);
});
