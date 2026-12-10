"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

// Reuse the existing handoff suite's DOM, MSE, SourceBuffer, and deterministic
// sourceopen controls. Only the fixture declarations are shared. Both suites
// run their own tests. BTR_PLAYBACK_SOURCE_ROOT permits testing an exact baseline.
const dev = path.resolve(__dirname, "..");
const source = path.resolve(process.env.BTR_PLAYBACK_SOURCE_ROOT || path.join(dev, "../src"));
const existing = fs.readFileSync(path.join(dev, "native-handoff-test.js"), "utf8");
const boundary = existing.indexOf('test("01 early zero');
assert.ok(boundary > 0, "existing handoff fixture boundary");
const fixtureFactory = vm.compileFunction(existing.slice(0, boundary) + "\nreturn { fixture, playinfo, waitFor };", ["require", "__dirname"]);
const { fixture, playinfo, waitFor } = fixtureFactory(require, path.join(source, "../dev"));
const identity = { key: "video-a:p1|full|off", contentKey: "video-a:p1:c15" };

function create(physical, target, more = {}, media = {}) {
  const h = fixture({ createPlayer: false, currentTime: physical, initialTime: target, openMediaSource: true, rvfc: false, ...media });
  const states = [];
  h.player = h.create({ identity, onState: state => states.push(state), ...more });
  h.states = states;
  return h;
}

for (const [label, physical, target, provenance] of [
  ["new collection item", 120, 0, "NEW_CONTENT"],
  ["Region restore", 0, 120, "REGION_RESTORE"],
  ["identified direct factory start", 120, 0, undefined],
  ["identified direct factory restore", 0, 120, undefined]
]) {
  test("F02 " + label + " reaches the requested video and audio segments", async () => {
    const h = create(physical, target, { initialTimeSource: provenance });
    await waitFor(() => h.player.getDebug().playbackActivated);
    const debug = h.player.getDebug();
    assert.equal(debug.nativeHandoff.selectedTime, target);
    assert.equal(debug.nativeHandoff.positionProvenance, provenance || "EXPLICIT_INITIAL_TIME");
    assert.equal(h.video.currentTime, target);
    assert.ok(debug.tracks.length === 2 && debug.tracks.every(t => t.startupPosition === target));
    assert.equal(debug.nativeHandoff.shieldCaptured, false);
  });
}

for (const [provenance, expected] of [["NEW_CONTENT", 0], ["REGION_RESTORE", 0.25]]) {
  test("F02 seek before commit respects content for " + provenance, async () => {
    const target = provenance === "NEW_CONTENT" ? 0 : 120;
    const h = create(18, target, { initialTimeSource: provenance });
    h.video.userSeek(0.25);
    await waitFor(() => h.player.getDebug().playbackActivated);
    assert.equal(h.player.getDebug().nativeHandoff.selectedTime, expected);
    assert.equal(h.video.currentTime, expected);
  });
}

test("F02 ordinary identified handoff follows native playback without an explicit target", async () => {
  const h = create(87, 0, { initialTime: undefined });
  await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.video.currentTime, 87);
  assert.equal(h.player.getDebug().nativeHandoff.positionProvenance, "NATIVE_MEDIA");
});

test("F10 full startup covers sourceopen, headers and media; resume preserves first playing time", async () => {
  const h = create(0, 0, {}, { openMediaSource: false, metaGateCall: 1 });
  await waitFor(() => h.player.getDebug().sourceOpen.status === "WAITING");
  h.advanceClock(250);
  const mse = h.mediaSources.at(-1);
  mse.readyState = "open";
  mse.dispatchEvent(new Event("sourceopen"));
  await waitFor(() => h.getMetaCallCount() >= 1);
  h.advanceClock(300);
  h.releaseMetaGate();
  await waitFor(() => h.player.getDebug().playbackActivated);
  const before = h.player.getDebug();
  assert.ok(before.startupPhases.mediaSourceOpenMs >= 250);
  assert.ok(before.startupPhases.trackHeadersMs >= 550);
  assert.ok(before.startupPhases.mediaTransferStartMs >= before.startupPhases.trackHeadersMs);
  assert.ok(before.startupPhases.firstAppendMs >= before.startupPhases.mediaTransferStartMs);
  assert.ok(before.startupPhases.bufferTargetMs >= before.startupPhases.firstAppendMs);
  assert.equal(before.startupTotalMs, null);
  await h.video.play();
  await waitFor(() => h.player.getDebug().startupPhases.playingMs != null);
  const first = h.player.getDebug().startupTotalMs;
  assert.ok(first >= before.startupPhases.bufferTargetMs);
  h.video.pause();
  h.advanceClock(3000);
  await h.video.play();
  const after = h.player.getDebug();
  assert.equal(after.startupTotalMs, first);
  assert.equal(after.startupPhases.playingMs, first);
  assert.ok(after.startupPhases.lastPlayingMs >= first + 3000);
});

