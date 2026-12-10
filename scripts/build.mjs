// Builds the userscript: the header from user_scripts/adapter/meta.json, the page code (its
// pageFiles, in that order) wrapped in pageCode(), and the loader around it. The version is
// written in here and nowhere else: the source files carry the __BTR_VERSION__ placeholder.
//
//   node scripts/build.mjs                        development build at FORK_VERSION
//   node scripts/build.mjs --release              release bundle at FORK_VERSION
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const meta = JSON.parse(readFileSync(join(root, "user_scripts/adapter/meta.json"), "utf8"));
// Four numeric parts, always: older Tampermonkey compares only as many parts as both versions
// have, and Greasemonkey 4 refuses more than four.
export const FORK_VERSION = "2026.10.7.6-fork";
export const VERSION_PATTERN = /^\d+\.\d+\.\d+\.\d+(?:-fork)?$/;
const PLACEHOLDER = "__BTR_VERSION__";

export function releaseOutputForVersion(version) {
  assertVersion(version);
  return meta.output.replace("{version}", version);
}

export function devOutputForVersion(version) {
  assertVersion(version);
  return `dist/bilibili-thread-ripper-stability-region-${version}.user.js`;
}

function assertVersion(version) {
  if (!VERSION_PATTERN.test(String(version || ""))) throw new Error(`Invalid build version: ${version}`);
}

function source(file) {
  return readFileSync(join(root, file), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n").replace(/\n+$/, "");
}

export function latestTag() {
  return execFileSync("git", ["describe", "--tags", "--abbrev=0"], { cwd: root, encoding: "utf8" }).trim();
}

export function buildUserscript(version) {
  assertVersion(version);
  const header = meta.header.map(([key, value]) => `// ${`@${key}`.padEnd(13)} ${value.replace("{version}", version)}`);
  let text = ["// ==UserScript==", ...header, "// ==/UserScript==", "", "// 这个文件由 scripts/build.mjs 生成，不要直接修改。"].join("\n");
  text += `\n/*
FORK NOTICE

This project is an independent fork of Bilibili-thread-ripper by MrTangLuyao.
Original project: https://github.com/MrTangLuyao/Bilibili-thread-ripper
Original upstream baseline: 2026.9.29.2 / e64553b1ea911946387a1cf14992ac3fc008e07d
The original attribution and MIT license notice are preserved.
This fork adds stability, anti-stall, transport, memory-management and optional
region-unlock changes. This is not an official upstream release.
Region-unlock behavior was researched with reference to 哔哩助手 / UfunR 0.0.12;
no AGPL-3.0 source code was copied into this project.
*/
`;
  text += "\n(function () {\n\"use strict\";\n\nfunction pageCode() {\n\"use strict\";\n";
  // The live player sits in a live.bilibili.com iframe (/blanc/…), so frames get the script
  // too; every other bilibili iframe (comments, events) leaves at once.
  text += "if (window.top !== window && !/^live\\.bilibili\\.com$/i.test(location.hostname)) return;\n";
  text += "if (document.documentElement?.hasAttribute(\"data-btr-userscript\")) return;\n";
  text += "document.documentElement?.setAttribute(\"data-btr-userscript\", \"\");\n";
  for (const file of meta.pageFiles) text += `\n/* ${file} */\n${source(file).split(PLACEHOLDER).join(version)}\n`;
  text += "}\n";
  text += `\n/* ${meta.loader} */\n${source(meta.loader)}\n`;
  text += "})();\n";
  return text;
}

export function writeUserscript(version, outputPath = releaseOutputForVersion(version)) {
  const text = buildUserscript(version);
  const destination = resolve(root, outputPath);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, text);
  return destination;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const release = args.includes("--release");
  let version = FORK_VERSION;
  let output = null;
  for (let index = 0; index < args.length; index += 1) {
    const item = args[index];
    if (item === "--release") {
      if (args[index + 1] && !args[index + 1].startsWith("--")) version = args[++index];
    } else if (item === "--version" || item === "--output") {
      if (!args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`${item} requires a value`);
      const value = args[++index];
      if (item === "--version") version = value;
      else output = value;
    } else {
      throw new Error(`Unknown build option: ${item}`);
    }
  }
  const file = writeUserscript(version, output || (release ? releaseOutputForVersion(version) : devOutputForVersion(version)));
  console.log(`${release ? "release" : "development"} build ${version}: ${file}`);
}
