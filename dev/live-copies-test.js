"use strict";
// When live-hook.js downloads a segment a second time, how it gives up on a node, and what the
// player gets when acceleration is switched off meanwhile; the last also for replay-hook.js.
// Virtual time and a simulated line that all transfers share.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createClock } = require("./session-benchmark.js");

const SOURCE = process.env.BTR_TEST_SOURCE || path.join(__dirname, "../src");
const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
const ORIGIN = "d1--cn-gotcha204.bilivideo.com";
const DIRECTORY = `https://${ORIGIN}/live-bvc/1/s/`;
const TICK_MS = 5;

// line and stream in Mbit/s. behave(host, name) may slow a node down for one segment:
// { noReply } never answers, { stopAfter } sends that many bytes and then nothing, or
// { stopAfter, thenMbps } goes on that slowly.
function setup({ file = "live-hook.js", line = 50, stream = 8, rtt = 40, behave = () => null }) {
  const clock = createClock();
  const segmentBytes = stream * 1e6 / 8;
  const since = clock.now();
  const newest = () => Math.floor((clock.now() - since) / 1000) + 5;
  const transfers = new Set();
  const requests = [];
  let ticking = false;
  function tick() {
    if (!transfers.size) { ticking = false; return; }
    const share = line * 1e6 / 8 * TICK_MS / 1000 / transfers.size;
    for (const transfer of [...transfers]) transfer.receive(share);
    clock.setTimeout(tick, TICK_MS);
  }
  function fetch(input, init = {}) {
    const url = new URL(input instanceof Request ? input.url : input);
    const name = url.pathname.split("/").pop();
    const probe = new Headers(init.headers || {}).get("range");
    const signal = init.signal;
    const request = { host: url.hostname, name, probe, at: clock.now(), endedAt: 0 };
    requests.push(request);
    return new Promise((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason); return; }
      let stream = null, transfer = null;
      signal?.addEventListener("abort", () => {
        request.endedAt ||= clock.now();
        transfers.delete(transfer);
        if (stream) try { stream.error(signal.reason); } catch (_error) {}
        reject(signal.reason);
      }, { once: true });
      const trouble = probe ? null : behave(url.hostname, name);
      if (trouble?.noReply) return;
      clock.setTimeout(() => {
        if (signal?.aborted) return;
        if (name.endsWith(".m3u8")) {
          const last = newest();
          const live = file === "live-hook.js";
          const lines = Array.from({ length: live ? 4 : 30 }, (_item, index) => `#EXTINF:1.0,\n${live ? last - 3 + index : index}.m4s`);
          const response = new Response(["#EXTM3U", '#EXT-X-MAP:URI="h.m4s"', ...lines, ...(live ? [] : ["#EXT-X-ENDLIST"])].join("\n"), { headers: { "Content-Type": "application/vnd.apple.mpegurl" } });
          Object.defineProperty(response, "url", { value: url.href });
          resolve(response);
          return;
        }
        const number = /^(\d+)\.m4s$/.exec(name)?.[1];
        if (file === "live-hook.js" && Number(number) > newest()) { resolve(new Response("", { status: 404 })); return; }
        const size = probe ? 2048 : number ? segmentBytes : 1000;
        let sent = 0, credit = 0;
        const body = new ReadableStream({ start(controller) { stream = controller; }, cancel() { transfers.delete(transfer); } });
        transfer = {
          receive(share) {
            let bytes = share;
            if (trouble && sent >= trouble.stopAfter) bytes = Math.min(share, (trouble.thenMbps || 0) * 1e6 / 8 * TICK_MS / 1000);
            credit += bytes;
            const count = Math.min(size - sent, Math.floor(credit));
            if (count < 16384 && count < size - sent) return;
            if (count <= 0) return;
            credit -= count;
            sent += count;
            stream.enqueue(new Uint8Array(count));
            if (sent < size) return;
            transfers.delete(transfer);
            request.endedAt = clock.now();
            stream.close();
          }
        };
        transfers.add(transfer);
        if (!ticking) { ticking = true; clock.setTimeout(tick, TICK_MS); }
        resolve(new Response(body, { status: 200, headers: { "Content-Length": String(size), "Content-Type": "video/iso.segment" } }));
      }, rtt);
    });
  }

  // As much of XMLHttpRequest as a held segment request needs.
  class FakeXHR extends EventTarget {
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader() {}
    send() { this.sentTo = this.url; this.dispatchEvent(new Event("sent")); }
    abort() {}
  }
  const listeners = [];
  const pathname = file === "live-hook.js" ? "/1" : "/web-cut/1";
  const context = vm.createContext({
    URL, Request, Response, Headers, Blob, AbortController, DOMException, TextDecoder, console, fetch, XMLHttpRequest: FakeXHR,
    Date: { now: clock.now }, performance: { now: clock.now }, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    location: { hostname: "live.bilibili.com", pathname, href: `https://live.bilibili.com${pathname}` },
    document: { baseURI: "https://live.bilibili.com/", querySelectorAll: () => [] },
    addEventListener: (_type, listener) => listeners.push(listener), postMessage() {}
  });
  const page = vm.runInContext("globalThis", context);
  for (const name of ["range-core.js", "live-core.js", file]) vm.runInContext(fs.readFileSync(path.join(SOURCE, name), "utf8"), context, { filename: name });
  const switchTo = (liveEnabled) => { for (const listener of listeners) listener({ source: page, data: { channel: CHANNEL, type: "settings", payload: { enabled: true, liveEnabled } } }); };
  switchTo(true);
  return {
    clock, page, requests, switchTo,
    wait: (ms) => new Promise((resolve) => { clock.setTimeout(resolve, ms); }),
    attempts: (name) => requests.filter((request) => request.name === name && !request.probe),
    run: (work) => clock.run(work(), 120000)
  };
}

