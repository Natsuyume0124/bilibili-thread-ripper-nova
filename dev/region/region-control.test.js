"use strict";
// The experimental build's Region unlock control against a simulated Region Companion that
// speaks the Companion's real window-message protocol (region-companion/src/content-bridge.js).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRegionControl } = require("../../src/region/region-control.js");

const CHANNEL = "__BTR_REGION_CONTROL_V1__";
const ORIGIN = "https://www.bilibili.com";
const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// A window whose postMessage delivers to its own listeners asynchronously, like a browser.
function fakeWindow() {
  const listeners = new Set();
  const sent = [];
  const win = {
    location: { origin: ORIGIN, hostname: "www.bilibili.com" },
    addEventListener(type, listener) { if (type === "message") listeners.add(listener); },
    postMessage(data, targetOrigin) {
      sent.push({ data, targetOrigin });
      setTimeout(() => { for (const listener of [...listeners]) listener({ data, source: win, origin: ORIGIN }); }, 1);
    },
    deliverFrom(source, origin, data) { for (const listener of [...listeners]) listener({ data, source, origin }); },
    sent
  };
  return win;
}

// The Companion: answers get/set/health the way its service worker's public status does.
function companion(win, { refuse = false } = {}) {
  const state = { mode: "off", health: "off", healthReports: [] };
  win.addEventListener("message", (event) => {
    const data = event.data;
    if (data?.channel !== CHANNEL || data.direction !== "page-to-companion") return;
    if (data.operation === "set") {
      if (!refuse) { state.mode = data.regionMode; state.health = data.regionMode === "off" ? "off" : "unverified"; }
    }
    if (data.operation === "health") { state.healthReports.push(data.health); state.health = data.health; }
    const status = refuse && data.operation === "set" && data.regionMode !== "off"
      ? { regionMode: "off", availability: false, health: "unavailable", controlOwnership: "conflict" }
      : { regionMode: state.mode, availability: true, health: state.health, controlOwnership: state.mode === "off" ? "released" : "owned" };
    win.postMessage({ channel: CHANNEL, direction: "companion-to-page", requestId: data.requestId, status }, ORIGIN);
  });
  return state;
}

test("without a Companion nothing is shown and nothing changes", async () => {
  const win = fakeWindow();
  const region = createRegionControl({ root: win, timeoutMs: 30, reload: () => assert.fail("no reload") });
  assert.equal(await region.refresh(), null);
  assert.equal(region.connected(), false);
  assert.equal(region.describe(), "");
  assert.equal(await region.choose("hkmt"), false);
  assert.match(region.describe(), /^$|沒有回應/);
});

test("choosing a region asks the Companion, then reloads the page so it loads through the route", async () => {
  const win = fakeWindow();
  const state = companion(win);
  let reloads = 0;
  const region = createRegionControl({ root: win, timeoutMs: 500, reload: () => { reloads += 1; } });
  await region.refresh();
  assert.equal(region.connected(), true);
  assert.match(region.describe(), /^關閉/);
  const choosing = region.choose("hkmt");
  assert.match(region.describe(), /正在切換到港澳台/);
  assert.equal(await choosing, true);
  assert.equal(state.mode, "hkmt");
  assert.equal(region.mode(), "hkmt");
  assert.match(region.describe(), /港澳台 · 代理已接管/);
  assert.match(region.describe(), /第三方代理/);
  await settle(450);
  assert.equal(reloads, 1);
  // The same mode again changes nothing and does not reload.
  assert.equal(await region.choose("hkmt"), true);
  await settle(450);
  assert.equal(reloads, 1);
  // Every request went to this page's own origin, never "*".
  assert.ok(win.sent.every((item) => item.targetOrigin === ORIGIN));
});

test("a refused switch keeps the page and says why", async () => {
  const win = fakeWindow();
  companion(win, { refuse: true });
  const region = createRegionControl({ root: win, timeoutMs: 500, reload: () => assert.fail("no reload") });
  await region.refresh();
  assert.equal(await region.choose("mainland"), false);
  assert.equal(region.mode(), "off");
  assert.match(region.describe(), /另一個擴充功能或管理政策/);
});

test("an ordinary video says nothing about the route; an episode reports it healthy, once", async () => {
  const win = fakeWindow();
  const state = companion(win);
  const region = createRegionControl({ root: win, timeoutMs: 500, reload: () => {} });
  Object.assign(state, { mode: "mainland", health: "unverified" });
  await region.refresh();
  const ready = { channel: "__BILI_RANGE_ACCELERATOR_V1__", type: "stats", payload: { playerState: "ready" } };
  win.deliverFrom(win, ORIGIN, ready);
  win.deliverFrom(win, ORIGIN, ready);
  await settle(20);
  assert.deepEqual(state.healthReports, []);
  assert.match(region.describe(), /路由：尚未驗證/);
  // playback-start.js, once an episode's picture advances.
  await region.report("healthy");
  await region.report("healthy");
  assert.deepEqual(state.healthReports, ["healthy"]);
  assert.match(region.describe(), /路由：正常/);
});

// A Companion that always gives this status.
function fixedCompanion(win, status) {
  const reports = [];
  win.addEventListener("message", ({ data }) => {
    if (data?.channel !== CHANNEL || data.direction !== "page-to-companion") return;
    if (data.operation === "health") reports.push(data.health);
    win.postMessage({ channel: CHANNEL, direction: "companion-to-page", requestId: data.requestId, status: status(data) }, ORIGIN);
  });
  return reports;
}

