import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildUserscript } from "../build.mjs";

export const NOVA_VERSION = "0.7.3-experimental";
const BASELINE_BUILD_VERSION = "2026.10.8.0-fork";
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SEALS_PATH = resolve(root, "src/nova/baseline-source-seals.json");
// The sealed files are checked against the 0.5.0 commit that pins them. A file listed here may
// differ from it in the working tree: the player carries the end-of-video, replay, seek-wait and
// source-change intent repairs, the page hook (0.6.3) resumes a retake from that intent, and the
// downloader (0.7.0) reports each network attempt to NOVA's registered shadow observer.
// 0.7.3 adds repairs reviewed from an outside audit: the player's start position, ready state
// and timings, the downloader's probe/hedge accounting, the CDN resolver's separate speed and
// first-byte freshness, Compat's per-track warm-up and metadata ranges, and the live hook's
// waiting-on-prefetch urgency.
const GOLDEN_BASE_COMMIT = "4f7faf094d741b493567bef8dcb30e7e1f18a14b";
const AUTHORIZED_GOLDEN_CHANGES = new Set([
  "src/native-mse-player.js", "src/page-hook.js", "src/idm-downloader.js",
  "src/cdn-resolver.js", "src/native-range-transport.js", "src/live-hook.js"
]);
const ADDON_FILES = [
  "src/nova/feature-flags.js",
  "src/nova/telemetry.js",
  "src/nova/route-intelligence.js",
  "src/nova/buffer-forecaster.js",
  "src/nova/transport-observer.js",
  "src/nova/command-mac.js",
  "src/nova/legacy-adapter.js",
  "src/nova/startup-policy.js",
  "src/nova/range-policy.js",
  "src/nova/hedge-policy.js",
  "src/nova/flow-pacer.js",
  "src/nova/verified-cache.js"
];

export const COMMAND_KEY_PLACEHOLDER = "__BTR_NOVA_COMMAND_KEY__";

// The page bridge learns this page load's command key from its own source text, which the
// loader writes the key into when it injects the page code. When the page code runs in the
// manager's own realm instead (no injection), it reads the same constant through its closure.
// The key never travels over the DOM: the manager sends each command with an HMAC of it.
export function buildPageRealmBridgeBootstrap() {
  return `
/* NOVA page-realm session and bounded manager bridge */
// What BTR's settings panel reads to show the takeover switch. In the bundle this is inside
// pageCode(), so it is local to the page code, not a property of the page's window.
var __btrNovaPanelView = null;
;(() => {
  const adapter = globalThis.__BTR_NOVA_LEGACY_ADAPTER__;
  if (!adapter || typeof adapter.installPageBridge !== "function") return;
  const injectedKey = "${COMMAND_KEY_PLACEHOLDER}";
  const unreplaced = "__BTR_NOVA_" + "COMMAND_KEY__";
  const commandKey = injectedKey !== unreplaced ? injectedKey
    : typeof __btrNovaCommandKey === "string" ? __btrNovaCommandKey : unreplaced;
  const transportBridge = typeof __btrNovaTransportBridge !== "undefined" ? __btrNovaTransportBridge : null;
  const panelView = (view) => { __btrNovaPanelView = view; };
  try { adapter.installPageBridge({ root: globalThis, document: globalThis.document, transportBridge, commandKey, panelView }); }
  catch (_error) {}
})();
`;
}

export function buildCommandKeyDeclaration() {
  return `
/* NOVA per-load command key: written into the injected page code, kept here to sign menu commands */
const __btrNovaCommandKey = (() => {
  try {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  } catch (_error) { return "__BTR_NOVA_" + "COMMAND_KEY__"; }
})();
`;
}