test("F12 an activated session with insufficient browser readiness stays buffering", async () => {
  const h = create(0, 0, {}, { readyState: 1 });
  await waitFor(() => h.player.getDebug().playbackActivated);
  assert.equal(h.states.at(-1).playerState, "buffering");
  h.video.readyState = 3;
  h.video.dispatchEvent(new Event("canplay"));
  assert.equal(h.states.at(-1).playerState, "ready");
  h.video.readyState = 2;
  h.video.dispatchEvent(new Event("waiting"));
  assert.equal(h.states.at(-1).playerState, "buffering");
  assert.equal(h.player.isPlaybackReady(), false);
});

for (const [code, domain] of [[2, "transport"], [3, "mse"], [4, "mse"]]) {
  test("F12 selected resource MediaError " + code + " reaches fatal once", async () => {
    const h = create(0, 0);
    await waitFor(() => h.player.getDebug().playbackActivated);
    h.video.error = { code };
    h.video.dispatchEvent(new Event("error"));
    h.video.dispatchEvent(new Event("error"));
    h.video.dispatchEvent(new Event("ended"));
    assert.equal(h.states.at(-1).playerState, "error");
    assert.equal(h.fatalErrors.length, 1);
    assert.equal(h.fatalErrors[0].domain, domain);
    assert.match(h.fatalErrors[0].message, new RegExp("MediaError " + code));
  });
}

test("F12 a native or displaced source error never enters the full player's breaker", async () => {
  const h = create(0, 0);
  h.video.error = { code: 3 };
  h.video.dispatchEvent(new Event("error"));
  h.video.error = null;
  await waitFor(() => h.player.getDebug().playbackActivated);
  h.video.src = "https://example.invalid/new-native.mp4";
  h.video.error = { code: 4 };
  h.video.dispatchEvent(new Event("error"));
  h.player.destroy();
  assert.equal(h.video.src, "https://example.invalid/new-native.mp4");
  assert.equal(h.fatalErrors.length, 0);
});

