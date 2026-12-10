"use strict";
// The real downloader, CDN resolver and NOVA observer together, with the takeover switch off
// and on, on a simulated network with one node that refuses (403) and one that hangs.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const SRC = path.join(__dirname, "../../src");
const MB = 1024 * 1024;
const HOSTS = ["upos-sz-mirrorali.bilivideo.com", "upos-sz-mirrorhw.bilivideo.com", "upos-sz-mirrorbos.bilivideo.com", "upos-sz-mirror08c.bilivideo.com",
  "upos-sz-mirrorbd.bilivideo.com", "upos-sz-mirror14b.bilivideo.com", "upos-sz-estgoss.bilivideo.com", "upos-sz-mirrorcos.bilivideo.com"];
const SPEEDS = [8, 0, 0, 1, 4, 2, 6, 0.5];
const mediaUrl = (host) => `https://${host}/upgcxcode/00/00/1/1-1-30080.m4s?deadline=1&os=x&upsig=abc`;

function load(takeover) {
  const context = vm.createContext({ URL, AbortController, DOMException, Response, ReadableStream, Headers, Uint8Array, Promise, Date, setTimeout, clearTimeout, performance, console });
  context.globalThis = context;
  for (const file of ["range-core.js", "cdn-resolver.js", "idm-downloader.js"]) vm.runInContext(fs.readFileSync(path.join(SRC, file), "utf8"), context, { filename: file });
  context.navigator = { connection: { effectiveType: "4g" } };
  for (const file of ["feature-flags.js", "telemetry.js", "route-intelligence.js", "buffer-forecaster.js", "transport-observer.js"]) {
    vm.runInContext(fs.readFileSync(path.join(SRC, "nova", file), "utf8"), context, { filename: file });
  }
  const flags = context.__BTR_NOVA_FEATURE_FLAGS__.createFeatureFlags();
  flags.setControlledMode(takeover);
  const bridge = context.__BTR_NOVA_TRANSPORT_OBSERVER__.createTransportObserver({ root: context });
  bridge.install();
  return { cdn: context.__BILI_CDN_RESOLVER_FACTORY__, idm: context.__BILI_IDM_DOWNLOADER_FACTORY__, session: bridge.connect({ flags, telemetry: null }) };
}

function makeFetch(perHost) {
  return async (url, init) => {
    const host = new URL(url).hostname;
    perHost.set(host, (perHost.get(host) || 0) + 1);
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
    const signal = init.signal;
    const wait = (ms) => new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    if (host === HOSTS[1]) { await wait(5); return new Response("", { status: 403 }); }
    if (host === HOSTS[2]) await wait(100000);
    await wait(20 + (end - start + 1) / (SPEEDS[HOSTS.indexOf(host)] * MB) * 1000);
    return new Response(new Uint8Array(end - start + 1), { status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${64 * MB}` } });
  };
}

async function run(takeover) {
  const { cdn, idm, session } = load(takeover);
  const perHost = new Map();
  const downloader = idm.createDownloader({ getSettings: () => ({ concurrency: 16, mode: "mainland" }), nativeFetch: makeFetch(perHost) });
  const resolver = cdn.createResolver({ baseUrl: mediaUrl(HOSTS[0]), backupUrl: [mediaUrl(HOSTS[3])] }, () => "mainland", cdn.createBanList());
  let complete = 0;
  for (let index = 0; index < 6; index += 1) {
    const result = await downloader.downloadRange({ start: index * 2 * MB, end: (index + 1) * 2 * MB - 1, length: 2 * MB }, resolver, { parallel: true, kind: "video" });
    if (result.bytes.length === 2 * MB) complete += 1;
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  return { complete, perHost, snapshot: session.snapshot() };
}

test("with a refusing and a hanging node, every range completes with the switch off and on, and only aliases leave the observer", { timeout: 120000 }, async () => {
  const off = await run(false);
  const on = await run(true);
  assert.equal(off.complete, 6);
  assert.equal(on.complete, 6);
  assert.equal(off.snapshot.takeover.asked, 0, "the switch off asks N1 nothing");
  assert.ok(on.snapshot.takeover.asked > 0, "the switch on is asked for real pieces");
  assert.ok(on.snapshot.counts.n1Accepted > 0, "N1 learned from real attempts");
  assert.ok(on.snapshot.routes.some((route) => route.refused > 0), "the refusing node shows as refused");
  assert.doesNotMatch(JSON.stringify(on.snapshot), /bilivideo|mirror|upos|upgcxcode|upsig|https?:/);
});
