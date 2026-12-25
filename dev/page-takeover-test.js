"use strict";
// When page-hook.js takes a video over: a playlist request nobody answers, Bilibili rewriting
// the address meanwhile, a player that appears late, and a network that goes away and comes
// back. A bare page with a stand-in for the player, in virtual time.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createClock } = require("./session-benchmark.js");

const SOURCE = process.env.BTR_TEST_SOURCE || path.join(__dirname, "../src");
const FILES = ["range-core.js", "nova/playback-start.js", "region/region-control.js", "region/region-bootstrap.js", "page-hook.js"];
const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
const DASH = { code: 0, data: { quality: 80, dash: { video: [{ id: 80, baseUrl: "https://x.bilivideo.com/a.m4s" }], audio: [] } } };

// answer(url): { after, body } or null for a request that never ends. preset: the page already
// carries the playlist of its first video.
function openPage({ start = "/video/BV1aaaaaaaaa", answer = () => null, preset = false }) {
  const clock = createClock();
  const listeners = {};
  const requests = [];
  const takeovers = [];
  let playerPresent = true;
  const location = { hostname: "www.bilibili.com", origin: "https://www.bilibili.com", pathname: "", search: "", href: "" };
  const goTo = (url) => { const next = new URL(url, location.origin); Object.assign(location, { pathname: next.pathname, search: next.search, href: next.href }); };
  goTo(start);
  const video = { isConnected: true, paused: false, currentTime: 0, readyState: 4 };
  const container = { isConnected: true, clientWidth: 800, dataset: {}, querySelector: (selector) => (selector === "video" ? video : null) };
  const element = () => ({ dataset: {}, remove() {} });
  const navigator = { onLine: true };
  class Element {}
  const context = vm.createContext({
    URL, URLSearchParams, AbortController, DOMException, queueMicrotask, console, location, navigator,
    Element, HTMLElement: Element, HTMLInputElement: Element, MutationObserver: class { observe() {} disconnect() {} },
    Date: class extends Date { static now() { return clock.now(); } }, performance: { now: clock.now, timeOrigin: 0 },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout, clearInterval: clock.clearTimeout,
    setInterval(callback, delay) {
      const repeat = () => { timer.callback = repeat; callback(); Object.assign(timer, clock.setTimeout(repeat, delay)); };
      const timer = clock.setTimeout(repeat, delay);
      return timer;
    },
    addEventListener: (type, listener) => (listeners[type] ||= []).push(listener), postMessage() {},
    localStorage: { getItem: () => null, setItem() {} },
    history: { pushState: (_state, _title, url) => goTo(url), replaceState: (_state, _title, url) => goTo(url) },
    fetch: (url, { signal } = {}) => new Promise((resolve, reject) => {
      requests.push({ url: String(url), at: clock.now() });
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      const reply = answer(String(url));
      if (reply) clock.setTimeout(() => resolve({ ok: true, status: 200, json: async () => reply.body }), reply.after);
    }),
    document: {
      visibilityState: "visible", scripts: [], documentElement: { append() {}, dataset: {}, getAttribute: () => null }, head: { append() {} },
      addEventListener() {}, getElementById: () => null, createElement: element, querySelectorAll: () => [],
      querySelector: (selector) => (/bilibili-player|bpx-player-container/.test(selector) && playerPresent ? container : null)
    }
  });
  const page = vm.runInContext("globalThis", context);
  page.top = page;
  page.__BILI_NATIVE_MSE_PLAYER_FACTORY__ = {
    createNativePlayer(options) {
      takeovers.push({ at: clock.now(), options });
      return { video, destroy() {}, getDebug: () => ({}), setQuality: async () => {}, setAutoQuality: async () => {}, setCodec: async () => {}, applySettings() {} };
    }
  };
  if (preset) {
    page.__playinfo__ = DASH;
    page.__INITIAL_STATE__ = { videoData: { bvid: "BV1aaaaaaaaa", cid: 9 } };
  }
  for (const file of FILES) vm.runInContext(fs.readFileSync(path.join(SOURCE, file), "utf8"), context, { filename: file });
  const emit = (type, event = {}) => { for (const listener of listeners[type] || []) listener(event); };
  const settings = (payload) => emit("message", { source: page, origin: location.origin, data: { channel: CHANNEL, type: "settings", payload } });
  return {
    page, clock, requests, takeovers, navigator, emit, settings,
    showPlayer: (present) => { playerPresent = present; },
    debug: () => page.__biliThreadRipperDebug,
    wait: (ms) => new Promise((resolve) => { clock.setTimeout(resolve, ms); }),
    // The player gives up, as after a download that failed on every node.
    fail() {
      const { options } = takeovers.at(-1);
      options.onState({ playerState: "error" });
      options.onFatal(new Error("Failed to fetch"));
    },
    run: (work) => clock.run(work(), 2 * 3600e3)
  };
}
const answered = (after) => (url) => ({ after, body: /web-interface\/view/.test(url)
  ? { code: 0, data: { bvid: "BV1bbbbbbbbb", aid: 1, cid: 9, pages: [{ cid: 9 }, { cid: 10 }] } } : DASH });

if (process.env.BTR_CONTAINER_TABLE) {
  (async () => {
    const waits = [];
    for (let index = 0; index < 60; index += 1) waits.push(await containerWait(1500 + index * 7));
    waits.sort((a, b) => a - b);
    console.log(`player present -> takeover: p50 ${waits[30]} ms, p90 ${waits[54]} ms`);
  })();
}
async function containerWait(appearsAt) {
  const h = openPage({ preset: true });
  h.showPlayer(false);
  h.settings({ enabled: true });
  return h.run(async () => {
    await h.wait(appearsAt);
    h.showPlayer(true);
    const since = h.clock.now();
    await h.wait(1500);
    return h.takeovers[0].at - since;
  });
}

