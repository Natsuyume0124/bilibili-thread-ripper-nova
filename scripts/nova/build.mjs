import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildUserscript, meta } from "../build.mjs";

export const NOVA_VERSION = "0.8.3-experimental";
// NOVA is built on top of an unchanged upstream release: MrTangLuyao/Bilibili-thread-ripper at
// this tag. src/nova/baseline-source-seals.json holds the hash of every upstream file the build
// reads, so a file changed by accident is caught. Only the downloader may differ: it carries
// the two NOVA hooks (the attempt observer and the route advisor). To move to a newer upstream
// release, merge it, then run: node scripts/nova/build.mjs --reseal <tag>
export const UPSTREAM_TAG = "2026.12.9.1";
export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SEALS_PATH = resolve(root, "src/nova/baseline-source-seals.json");
const AUTHORIZED_UPSTREAM_CHANGES = new Set(["src/idm-downloader.js"]);
export const PUBLIC_REPOSITORY = "https://github.com/Natsuyume0124/bilibili-thread-ripper-nova";
const updateRoot = "https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest";
const updateFields = ["// @updateURL    " + updateRoot + ".meta.js", "// @downloadURL  " + updateRoot + ".user.js"];
const ADDON_FILES = [
  "src/nova/playback-start.js",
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
  // A function replacement: "$&" and the like in the inserted code stay as they are.
  return source.replace(before, () => after);
}

