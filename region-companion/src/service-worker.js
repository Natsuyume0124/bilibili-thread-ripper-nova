import { buildRegionPacScript, normalizeRegionMode } from "./pac.mjs";
import { clearRegionFailure, createRegionFailureState, getRegionHealth, regionBackoffRemaining, restoreRegionFailureState, setRegionHealth } from "./health-state.mjs";

const STORAGE_KEY = "btrRegionMode";
const REASON_CODES = new Set(["transport", "http", "api", "proxy"]);
// Chrome ends this worker after about 30 idle seconds, and the next event starts a new one. What
// it knew is kept here for as long as the browser runs.
const SESSION_KEY = "btrRegionState";
const OWNERSHIP = new Set(["owned", "released", "conflict", "lost", "unknown"]);
// How long Chrome leaves a proxy that failed out of use, connecting directly meanwhile.
const DIRECT_MS = 5 * 60 * 1000;
let REGION_FAILURES = createRegionFailureState();

let activeMode = "off";
let requestedMode = "off";
let reason = "";
let controlOwnership = "released";
// Until when requests to the two hosts may be going out without the proxy.
let directUntil = 0;
let hydrated = false;
let saved = "";
let modeQueue = Promise.resolve();

// Everything that reads or changes the state above runs here, one at a time.
function enqueue(task) {
  const pending = modeQueue.then(async () => {
    await hydrate();
    try { return await task(); }
    finally { await saveState(); }
  });
  modeQueue = pending.catch(() => {});
  return pending;
}

const stateText = () => JSON.stringify({ activeMode, requestedMode, reason, controlOwnership, directUntil, failures: REGION_FAILURES });

function saveState() {
  const next = stateText();
  if (next === saved || !chrome.storage.session) return Promise.resolve();
  saved = next;
  return chromeCall((done) => chrome.storage.session.set({ [SESSION_KEY]: next }, done)).catch(() => { saved = ""; });
}

function readState() {
  return new Promise((resolve) => {
    if (!chrome.storage.session) { resolve(null); return; }
    chrome.storage.session.get(SESSION_KEY, (items) => {
      if (chrome.runtime.lastError) { resolve(null); return; }
      try { resolve(JSON.parse(items?.[SESSION_KEY] || "null")); }
      catch (_error) { resolve(null); }
    });
  });
}

async function hydrate() {
  if (hydrated) return;
  const stored = await readState();
  if (stored && typeof stored === "object") {
    activeMode = normalizeRegionMode(stored.activeMode) || "off";
    requestedMode = normalizeRegionMode(stored.requestedMode) || "off";
    reason = typeof stored.reason === "string" ? stored.reason : "";
    controlOwnership = OWNERSHIP.has(stored.controlOwnership) ? stored.controlOwnership : "unknown";
    directUntil = Number.isFinite(stored.directUntil) ? stored.directUntil : 0;
    REGION_FAILURES = restoreRegionFailureState(stored.failures);
    saved = stateText();
  } else {
    // The browser or the extension has just started. Chrome keeps the PAC over both.
    requestedMode = await readMode();
    const state = requestedMode === "off" ? null : await getProxyState().catch(() => null);
    if (isOwnedProxyState(state) && regionPacMode(state.value) === requestedMode) {
      activeMode = requestedMode;
      controlOwnership = "owned";
      reason = "awaiting_playurl";
    }
  }
  hydrated = true;
}

function chromeCall(call) {
  return new Promise((resolve, reject) => {
    call(() => {
      const lastError = chrome.runtime.lastError;
      if (lastError) reject(new Error("chrome_api_error"));
      else resolve();
    });
  });
}

function getProxyState() {
  return new Promise((resolve, reject) => {
    chrome.proxy.settings.get({ incognito: false }, (setting) => {
      if (chrome.runtime.lastError || !setting) reject(new Error("proxy_state_unavailable"));
      else resolve({ levelOfControl: setting.levelOfControl || "unknown", value: setting.value || null });
    });
  });
}

function regionPacMode(value) {
  if (value?.mode !== "pac_script" || typeof value.pacScript?.data !== "string") return "";
  for (const mode of ["hkmt", "mainland"]) {
    if (value.pacScript.data === buildRegionPacScript(mode)) return mode;
  }
  return "";
}

function isOwnedProxyState(state) {
  return state?.levelOfControl === "controlled_by_this_extension" && Boolean(regionPacMode(state.value));
}

function readMode() {
  return new Promise((resolve) => {
    chrome.storage.local.get(STORAGE_KEY, (items) => {
      resolve(normalizeRegionMode(items?.[STORAGE_KEY]) || "off");
    });
  });
}

function saveMode(mode) {
  return chromeCall((done) => chrome.storage.local.set({ [STORAGE_KEY]: mode }, done));
}

