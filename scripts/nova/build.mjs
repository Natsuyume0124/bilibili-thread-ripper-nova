// Builds the one product of this repository: the NOVA userscript.
//
//   node scripts/nova/build.mjs                   writes dist/BTR-NOVA-<version>.user.js
//                                                 and the update channel, dist/BTR-NOVA-latest.*
//   node scripts/nova/build.mjs --output <file>   writes it somewhere else
//
// The file is the header of user_scripts/adapter/meta.json, then its pageFiles in that order
// inside pageCode() (which the loader injects into the page), then its managerFiles, which run
// in the script manager. Nothing is patched: what the sources say is what users install, apart
// from the named constants filled in below. There are no dependencies.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const NOVA_VERSION = "0.9.0-experimental";
// The release of MrTangLuyao/Bilibili-thread-ripper these sources were taken from.
export const UPSTREAM_TAG = "2026.12.9.1";
export const PUBLIC_REPOSITORY = "https://github.com/Natsuyume0124/bilibili-thread-ripper-nova";
// Where installed copies look for updates: the default build writes both files.
export const UPDATE_ROOT = "https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-latest";
const UPDATE_FIELDS = [`// @updateURL    ${UPDATE_ROOT}.meta.js`, `// @downloadURL  ${UPDATE_ROOT}.user.js`];
export const DEFAULT_OUTPUT = `dist/BTR-NOVA-${NOVA_VERSION}.user.js`;
export const meta = JSON.parse(readFileSync(resolve(root, "user_scripts/adapter/meta.json"), "utf8"));

// Not filled in here: the loader replaces it, on every page load, with that load's own key.
export const COMMAND_KEY_PLACEHOLDER = "__BTR_NOVA_COMMAND_KEY__";
// Where the page keeps its copy of the settings. NOVA's own: a plain BTR script beside it, or
// one that was installed before, keeps its settings apart ("BTR_Userscript.").
export const STORAGE_PREFIX = "BTR_NOVA_Experimental.";
const CONSTANTS = {
  __NOVA_VERSION__: NOVA_VERSION,
  __BTR_VERSION__: UPSTREAM_TAG,
  __NOVA_REPOSITORY__: PUBLIC_REPOSITORY,
  __BTR_STORAGE_PREFIX__: STORAGE_PREFIX
};

// Line endings are normalized, so a checkout with CRLF builds the same file.
function read(file) {
  return readFileSync(resolve(root, file), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

// A source file as it goes into the bundle.
export function source(file) {
  let text = read(file);
  for (const [name, value] of Object.entries(CONSTANTS)) text = text.replaceAll(name, () => value);
  // The manager signs commands with the same file the page checks them with.
  return text.replace("__BTR_NOVA_COMMAND_MAC_SOURCE__", () => read("src/nova/command-mac.js"));
}

const section = (file) => `\n/* ${file} */\n${source(file)}\n`;
export const buildPageRealmBridgeBootstrap = () => source("src/nova/page-bootstrap.js");
export const buildManagerRealmBridgeBootstrap = () => source("src/nova/manager-bootstrap.js");

export function buildNovaUserscript() {
  const header = meta.header.map(([key, value]) => `// ${`@${key}`.padEnd(13)} ${value
    .replace("{version}", NOVA_VERSION.replace(/-experimental$/, "")).replace("{repository}", PUBLIC_REPOSITORY)}`);
  const bundle = [
    "// ==UserScript==", ...header, ...UPDATE_FIELDS, "// ==/UserScript==", "",
    "// 這個檔案由 scripts/nova/build.mjs 產生，請不要直接修改。",
    "(function () {", '"use strict";', "",
    "function pageCode() {", '"use strict";',
    // One BTR per page: the plain script marks the page with the first attribute, NOVA with both.
    'if (document.documentElement?.hasAttribute("data-btr-userscript") || document.documentElement?.hasAttribute("data-btr-nova-userscript")) return;',
    'document.documentElement?.setAttribute("data-btr-nova-userscript", "");',
    'document.documentElement?.setAttribute("data-btr-userscript", "");',
    // The live player sits in a live.bilibili.com iframe (/blanc/…); every other bilibili
    // iframe (comments, events) leaves at once. It is marked as started first all the same:
    // without the mark the loader takes the start for failed.
    "if (window.top !== window && !/^live\\.bilibili\\.com$/i.test(location.hostname)) return;"
  ].join("\n") + "\n" + meta.pageFiles.map(section).join("") + "}\n" + meta.managerFiles.map(section).join("") + "})();\n";

  // An upstream address here would replace NOVA with upstream's own script at the next update.
  const updates = bundle.match(/^\/\/\s*@(?:updateURL|downloadURL)\b.*$/gim) || [];
  if (/^\/\/\s*@(?:require|resource|connect|icon)\b/im.test(bundle) || updates.join("\n") !== UPDATE_FIELDS.join("\n")) {
    throw new Error("NOVA must not load remote code, and may only update from its own address");
  }
  if (bundle.includes("BTR_Userscript.")) throw new Error("the bundle still names the plain BTR script's storage");
  const left = bundle.match(/__(?:NOVA|BTR)_(?:VERSION|CHANNEL|REPOSITORY|STORAGE_PREFIX|NOVA_COMMAND_MAC_SOURCE)__/);
  if (left) throw new Error(`${left[0]} was not filled in`);
  return bundle;
}

export function writeNovaUserscript(output = DEFAULT_OUTPUT) {
  const destination = resolve(root, output);
  mkdirSync(dirname(destination), { recursive: true });
  const bundle = buildNovaUserscript();
  writeFileSync(destination, bundle, "utf8");
  // Only the release build moves the update channel: the script and a copy of its header.
  if (output === DEFAULT_OUTPUT) {
    const end = "// ==/UserScript==\n";
    writeFileSync(resolve(root, "dist/BTR-NOVA-latest.meta.js"), bundle.slice(0, bundle.indexOf(end) + end.length), "utf8");
    writeFileSync(resolve(root, "dist/BTR-NOVA-latest.user.js"), bundle, "utf8");
  }
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  let output = DEFAULT_OUTPUT;
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === "--output" && args[index + 1]) output = args[++index];
    else throw new Error(`Unknown build option: ${args[index]}`);
  }
  console.log(`experimental build ${NOVA_VERSION}: ${writeNovaUserscript(output)}`);
}