function pageWithNativeScheduler() {
  const h = fixture({ currentTime: 18, initialTime: undefined, createPlayer: false, openMediaSource: true, rvfc: false });
  const g = h.context;
  const nativeUrl = h.video.src;
  const bvid = "BV1fixture01";
  const compatStarts = [];
  let schedulerRunning = true;
  const scheduler = {
    isStarted: () => schedulerRunning,
    stop() { schedulerRunning = false; },
    start() { schedulerRunning = true; }
  };
  const processor = { getScheduleController: () => scheduler };
  g.player = { __core: () => ({ getCorePlayer: () => ({ getActiveStream: () => ({ getProcessors: () => [processor] }) }) }) };
  Object.assign(h.container, { clientWidth: 800, isConnected: true, querySelector: sel => sel === "video" ? h.video : null });
  h.video.isConnected = true;
  Object.assign(g, {
    location: new URL("https://www.bilibili.com/video/" + bvid),
    history: { replaceState() {}, pushState() {} },
    localStorage: { getItem: () => null },
    fetch() { throw new Error("unexpected network access"); },
    postMessage() {},
    __INITIAL_STATE__: { videoData: { bvid, cid: 15 } },
    __playinfo__: playinfo,
    __BTR_REGION_RESOLVER__: { resolveUgcPlayinfo: async () => ({ cid: 15, playinfo }) },
    __BILI_NATIVE_RANGE_PLAYER_FACTORY__: {
      supports: () => true,
      createNativePlayer() {
        compatStarts.push({ src: h.video.src, time: h.video.currentTime, schedulerRunning });
        return { nativeTransport: true, video: h.video, destroy() {} };
      }
    }
  });
  g.__BILI_CDN_RESOLVER_FACTORY__.createBanList = () => null;
  g.__BILI_IDM_DOWNLOADER_FACTORY__.autoConcurrency.subscribe = () => {};
  const normalize = g.__BILI_RANGE_CORE__.normalizeSettings;
  g.__BILI_RANGE_CORE__.normalizeSettings = value => normalize({ enabled: true, takeover: "full", ...value });
  g.document.documentElement.getAttribute = () => null;
  Object.assign(g.document, {
    querySelector: sel => sel === ".bpx-player-container" ? h.container : null,
    querySelectorAll: () => [],
    getElementById: () => null,
    addEventListener() {}
  });
  let maintenance;
  const setIntervalForFixture = g.setInterval;
  g.setInterval = (fn, delay) => {
    if (delay !== 1000) return setIntervalForFixture(fn, delay);
    maintenance = fn;
    return null;
  };
  g.addEventListener = (type, fn) => { if (type === "message") g.receiveMessage = fn; };
  for (const module of ["fallback-policy.js", "page-hook.js"]) {
    vm.runInContext(fs.readFileSync(path.join(source, module), "utf8"), g, { filename: module });
  }
  const setMode = mode => {
    g.requestedMode = mode;
    vm.runInContext('receiveMessage({source: globalThis, data: {channel: "__BILI_RANGE_ACCELERATOR_V1__", type: "settings", payload: { takeover: requestedMode }}})', g);
  };
  return { h, debug: g.__biliThreadRipperDebug, nativeUrl, setMode, maintenance: () => maintenance(), compatStarts, running: () => schedulerRunning };
}

for (const trigger of ["settings", "decode error"]) {
  test("F11/F12 Full hands back the native source, progress and scheduler once after " + trigger, async () => {
    const page = pageWithNativeScheduler();
    page.setMode("full");
    await waitFor(() => page.debug.getPlayer()?.getDebug().playbackActivated);
    page.maintenance();
    assert.equal(page.running(), false);
    page.h.video.currentTime = 36;
    if (trigger === "settings") page.setMode("compat");
    else {
      page.h.video.error = { code: 3 };
      page.h.video.dispatchEvent(new Event("error"));
      page.h.video.dispatchEvent(new Event("error"));
    }
    await waitFor(() => page.compatStarts.length > 0);
    assert.deepEqual(page.compatStarts, [{ src: page.nativeUrl, time: 36, schedulerRunning: true }]);
    assert.equal(page.debug.getPlayer().nativeTransport, true);
    const report = JSON.parse(page.debug.report());
    assert.equal(report.fallback.transitions.length, trigger === "settings" ? 0 : 1);
  });
}


for (const [label, sameItem, precommit] of [
  ["same item after commit", true, false],
  ["same item before commit", true, true],
  ["different item", false, false]
]) {
  test("F02/F11 chained Full restart preserves native ownership for " + label, async () => {
    const h = fixture({ currentTime: 18, createPlayer: false, openMediaSource: true, rvfc: false });
    const nativeSrc = h.video.src;
    const first = h.create({ identity: { videoPartKey: "A:p1", key: "A:p1|full|off" } });
    await waitFor(() => first.getDebug().playbackActivated);
    h.video.currentTime = 36;
    const retiredUrl = h.video.src;
    first.destroy({ resumeNative: false });
    if (!sameItem) h.video.currentSrc = retiredUrl; // Browser resource selection can lag the src attribute.
    await Promise.resolve(); // Drain the old element mutation before the next observer attaches.
    assert.equal(h.video.src, "");
    const part = sameItem ? "A:p1" : "B:p1";
    const second = h.create({
      identity: { videoPartKey: part, key: part + "|full|hkmt" },
      initialTime: sameItem ? 36 : 0, initialTimeSource: sameItem ? "REGION_RESTORE" : "NEW_CONTENT"
    });
    if (!precommit) await waitFor(() => second.getDebug().playbackActivated);
    second.destroy({ resumeNative: true });
    assert.equal(h.video.src, sameItem ? nativeSrc : "");
    if (sameItem) assert.equal(h.video.currentTime, 36);
  });
}