function clearOwnedProxy() {
  return chromeCall((done) => chrome.proxy.settings.clear({ scope: "regular" }, done));
}

function setProxy(mode) {
  const pacScript = buildRegionPacScript(mode);
  return chromeCall((done) => chrome.proxy.settings.set({
    value: { mode: "pac_script", pacScript: { data: pacScript } },
    scope: "regular"
  }, done));
}

function recordFailure(mode, failureReason) {
  if (!mode || mode === "off") return;
  setRegionHealth(REGION_FAILURES, mode, "degraded");
  reason = REASON_CODES.has(failureReason) ? failureReason : "transport";
}

function recordSuccess(mode) {
  if (!mode || mode === "off") return;
  setRegionHealth(REGION_FAILURES, mode, "healthy");
  reason = "";
  // Not directUntil: a video can play over a direct connection as well.
}

function makeStatus(ok, failureReason = "") {
  const selected = requestedMode;
  const selectedHealth = selected === "off" ? (failureReason || reason ? "unavailable" : "off") : getRegionHealth(REGION_FAILURES, selected);
  const availability = selected === "off"
    ? !failureReason && !reason
    : ok && activeMode === selected && controlOwnership === "owned" && selectedHealth !== "unavailable";
  return {
    ok,
    // Publish only the effective mode. A rejected proxy claim must not make BTR
    // fetch PlayURL as though a region route had actually been applied.
    regionMode: activeMode === selected ? selected : "off",
    activeRegionMode: activeMode,
    availability,
    controlOwnership: selected === "off" && controlOwnership === "owned" ? "lost" : controlOwnership,
    health: selectedHealth,
    reason: failureReason || reason,
    retryAfterMs: regionBackoffRemaining(REGION_FAILURES, selected),
    direct: activeMode !== "off" && directUntil > Date.now(),
    dependency: selected === "off" ? "none" : "external-proxy"
  };
}

function senderIsBilibili(sender) {
  try {
    const url = new URL(sender?.url || "");
    return url.protocol === "https:" && (url.hostname === "www.bilibili.com");
  } catch (_error) {
    return false;
  }
}

// chosen: someone picked this mode in the panel. That is tried at once and gets a clean record;
// only the restores that happen by themselves wait out the back-off.
async function applyMode(mode, { persist = true, chosen = false } = {}) {
  const next = normalizeRegionMode(mode);
  if (!next) return makeStatus(false, "invalid_mode");
  requestedMode = next;

  try {
    if (next === "off") {
      const state = await getProxyState();
      if (state.levelOfControl === "controlled_by_this_extension") {
        // Chrome's clear is profile-wide. Release only a PAC value that exactly matches
        // this companion's own generated rule; never clear a user's or another extension's proxy.
        if (isOwnedProxyState(state)) {
          await clearOwnedProxy();
          controlOwnership = "released";
        } else {
          controlOwnership = "lost";
          reason = "proxy_ownership_lost";
        }
      } else {
        // When another owner is in control, do not modify its setting. This extension
        // has no proxy ownership to release.
        controlOwnership = "released";
      }
      activeMode = "off";
      directUntil = 0;
      if (controlOwnership !== "lost") reason = "";
      if (persist) await saveMode("off");
      return makeStatus(controlOwnership !== "lost", controlOwnership === "lost" ? "proxy_ownership_lost" : "");
    }

    if (chosen) clearRegionFailure(REGION_FAILURES, next);
    else if (regionBackoffRemaining(REGION_FAILURES, next) > 0) {
      return makeStatus(next === activeMode, "region_backoff");
    }

    const state = await getProxyState();
    if (state.levelOfControl === "controlled_by_other_extensions" || state.levelOfControl === "not_controllable") {
      const wasOurs = controlOwnership === "owned" || controlOwnership === "lost";
      activeMode = "off";
      controlOwnership = wasOurs ? "lost" : "conflict";
      setRegionHealth(REGION_FAILURES, next, "unavailable");
      reason = wasOurs ? "proxy_ownership_lost" : "proxy_control_conflict";
      return makeStatus(false);
    }

    if (state.levelOfControl === "controlled_by_this_extension" && !isOwnedProxyState(state)) {
      activeMode = "off";
      controlOwnership = "lost";
      setRegionHealth(REGION_FAILURES, next, "unavailable");
      reason = "proxy_value_not_owned";
      return makeStatus(false);
    }

    // If the exact requested PAC is already active (for example after MV3 worker
    // restart), adopt it without rewriting Chrome's profile-level setting.
    if (state.levelOfControl === "controlled_by_this_extension" && regionPacMode(state.value) === next) {
      activeMode = next;
      controlOwnership = "owned";
      if (persist) await saveMode(next);
      if (getRegionHealth(REGION_FAILURES, next) !== "degraded") setRegionHealth(REGION_FAILURES, next, "unverified");
      reason = "awaiting_playurl";
      return makeStatus(true);
    }

    await setProxy(next);
    // Chrome forgets which proxies failed when the setting changes.
    directUntil = 0;
    const verified = await getProxyState();
    if (!isOwnedProxyState(verified) || regionPacMode(verified.value) !== next) {
      activeMode = "off";
      controlOwnership = "lost";
      setRegionHealth(REGION_FAILURES, next, "unavailable");
      reason = "proxy_ownership_unverified";
      return makeStatus(false);
    }
    if (persist) await saveMode(next);
    activeMode = next;
    controlOwnership = "owned";
    if (getRegionHealth(REGION_FAILURES, next) !== "degraded") setRegionHealth(REGION_FAILURES, next, "unverified");
    reason = "awaiting_playurl";
    return makeStatus(true);
  } catch (_error) {
    recordFailure(next, "proxy");
    setRegionHealth(REGION_FAILURES, next, "unavailable");
    reason = "proxy_configuration_failed";
    // Never perform an unverified cleanup after a proxy API error. The next status
    // check will report loss; an exact owned PAC can be released by an explicit Off action.
    try {
      const state = await getProxyState();
      if (!isOwnedProxyState(state)) {
        activeMode = "off";
        controlOwnership = state.levelOfControl === "controlled_by_other_extensions" ? "lost" : "unknown";
      }
    } catch (_stateError) {
      controlOwnership = "unknown";
    }
    return makeStatus(false);
  }
}

