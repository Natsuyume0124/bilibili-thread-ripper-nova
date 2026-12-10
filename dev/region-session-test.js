"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const context = vm.createContext({ DOMException, Object, Map, Set, Error, String });
context.globalThis = context;
vm.runInContext(fs.readFileSync(path.join(root, "src/region-session.js"), "utf8"), context);
const tools = context.__BTR_REGION_SESSION__;

const fullOff = tools.createSessionIdentity("bv1:p2", "full", "off");
const fullHkmt = tools.createSessionIdentity("bv1:p2", "full", "hkmt");
const compatHkmt = tools.createSessionIdentity("bv1:p2", "compat", "hkmt");
assert.notEqual(fullOff.key, fullHkmt.key, "region mode is part of the session/failure identity");
assert.notEqual(fullHkmt.key, compatHkmt.key, "transport mode is part of the session/failure identity");
assert.equal(tools.createSessionIdentity("bv1:p2", "bad", "invalid").key, fullOff.key);

const lifecycle = tools.createGenerationScope();
const oldGeneration = lifecycle.current;
const playinfoController = new AbortController();
const refreshController = new AbortController();
const releasePlayinfo = lifecycle.track(playinfoController, oldGeneration);
lifecycle.track(refreshController, oldGeneration);
const nextGeneration = lifecycle.advance(new DOMException("Region changed", "AbortError"));
assert.equal(nextGeneration, oldGeneration + 1);
assert.equal(playinfoController.signal.aborted, true, "mode invalidation aborts owned PlayURL requests");
assert.equal(refreshController.signal.aborted, true, "mode invalidation aborts URL refresh requests");
assert.equal(lifecycle.isCurrent(oldGeneration), false, "callbacks from the old generation are stale");
assert.equal(lifecycle.isCurrent(nextGeneration), true);
releasePlayinfo();

const staleController = new AbortController();
lifecycle.track(staleController, oldGeneration);
assert.equal(staleController.signal.aborted, true, "a request registered after invalidation cannot join the new generation");

const currentController = new AbortController();
const releaseCurrent = lifecycle.track(currentController, nextGeneration);
releaseCurrent();
lifecycle.advance();
assert.equal(currentController.signal.aborted, false, "completed requests are released and are not retained or aborted later");

const pageHook = fs.readFileSync(path.join(root, "src/page-hook.js"), "utf8");
assert.match(pageHook, /createGenerationScope\?\.\(\)/);
assert.match(pageHook, /advanceRouteGeneration\(reason\)/);
assert.match(pageHook, /context\.generation/);
assert.match(pageHook, /initialTime: isPodSwitch \? 0 : playbackRestore \? playbackRestore\.time/);
assert.match(pageHook, /initialResume: isPodSwitch \? pendingPodSwitch\.resume : playbackRestore \? playbackRestore\.playing/);
const regionFailureStart = pageHook.indexOf('if (identity.regionMode !== "off") {', pageHook.indexOf("async function startPlayer"));
const playerFailureAfter = pageHook.indexOf('recordTakeoverFailure(route, "playinfo", error);', regionFailureStart);
const isolatedRegionFailure = pageHook.slice(regionFailureStart, playerFailureAfter);
assert.ok(regionFailureStart >= 0 && playerFailureAfter > regionFailureStart);
assert.match(isolatedRegionFailure, /regionBlockedRoute = route/);
assert.match(isolatedRegionFailure, /reportRegionHealth\("degraded"/);
assert.doesNotMatch(isolatedRegionFailure, /recordTakeoverFailure|cdnBans|takeoverCircuit/,
  "region control-plane failures do not enter CDN or player failure accounting");

console.log("Region identity, generation invalidation, and playback-intent tests passed");
