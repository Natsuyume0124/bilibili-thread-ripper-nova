// Tells NOVA about each download attempt. The observer stays in the page code's own scope: it
// is handed to the page bridge below and never put on the page's global object.
var __btrNovaTransportBridge = null;
;(() => {
  const api = globalThis.__BTR_NOVA_TRANSPORT_OBSERVER__;
  if (!api) return;
  try {
    const bridge = api.createTransportObserver({ root: globalThis });
    if (bridge?.install()) __btrNovaTransportBridge = bridge;
  } catch (_error) {}
})();

/* NOVA page-realm session and bounded manager bridge */
;(() => {
  const adapter = globalThis.__BTR_NOVA_LEGACY_ADAPTER__;
  if (!adapter || typeof adapter.installPageBridge !== "function") return;
  const injectedKey = "__BTR_NOVA_COMMAND_KEY__";
  const unreplaced = "__BTR_NOVA_" + "COMMAND_KEY__";
  const commandKey = injectedKey !== unreplaced ? injectedKey
    : typeof __btrNovaCommandKey === "string" ? __btrNovaCommandKey : unreplaced;
  const transportBridge = typeof __btrNovaTransportBridge !== "undefined" ? __btrNovaTransportBridge : null;
  try { adapter.installPageBridge({ root: globalThis, document: globalThis.document, transportBridge, commandKey }); }
  catch (_error) {}
})();