export function buildManagerRealmBridgeBootstrap() {
  // The manager tags commands with the same file the page bridge checks them with.
  const commandMacSource = readFileSync(resolve(root, "src/nova/command-mac.js"), "utf8");
  if (commandMacSource.includes("`") || commandMacSource.includes("${")) throw new Error("command-mac.js cannot be embedded");
  return `
/* NOVA manager-realm preferences and menus */
;(() => {
  const managerRoot = globalThis;
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.addEventListener !== "function") return;
  try { if (managerRoot.__BTR_NOVA_MANAGER_BRIDGE__) return; } catch (_error) {}
  const state = {
    ready: false,
    preferenceReady: false,
    preferenceEnabled: false,
    userChoice: null,
    takeoverReady: false,
    takeoverEnabled: false,
    takeoverChoice: null,
    queuedCommands: []
  };
  try { Object.defineProperty(managerRoot, "__BTR_NOVA_MANAGER_BRIDGE__", { configurable: false, value: state }); }
  catch (_error) { try { managerRoot.__BTR_NOVA_MANAGER_BRIDGE__ = state; } catch (_ignored) { return; } }

  const managerApi = typeof GM !== "undefined" && GM ? GM : null;
  const register = typeof GM_registerMenuCommand === "function" ? GM_registerMenuCommand : null;
  const allowed = new Set(["enable", "disable", "diagnostics", "export", "clear", "takeover-on", "takeover-off"]);
  // The command key lives only in this realm and in the injected page code. It is folded into
  // the MAC's pads here, at once; the DOM carries the command, a rising sequence number and the
  // MAC. Tagging is synchronous, so commands reach the page in the order they were sent.
  const commandMacApi = (() => {
    const module = { exports: null };
${commandMacSource}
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
  // The takeover switch is saved apart from N9 and is off unless it was turned on.
  function applySavedTakeover() {
    if (!state.ready || !state.takeoverReady) return;
    send(state.takeoverChoice || (state.takeoverEnabled ? "takeover-on" : "takeover-off"));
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
    applySavedTakeover();
    const queued = state.queuedCommands.splice(0);
    for (const command of queued) send(command);
  }
  doc.addEventListener("btr-nova-page-ready", ready);

  // The user's takeover choice, from the menu or from the switch in BTR's panel: saved here,
  // in the manager, and sent to the page as a signed command.
  function chooseTakeover(command) {
    state.takeoverChoice = command;
    try { Promise.resolve(managerApi?.setValue?.("novaTakeoverEnabled", command === "takeover-on")).catch(() => {}); }
    catch (_error) {}
    if (state.ready) send(command);
  }
  // The same switch in BTR's settings panel (0.7.3). The panel is page DOM; this listener is
  // added at document-start, before page scripts, and normally runs in the manager's isolated
  // world, out of the page's reach. Only a real click counts: isTrusted cannot be forged, and is
  // false for script clicks and dispatched events. What it reads of the event and the switch
  // uses accessors captured here, so a page sharing this world cannot redirect a real click.
  const panelClick = (() => {
    try {
      const call = Function.prototype.call;
      const accessor = (proto, name) => {
        const get = Object.getOwnPropertyDescriptor(proto, name)?.get;
        return typeof get === "function" ? call.bind(get) : null;
      };
      const pathOf = typeof Event.prototype.composedPath === "function" ? call.bind(Event.prototype.composedPath) : null;
      const idOf = accessor(Element.prototype, "id");
      const typeOf = accessor(HTMLInputElement.prototype, "type");
      const checkedOf = accessor(HTMLInputElement.prototype, "checked");
      if (!pathOf || !idOf || !typeOf || !checkedOf) return null;
      return (event) => {
        try {
          if (event.isTrusted !== true) return;
          const target = pathOf(event)[0];
          if (!target || idOf(target) !== "nova-takeover" || typeOf(target) !== "checkbox") return;
          chooseTakeover(checkedOf(target) ? "takeover-on" : "takeover-off");
        } catch (_error) {}
      };
    } catch (_error) { return null; }
  })();
  try { if (panelClick) doc.defaultView?.addEventListener?.("click", panelClick, true); } catch (_error) {}

  const commands = [
    ["NOVA: Enable local N9 shadow telemetry", "enable"],
    ["NOVA: Disable local N9 shadow telemetry", "disable"],
    ["NOVA 接管（實驗）：開啟", "takeover-on"],
    ["NOVA 接管（實驗）：關閉", "takeover-off"],
    ["NOVA: Open local diagnostics", "diagnostics"],
    ["NOVA: Export current local trace", "export"],
    ["NOVA: Clear current local trace", "clear"]
  ];
  if (register) {
    for (const [label, command] of commands) {
      try {
        register(label, () => {
          if (command === "enable" || command === "disable") {
            state.userChoice = command;
            const enabled = command === "enable";
            try { Promise.resolve(managerApi?.setValue?.("n9TelemetryEnabled", enabled)).catch(() => {}); }
            catch (_error) {}
            if (state.ready) send(command);
          } else if (command === "takeover-on" || command === "takeover-off") {
            chooseTakeover(command);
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
  if (typeof managerApi?.getValue === "function") {
    try {
      Promise.resolve(managerApi.getValue("novaTakeoverEnabled", false)).then((value) => {
        state.takeoverEnabled = value === true;
        state.takeoverReady = true;
        applySavedTakeover();
      }, () => { state.takeoverReady = true; applySavedTakeover(); });
    } catch (_error) { state.takeoverReady = true; }
  } else {
    state.takeoverReady = true;
  }
  if (doc.documentElement?.hasAttribute?.("data-btr-nova-page-ready")) {
    ready({ detail: JSON.stringify({ v: 2, ready: true }) });
  }
})();
`;
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function replaceExactly(source, before, after, label) {
  const count = source.split(before).length - 1;
  if (count !== 1) throw new Error(`${label}: expected one match, found ${count}`);
  return source.replace(before, after);
}

function verifyBaselineSeal() {
  const seal = JSON.parse(readFileSync(SEALS_PATH, "utf8"));
  if (seal.goldenArchiveSha256 !== "b9c78130986dd4f2bf6a5ca5cd6ec301851ecae6840c11db48c4f7f031a45638") {
    throw new Error("Unexpected BTR 8.0 Golden Baseline identity");
  }
  // The seal is checked against the pinned commit when this checkout has it. A copy without
  // that history (the public repository starts from a fresh commit) still checks every
  // frozen file against the sealed hashes below.
  let hasBaseCommit = false;
  try {
    execFileSync("git", ["cat-file", "-e", `${GOLDEN_BASE_COMMIT}^{commit}`], { cwd: root, stdio: "ignore" });
    hasBaseCommit = true;
  } catch (_error) {
    hasBaseCommit = false;
  }
  for (const [relativePath, expected] of Object.entries(seal.files || {})) {
    if (hasBaseCommit) {
      const pinned = sha256(execFileSync("git", ["show", `${GOLDEN_BASE_COMMIT}:${relativePath}`], { cwd: root }));
      if (pinned !== expected) throw new Error(`Pinned Golden baseline seal mismatch: ${relativePath}`);
    }
    if (AUTHORIZED_GOLDEN_CHANGES.has(relativePath)) continue;
    const actual = sha256(readFileSync(resolve(root, relativePath)));
    if (actual !== expected) throw new Error(`Frozen baseline source changed: ${relativePath}`);
  }
  return seal;
}

function rebrandHeader(bundle, version) {
  const replacements = [
    [/^\/\/ @name\s+.*$/m, "// @name        BTR NOVA Experimental"],
    [/^\/\/ @namespace\s+.*$/m, "// @namespace   https://btr-nova.invalid/experimental"],
    [/^\/\/ @version\s+.*$/m, `// @version     ${version}`],
    [/^\/\/ @description\s+.*$/m, "// @description Experimental BTR fork with opt-in, local-only NOVA telemetry and an opt-in NOVA route takeover switch"],
    [/^\/\/ @contributor\s+.*$/m, "// @contributor BTR NOVA experimental research branch"]
  ];
  let result = bundle;
  for (const [pattern, replacement] of replacements) {
    if (!pattern.test(result)) throw new Error(`Userscript metadata field missing: ${pattern}`);
    result = result.replace(pattern, replacement);
  }
  // A remote icon can cause a userscript manager to fetch an asset outside playback.
  result = result.replace(/^\/\/ @icon\s+.*\r?\n/m, "");
  return result;
}

// The takeover switch in BTR's own settings panel (0.7.3), patched into the bundle's copy of
// src/settings-panel.js. The switch is not wrapped in a <label> and its text has no "for", so
// nothing forwards a click to it. The manager handles the click; the panel only shows the state
// the page bridge reports, at once and then every second while the panel is open.
const PANEL_ROW_ANCHOR = '<div class="notice-row"><label for="live-enabled">直播加速（实验性）</label><label class="switch"><input id="live-enabled" type="checkbox" aria-label="直播加速（实验性）"><span></span></label></div>';
const PANEL_ROW = '\n        <div class="notice-row" id="nova-takeover-row"><span>NOVA 接管（實驗）</span><span class="switch"><input id="nova-takeover" type="checkbox" aria-label="NOVA 接管（實驗）"><span></span></span></div>'
  + '\n        <div id="nova-takeover-status" style="margin-top:6px;color:#8b93a5;font-size:11px;line-height:1.5"></div>';
const PANEL_WIRING_ANCHOR = '    const floatingButton = $("floating-button");\n';
const PANEL_WIRING = `    // NOVA 0.7.3: show the takeover switch's state; the manager handles the click itself.
    {
      const novaSwitch = $("nova-takeover");
      const novaStatus = $("nova-takeover-status");
      const novaView = typeof __btrNovaPanelView !== "undefined" ? __btrNovaPanelView : null;
      if (novaSwitch && novaStatus) {
        if (!novaView) {
          $("nova-takeover-row").style.display = "none";
          novaStatus.style.display = "none";
        } else {
          const showNova = () => {
            try {
              novaSwitch.checked = novaView.isOn();
              novaStatus.textContent = novaView.describe();
            } catch (_error) {}
          };
          showNova();
          novaSwitch.addEventListener("click", () => setTimeout(showNova, 0));
          const novaTimer = setInterval(() => {
            if (!novaSwitch.isConnected) clearInterval(novaTimer);
            else showNova();
          }, 1000);
        }
      }
    }
`;

function addPanelSwitch(bundle) {
  bundle = replaceExactly(bundle, PANEL_ROW_ANCHOR, PANEL_ROW_ANCHOR + PANEL_ROW, "NOVA panel switch row");
  return replaceExactly(bundle, PANEL_WIRING_ANCHOR, PANEL_WIRING_ANCHOR + PANEL_WIRING, "NOVA panel switch state");
}

export function buildNovaUserscript(version = NOVA_VERSION) {
  if (version !== NOVA_VERSION) throw new Error(`Build version ${version} does not match this source checkpoint ${NOVA_VERSION}`);
  verifyBaselineSeal();
  let bundle = buildUserscript(BASELINE_BUILD_VERSION);
  bundle = rebrandHeader(bundle, version.replace(/-experimental$/, ""));
  bundle = bundle.replaceAll(BASELINE_BUILD_VERSION, version);

  const originalGuard = 'if (document.documentElement?.hasAttribute("data-btr-userscript")) return;\n'
    + 'document.documentElement?.setAttribute("data-btr-userscript", "");';
  const novaGuard = 'if (document.documentElement?.hasAttribute("data-btr-userscript") || document.documentElement?.hasAttribute("data-btr-nova-userscript")) return;\n'
    + 'document.documentElement?.setAttribute("data-btr-nova-userscript", "");\n'
    + 'document.documentElement?.setAttribute("data-btr-userscript", "");';
  bundle = replaceExactly(bundle, originalGuard, novaGuard, "NOVA dual-takeover guard");
  bundle = replaceExactly(bundle, 'const PREFIX = "BTR_Userscript.";', 'const PREFIX = "BTR_NOVA_Experimental.";', "NOVA storage namespace");
  // Moving to the manager's storage, this build's own earlier local copy comes before the plain
  // BTR userscript's, which a NOVA install would otherwise import over its own settings.
  bundle = replaceExactly(bundle, "earlier = localStorage.getItem(`BTR_Userscript.${area}`);",
    "earlier = localStorage.getItem(`BTR_NOVA_Experimental.${area}`) || localStorage.getItem(`BTR_Userscript.${area}`);",
    "NOVA storage migration order");

  const addon = ADDON_FILES.map((relativePath) => readFileSync(resolve(root, relativePath), "utf8")).join("\n");
  // The bridge stays in the page code's own scope, handed to the page bridge below and never
  // put on the page's global object.
  const observerInstall = `
let __btrNovaTransportBridge = null;
;(() => {
  const api = globalThis.__BTR_NOVA_TRANSPORT_OBSERVER__;
  if (!api) return;
  try {
    const bridge = api.createTransportObserver({ root: globalThis });
    if (bridge?.install()) __btrNovaTransportBridge = bridge;
  } catch (_error) {}
})();
`;
  const observerInsertion = `\n/* NOVA 0.7.3 transport observer and takeover advisor, fed by the downloader's attempt records */\n${addon}\n${observerInstall}\n${buildPageRealmBridgeBootstrap()}\n/* src/native-mse-player.js */`;
  bundle = replaceExactly(bundle, "\n/* src/native-mse-player.js */", observerInsertion, "NOVA pre-player observer bootstrap");
  bundle = addPanelSwitch(bundle);
  bundle = replaceExactly(bundle, "\n/* user_scripts/adapter/loader.js */",
    `${buildCommandKeyDeclaration()}\n/* user_scripts/adapter/loader.js */`, "NOVA command key declaration");
  bundle = replaceExactly(bundle, "const source = `(${pageCode})();`;",
    `const source = \`(\${pageCode})();\`.split("${COMMAND_KEY_PLACEHOLDER}").join(__btrNovaCommandKey);`,
    "NOVA command key injection");
  const bootstrap = buildManagerRealmBridgeBootstrap();
  const close = bundle.lastIndexOf("\n})();\n");
  if (close < 0) throw new Error("Baseline userscript wrapper terminator was not found");
  bundle = `${bundle.slice(0, close)}\n${bootstrap}${bundle.slice(close)}`;

  if (/^\/\/ @(?:require|connect|updateURL|downloadURL)\b/m.test(bundle)) {
    throw new Error("NOVA candidate must not load remote code or configure remote update/connect endpoints");
  }
  if (!bundle.includes("data-btr-nova-userscript") || !bundle.includes("BTR_NOVA_Experimental.")) {
    throw new Error("NOVA identity, marker, or storage namespace is missing");
  }
  return bundle;
}

export function writeNovaUserscript(outputPath = null, version = NOVA_VERSION) {
  const selectedOutput = outputPath || `dist/BTR-NOVA-${version}.user.js`;
  const destination = resolve(root, selectedOutput);
  mkdirSync(dirname(destination), { recursive: true });
  const bundle = buildNovaUserscript(version);
  writeFileSync(destination, bundle, "utf8");
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  let output = null;
  let version = NOVA_VERSION;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output" && args[index + 1]) output = args[++index];
    else if (args[index] === "--version" && args[index + 1]) version = args[++index];
    else throw new Error(`Unknown build option: ${args[index]}`);
  }
  const destination = writeNovaUserscript(output, version);
  console.log(`experimental build ${version}: ${destination}`);
}
