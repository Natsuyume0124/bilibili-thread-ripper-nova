"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const pageHook = fs.readFileSync(path.join(root, "src/page-hook.js"), "utf8");
assert.equal(pageHook.includes("runMissingPlayerBootstrap"), true, "missing native player must enter the Region bootstrap path instead of polling forever");
const context = vm.createContext({ URL, URLSearchParams, AbortController, DOMException, Object, Map, Set, Error, TypeError, String, Number, Boolean, Array, RegExp, Promise });
context.globalThis = context;
vm.runInContext(fs.readFileSync(path.join(root, "src/region-resolver.js"), "utf8"), context);
const region = context.__BTR_REGION_RESOLVER__;

function response(payload, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => payload };
}

async function main() {
  const ugc = region.parseContentIdentity("https://www.bilibili.com/video/BV1abc123?p=2&cid=42");
  assert.equal(ugc.family, "ugc");
  assert.equal(ugc.bvid, "BV1abc123");
  assert.equal(ugc.part, 2);
  assert.equal(ugc.cid, 42);
  assert.equal(region.parseContentIdentity("https://www.bilibili.com/video/av123").aid, 123);

  const episode = region.parseContentIdentity("https://www.bilibili.com/bangumi/play/ep987");
  const season = region.parseContentIdentity("https://www.bilibili.com/bangumi/play/ss654");
  assert.equal(episode.family, "pgc");
  assert.equal(episode.epId, 987);
  assert.equal(season.seasonId, 654);

  const calls = [];
  const stages = [];
  const metadataIdentity = { ...ugc, cid: 0 };
  const resolved = await region.resolveUgcPlayinfo(metadataIdentity, {
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (calls.length === 1) return response({ code: 0, data: { bvid: ugc.bvid, aid: 123, pages: [{ cid: 41 }, { cid: 42 }] } });
      return response({ code: 0, data: { dash: { video: [{ id: 80, baseUrl: "https://cdn.example/video.m4s" }], audio: [] } } });
    },
    onStage: (stage) => stages.push(stage)
  });
  assert.equal(resolved.cid, 42);
  assert.deepEqual(calls.map((call) => new URL(call.url).pathname), ["/x/web-interface/view", "/x/player/playurl"]);
  assert.ok(calls.every((call) => call.options.credentials === "include"));
  assert.deepEqual(stages, ["RESOLVING_METADATA", "FETCHING_PLAYINFO", "VALIDATING"]);

  let fetchCount = 0;
  const off = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "off", playerAvailable: false,
    resolvePlayinfo: async () => { fetchCount += 1; }, onState() {}
  });
  assert.equal(off.state, "OFF");
  assert.equal(fetchCount, 0, "Region off never starts bootstrap requests");

  const native = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "hkmt", playerAvailable: true,
    resolvePlayinfo: async () => { fetchCount += 1; }, onState() {}
  });
  assert.equal(native.state, "NATIVE_FLOW");
  assert.equal(fetchCount, 0, "an existing native player keeps the normal path");

  let outcome = "";
  const states = [];
  const booted = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "mainland", playerAvailable: false,
    isCurrent: () => true,
    resolvePlayinfo: async (_identity, { onStage }) => {
      onStage("RESOLVING_METADATA");
      onStage("FETCHING_PLAYINFO");
      return resolved;
    },
    onState: (state) => states.push(state),
    onUnlocked: (result) => { outcome = result.cid === 42 ? "FULL_MOUNT" : "bad"; }
  });
  assert.equal(booted.state, "UNLOCKED");
  assert.equal(outcome, "FULL_MOUNT");
  assert.deepEqual(states, ["DISCOVERING", "RESOLVING_METADATA", "FETCHING_PLAYINFO", "VALIDATING", "UNLOCKED"]);

  let staleMounts = 0;
  const stale = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "mainland", playerAvailable: false,
    isCurrent: () => false,
    resolvePlayinfo: async () => resolved,
    onState() {},
    onUnlocked: () => { staleMounts += 1; }
  });
  assert.equal(stale.state, "STALE");
  assert.equal(staleMounts, 0, "stale metadata/playinfo cannot create an old playback mount");

  const oldRegion = new AbortController();
  const switching = region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "mainland", playerAvailable: false,
    signal: oldRegion.signal,
    isCurrent: () => oldRegion.signal.aborted === false,
    resolvePlayinfo: (_identity, { signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason || new DOMException("aborted", "AbortError")), { once: true });
    }),
    onState() {}, onUnlocked() {}
  });
  oldRegion.abort(new DOMException("mainland → hkmt", "AbortError"));
  assert.equal((await switching).state, "STALE", "mode change aborts the old Region generation");

  let currentKey = "A";
  let spaMounts = 0;
  const spa = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "hkmt", playerAvailable: false,
    isCurrent: () => currentKey === "A",
    resolvePlayinfo: async () => { currentKey = "B"; return resolved; },
    onState() {}, onUnlocked: () => { spaMounts += 1; }
  });
  assert.equal(spa.state, "STALE");
  assert.equal(spaMounts, 0, "SPA A→B rejects A's late result");

  for (const [message, expected] of [
    ["視頻不存在或已下架", "REMOVED_OR_UNAVAILABLE"],
    ["您所在地区不可观看", "GEO_BLOCKED"],
    ["请先登录", "LOGIN_REQUIRED"],
    ["需要大会员", "ENTITLEMENT_REQUIRED"]
  ]) assert.equal(region.classifyFailure(new Error(message)), expected);
  assert.notEqual(region.classifyFailure(new Error("視頻不存在或已下架")), "GEO_BLOCKED");
  assert.equal(region.classifyFailure(new TypeError("Failed to fetch")), "NETWORK_ERROR");
  await assert.rejects(
    region.resolveUgcPlayinfo({ ...ugc, cid: 0 }, { fetch: async () => response({ code: -404, message: "稿件不可见" }) }),
    (error) => error.regionClass === "REMOVED_OR_UNAVAILABLE"
  );

  const pgc = await region.runMissingPlayerBootstrap({
    identity: episode, regionMode: "hkmt", playerAvailable: false,
    resolvePlayinfo: async () => { throw new Error("PGC must not use UGC resolver"); }, onState() {}
  });
  assert.equal(pgc.state, "UNSUPPORTED_PGC");

  const unavailable = await region.runMissingPlayerBootstrap({
    identity: ugc, regionMode: "hkmt", playerAvailable: false,
    resolvePlayinfo: async () => { throw new Error("playinfo unavailable"); }, onState() {}
  });
  assert.equal(unavailable.state, "PLAYINFO_EMPTY");

  assert.equal(pageHook.includes("regionBootstrapMount"), true);
  assert.match(pageHook, /missingNativeRegionPlayer\s*\?\s*"full"/);
  assert.equal(pageHook.includes("contentRegionState"), true);
  const bootstrapStart = pageHook.indexOf("function beginRegionBootstrap");
  const bootstrapEnd = pageHook.indexOf("function preconnectCdnNodes", bootstrapStart);
  const bootstrapSource = pageHook.slice(bootstrapStart, bootstrapEnd);
  assert.ok(bootstrapStart >= 0 && bootstrapEnd > bootstrapStart);
  assert.doesNotMatch(bootstrapSource, /recordBreakerFailure|recordTakeoverFailure|tryFullToCompat/,
    "Region resolver/bootstrap failure does not enter player breaker or fallback accounting");
  assert.match(pageHook, /if \(isRegionBootstrapMount\)/);
  const settingsPanel = fs.readFileSync(path.join(root, "src/settings-panel.js"), "utf8");
  assert.match(settingsPanel, /Companion：\$\{companionName\} · Proxy 控制：\$\{proxyControlName\}[\s\S]*Region 路由：\$\{routeName\} · 目前影片：\$\{contentName\}/);
  assert.match(settingsPanel, /UNLOCKED:\s*"已取得可播放資訊"/);
  const bridge = fs.readFileSync(path.join(root, "src/bridge.js"), "utf8");
  assert.match(bridge, /function normalizeRegionContent/);
  assert.match(bridge, /identity\.bvid[\s\S]*identity\.cid[\s\S]*epId[\s\S]*seasonId/);

  console.log("Region identity resolver and missing-player bootstrap tests passed");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
