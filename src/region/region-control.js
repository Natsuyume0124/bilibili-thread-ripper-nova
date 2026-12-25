// Region unlock control for the experimental build: talks to the optional Region Companion
// extension, which owns Chrome's proxy setting. Nothing here touches playback or the network:
// once the Companion routes www.bilibili.com and api.bilibili.com through the chosen region,
// Bilibili's own page and BTR's normal takeover fetch the play information through it. So a
// change of region reloads the page, and the page loads again through the new route.
//
// The Companion's content script answers window messages on this channel (same window, same
// origin). Any script on the page can send those messages; that is the Companion's design, and
// this module adds no other way in. It is created inside the bundle's page code and handed to
// the settings panel through the page code's own scope, never put on the page's global object.
function createRegionControl(options = {}) {
  const root = options.root || globalThis;
  const CHANNEL = "__BTR_REGION_CONTROL_V1__";
  const STATS_CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const MODES = ["off", "hkmt", "mainland"];
  const HEALTH = new Set(["off", "unverified", "healthy", "degraded", "unavailable"]);
  const OWNERSHIP = new Set(["owned", "released", "conflict", "lost", "unknown"]);
  const TIMEOUT_MS = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 8000;
  const reload = typeof options.reload === "function" ? options.reload : () => root.location.reload();
  const NAMES = { off: "關閉", hkmt: "港澳台", mainland: "大陸" };

  let sequence = 0;
  const pending = new Map();
  const listeners = new Set();
  let status = null;
  let choosing = "";
  let note = "";
  let generation = 0;
  let refreshId = 0;
  let reported = "";
  let reloading = false;

  function active(mode) {
    return !choosing && !reloading && status?.availability && status.controlOwnership === "owned"
      && status.regionMode === mode && mode !== "off";
  }

  async function report(health) {
    const mode = status?.regionMode;
    if (!active(mode) || reported === health || !["healthy", "degraded"].includes(health)) return;
    const token = generation;
    reported = health;
    const answer = await request("health", mode, health);
    if (token !== generation || reported !== health || !active(mode)) return;
    if (!answer || answer.regionMode !== mode) { reported = ""; return; }
    status = answer;
    notify();
  }

  function normalize(input) {
    return Object.freeze({
      regionMode: MODES.includes(input?.regionMode) ? input.regionMode : "off",
      availability: input?.availability === true,
      health: HEALTH.has(input?.health) ? input.health : "unavailable",
      controlOwnership: OWNERSHIP.has(input?.controlOwnership) ? input.controlOwnership : "unknown"
    });
  }

  function notify() {
    for (const listener of listeners) {
      try { listener(); } catch (_error) {}
    }
  }

  // One request to the Companion; resolves with its normalized status, or null when nothing
  // answered in time (the Companion is not installed, or not on this page).
  function request(operation, regionMode, health) {
    return new Promise((resolve) => {
      const requestId = `btr-region-${++sequence}`;
      const timer = setTimeout(() => {
        pending.delete(requestId);
        resolve(null);
      }, TIMEOUT_MS);
      pending.set(requestId, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      const message = { channel: CHANNEL, direction: "page-to-companion", requestId, operation };
      if (operation === "set" || operation === "health") message.regionMode = regionMode;
      if (operation === "health") message.health = health;
      root.postMessage(message, root.location.origin);
    });
  }

  root.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== root || event.origin !== root.location.origin) return;
    if (data?.channel === CHANNEL && data.direction === "companion-to-page" && typeof data.requestId === "string") {
      const answer = pending.get(data.requestId);
      if (!answer) return;
      pending.delete(data.requestId);
      answer(normalize(data.status));
      return;
    }
    // For episodes, only advancing media time confirms playback. A native core
    // can report ready before it has shown the first frame.
    if (data?.channel === STATS_CHANNEL && data.type === "stats" && data.payload?.playerState === "ready"
      && !/\/bangumi\/play\//i.test(root.location.pathname)) {
      report("healthy");
    }
  });

  async function refresh() {
    if (choosing || reloading) return null;
    const id = ++refreshId;
    const answer = await request("get");
    if (id !== refreshId) return null;
    if (answer) {
      if (answer.regionMode !== status?.regionMode) { generation++; reported = ""; note = ""; }
      status = answer;
    }
    notify();
    return answer;
  }

  async function choose(mode) {
    if (!MODES.includes(mode) || choosing || reloading) return false;
    generation++;
    refreshId++;
    reported = "";
    const before = status?.regionMode || "off";
    choosing = mode;
    note = "";
    notify();
    let answer = await request("set", mode);
    // Read back the effective PAC before reloading. A mode change may have
    // completed even if the worker's response was lost.
    if (!answer || (mode !== before && answer.regionMode === mode && answer.availability)) {
      answer = await request("get");
    }
    choosing = "";
    if (!answer) {
      note = "Companion 沒有回應，無法確認目前地區。";
      notify();
      return false;
    }
    status = answer;
    const applied = answer.regionMode === mode && answer.availability
      && answer.controlOwnership === (mode === "off" ? "released" : "owned");
    if (!applied) {
      note = answer.controlOwnership === "conflict"
        ? "另一個擴充功能或管理政策控制著瀏覽器的代理設定，無法切換。"
        : `無法切換到${NAMES[mode]}。`;
      notify();
      return false;
    }
    if (mode !== before) {
      reloading = true;
      note = "已切換，正在重新整理頁面…";
      notify();
      setTimeout(() => { reload(); reloading = false; note = ""; notify(); }, 400);
    } else notify();
    return true;
  }

  const HEALTH_NAMES = { off: "關閉", unverified: "尚未驗證", healthy: "正常", degraded: "不穩定，暫時退避", unavailable: "無法使用" };

  function describe() {
    if (choosing) return `正在切換到${NAMES[choosing]}…`;
    if (!status) return "";
    const lines = [];
    if (status.regionMode === "off") {
      lines.push(status.controlOwnership === "lost" ? "關閉 · 代理設定已被其他擴充功能接管" : "關閉 · B 站連線不經過代理");
    } else if (status.availability) {
      lines.push(`${NAMES[status.regionMode]} · 代理已接管 · 路由：${HEALTH_NAMES[status.health] || "尚未驗證"}`);
      lines.push("www／api.bilibili.com 的連線經過第三方代理。");
    } else {
      lines.push(`${NAMES[status.regionMode]} · 無法使用（${HEALTH_NAMES[status.health] || "無法使用"}）`);
    }
    if (note) lines.push(note);
    return lines.join("\n");
  }

  return Object.freeze({
    modes: Object.freeze(MODES.slice()),
    names: Object.freeze({ ...NAMES }),
    refresh,
    choose,
    active,
    report,
    busy: () => !!choosing || reloading,
    explain(message) { if (!choosing && !reloading && note !== message) { note = message; notify(); } },
    describe,
    // null until the Companion has answered once: the panel shows nothing without it.
    connected: () => status !== null,
    mode: () => choosing || status?.regionMode || "off",
    onChange(listener) {
      if (typeof listener !== "function") return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  });
}

if (typeof module === "object" && module && "exports" in module) module.exports = { createRegionControl };
