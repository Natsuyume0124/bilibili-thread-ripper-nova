"use strict";
// Offline, controlled latency from script injection to compatibility handoff.
// No external traffic, account, real stream or proxy is involved.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const fixture = fs.readFileSync(path.join(__dirname, "userscript-test.html"), "utf8");

function simulate(scenario) {
  history.replaceState(null, "", "/bangumi/play/ep101");
  if (["embedded", "preview", "drm"].includes(scenario)) {
    window.__playinfo__ = { code: 0, result: {
      video_info: { dash: { video: [], audio: [] }, is_preview: scenario === "preview", is_drm: scenario === "drm" },
      supplement: { ogv_episode_info: { episode_id: 101 } }
    } };
  }
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const result = window.measurement = { requests: [], handoffs: [], cancelled: 0 };
  const readyAt = scenario === "overlap" ? 1400 : scenario === "off" ? 600 : 0;
  const original = window.fetch;
  window.fetch = async (url, init) => {
    const episode = new URL(url, location.href).searchParams.get("ep_id");
    if (!episode) return original(url, init);
    result.requests.push({ episode, at: elapsed() });
    if (scenario === "same" && result.requests.length === 1) {
      setTimeout(() => history.replaceState(null, "", "?from=test"), 80);
    }
    if (scenario === "switch" && episode === "101") {
      setTimeout(() => history.pushState(null, "", "/bangumi/play/ep102"), 80);
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, scenario === "hang" && result.requests.length === 1
        ? 30000 : scenario === "overlap" ? 1100 : 250);
      init.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        result.cancelled++;
        reject(init.signal.reason);
      }, { once: true });
    });
    return original(url, init);
  };
  const compat = {
    supports: () => elapsed() >= readyAt,
    createNativePlayer(options) {
      result.handoffs.push({ episode: options.identity.epId, at: elapsed() });
      return { ...factory.createNativePlayer(options), nativeTransport: true };
    }
  };
  Object.defineProperty(window, "__BILI_NATIVE_RANGE_PLAYER_FACTORY__", { get: () => compat, set() {} });
  window.addEventListener("message", ({data}) => {
    if (data?.direction !== "page-to-companion") return;
    window.postMessage({ channel: data.channel, direction: "companion-to-page", requestId: data.requestId,
      status: { regionMode: scenario === "off" ? "off" : "mainland", health: "unverified",
        availability: true, controlOwnership: "owned" } }, location.origin);
  });
}

async function run(browser, version, scenario) {
  const code = fs.readFileSync(path.join(__dirname, "../dist/BTR-NOVA-" + version + "-experimental.user.js"), "utf8");
  const page = await browser.newPage();
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.exposeFunction("__gmCall", () => undefined);
    await page.route("**/*", route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/dist/userscript-test.user.js")
        return route.fulfill({ contentType: "text/javascript", body: code });
      if (pathname !== "/dev/userscript-test.html") return route.abort();
      const script = "(" + simulate.toString() + ")(" + JSON.stringify(scenario) + ");";
      return route.fulfill({ contentType: "text/html;charset=utf-8",
        body: fixture.replace("    for (const file of scripts", script + "\n    for (const file of scripts") });
    });
    await page.goto("https://www.bilibili.com/dev/userscript-test.html?mode=sandbox&gm=plain");
    const restricted = scenario === "drm" || scenario === "preview";
    if (restricted) {
      await page.waitForFunction(() => window.__biliThreadRipperDebug?.getStats().playerState === "native-fallback");
    } else await page.waitForFunction(() => window.measurement?.handoffs.length, null, { timeout: 15000 });
    await page.waitForTimeout(120);
    const result = await page.evaluate(() => window.measurement);
    console.log(version, scenario, JSON.stringify(result));
    assert.deepEqual(errors, []);
    if (restricted) {
      assert.deepEqual(result, { requests: [], handoffs: [], cancelled: 0 });
      return;
    }
    assert.equal(result.handoffs.length, 1);
    assert.equal(result.handoffs[0].episode, scenario === "switch" ? 102 : 101);
    assert.equal(result.requests.length, scenario === "embedded" ? 0 : ["switch", "hang"].includes(scenario) ? 2 : 1);
    if (scenario === "switch") assert.equal(result.cancelled, 1);
    if (scenario === "off") assert.ok(result.requests[0].at >= 600);
    if (scenario === "overlap") {
      assert.ok(result.handoffs[0].at >= 1400);
      assert.equal(result.requests[0].at < 1400, version !== "0.8.1");
    }
    return result.handoffs[0].at;
  } finally { await page.close(); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.BTR_CHROME_PATH || undefined, headless:true });
  try {
    const comparisons = ["hang", "overlap"].map(async scenario => {
      const [before, after] = await Promise.all(["0.8.1","0.8.2"].map(v => run(browser, v, scenario)));
      assert.ok(after < before - 500, scenario);
    });
    await Promise.all([...comparisons, ...["off", "same", "switch"].map(s => run(browser, "0.8.2", s))]);
    await Promise.all(["embedded", "drm", "preview"].map(s => run(browser, "0.8.2", s)));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
