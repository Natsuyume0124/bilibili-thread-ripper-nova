"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.resolve(__dirname, "..");

function chromiumSanitizedPacInput(actualUrl) {
  const parsed = new URL(actualUrl);
  assert.equal(parsed.protocol, "https:");
  return { url: `${parsed.origin}/`, host: parsed.hostname };
}

(async () => {
  const { buildRegionPacScript, getRegionProxyHost, normalizeRegionMode } = await import("../region-companion/src/pac.mjs");
  const healthModule = await import("../region-companion/src/health-state.mjs");
  const { clearRegionFailure, createRegionFailureState, getRegionHealth, recordRegionFailure, regionBackoffRemaining, setRegionHealth } = healthModule;
  const manifest = JSON.parse(fs.readFileSync(path.resolve(root, "region-companion/manifest.json"), "utf8"));
  const forkVersion = fs.readFileSync(path.resolve(root, "scripts/build.mjs"), "utf8").match(/FORK_VERSION = "([^"]+)"/)[1];

  assert.equal(normalizeRegionMode("off"), "off");
  assert.equal(normalizeRegionMode("hkmt"), "hkmt");
  assert.equal(normalizeRegionMode("random"), null);
  assert.equal(buildRegionPacScript("off"), null);
  assert.equal(getRegionProxyHost("hkmt"), "chromehk.paymentwiser.com:7777");
  assert.equal(getRegionProxyHost("mainland"), "chrome.paymentwiser.com:7777");

  const health = createRegionFailureState();
  assert.equal(recordRegionFailure(health, "hkmt", 1000).delayMs, 15000);
  assert.equal(recordRegionFailure(health, "hkmt", 2000).delayMs, 30000);
  assert.equal(regionBackoffRemaining(health, "hkmt", 5000), 27000);
  assert.equal(regionBackoffRemaining(health, "mainland", 5000), 0, "region failures are isolated by mode");
  clearRegionFailure(health, "hkmt");
  assert.equal(regionBackoffRemaining(health, "hkmt", 5000), 0);
  const firstHealthFailure = setRegionHealth(health, "hkmt", "degraded", 10000);
  const repeatedHealthFailure = setRegionHealth(health, "hkmt", "degraded", 11000);
  assert.equal(firstHealthFailure.delayMs, 15000);
  assert.equal(repeatedHealthFailure.changed, false, "one degraded period creates only one health backoff step");
  assert.equal(getRegionHealth(health, "hkmt"), "degraded");
  assert.equal(getRegionHealth(health, "mainland"), "unverified", "HKMT health cannot change Mainland health");
  setRegionHealth(health, "hkmt", "healthy", 12000);
  assert.equal(getRegionHealth(health, "hkmt"), "healthy");
  assert.equal(regionBackoffRemaining(health, "hkmt", 12000), 0);

  for (const [mode, expectedProxy] of [
    ["hkmt", "PROXY chromehk.paymentwiser.com:7777; DIRECT"],
    ["mainland", "PROXY chrome.paymentwiser.com:7777; DIRECT"]
  ]) {
    const makeFindProxy = new Function(`${buildRegionPacScript(mode)}; return FindProxyForURL;`);
    const findProxy = makeFindProxy();
    // Chromium's documented sanitization maps every HTTPS path/query on this origin
    // to the same PAC arguments. Only pass the sanitized arguments to the PAC here.
    const sanitized = chromiumSanitizedPacInput("https://api.bilibili.com/x/player/playurl?bvid=BV1&access_key=redacted");
    assert.deepEqual(sanitized, { url: "https://api.bilibili.com/", host: "api.bilibili.com" });
    const formerPathOnly = new Function(`
      function FindProxyForURL(url, host) {
        if (host === "api.bilibili.com" && url.indexOf("/x/player/playurl") >= 0) return "PROXY ${expectedProxy.split(" ")[1].split(";")[0]}";
        return "DIRECT";
      }
      return FindProxyForURL;
    `)();
    assert.equal(
      formerPathOnly(sanitized.url, sanitized.host),
      "DIRECT",
      "regression control: the former exact-path PAC fails on Chrome's sanitized HTTPS arguments"
    );
    assert.equal(
      findProxy(sanitized.url, sanitized.host),
      expectedProxy,
      `Chrome sanitized HTTPS input must use ${mode} api.bilibili.com host-level proxy policy`
    );
    const sanitizedPage = chromiumSanitizedPacInput("https://www.bilibili.com/bangumi/play/ss109700");
    assert.deepEqual(sanitizedPage, { url: "https://www.bilibili.com/", host: "www.bilibili.com" });
    assert.equal(
      findProxy(sanitizedPage.url, sanitizedPage.host),
      expectedProxy,
      `Chrome sanitized HTTPS input must use ${mode} www.bilibili.com host-level proxy policy`
    );
    const upperCaseHost = chromiumSanitizedPacInput("https://api.bilibili.com/");
    upperCaseHost.host = "API.BILIBILI.COM";
    assert.equal(findProxy(upperCaseHost.url, upperCaseHost.host), expectedProxy, "host comparison is case-insensitive");
    for (const [url, host] of [
      ["https://upos-sz-mirrorali.bilivideo.com/video.m4s", "upos-sz-mirrorali.bilivideo.com"],
      ["http://api.bilibili.com/x/player/playurl?bvid=BV1", "api.bilibili.com"],
      ["https://api.bilibili.com.evil.example/x/player/playurl?bvid=BV1", "api.bilibili.com.evil.example"],
      ["https://interface.bilibili.com/v1", "interface.bilibili.com"],
      ["https://unrelated.example/resource", "unrelated.example"]
    ]) {
      const pacInput = url.startsWith("https:") ? chromiumSanitizedPacInput(url) : { url, host };
      assert.equal(findProxy(pacInput.url, pacInput.host), "DIRECT");
    }
    for (const unrelatedApiPath of [
      "/x/web-interface/search/all?keyword=test",
      "/x/player/playinfo?bvid=BV1"
    ]) {
      assert.equal(
        findProxy(chromiumSanitizedPacInput(`https://api.bilibili.com${unrelatedApiPath}`).url, "api.bilibili.com"),
        expectedProxy,
        "sanitized HTTPS inputs from unrelated API paths also use the disclosed host-level proxy scope"
      );
    }
  }

  assert.deepEqual(manifest.permissions, ["proxy", "storage"]);
  assert.deepEqual(manifest.host_permissions, ["https://www.bilibili.com/*"], "the extension host permission is only needed for the page bridge");
  assert.equal(Object.hasOwn(manifest, "update_url"), false);
  // The Userscript candidate can advance without rebuilding or versioning the frozen
  // Region Companion artifact.
  assert.equal(manifest.version, "2026.10.1.0");
  assert.equal(manifest.version_name, "2026.10.1.0-fork");
  assert.notEqual(manifest.version_name, forkVersion);
  for (const forbidden of ["cookies", "webRequest", "declarativeNetRequest"]) {
    assert.equal(manifest.permissions.includes(forbidden), false);
  }
  const workerSource = fs.readFileSync(path.resolve(root, "region-companion/src/service-worker.js"), "utf8");
  const contentBridge = fs.readFileSync(path.resolve(root, "region-companion/src/content-bridge.js"), "utf8");
  const settingsSource = fs.readFileSync(path.resolve(root, "src/settings-panel.js"), "utf8");
  assert.match(settingsSource, /Chrome PAC 看不到 HTTPS 路徑/);
  assert.match(settingsSource, /Region proxy scope/);
  assert.match(settingsSource, /www\.bilibili\.com/);
  assert.match(settingsSource, /api\.bilibili\.com/);
  assert.match(settingsSource, /整個 HTTPS host/);
  assert.match(settingsSource, /加密的 Cookie/);
  assert.doesNotMatch(workerSource, /document\.cookie|GM_xmlhttpRequest|fetch\s*\(/);
  assert.doesNotMatch(contentBridge, /document\.cookie|fetch\s*\(|XMLHttpRequest/);

  let pageListener = null;
  const forwarded = [];
  const pageReplies = [];
  const pageWindow = {
    addEventListener: (type, listener) => { if (type === "message") pageListener = listener; },
    postMessage: (message, target) => pageReplies.push({ message, target })
  };
  vm.runInNewContext(contentBridge, {
    window: pageWindow,
    location: { origin: "https://www.bilibili.com" },
    chrome: { runtime: { sendMessage: (message, callback) => {
      forwarded.push(JSON.parse(JSON.stringify(message)));
      callback({ ok: true, regionMode: "hkmt", activeRegionMode: "hkmt", availability: true, health: "healthy", controlOwnership: "owned" });
    } } },
    Set
  });
  pageListener({ source: pageWindow, origin: "https://attacker.example", data: { channel: "__BTR_REGION_CONTROL_V1__", direction: "page-to-companion", requestId: "bad", operation: "set", regionMode: "mainland" } });
  assert.equal(forwarded.length, 0, "cross-origin messages are ignored");
  pageListener({ source: pageWindow, origin: "https://www.bilibili.com", data: {
    channel: "__BTR_REGION_CONTROL_V1__", direction: "page-to-companion", requestId: "r1", operation: "set",
    regionMode: "hkmt", cookie: "must-not-forward"
  } });
  assert.deepEqual(forwarded[0], { type: "btr-region:set", regionMode: "hkmt" });
  assert.equal(pageReplies[0].target, "https://www.bilibili.com");
  assert.equal(JSON.stringify(pageReplies[0].message).includes("must-not-forward"), false);
  assert.deepEqual(Object.keys(pageReplies[0].message.status).sort(), ["availability", "controlOwnership", "health", "regionMode"].sort());

  function createWorkerHarness({ control = "controllable_by_this_extension", failSet = false, initialValue = null } = {}) {
    const storage = {};
    const proxy = { value: initialValue, control, setCalls: [], clearCalls: 0 };
    const events = {};
    const runtime = { lastError: null };
    const chrome = {
      runtime: {
        get lastError() { return runtime.lastError; },
        onMessage: { addListener: (listener) => { events.message = listener; } },
        onInstalled: { addListener: (listener) => { events.installed = listener; } },
        onStartup: { addListener: (listener) => { events.startup = listener; } }
      },
      storage: { local: {
        get: (_key, callback) => callback({ ...storage }),
        set: (values, callback) => { Object.assign(storage, values); callback(); }
      } },
      proxy: {
        settings: {
          get: (_details, callback) => callback({ levelOfControl: proxy.control, value: proxy.value }),
          set: (details, callback) => {
            proxy.setCalls.push(details);
            if (failSet) {
              runtime.lastError = { message: "simulated" };
              callback();
              runtime.lastError = null;
            } else {
              proxy.value = details.value;
              proxy.control = "controlled_by_this_extension";
              callback();
            }
          },
          clear: (_details, callback) => {
            proxy.clearCalls += 1;
            proxy.value = null;
            proxy.control = "controllable_by_this_extension";
            callback();
          },
          onChange: { addListener: (listener) => { events.proxyChanged = listener; } }
        },
        onProxyError: { addListener: (listener) => { events.proxyError = listener; } }
      }
    };
    const importsRemoved = workerSource.replace(/^import .*;\s*$/gm, "");
    vm.runInNewContext(importsRemoved, {
      chrome,
      buildRegionPacScript,
      normalizeRegionMode,
      clearRegionFailure,
      createRegionFailureState,
      getRegionHealth,
      recordRegionFailure,
      regionBackoffRemaining,
      setRegionHealth,
      URL,
      console: { warn() {}, error() {} }
    });
    return {
      proxy,
      storage,
      changeProxy(value, control) {
        proxy.value = value;
        proxy.control = control;
        events.proxyChanged({ value: proxy.value, levelOfControl: proxy.control });
      },
      send(message, url = "https://www.bilibili.com/video/BV1") {
        return new Promise((resolve) => events.message(message, { url }, resolve));
      }
    };
  }

  const normal = createWorkerHarness();
  const started = await normal.send({ type: "btr-region:set", regionMode: "hkmt" });
  assert.equal(started.regionMode, "hkmt");
  assert.equal(started.activeRegionMode, "hkmt");
  assert.equal(started.health, "unverified");
  assert.match(normal.proxy.setCalls[0].value.pacScript.data, /chromehk\.paymentwiser\.com:7777/);
  const degraded = await normal.send({ type: "btr-region:health", regionMode: "hkmt", health: "degraded" });
  assert.equal(degraded.health, "degraded");
  const stillDegraded = await normal.send({ type: "btr-region:health", regionMode: "hkmt", health: "degraded" });
  assert.equal(stillDegraded.health, "degraded", "duplicate degraded reports do not accelerate the mode backoff");
  const healthy = await normal.send({ type: "btr-region:health", regionMode: "hkmt", health: "healthy" });
  assert.equal(healthy.health, "healthy");
  const stopped = await normal.send({ type: "btr-region:set", regionMode: "off" });
  assert.equal(stopped.health, "off");
  assert.equal(normal.proxy.clearCalls, 1);
  assert.equal(normal.proxy.value, null, "Region off removes only this extension's PAC so requests use DIRECT")

  const unrelatedPac = { mode: "pac_script", pacScript: { data: "function FindProxyForURL(){ return 'DIRECT'; }" } };
  const foreignOwner = createWorkerHarness({ control: "controlled_by_other_extensions", initialValue: unrelatedPac });
  const declined = await foreignOwner.send({ type: "btr-region:set", regionMode: "hkmt" });
  assert.equal(declined.controlOwnership, "conflict");
  await foreignOwner.send({ type: "btr-region:set", regionMode: "off" });
  assert.equal(foreignOwner.proxy.clearCalls, 0, "Off never clears another extension's proxy");
  assert.deepEqual(foreignOwner.proxy.value, unrelatedPac, "the pre-existing proxy config is preserved");

  const mismatchedOwned = createWorkerHarness({ control: "controlled_by_this_extension", initialValue: unrelatedPac });
  const mismatchRefused = await mismatchedOwned.send({ type: "btr-region:set", regionMode: "mainland" });
  assert.equal(mismatchRefused.controlOwnership, "lost", "this extension does not adopt an unknown PAC as its own");
  await mismatchedOwned.send({ type: "btr-region:set", regionMode: "off" });
  assert.equal(mismatchedOwned.proxy.clearCalls, 0, "Off does not clear a proxy value that fails exact ownership match");

  const ownershipLost = createWorkerHarness();
  await ownershipLost.send({ type: "btr-region:set", regionMode: "hkmt" });
  ownershipLost.changeProxy(unrelatedPac, "controlled_by_other_extensions");
  const lostStatus = await ownershipLost.send({ type: "btr-region:get" });
  assert.equal(lostStatus.regionMode, "off");
  assert.equal(lostStatus.health, "unavailable");
  assert.equal(lostStatus.controlOwnership, "lost");
  await ownershipLost.send({ type: "btr-region:set", regionMode: "off" });
  assert.equal(ownershipLost.proxy.clearCalls, 0, "ownership loss never triggers a blind clear");

  const conflict = createWorkerHarness({ control: "controlled_by_other_extensions" });
  const refused = await conflict.send({ type: "btr-region:set", regionMode: "mainland" });
  assert.equal(refused.health, "unavailable");
  assert.equal(refused.reason, "proxy_control_conflict");
  assert.equal(conflict.proxy.setCalls.length, 0);

  const failed = createWorkerHarness({ failSet: true });
  const failure = await failed.send({ type: "btr-region:set", regionMode: "hkmt" });
  assert.equal(failure.activeRegionMode, "off");
  assert.equal(failure.health, "unavailable");
  assert.ok(failure.retryAfterMs > 0);
  const afterFailure = await failed.send({ type: "btr-region:get" });
  assert.equal(afterFailure.regionMode, "off", "failed region setup leaves normal Bilibili routing selected");
  assert.equal(failed.proxy.setCalls.length, 1, "failed region setup does not retry on every status read");

  const isolated = createWorkerHarness();
  const [hkmt, mainland] = await Promise.all([
    isolated.send({ type: "btr-region:set", regionMode: "hkmt" }),
    isolated.send({ type: "btr-region:set", regionMode: "mainland" })
  ]);
  assert.equal(hkmt.regionMode, "hkmt");
  assert.equal(mainland.regionMode, "mainland");
  assert.equal(isolated.proxy.setCalls.length, 2, "mode changes are serialized");
  assert.match(isolated.proxy.value.pacScript.data, /chrome\.paymentwiser\.com:7777/);
  const denied = await isolated.send({ type: "btr-region:set", regionMode: "off" }, "https://evil.example/");
  assert.equal(denied.reason, "untrusted_sender");

  console.log("PASS Chrome sanitized HTTPS PAC input; hkmt/mainland api + www host-level proxy; off, unrelated hosts, and media CDN direct; proxy ownership isolation");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
