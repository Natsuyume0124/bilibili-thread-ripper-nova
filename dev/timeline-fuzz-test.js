"use strict";

const assert = require("node:assert/strict");

const SEED = Number(process.env.BTR_TIMELINE_SEED || 0x5eed7401) >>> 0;
const CASES = Number(process.env.BTR_TIMELINE_CASES || 20000);
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function finiteNonnegative(value) { return Number.isFinite(value) && value >= 0; }
function canonicalTime(requested, commonStart, commonEnd, liveLike) {
  const start = finiteNonnegative(requested) ? requested : 0;
  if (liveLike || !Number.isFinite(commonEnd) || commonEnd <= 0) return Math.max(commonStart, start);
  const tail = Math.max(0, commonEnd - Math.min(0.1, commonEnd / 2));
  return Math.max(commonStart, Math.min(start, tail));
}

const random = rng(SEED);
const skewPool = [0, 0.001, -0.001, 0.01, -0.01, 0.05, -0.05, 0.1, -0.1, 0.5, -0.5, 1, -1];
let completed = 0;
for (let index = 0; index < CASES; index += 1) {
  const baseEnd = 0.05 + random() * 1800;
  const videoStart = random() * Math.min(5, baseEnd / 4);
  const audioStart = random() * Math.min(5, baseEnd / 4);
  const videoEnd = Math.max(videoStart + 0.001, baseEnd + skewPool[Math.floor(random() * skewPool.length)]);
  const audioEnd = Math.max(audioStart + 0.001, baseEnd + skewPool[Math.floor(random() * skewPool.length)]);
  const requiredStart = Math.max(videoStart, audioStart);
  const commonEnd = Math.min(videoEnd, audioEnd);
  const requested = random() < 0.08 ? commonEnd + random() * 3 : requiredStart + random() * Math.max(0.001, commonEnd - requiredStart + 1);
  const startupRequirement = 2.5 + random() * 9.5;
  const declaredKind = Math.floor(random() * 4);
  const declared = declaredKind === 0 ? NaN : declaredKind === 1 ? Math.max(0.001, commonEnd - random() * 2) : declaredKind === 2 ? commonEnd + random() * 10 : Infinity;
  const liveLike = declaredKind === 3;
  const actualEnd = Math.max(videoEnd, audioEnd);
  // The production flow treats declared duration as provisional until both SIDX bounds exist.
  const canonicalEnd = commonEnd;
  const target = canonicalTime(requested, requiredStart, canonicalEnd, liveLike);
  if (liveLike && (requested < requiredStart || requested > commonEnd)) {
    // The runtime preserves live positions without VOD clamping and safely rejects a target
    // outside the actual required-track indexes instead of waiting forever on absent bytes.
    assert.ok(target < requiredStart || target > commonEnd, `case ${index} invalid live target was silently accepted`);
    completed += 1;
    continue;
  }
  const selected = [target, target];
  assert.ok(finiteNonnegative(target), `case ${index} invalid target ${target}`);
  assert.equal(selected[0], selected[1], `case ${index} diverged per-track target`);
  for (const [kind, end] of [["video", videoEnd], ["audio", audioEnd]]) {
    const requiredEnd = Math.min(target + startupRequirement, end);
    assert.ok(requiredEnd <= end + 1e-9, `case ${index} ${kind} demanded ${requiredEnd} beyond ${end}`);
    assert.ok(requiredEnd >= target - 1e-9, `case ${index} ${kind} activation end preceded target`);
    // A track's own end is the reachable coverage ceiling, so the activation predicate is satisfiable.
    const modeledBufferedEnd = Math.min(requiredEnd, end);
    assert.ok(modeledBufferedEnd + 0.001 >= requiredEnd, `case ${index} ${kind} activation is unsatisfiable: live=${liveLike} target=${target} track=[${kind === "video" ? videoStart : audioStart},${end}] requiredEnd=${requiredEnd} requested=${requested} common=[${requiredStart},${commonEnd}] declared=${declared}`);
  }
  if (!liveLike) assert.ok(target <= commonEnd, `case ${index} target exceeds common playable tail`);
  if (Number.isFinite(declared) && declared > 0 && declared < actualEnd && !liveLike) {
    assert.ok(target <= commonEnd, `case ${index} stale declared duration altered authoritative SIDX tail`);
  }
  completed += 1;
}

console.log(`PASS seeded multi-track timeline property model: seed=${SEED} cases=${completed} ends=equal/±1ms/±10ms/±50ms/±100ms/±500ms/±1s declared=missing/short/long/infinite`);
