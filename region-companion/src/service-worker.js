import { buildRegionPacScript, normalizeRegionMode } from "./pac.mjs";
import { createRegionFailureState, getRegionHealth, regionBackoffRemaining, setRegionHealth } from "./health-state.mjs";

const STORAGE_KEY = "btrRegionMode";
const REASON_CODES = new Set(["transport", "http", "api", "proxy"]);
const REGION_FAILURES = createRegionFailureState();

let activeMode = "off";
let requestedMode = "off";
let reason = "";
let controlOwnership = "released";
let modeQueue = Promise.resolve();

function enqueueModeChange(task) {
  const pending = modeQueue.then(task, task);
  modeQueue = pending.catch(() => {});
  return pending;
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

async function applyMode(mode, persist = true) {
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
      if (controlOwnership !== "lost") reason = "";
      if (persist) await saveMode("off");
      return makeStatus(controlOwnership !== "lost", controlOwnership === "lost" ? "proxy_ownership_lost" : "");
    }

    if (regionBackoffRemaining(REGION_FAILURES, next) > 0) {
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
    const status = await applyMode("off", false);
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
    return enqueueModeChange(async () => {
      const saved = await readMode();
      if (saved !== activeMode) return applyMode(saved, false);
      return getStatus();
    });
  }
  if (message.type === "btr-region:set") {
    return enqueueModeChange(() => applyMode(message.regionMode));
  }
  if (message.type === "btr-region:health") {
    const mode = normalizeRegionMode(message.regionMode);
    const report = message.health;
    if (!mode || mode === "off" || mode !== activeMode || mode !== requestedMode
      || !["healthy", "degraded"].includes(report)) return Promise.resolve(makeStatus(false, "stale_region_report"));
    if (report === "healthy") recordSuccess(mode);
    else recordFailure(mode, "api");
    return Promise.resolve(makeStatus(true));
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

chrome.proxy.onProxyError.addListener(() => {
  recordFailure(activeMode, "proxy");
});

chrome.proxy.settings.onChange.addListener((details) => {
  if (requestedMode === "off") return;
  const state = details || {};
  if (!isOwnedProxyState(state) || regionPacMode(state.value) !== requestedMode) {
    const wasActive = activeMode !== "off";
    activeMode = "off";
    controlOwnership = wasActive ? "lost" : "conflict";
    setRegionHealth(REGION_FAILURES, requestedMode, "unavailable");
    reason = "proxy_ownership_lost";
  }
});

async function restoreSavedMode() {
  const saved = await readMode();
  if (saved !== "off") await enqueueModeChange(() => applyMode(saved, false));
}

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    saveMode("off").catch(() => {});
    activeMode = "off";
  } else {
    restoreSavedMode().catch(() => {});
  }
});

chrome.runtime.onStartup.addListener(() => {
  restoreSavedMode().catch(() => {});
});
