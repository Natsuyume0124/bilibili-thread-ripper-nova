(() => {
  "use strict";

  const CHANNEL = "__BTR_REGION_CONTROL_V1__";
  const MODE_SET = new Set(["off", "hkmt", "mainland"]);
  const HEALTH_SET = new Set(["off", "unverified", "healthy", "degraded", "unavailable"]);
  const OWNERSHIP_SET = new Set(["owned", "released", "conflict", "lost", "unknown"]);

  // Why the route is in that state: names from this list only, nothing the worker might add.
  const REASON_SET = new Set(["transport", "http", "api", "proxy", "awaiting_playurl", "region_backoff", "proxy_ownership_lost",
    "proxy_control_conflict", "proxy_value_not_owned", "proxy_ownership_unverified", "proxy_configuration_failed", "stale_region_report", "operation_failed"]);

  function allowedMessage(data) {
    if (!data || data.channel !== CHANNEL || data.direction !== "page-to-companion") return false;
    if (typeof data.requestId !== "string" || !/^[a-z\d_-]{1,64}$/i.test(data.requestId)) return false;
    if (data.operation === "get") return true;
    if (data.operation === "set") return MODE_SET.has(data.regionMode);
    if (data.operation === "health") return MODE_SET.has(data.regionMode) && ["healthy", "degraded"].includes(data.health);
    return false;
  }

  function publicStatus(input) {
    const regionMode = MODE_SET.has(input?.regionMode) ? input.regionMode : "off";
    const activeRegionMode = MODE_SET.has(input?.activeRegionMode) ? input.activeRegionMode : "off";
    const health = HEALTH_SET.has(input?.health) ? input.health : "unavailable";
    let controlOwnership = OWNERSHIP_SET.has(input?.controlOwnership) ? input.controlOwnership : "unknown";
    if (controlOwnership === "unknown") {
      if (regionMode === "off") controlOwnership = "released";
      else if (activeRegionMode === regionMode) controlOwnership = "owned";
      else if (health === "unavailable") controlOwnership = "conflict";
    }
    const availability = typeof input?.availability === "boolean"
      ? input.availability
      : Boolean(input?.ok && (regionMode === "off" || activeRegionMode === regionMode));
    const reason = REASON_SET.has(input?.reason) ? input.reason : "";
    const retryAfterMs = Math.min(120000, Math.max(0, Math.round(Number(input?.retryAfterMs)) || 0));
    return { regionMode, availability, health, controlOwnership, reason, retryAfterMs, direct: input?.direct === true };
  }

  const operationType = { get: "btr-region:get", set: "btr-region:set", health: "btr-region:health" };

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.origin !== location.origin || !allowedMessage(event.data)) return;
    const request = event.data;
    const message = { type: operationType[request.operation] };
    if (request.operation === "set" || request.operation === "health") message.regionMode = request.regionMode;
    if (request.operation === "health") message.health = request.health;

    chrome.runtime.sendMessage(message, (response) => {
      const lastError = chrome.runtime.lastError;
      const status = publicStatus(lastError ? null : response);
      window.postMessage({
        channel: CHANNEL,
        direction: "companion-to-page",
        requestId: request.requestId,
        status
      }, location.origin);
    });
  });
})();
