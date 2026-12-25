/* NOVA manager-realm preferences and menus */
;(() => {
  // loader.js, just before this file, says whether this frame gets the script at all.
  if (typeof runsHere === "boolean" && !runsHere) return;
  const managerRoot = globalThis;
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.addEventListener !== "function") return;
  try { if (managerRoot.__BTR_NOVA_MANAGER_BRIDGE__) return; } catch (_error) {}
  const state = {
    ready: false,
    preferenceReady: false,
    preferenceEnabled: false,
    userChoice: null,
    queuedCommands: []
  };
  try { Object.defineProperty(managerRoot, "__BTR_NOVA_MANAGER_BRIDGE__", { configurable: false, value: state }); }
  catch (_error) { try { managerRoot.__BTR_NOVA_MANAGER_BRIDGE__ = state; } catch (_ignored) { return; } }

  const managerApi = typeof GM !== "undefined" && GM ? GM : null;
  const register = typeof GM_registerMenuCommand === "function" ? GM_registerMenuCommand : null;
  const allowed = new Set(["enable", "disable", "diagnostics", "export", "clear"]);
  // The command key lives only in this realm and in the injected page code. It is folded into
  // the MAC's pads here, at once; the DOM carries the command, a rising sequence number and the
  // MAC. Tagging is synchronous, so commands reach the page in the order they were sent.
  const commandMacApi = (() => {
    const module = { exports: null };
__BTR_NOVA_COMMAND_MAC_SOURCE__
    return module.exports;
  })();
  const commandMac = typeof __btrNovaCommandKey === "string" && commandMacApi
    ? commandMacApi.createCommandMac(__btrNovaCommandKey) : null;
  let sequence = 0;
  function send(command) {
    if (!state.ready || !allowed.has(command) || !commandMac) return false;
    const next = ++sequence;
    const mac = commandMac.tag(command, next);
    if (mac.length !== 64) return false;
    doc.dispatchEvent(new CustomEvent("btr-nova-manager-command", {
      detail: JSON.stringify({ v: 2, command, sequence: next, mac })
    }));
    return true;
  }
  function applySavedPreference() {
    if (!state.ready || !state.preferenceReady) return;
    send(state.userChoice || (state.preferenceEnabled ? "enable" : "disable"));
  }
  function ready(event) {
    let message = null;
    try {
      if (typeof event?.detail !== "string") return;
      message = JSON.parse(event.detail);
    } catch (_error) { return; }
    if (!message || message.v !== 2 || message.ready !== true || Object.keys(message).length !== 2) return;
    // Only the first ready counts: a page script repeating the event cannot make the manager
    // send its saved choices again.
    if (state.ready) return;
    state.ready = true;
    applySavedPreference();
    const queued = state.queuedCommands.splice(0);
    for (const command of queued) send(command);
  }
  doc.addEventListener("btr-nova-page-ready", ready);

  const commands = [
    ["NOVA: Enable local N9 shadow telemetry", "enable"],
    ["NOVA: Disable local N9 shadow telemetry", "disable"],
    ["NOVA: Open local diagnostics", "diagnostics"],
    ["NOVA: Export current local trace", "export"],
    ["NOVA: Clear current local trace", "clear"]
  ];
  if (register && (typeof topLevelFrame !== "boolean" || topLevelFrame)) {
    for (const [label, command] of commands) {
      try {
        register(label, () => {
          if (command === "enable" || command === "disable") {
            state.userChoice = command;
            const enabled = command === "enable";
            try { Promise.resolve(managerApi?.setValue?.("n9TelemetryEnabled", enabled)).catch(() => {}); }
            catch (_error) {}
            if (state.ready) send(command);
          } else if (!send(command)) {
            state.queuedCommands.push(command);
            if (state.queuedCommands.length > 5) state.queuedCommands.shift();
          }
        });
      } catch (_error) {}
    }
  }

  if (typeof managerApi?.getValue === "function") {
    try {
      Promise.resolve(managerApi.getValue("n9TelemetryEnabled", false)).then((value) => {
        state.preferenceEnabled = value === true;
        state.preferenceReady = true;
        applySavedPreference();
      }, () => { state.preferenceReady = true; applySavedPreference(); });
    } catch (_error) { state.preferenceReady = true; }
  } else {
    state.preferenceReady = true;
  }
  if (doc.documentElement?.hasAttribute?.("data-btr-nova-page-ready")) {
    ready({ detail: JSON.stringify({ v: 2, ready: true }) });
  }
})();