test("a proxy that cannot be reached is not described as carrying the traffic", async () => {
  const active = { regionMode: "mainland", availability: true, controlOwnership: "owned" };
  for (const status of [{ ...active, health: "degraded", reason: "proxy", direct: true }, { ...active, health: "healthy", direct: true }, { ...active, health: "degraded" }]) {
    const win = fakeWindow();
    fixedCompanion(win, () => status);
    const region = createRegionControl({ root: win, timeoutMs: 500 });
    await region.refresh();
    assert.match(region.describe(), /代理目前連不上，連到 B 站的連線可能是直連/);
    assert.doesNotMatch(region.describe(), /代理已接管|連線經過第三方代理/);
  }
});

test("a status without the newer fields, or with nonsense in them, still renders", async () => {
  for (const extra of [{}, { reason: { a: 1 }, retryAfterMs: "x", direct: "yes" }]) {
    const win = fakeWindow();
    fixedCompanion(win, () => ({ regionMode: "hkmt", availability: true, health: "healthy", controlOwnership: "owned", ...extra }));
    const region = createRegionControl({ root: win, timeoutMs: 500 });
    await region.refresh();
    assert.equal(region.describe(), "港澳台 · 代理已接管 · 路由：正常\nwww／api.bilibili.com 的連線經過第三方代理。");
  }
});

test("a health report the Companion turns down is not repeated at once", async () => {
  const win = fakeWindow();
  const active = { regionMode: "mainland", availability: true, health: "unverified", controlOwnership: "owned" };
  const reports = fixedCompanion(win, ({ operation }) => (operation === "health" ? { ...active, regionMode: "off", controlOwnership: "released" } : active));
  const region = createRegionControl({ root: win, timeoutMs: 500 });
  await region.refresh();
  await region.report("healthy");
  await region.report("healthy");
  assert.equal(reports.length, 1);
  assert.equal(region.mode(), "mainland");
});

test("episode ready signals alone cannot mark a stalled player healthy", async () => {
  const win = fakeWindow();
  win.location.pathname = "/bangumi/play/ep42";
  const state = companion(win);
  state.mode = "mainland";
  const region = createRegionControl({ root: win, timeoutMs: 500 });
  await region.refresh();
  win.deliverFrom(win, ORIGIN, { channel: "__BILI_RANGE_ACCELERATOR_V1__", type: "stats", payload: { playerState: "ready" } });
  assert.deepEqual(state.healthReports, []);
  await region.report("degraded");
  await region.report("healthy");
  assert.deepEqual(state.healthReports, ["degraded", "healthy"]);
});

test("a stale pre-switch response cannot overwrite the confirmed route or double reload", async () => {
  const win = fakeWindow();
  let count = 0;
  const region = createRegionControl({ root: win, timeoutMs: 500, reload: () => count++ });
  const reply = (i, mode) => win.deliverFrom(win, ORIGIN, {
    channel: CHANNEL, direction: "companion-to-page", requestId: win.sent[i].data.requestId,
    status: { regionMode: mode, health: "unverified", availability: true, controlOwnership: "owned" }
  });
  const old = region.refresh();
  const change = region.choose("mainland");
  reply(1, "mainland");
  await settle();
  assert.equal(win.sent[2].data.operation, "get");
  reply(2, "mainland");
  assert.equal(await change, true);
  reply(0, "hkmt");
  await old;
  assert.equal(region.mode(), "mainland");
  assert.equal(await region.choose("hkmt"), false);
  await settle(450);
  assert.equal(count, 1);
});

test("answers from another window or origin, or for unknown requests, are ignored", async () => {
  const win = fakeWindow();
  const region = createRegionControl({ root: win, timeoutMs: 60, reload: () => {} });
  const refreshing = region.refresh();
  await settle(2);
  const requestId = win.sent[0].data.requestId;
  const status = { regionMode: "hkmt", availability: true, health: "healthy", controlOwnership: "owned" };
  win.deliverFrom({}, ORIGIN, { channel: CHANNEL, direction: "companion-to-page", requestId, status });
  win.deliverFrom(win, "https://evil.example", { channel: CHANNEL, direction: "companion-to-page", requestId, status });
  win.deliverFrom(win, ORIGIN, { channel: CHANNEL, direction: "companion-to-page", requestId: "other", status });
  assert.equal(await refreshing, null);
  assert.equal(region.connected(), false);
});

test("in the bundle, Region is created in the page code's scope on www.bilibili.com only, and its block starts hidden", async () => {
  const { buildNovaUserscript } = await import("../../scripts/nova/build.mjs");
  const source = buildNovaUserscript();
  assert.match(source, /var __btrRegionControl = null;/);
  assert.match(source, /location\.hostname !== "www\.bilibili\.com"/);
  assert.doesNotMatch(source, /window\.__btrRegionControl|globalThis\.__btrRegionControl|__BTR_REGION_CONTROL__/);
  assert.match(source, /<div class="block" id="region-block" data-needs-enabled style="display:none">/);
  const pageCode = source.slice(0, source.indexOf("/* user_scripts/adapter/loader.js */"));
  assert.ok(pageCode.includes("function createRegionControl("), "the module is inside the page code");
});
