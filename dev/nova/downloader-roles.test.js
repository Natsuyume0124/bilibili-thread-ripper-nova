"use strict";
// The downloader's attempt records, as NOVA's observer receives them from upstream's downloader:
// which copy each request was. N1 trusts only first tries and treats backups apart, so a role
// reported wrongly (every request as "primary", say) would skew it without any other test failing.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "../../src");
const KB = 1024;
const media = (host) => `https://${host}/upgcxcode/00/00/1/1-1-30080.m4s?deadline=1&os=x&upsig=abc`;

function load() {
  const context = vm.createContext({ URL, AbortController, DOMException, Response, ReadableStream, Headers, Uint8Array, Promise, Date, setTimeout, clearTimeout, performance, console });
  context.globalThis = context;
  context.navigator = { connection: { effectiveType: "4g" } };
  for (const file of ["range-core.js", "cdn-resolver.js", "idm-downloader.js"]) vm.runInContext(fs.readFileSync(path.join(SRC, file), "utf8"), context, { filename: file });
  const records = [];
  const idm = context.__BILI_IDM_DOWNLOADER_FACTORY__;
  // Registration is open only in the turn that loaded the downloader.
  assert.equal(idm.registerAttemptObserver((record) => records.push(record)), true);
  assert.equal(idm.registerAttemptObserver(() => {}), false, "a second observer is refused");
  return { context, idm, cdn: context.__BILI_CDN_RESOLVER_FACTORY__, records };
}

// behaviour(callIndex) says what the n-th request gets: "ok", "refuse" or "hang".
function fetchBy(behaviour) {
  let calls = 0;
  return async (_url, init) => {
    const mode = behaviour(calls++);
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
    const signal = init.signal;
    const wait = (ms) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    if (mode === "refuse") { await wait(5); return new Response("", { status: 403 }); }
    if (mode === "hang") await wait(60000);
    await wait(10);
    return new Response(new Uint8Array(end - start + 1), { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${8 * 1024 * KB}` } });
  };
}

async function download(behaviour, options) {
  const h = load();
  const downloader = h.idm.createDownloader({ getSettings: () => ({ concurrency: 8, mode: "mainland" }), nativeFetch: fetchBy(behaviour) });
  const resolver = h.cdn.createResolver({ baseUrl: media("upos-sz-mirrorali.bilivideo.com"),
    backupUrl: [media("upos-sz-mirrorhw.bilivideo.com"), media("upos-sz-mirrorbos.bilivideo.com"), media("upos-sz-mirrorcos.bilivideo.com")] },
  () => "mainland", h.cdn.createBanList());
  const size = options.kind === "meta" ? 256 * KB : 32 * KB;
  const result = await downloader.downloadRange({ start: 0, end: size - 1, length: size }, resolver, options);
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { result, records: h.records, hooksAfterTurn: h.idm.registerRouteAdvisor(() => null) };
}

test("a first copy that hangs is reported as primary, and the copy that rescues it as a hedge", { timeout: 30000 }, async () => {
  const { result, records, hooksAfterTurn } = await download((call) => (call === 0 ? "hang" : "ok"), { parallel: true, kind: "video" });
  assert.equal(result.bytes.length, 32 * KB);
  assert.equal(records.filter((record) => record.copyIndex === 0).length, 1, "one piece");
  assert.equal(hooksAfterTurn, false, "registration is closed after the loading turn");
  const primary = records.find((record) => record.copyIndex === 0);
  const hedge = records.find((record) => record.copyIndex === 1);
  assert.equal(primary?.role, "primary");
  assert.equal(primary?.outcome, "abort", "the hanging first copy is cancelled once the hedge wins");
  assert.equal(hedge?.role, "hedge");
  assert.equal(hedge?.outcome, "success");
  assert.equal(hedge?.kind, "video");
  for (const record of records) {
    assert.ok(Object.isFrozen(record));
    assert.doesNotMatch(JSON.stringify(record), /https?:|upsig|upgcxcode/, "only the host leaves the downloader");
  }
});

test("after the first pair is refused, the next first copy is reported as a retry", { timeout: 30000 }, async () => {
  const { result, records } = await download((call) => (call < 2 ? "refuse" : "ok"), { parallel: true, kind: "audio" });
  assert.equal(result.bytes.length, 32 * KB);
  const refused = records.filter((record) => record.outcome === "http-refused");
  assert.equal(refused.length, 2);
  assert.deepEqual(refused.map((record) => record.role).sort(), ["hedge", "primary"]);
  assert.ok(records.some((record) => record.role === "retry" && record.outcome === "success"), JSON.stringify(records.map((r) => [r.role, r.outcome])));
  assert.ok(refused.every((record) => record.status === 403));
});

test("the startup request for metadata is reported as startup_meta", { timeout: 30000 }, async () => {
  const { result, records } = await download(() => "ok", { kind: "meta" });
  assert.equal(result.bytes.length, 256 * KB);
  assert.ok(records.length >= 1);
  assert.ok(records.every((record) => record.role === "startup_meta" && record.kind === "meta"), JSON.stringify(records.map((r) => r.role)));
});