test("a playlist request nobody answers is given up and asked again", async () => {
  let silent = true;
  const h = openPage({ answer: (url) => (silent ? null : answered(100)(url)) });
  await h.run(async () => {
    const since = h.clock.now();
    h.settings({ enabled: true });
    await h.wait(12500);
    assert.equal(h.requests.length, 1);
    await h.wait(1000);
    assert.equal(h.requests.length, 2, "12 秒后放弃，再等 0.7 秒重试");
    await h.wait(20000);
    assert.equal(h.requests.length, 2, "重试给 20 秒");
    silent = false;
    await h.wait(4000);
    assert.equal(h.takeovers.length, 1);
    assert.ok(h.clock.now() - since < 40000);
  });
});

test("leaving the video while its playlist is awaited is no failure", async () => {
  const h = openPage({});
  await h.run(async () => {
    h.settings({ enabled: true });
    await h.wait(5000);
    h.page.history.pushState(0, "", "/");
    await h.wait(30000);
    assert.equal(h.debug().getStats().takeoverError, null);
    assert.equal(h.requests.length, 1);
  });
});

test("rewriting the address of the same video keeps the request under way", async () => {
  const h = openPage({ start: "/", answer: answered(250) });
  await h.run(async () => {
    h.settings({ enabled: true });
    await h.wait(2000);
    const since = h.clock.now();
    h.page.history.pushState(0, "", "/video/BV1bbbbbbbbb");
    for (const pause of [200, 300, 300]) {
      await h.wait(pause);
      h.page.history.replaceState(0, "", `/video/BV1bbbbbbbbb?vd_source=${h.clock.now()}`);
    }
    await h.wait(5000);
    assert.equal(h.requests.length, 2);
    assert.equal(h.takeovers.length, 1);
    assert.ok(h.takeovers[0].at - since <= 600, `${h.takeovers[0].at - since} ms`);
  });
});

test("another part of the video still replaces the request", async () => {
  const h = openPage({ start: "/", answer: answered(400) });
  await h.run(async () => {
    h.settings({ enabled: true });
    await h.wait(2000);
    h.page.history.pushState(0, "", "/video/BV1bbbbbbbbb");
    await h.wait(200);
    h.page.history.replaceState(0, "", "/video/BV1bbbbbbbbb?p=2");
    await h.wait(5000);
    assert.equal(h.takeovers.length, 1);
    assert.match(h.requests.at(-1).url, /cid=10\b/);
  });
});

test("switching off during the request takes nothing over later", async () => {
  const h = openPage({ answer: answered(400) });
  await h.run(async () => {
    h.settings({ enabled: true });
    await h.wait(200);
    h.settings({ enabled: false });
    await h.wait(10000);
    assert.equal(h.takeovers.length, 0);
  });
});

test("the player is found within 100 ms in the first seconds", async () => {
  for (const appearsAt of [1500, 1530, 1561, 1592, 4007]) assert.ok(await containerWait(appearsAt) <= 100, `${appearsAt} ms 出现`);
  assert.ok(await containerWait(9000) <= 350, "之后照旧");
});

// A video whose playback failed while the network was gone, 10 seconds ago.
async function offlinePage(h) {
  h.settings({ enabled: true });
  await h.wait(100);
  h.navigator.onLine = false;
  h.fail();
  await h.wait(600000);
  assert.equal(h.takeovers.length, 1, "断网时不重试");
}

test("a video that failed offline is taken over once when the network is back", async () => {
  const h = openPage({ preset: true });
  await h.run(async () => {
    await offlinePage(h);
    h.navigator.onLine = true;
    h.emit("online");
    await h.wait(3600e3);
    assert.equal(h.takeovers.length, 2);
  });
});

test("a connection that comes and goes does not start the video over each time", async () => {
  const h = openPage({ preset: true });
  await h.run(async () => {
    await offlinePage(h);
    for (let index = 0; index < 20; index += 1) {
      h.navigator.onLine = true;
      h.emit("online");
      await h.wait(1500);
      h.navigator.onLine = false;
      await h.wait(1500);
    }
    assert.ok(h.takeovers.length <= 3, `${h.takeovers.length - 1} 次`);
    h.navigator.onLine = true;
    h.emit("online");
    await h.wait(40000);
    assert.equal(h.takeovers.length, 2, "稳定之后接管一次");
  });
});

test("the network coming back changes nothing for a video that was never playing here", async () => {
  // An episode where Bilibili's core cannot be reached: failed for another reason.
  const h = openPage({ start: "/bangumi/play/ep42", answer: answered(100) });
  await h.run(async () => {
    h.settings({ enabled: true });
    await h.wait(20000);
    const { length } = h.requests;
    for (let index = 0; index < 3; index += 1) { h.emit("online"); await h.wait(40000); }
    assert.equal(h.takeovers.length, 0);
    assert.equal(h.requests.length, length);
  });
});

test("switched off, the network coming back starts nothing", async () => {
  const h = openPage({ preset: true });
  await h.run(async () => {
    await offlinePage(h);
    h.settings({ enabled: false });
    h.navigator.onLine = true;
    h.emit("online");
    await h.wait(60000);
    assert.equal(h.takeovers.length, 1);
  });
});
