"use strict";
// The Region Companion's worker over several lives: Chrome ends it when idle, and the next event
// starts it anew. The real modules, with a browser that keeps the proxy and both stores.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The .js worker is an ES module in the extension; under Node it needs a package.json that says so.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "btr-companion-"));
fs.cpSync(path.join(__dirname, "../../region-companion/src"), folder, { recursive: true });
fs.writeFileSync(path.join(folder, "package.json"), '{"type":"module"}');
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

let lives = 0;
function browser({ session = true } = {}) {
  const local = {}, sessionStore = {};
  let value = null, control = "controllable_by_this_extension";
  let events;
  const area = (store) => ({
    get: (key, done) => setTimeout(() => done(key in store ? { [key]: store[key] } : {})),
    set: (items, done) => setTimeout(() => { Object.assign(store, JSON.parse(JSON.stringify(items))); done(); })
  });
  const changed = () => setTimeout(() => events.changed?.({ value, levelOfControl: control }));
  const page = {
    calls: { set: 0, clear: 0 },
    async start() {
      events = {};
      const on = (name) => ({ addListener: (listener) => { events[name] = listener; } });
      globalThis.chrome = {
        runtime: { lastError: null, onMessage: on("message"), onInstalled: on("installed"), onStartup: on("startup") },
        storage: { local: area(local), ...(session ? { session: area(sessionStore) } : {}) },
        proxy: { onProxyError: on("error"), settings: {
          onChange: on("changed"),
          get: (_details, done) => setTimeout(() => done({ value, levelOfControl: control })),
          set: (details, done) => { page.calls.set += 1; value = details.value; control = "controlled_by_this_extension"; changed(); setTimeout(done); },
          clear: (_details, done) => { page.calls.clear += 1; value = null; control = "controllable_by_this_extension"; changed(); setTimeout(done); }
        } }
      };
      await import(`${pathToFileURL(path.join(folder, "service-worker.js")).href}?life=${++lives}`);
    },
    // The browser closes and opens again: the session store is empty, the PAC is still there.
    async restart() { for (const key of Object.keys(sessionStore)) delete sessionStore[key]; await page.start(); events.startup?.(); },
    ask: (message) => new Promise((resolve) => events.message(message, { url: "https://www.bilibili.com/video/BV1" }, resolve)),
    get: () => page.ask({ type: "btr-region:get" }),
    set: (regionMode) => page.ask({ type: "btr-region:set", regionMode }),
    health: (health, regionMode = "mainland") => page.ask({ type: "btr-region:health", regionMode, health }),
    proxyError: (fatal) => events.error({ error: "net::ERR_PROXY_CONNECTION_FAILED", details: "", fatal }),
    takeOver() { value = { mode: "fixed_servers" }; control = "controlled_by_other_extensions"; changed(); }
  };
  return page;
}

test("a worker woken by a proxy error still knows which route it is about", async () => {
  const page = browser();
  await page.start();
  assert.equal((await page.set("mainland")).ok, true);
  await page.start();
  page.proxyError(true);
  const status = await page.get();
  assert.deepEqual([status.regionMode, status.health, status.reason, status.direct], ["mainland", "degraded", "proxy", false]);
  await page.start();
  assert.equal((await page.get()).health, "degraded", "and so does the next one");
});

test("a worker woken by a health report accepts it", async () => {
  const page = browser();
  await page.start();
  await page.set("mainland");
  await page.start();
  const status = await page.health("healthy");
  assert.deepEqual([status.ok, status.regionMode, status.health], [true, "mainland", "healthy"]);
  assert.equal(page.calls.set, 1, "the PAC was not written again");
});

test("without a session store the PAC in effect says what is on", async () => {
  for (const page of [browser({ session: false }), browser()]) {
    await page.start();
    await page.set("mainland");
    await page.restart();
    const status = await page.health("healthy");
    assert.deepEqual([status.regionMode, status.health, status.controlOwnership], ["mainland", "healthy", "owned"]);
    assert.equal(page.calls.set, 1);
  }
});

test("a mode picked in the panel is tried at once, however often it failed", async () => {
  const page = browser();
  await page.start();
  await page.set("mainland");
  page.proxyError(true);
  assert.ok((await page.get()).retryAfterMs > 0);
  await page.set("off");
  const status = await page.set("mainland");
  assert.deepEqual([status.ok, status.regionMode, status.health, status.retryAfterMs], [true, "mainland", "unverified", 0]);
});

test("a request Chrome made without the proxy is reported as direct until the setting changes", async () => {
  const page = browser();
  await page.start();
  await page.set("mainland");
  page.proxyError(false);
  assert.equal((await page.get()).direct, true);
  assert.equal((await page.health("healthy")).direct, true, "a video that plays does not prove the proxy works");
  await page.start();
  assert.equal((await page.get()).direct, true);
  await page.set("off");
  assert.equal((await page.set("mainland")).direct, false);
});

test("quick changes of mode do not read as another extension taking over", async () => {
  const page = browser();
  await page.start();
  await Promise.all([page.set("hkmt"), page.set("mainland"), page.set("off"), page.set("hkmt")]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const status = await page.get();
  assert.deepEqual([status.regionMode, status.controlOwnership], ["hkmt", "owned"]);
});

test("another extension's proxy is never cleared, also after a restart", async () => {
  const page = browser();
  await page.start();
  await page.set("mainland");
  page.takeOver();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await page.start();
  assert.equal((await page.get()).controlOwnership, "lost");
  await page.set("off");
  await page.restart();
  await page.get();
  assert.equal(page.calls.clear, 0);
});