async function getStatus() {
  requestedMode = await readMode();
  if (requestedMode === "off" && activeMode === "off") {
    reason = "";
    // A worker restart may leave a precisely identifiable PAC behind. It is safe to
    // release that value, but not an arbitrary profile proxy configuration.
    const status = await applyMode("off", { persist: false });
    if (status.controlOwnership === "lost") {
      return { ...status, ok: true, availability: true, health: "off", reason: "" };
    }
    return status;
  }
  return makeStatus(true);
}

function handleMessage(message) {
  if (!message || typeof message !== "object") return Promise.resolve(makeStatus(false, "invalid_message"));
  if (message.type === "btr-region:get") {
    return enqueue(async () => {
      const mode = await readMode();
      if (mode !== activeMode) return applyMode(mode, { persist: false });
      return getStatus();
    });
  }
  if (message.type === "btr-region:set") {
    return enqueue(() => applyMode(message.regionMode, { chosen: true }));
  }
  if (message.type === "btr-region:health") {
    const mode = normalizeRegionMode(message.regionMode);
    const report = message.health;
    return enqueue(() => {
      if (!mode || mode === "off" || mode !== activeMode || mode !== requestedMode
        || !["healthy", "degraded"].includes(report)) return makeStatus(false, "stale_region_report");
      if (report === "healthy") recordSuccess(mode);
      else recordFailure(mode, "api");
      return makeStatus(true);
    });
  }
  return Promise.resolve(makeStatus(false, "unknown_operation"));
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!senderIsBilibili(sender)) {
    sendResponse({ ok: false, regionMode: "off", health: "unavailable", reason: "untrusted_sender" });
    return false;
  }
  handleMessage(message).then(sendResponse, () => sendResponse(makeStatus(false, "operation_failed")));
  return true;
});

chrome.proxy.onProxyError.addListener((details) => {
  enqueue(() => {
    if (activeMode === "off") return;
    recordFailure(activeMode, "proxy");
    // Not fatal: Chrome made the request without the proxy, as the PAC's DIRECT allows.
    if (details?.fatal === false) directUntil = Date.now() + DIRECT_MS;
  }).catch(() => {});
});

chrome.proxy.settings.onChange.addListener(() => enqueue(async () => {
  if (requestedMode === "off") return;
  // The setting as it is by now; the event may be about one already replaced.
  const state = await getProxyState();
  if (!isOwnedProxyState(state) || regionPacMode(state.value) !== requestedMode) {
    // Several events may follow one takeover; the first has already set the mode to off.
    const wasOurs = activeMode !== "off" || controlOwnership === "lost";
    activeMode = "off";
    controlOwnership = wasOurs ? "lost" : "conflict";
    setRegionHealth(REGION_FAILURES, requestedMode, "unavailable");
    reason = "proxy_ownership_lost";
  }
}).catch(() => {}));

function restoreSavedMode() {
  return enqueue(async () => {
    const mode = await readMode();
    if (mode !== "off") await applyMode(mode, { persist: false });
  });
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    enqueue(async () => {
      activeMode = requestedMode = "off";
      await saveMode("off");
    }).catch(() => {});
  } else {
    restoreSavedMode().catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  restoreSavedMode().catch(() => {});
});
