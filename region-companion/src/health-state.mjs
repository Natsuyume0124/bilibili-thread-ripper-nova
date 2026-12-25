import { REGION_MODES } from "./pac.mjs";

export const REGION_FIRST_BACKOFF_MS = 15000;
export const REGION_MAX_BACKOFF_MS = 120000;
export const REGION_MAX_FAILURES = 8;

// There are exactly two proxied routes. A fixed object keeps the region health state bounded.
export function createRegionFailureState() {
  return {
    hkmt: { count: 0, retryAt: 0, health: "unverified" },
    mainland: { count: 0, retryAt: 0, health: "unverified" }
  };
}

// The same table as an earlier life of the worker left it in chrome.storage.session.
export function restoreRegionFailureState(saved) {
  const state = createRegionFailureState();
  for (const mode of Object.keys(state)) {
    const { count, retryAt, health } = saved?.[mode] || {};
    if (Number.isInteger(count) && count >= 0) state[mode].count = Math.min(REGION_MAX_FAILURES, count);
    if (Number.isFinite(retryAt) && retryAt > 0) state[mode].retryAt = retryAt;
    if (["healthy", "degraded", "unavailable"].includes(health)) state[mode].health = health;
  }
  return state;
}

export function recordRegionFailure(state, mode, now = Date.now()) {
  if (!REGION_MODES.includes(mode) || mode === "off") return { count: 0, retryAt: 0, delayMs: 0 };
  const item = state[mode];
  item.count = Math.min(REGION_MAX_FAILURES, item.count + 1);
  const delayMs = Math.min(REGION_MAX_BACKOFF_MS, REGION_FIRST_BACKOFF_MS * (2 ** (item.count - 1)));
  item.retryAt = now + delayMs;
  item.health = "degraded";
  return { count: item.count, retryAt: item.retryAt, delayMs };
}

export function clearRegionFailure(state, mode) {
  if (!REGION_MODES.includes(mode) || mode === "off") return;
  state[mode].count = 0;
  state[mode].retryAt = 0;
  state[mode].health = "unverified";
}

export function setRegionHealth(state, mode, health, now = Date.now()) {
  if (!REGION_MODES.includes(mode) || mode === "off" || !["unverified", "healthy", "degraded", "unavailable"].includes(health)) {
    return { changed: false, health: "off", count: 0, retryAt: 0, delayMs: 0 };
  }
  const item = state[mode];
  if (item.health === health) return { changed: false, health, count: item.count, retryAt: item.retryAt, delayMs: 0 };
  if (health === "degraded") {
    const failure = recordRegionFailure(state, mode, now);
    return { changed: true, health, ...failure };
  }
  if (health === "healthy") clearRegionFailure(state, mode);
  item.health = health;
  return { changed: true, health, count: item.count, retryAt: item.retryAt, delayMs: 0 };
}

export function getRegionHealth(state, mode) {
  if (!REGION_MODES.includes(mode) || mode === "off") return "off";
  return state[mode].health;
}

export function regionBackoffRemaining(state, mode, now = Date.now()) {
  if (!REGION_MODES.includes(mode) || mode === "off") return 0;
  return Math.min(REGION_MAX_BACKOFF_MS, Math.max(0, state[mode].retryAt - now));
}