// Line endings are normalized, as the upstream builder does, so a checkout with CRLF matches.
function sourceHash(relativePath) {
  return sha256(readFileSync(resolve(root, relativePath), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n"));
}

function sealedFiles() {
  const files = [...meta.pageFiles, meta.loader].filter((file) => !AUTHORIZED_UPSTREAM_CHANGES.has(file));
  return files.concat("user_scripts/adapter/meta.json").sort();
}

export function writeBaselineSeal(tag) {
  const seal = { upstream: "MrTangLuyao/Bilibili-thread-ripper", tag, files: {} };
  for (const file of sealedFiles()) seal.files[file] = sourceHash(file);
  writeFileSync(SEALS_PATH, `${JSON.stringify(seal, null, 2)}\n`, "utf8");
  return SEALS_PATH;
}

function verifyBaselineSeal() {
  const seal = JSON.parse(readFileSync(SEALS_PATH, "utf8"));
  if (seal.tag !== UPSTREAM_TAG) throw new Error(`Upstream seal is for ${seal.tag}, this build expects ${UPSTREAM_TAG}`);
  const expected = sealedFiles();
  const sealed = Object.keys(seal.files || {}).sort();
  if (JSON.stringify(expected) !== JSON.stringify(sealed)) throw new Error("Upstream seal does not list exactly the files the build reads");
  for (const file of expected) {
    if (sourceHash(file) !== seal.files[file]) throw new Error(`Upstream source changed outside the NOVA hooks: ${file}`);
  }
  return seal;
}

function rebrandHeader(bundle, version) {
  const replacements = [
    [/^\/\/ @name\s+.*$/m, "// @name         BTR NOVA Experimental"],
    [/^\/\/ @namespace\s+.*$/m, "// @namespace    https://btr-nova.invalid/experimental"],
    [/^\/\/ @version\s+.*$/m, `// @version      ${version}`],
    [/^\/\/ @description\s+.*$/m, "// @description  Bilibili 线程撕裂者的实验分支：本机 NOVA 遥测（默认关闭）与 NOVA 接管开关（默认关闭）"],
    [/^\/\/ @homepageURL\s+.*$/m, `// @homepageURL  ${PUBLIC_REPOSITORY}`],
    [/^\/\/ @supportURL\s+.*$/m, `// @supportURL   ${PUBLIC_REPOSITORY}/issues`]
  ];
  let result = bundle;
  for (const [pattern, replacement] of replacements) {
    if (!pattern.test(result)) throw new Error(`Userscript metadata field missing: ${pattern}`);
    result = result.replace(pattern, replacement);
  }
  // A remote icon can make a userscript manager fetch an asset outside playback. Upstream's
  // update address would replace this build with upstream's own script, losing NOVA.
  result = result.replace(/^\/\/ @icon\s+.*\r?\n/m, "")
    .replace(/^\/\/ @updateURL\s+.*\r?\n/m, "")
    .replace(/^\/\/ @downloadURL\s+.*\r?\n/m, "");
  return result.replace("// ==/UserScript==", updateFields.join("\n") + "\n// ==/UserScript==");
}

// The takeover switch in BTR's own settings panel, patched into the bundle's copy of
// src/settings-panel.js as one more block on the panel's first page. Unlike upstream's rows it
// has no <label>: neither the name nor the switch forwards a click to the input. The manager
// handles the click; the panel only shows the state the page bridge reports, at once and then
// every second while the panel is open.
const PANEL_ROW_ANCHOR = '\n      </div>\n\n      <details id="advanced" class="advanced">';
const PANEL_ROW = `
        <div class="block" data-needs-enabled>
          <h2 class="block-title">播放起點</h2>
          <section class="list" aria-label="播放起點">
            \${switchRow("每支影片從頭播放", "nova-start-zero", "從下一支影片或下一集起，忽略上次觀看進度。手動拖曳和切換畫質不受影響。")}
          </section>
        </div>
        <div class="block" id="nova-takeover-block" data-needs-enabled>
          <h2 class="block-title">NOVA（實驗）</h2>
          <section class="list" aria-label="NOVA（實驗）">
                <div class="row">
                  <div class="row-line">
                    <span class="row-title"><span class="row-name">NOVA 接管</span></span>
                    <span class="switch"><input id="nova-takeover" type="checkbox" aria-label="NOVA 接管（實驗）"><span></span></span>
                  </div>
                  <p id="nova-takeover-status" style="margin:6px 0 0;color:var(--subtle);font-size:12px;line-height:1.5"></p>
                </div>
          </section>
        </div>
        <div class="block" id="region-block" data-needs-enabled style="display:none">
          <h2 class="block-title">地區解鎖</h2>
          <section class="mode-select" aria-label="地區解鎖">
            <label><input type="radio" name="region-mode" value="off"><span>關閉</span></label>
            <label><input type="radio" name="region-mode" value="hkmt"><span>港澳台</span></label>
            <label><input type="radio" name="region-mode" value="mainland"><span>大陸</span></label>
          </section>
          <p id="region-status" style="margin:8px 0 0;color:var(--subtle);font-size:12px;line-height:1.5;white-space:pre-line"></p>
          <p class="region-scope" style="margin:6px 0 0;color:var(--subtle);font-size:11px;line-height:1.5">開啟後，www.bilibili.com 和 api.bilibili.com 的所有 HTTPS 連線都會經過第三方代理（由 Region Companion 設定，連線加密，代理看得到主機名稱但看不到內容和 Cookie）；其他 B 站主機和影片 CDN 仍然直連。</p>
        </div>`;
const PANEL_WIRING_ANCHOR = "    const $ = (id) => shadow.getElementById(id);\n";
const PANEL_WIRING = `    // NOVA: show the takeover switch's state; the manager handles the click itself.
    {
      const novaSwitch = $("nova-takeover");
      const novaStatus = $("nova-takeover-status");
      const novaView = typeof __btrNovaPanelView !== "undefined" ? __btrNovaPanelView : null;
      if (novaSwitch && novaStatus) {
        if (!novaView) {
          $("nova-takeover-block").style.display = "none";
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
    // Region unlock: shown only once the optional Region Companion has answered on this page.
    {
      const regionBlock = $("region-block");
      const regionStatus = $("region-status");
      const region = typeof __btrRegionControl !== "undefined" ? __btrRegionControl : null;
      if (regionBlock && regionStatus && region) {
        const regionRadios = [...shadow.querySelectorAll('input[name="region-mode"]')];
        const showRegion = () => {
          regionBlock.style.display = region.connected() ? "" : "none";
          const mode = region.mode();
          for (const radio of regionRadios) {
            radio.checked = radio.value === mode;
            radio.disabled = region.busy();
          }
          regionStatus.textContent = region.describe();
        };
        showRegion();
        const stopRegion = region.onChange(showRegion);
        region.refresh();
        for (const radio of regionRadios) {
          radio.addEventListener("change", () => { if (radio.checked) region.choose(radio.value); });
        }
        const regionTimer = setInterval(() => {
          if (!regionBlock.isConnected) { clearInterval(regionTimer); stopRegion(); }
        }, 2000);
      }
    }
`;

// Apply each edit only to its exact upstream anchor, after checking the source seals.
function addPlaybackStart(bundle) {
  const append = (anchor, text) => {
    bundle = replaceExactly(bundle, anchor, anchor + text, "NOVA playback: " + anchor);
  };
  append("const DEFAULTS = { enabled: true, liveEnabled: false, episodeEnabled: true,", " startFromZero: false,");
  append("episodeEnabled: input?.episodeEnabled !== false,", "\n      startFromZero: input?.startFromZero === true,");
  append("episodeEnabled: source.episodeEnabled !== false,", "\n      startFromZero: source.startFromZero === true,");
  append('const SWITCHES = [', '["nova-start-zero", "startFromZero", false], ');
  const entry = '  async function startPlayer() {';
  bundle = replaceExactly(bundle, entry, `  const novaStart = createNovaPlaybackStart({
    root, region: __btrRegionControl, settings: () => settingsLoaded ? settings : null,
    identity: () => {
      const route = routeIdentity();
      if (route) return route;
      const id = urlPathId();
      return /^ss\\d+$/i.test(id) ? { key: id, epId: true } : null;
    },
    container: findContainer,
    restricted: () => {
      const info = normalizePlayinfo(root.__playinfo__);
      return !!unsupportedEpisode(info) && (!info.episode || info.episode === routeIdentity()?.epId);
    }
  });

` + entry, "NOVA playback bootstrap");
  append("settingsLoaded = true;\n      notices?.configure(settings);", "\n      novaStart.tick();");
  append("setInterval(() => {\n    const identity = routeIdentity();", "\n    novaStart.tick();");
  append('const retakeTime = takeRetakePosition(route, container.querySelector("video"));',
    "\n    const startFromZero = novaStart.firstHandoff(route);");
  // Only overlap an existing episode request with core discovery. Never probe
  // the next episode, a missing player, an embedded manifest or a disabled mode.
  append("const rangeTransport = compat ? root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__ : null;",
    `
    const novaMainland = identity.epId && __btrRegionControl?.active("mainland");
    const novaParallel = novaMainland && container && rangeTransport && !currentPlayinfo(identity);`);
  bundle = replaceExactly(bundle, "if (container && rangeTransport && !rangeTransport.supports(container)) {",
    "if (!novaParallel && container && rangeTransport && !rangeTransport.supports(container)) {", "overlap native core");
  bundle = replaceExactly(bundle, "restartTimer = setTimeout(startPlayer, 250);",
    "restartTimer = setTimeout(startPlayer, novaMainland ? 80 : 250);", "episode core polling");
  // A site replaceState that only adjusts the query must not discard a slow
  // in-flight answer. A real episode switch still aborts the old request.
  append("function restartPlayer(force = false) {\n    clearTimeout(restartTimer);\n    const identity = routeIdentity();",
    '\n    if (!force && identity?.epId && startingRoute === identity.key && __btrRegionControl?.active("mainland")) return;');
  append('if (!settings.enabled || (episodeSwitched && settings.episodeEnabled === false)) {',
    '\n        if (routeIdentity()?.epId) { routeGeneration++; routeRequestController?.abort(); startingRoute = ""; }');
  // Give a stalled first attempt a chance to recover before the 15s reload
  // guard. Keep the longer timeout for retries on genuinely slow links.
  append("routeRequestController = controller;",
    '\n      const novaManifestTimer = novaMainland\n        ? setTimeout(() => controller.abort(new DOMException("番劇播放清單逾時", "TimeoutError")), playinfoRetry.route === route ? 9000 : 4800) : null;');
  bundle = replaceExactly(bundle, 'if (startingRoute === route) startingRoute = "";',
    'clearTimeout(novaManifestTimer);\n        if (routeRequestController === controller && startingRoute === route) startingRoute = "";', "manifest owner");
  // fetchEpisodePlayinfo caches the result. Re-enter through core discovery
  // if the manifest wins. No fallback to full MSE for an episode.
  append('const unsupported = identity.epId ? unsupportedEpisode(playinfo) : "";',
    `
    if (identity.epId && !unsupported && (container !== findContainer() || !rangeTransport?.supports(container))) {
      restartTimer = setTimeout(startPlayer, novaMainland ? 80 : 250);
      return;
    }`);
  bundle = replaceExactly(bundle, "initialTime: isPodSwitch ? 0 : retakeTime,",
    "initialTime: isPodSwitch || startFromZero ? 0 : retakeTime,", "NOVA initial playback position");
  // An episode has no full-mode fallback. If its native core is late, the normal
  // one-second tick can pick it up without permanently marking the route failed.
  append("if (identity.epId && !rangeTransport?.supports(container)) {",
    '\n      if (__btrRegionControl?.active("mainland")) {\n        if (player) stopPlayer(true);\n        stats.playerState = "waiting";\n        schedulePublish();\n        return;\n      }');
  bundle = replaceExactly(bundle, "if (identity.epId && !rangeTransport?.supports(container)) {",
    "if (!novaParallel && identity.epId && !rangeTransport?.supports(container)) {", "episode gate");
  return bundle;
}

function addPanelSwitch(bundle) {
  bundle = replaceExactly(bundle, PANEL_ROW_ANCHOR, PANEL_ROW + PANEL_ROW_ANCHOR, "NOVA panel switch block");
  return replaceExactly(bundle, PANEL_WIRING_ANCHOR, PANEL_WIRING_ANCHOR + PANEL_WIRING, "NOVA panel switch state");
}

export function buildNovaUserscript(version = NOVA_VERSION) {
  if (version !== NOVA_VERSION) throw new Error(`Build version ${version} does not match this source checkpoint ${NOVA_VERSION}`);
  verifyBaselineSeal();
  // Upstream's builder takes a four-part version; the bundle carries it in two places (the
  // header and the panel), both replaced with NOVA's own version below.
  const baseVersion = `${UPSTREAM_TAG.split(".").length === 4 ? UPSTREAM_TAG : "0.0.0.0"}`;
  let bundle = buildUserscript(baseVersion, { channel: "stable" });
  bundle = rebrandHeader(bundle, version.replace(/-experimental$/, ""));
  bundle = bundle.replaceAll(`v${baseVersion}`, `v${version} · BTR ${UPSTREAM_TAG}`);

  const originalGuard = 'if (document.documentElement?.hasAttribute("data-btr-userscript")) return;\n'
    + 'document.documentElement?.setAttribute("data-btr-userscript", "");';
  const novaGuard = 'if (document.documentElement?.hasAttribute("data-btr-userscript") || document.documentElement?.hasAttribute("data-btr-nova-userscript")) return;\n'
    + 'document.documentElement?.setAttribute("data-btr-nova-userscript", "");\n'
    + 'document.documentElement?.setAttribute("data-btr-userscript", "");';
  bundle = replaceExactly(bundle, originalGuard, novaGuard, "NOVA dual-takeover guard");
  // The page's own localStorage fallback stays apart from the plain BTR userscript's.
  bundle = replaceExactly(bundle, 'const PREFIX = "BTR_Userscript.";', 'const PREFIX = "BTR_NOVA_Experimental.";', "NOVA storage namespace");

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
  const regionSource = readFileSync(resolve(root, "src/region/region-control.js"), "utf8");
  const regionInstall = `
/* Region unlock control: talks to the optional Region Companion, on www.bilibili.com only */
var __btrRegionControl = null;
;(() => {
  try {
    if (globalThis.top !== globalThis || globalThis.location.hostname !== "www.bilibili.com") return;
    __btrRegionControl = createRegionControl({ root: globalThis });
    __btrRegionControl.refresh();
    // The Companion's content script may attach after this script: ask once more when the page is parsed.
    globalThis.document.addEventListener("DOMContentLoaded", () => {
      if (!__btrRegionControl.connected()) __btrRegionControl.refresh();
    }, { once: true });
  } catch (_error) { __btrRegionControl = null; }
})();
`;
  const observerInsertion = `\n/* NOVA transport observer and takeover advisor, fed by the downloader's attempt records */\n${addon}\n${observerInstall}\n${buildPageRealmBridgeBootstrap()}\n/* src/region/region-control.js */\n${regionSource}\n${regionInstall}\n/* src/native-mse-player.js */`;
  bundle = replaceExactly(bundle, "\n/* src/native-mse-player.js */", observerInsertion, "NOVA pre-player observer bootstrap");
  bundle = addPlaybackStart(addPanelSwitch(bundle));
  bundle = replaceExactly(bundle, "\n/* user_scripts/adapter/loader.js */",
    `${buildCommandKeyDeclaration()}\n/* user_scripts/adapter/loader.js */`, "NOVA command key declaration");
  bundle = replaceExactly(bundle, "const source = `(${pageCode})();`;",
    `const source = \`(\${pageCode})();\`.split("${COMMAND_KEY_PLACEHOLDER}").join(__btrNovaCommandKey);`,
    "NOVA command key injection");
  const bootstrap = buildManagerRealmBridgeBootstrap();
  const close = bundle.lastIndexOf("\n})();\n");
  if (close < 0) throw new Error("Baseline userscript wrapper terminator was not found");
  bundle = `${bundle.slice(0, close)}\n${bootstrap}${bundle.slice(close)}`;

  const updates = bundle.match(/^\/\/\s*@(updateURL|downloadURL)\b.*$/gim) || [];
  if (/^\/\/\s*@(?:require|resource|connect|icon)\b/im.test(bundle) ||
      updates.length !== 2 || updates.some((line, i) => line !== updateFields[i])) {
    throw new Error("NOVA permits only the fixed NOVA update metadata");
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
  if (!outputPath && version === NOVA_VERSION) {
    const end = "// ==/UserScript==\n";
    const offset = bundle.indexOf(end);
    if (offset < 0 || !bundle.startsWith("// ==UserScript==\n")) throw new Error("Missing metadata header");
    writeFileSync(resolve(root, "dist/BTR-NOVA-latest.meta.js"), bundle.slice(0, offset + end.length), "utf8");
    writeFileSync(resolve(root, "dist/BTR-NOVA-latest.user.js"), bundle, "utf8");
  }
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args[0] === "--reseal") {
    if (args[1] !== UPSTREAM_TAG) throw new Error(`Set UPSTREAM_TAG to ${args[1]} in this file first, then reseal`);
    console.log(`sealed upstream ${args[1]}: ${writeBaselineSeal(args[1])}`);
    process.exit(0);
  }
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