// A player that asks for the playlist every second and for one segment per second, a few
// seconds behind the newest one, over 20 seconds.
async function watch(options) {
  const h = setup(options);
  const waits = [];
  let attempts = 0;
  await h.run(async () => {
    const since = h.clock.now();
    let watching = true;
    (async () => { while (watching) { h.page.fetch(`${DIRECTORY}index.m3u8`).catch(() => {}); await h.wait(1000); } })();
    await h.wait(options.rtt + 30);
    for (let number = 2; number < 22; number += 1) {
      const asked = h.clock.now();
      const response = await h.page.fetch(`${DIRECTORY}${number}.m4s`);
      assert.equal(response.status, 200);
      assert.equal((await response.arrayBuffer()).byteLength, options.stream * 1e6 / 8);
      waits.push(h.clock.now() - asked);
      attempts += h.attempts(`${number}.m4s`).length;
      await h.wait(Math.max(0, since + (number - 1.5) * 1000 - h.clock.now()));
    }
    watching = false;
  });
  waits.sort((a, b) => a - b);
  return { attempts: attempts / waits.length, median: waits[waits.length >> 1], p90: waits[Math.floor(waits.length * 0.9)] };
}

const LINES = [
  { line: 50, stream: 8, rtt: 200 }, { line: 14, stream: 8, rtt: 200 }, { line: 14, stream: 8, rtt: 40 }, { line: 11, stream: 8, rtt: 40 }
];
if (process.env.BTR_LIVE_TABLE) {
  (async () => {
    const slow = (thenMbps) => (host, name) => (host === ORIGIN && /^\d/.test(name) ? { stopAfter: 16384, thenMbps } : null);
    for (const line of [...LINES, { line: 50, stream: 8, rtt: 300, behave: slow(0) }, { line: 50, stream: 8, rtt: 40, behave: slow(1) }]) {
      const text = JSON.stringify(line) + (line.behave ? " 慢节点" : "");
      console.log(text, await watch(line).then((result) => JSON.stringify(result), (error) => error.message));
    }
  })();
} else {
  test("segments sharing a narrow line are not downloaded twice for being slow", async () => {
    for (const line of LINES) {
      const result = await watch(line);
      assert.ok(result.attempts <= 2, `${JSON.stringify(line)}：每段 ${result.attempts} 次`);
    }
  });

  test("a node that stops, or crawls, is rescued by another", async () => {
    for (const [thenMbps, limit] of [[0, 2000], [1, 3000]]) {
      const h = setup({ behave: (host, name) => (host === ORIGIN && name === "3.m4s" ? { stopAfter: 16384, thenMbps } : null) });
      await h.run(async () => {
        await h.page.fetch(`${DIRECTORY}index.m3u8`);
        await h.wait(5);
        const asked = h.clock.now();
        const response = await h.page.fetch(`${DIRECTORY}3.m4s`);
        assert.equal((await response.arrayBuffer()).byteLength, 1e6);
        assert.ok(h.clock.now() - asked < limit, `${thenMbps} Mbps：等了 ${h.clock.now() - asked} ms`);
        assert.equal(h.attempts("3.m4s").length, 2);
      });
    }
  });

  test("a node that never sends headers is given up after 2.5 seconds", async () => {
    const h = setup({ behave: (_host, name) => (name === "3.m4s" ? { noReply: true } : null) });
    await h.run(async () => {
      await h.page.fetch(`${DIRECTORY}index.m3u8`);
      await h.wait(6000);
      const [first] = h.attempts("3.m4s");
      assert.equal(first.endedAt - first.at, 2500);
    });
  });

  // Every accelerated try hangs; the player's own request, made once acceleration is off, does
  // not.
  function hanging(file) {
    let hang = true;
    const h = setup({ file, behave: (_host, name) => (hang && name === "3.m4s" ? { noReply: true } : null) });
    return { ...h, switchOff() { hang = false; h.switchTo(false); } };
  }
  for (const file of ["live-hook.js", "replay-hook.js"]) {
    test(`${file}: a request waiting when acceleration is switched off gets the network's answer`, async () => {
      const h = hanging(file);
      await h.run(async () => {
        await h.page.fetch(`${DIRECTORY}index.m3u8`);
        await h.wait(100);
        const pending = h.page.fetch(`${DIRECTORY}3.m4s`);
        await h.wait(500);
        h.switchOff();
        const response = await pending;
        assert.equal(response.status, 200);
        assert.equal((await response.arrayBuffer()).byteLength, 1e6);
        const debug = h.page.__biliThreadRipperLiveDebug || h.page.__biliThreadRipperReplayDebug;
        assert.equal(debug.getStats().lastError, "", "自己取消的下载不算失败");
      });
    });

    test(`${file}: the player's own abort still ends its request with its reason`, async () => {
      const h = hanging(file);
      await h.run(async () => {
        await h.page.fetch(`${DIRECTORY}index.m3u8`);
        await h.wait(100);
        const player = new AbortController();
        const pending = h.page.fetch(`${DIRECTORY}3.m4s`, { signal: player.signal });
        const reason = new Error("换片段");
        pending.catch(() => {});
        await h.wait(500);
        player.abort(reason);
        await assert.rejects(pending, reason);
      });
    });
  }

  test("replay-hook.js: a held XMLHttpRequest goes to the network when acceleration is switched off", async () => {
    const h = hanging("replay-hook.js");
    await h.run(async () => {
      await h.page.fetch(`${DIRECTORY}index.m3u8`);
      await h.wait(100);
      const xhr = new h.page.XMLHttpRequest();
      const sent = new Promise((resolve) => xhr.addEventListener("sent", resolve));
      xhr.open("GET", `${DIRECTORY}3.m4s`, true);
      xhr.send();
      await h.wait(500);
      assert.equal(xhr.sentTo, undefined);
      h.switchOff();
      await sent;
      assert.equal(xhr.sentTo, `${DIRECTORY}3.m4s`);
    });
  });
}
