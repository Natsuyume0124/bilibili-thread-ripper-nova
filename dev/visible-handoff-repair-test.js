"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.resolve(__dirname, "..");
const mse = fs.readFileSync(path.join(root, "src/native-mse-player.js"), "utf8");
const pageHook = fs.readFileSync(path.join(root, "src/page-hook.js"), "utf8");
const regionResolver = fs.readFileSync(path.join(root, "src/region-resolver.js"), "utf8");

test("the accepted 0.6.1 Region identity repair remains in the candidate", () => {
  assert.match(regionResolver, /function classifyContentIdentityTransition\(/);
  assert.match(regionResolver, /return "METADATA_ENRICHMENT"/);
  assert.match(regionResolver, /return "CONTENT_CONFLICT"/);
  assert.match(pageHook, /if \(transition === "METADATA_ENRICHMENT"\)/);
  assert.match(pageHook, /else if \(transition !== "SAME"\)[\s\S]*?restartPlayer\(true\)/);
});

test("handoff uses a late native snapshot and gates a matching presented frame", () => {
  assert.match(mse, /function readNativeHandoffSnapshot\(\)/);
  assert.match(mse, /video\.currentTime\)[\s\S]*?currentSrc: String\(video\.currentSrc \|\| video\.src \|\| ""\)/);
  assert.match(mse, /function waitForPresentedNativeFrame\(/);
  assert.match(mse, /video\.requestVideoFrameCallback\(/);
  assert.match(mse, /NATIVE_HANDOFF_FRAME_WAIT_MS = 225/);
  assert.match(mse, /nativeFrameMatchesTarget\(metadata\.mediaTime, targetState\.time\)/);
  assert.doesNotMatch(mse, /function waitForResumeFrame\(/);
});

test("final freeze, shield decision, and destructive source swap share one synchronous commit", () => {
  assert.match(mse, /await prepareAndCommitNativeHandoff\(candidate, playbackState, request, objectUrl\)/);
  const begin = mse.indexOf("function commitNativeHandoffSync(");
  const end = mse.indexOf("async function prepareAndCommitNativeHandoff(", begin);
  assert.ok(begin >= 0 && end > begin);
  const commit = mse.slice(begin, end);
  const finalTimeRead = commit.indexOf("const position = ownerPosition()");
  const finalSourceRead = commit.indexOf("video.currentSrc || video.src");
  const freezeAt = commit.indexOf("candidate.startTime = handoffTime");
  const captureAt = commit.indexOf("captureHandoffShield(candidate)");
  const pauseAt = commit.indexOf("pauseForInternalReason(candidate, true);");
  const sourceAt = commit.indexOf("video.src = objectUrl;");
  const loadAt = commit.indexOf("video.load();");
  assert.ok(finalTimeRead >= 0 && finalSourceRead > finalTimeRead && freezeAt > finalSourceRead
    && captureAt > freezeAt && pauseAt > captureAt && sourceAt > pauseAt && loadAt > sourceAt);
  assert.doesNotMatch(commit, /\bawait\b|new Promise\s*\(|setTimeout\s*\(|requestAnimationFrame\s*\(|requestVideoFrameCallback\s*\(/);
  assert.match(mse, /candidate\.forceStartTime = true/);
});

test("frame-gate state is bounded and exposed without native source URLs", () => {
  assert.match(mse, /nativeHandoff: handoffCandidate\?\.nativeHandoff \? \{ \.\.\.handoffCandidate\.nativeHandoff \} : lastNativeHandoff \? \{ \.\.\.lastNativeHandoff \} : null/);
  const debugStart = mse.indexOf("nativeHandoff: handoffCandidate?.nativeHandoff");
  const debugLine = mse.slice(debugStart, debugStart + 120);
  assert.doesNotMatch(debugLine, /currentSrc|signed|token/i);
  assert.match(mse, /pendingNativeHandoffCancel\?\.\("request_superseded"\)/);
});

test("page-hook preserves an already committed player when a replacement candidate aborts", () => {
  const begin = pageHook.indexOf("onHandoffAbort({");
  const end = pageHook.indexOf("onSegment(event)", begin);
  assert.ok(begin >= 0 && end > begin);
  const handler = pageHook.slice(begin, end);
  const preserve = handler.indexOf("if (committedOwnerPresent) return;");
  const dropPlayer = handler.indexOf("player = null;");
  assert.ok(preserve >= 0 && dropPlayer > preserve, "committed-owner guard must precede provisional player cleanup");
  assert.match(handler, /scheduleAutoRetake\(route\)/);
  assert.match(pageHook, /if \(autoRetakeCount >= 3\) return/);
});

// 0.7.3 review: the one-fatal latch must not end a player whose committed session is still
// playing after a provisional replacement failed before its commit.
test("a failed provisional replacement does not latch the player's fatal report", () => {
  const fatal = mse.slice(mse.indexOf("function fatal(candidate, error"), mse.indexOf("function waitForOwnedSourceOpen("));
  assert.match(fatal, /const committedOwnerKept = precommit && Boolean\(session && session !== candidate\s+&& session\.handoffCommitted && !session\.disposed && !session\.fatal\)/);
  assert.match(fatal, /options\.onFatal\?\.\(error, domain, \{ committedOwnerKept \}\)/);
  const handler = pageHook.slice(pageHook.indexOf("onFatal(error, failureDomain"), pageHook.indexOf("playinfo\n      });"));
  assert.match(handler, /^onFatal\(error, failureDomain = "mse", \{ committedOwnerKept = false \} = \{\}\)/);
  assert.match(handler, /if \(!committedOwnerKept\) fatalReported = true;/);
  assert.doesNotMatch(handler, /^\s*fatalReported = true;/m, "no unconditional latch");
  // The fallback timer still checks the state the committed session reports.
  assert.match(handler, /stats\.playerState === "error"\) \{\s+stopPlayer\(true\);/);
});
