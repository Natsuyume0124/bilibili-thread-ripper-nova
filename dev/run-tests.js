"use strict";
// Runs the tests: `node dev/run-tests.js` (or `npm test`), several at a time, then the ones that
// measure time alone. Names pick some of them: `node dev/run-tests.js nova/nova.test userscript`.
// The browser tests need dev/server.js; it is started here unless one is already running.
// Playwright comes from node_modules or NODE_PATH. Its bundled Chromium is used by
// default; BTR_CHROME_PATH can select an installed Chrome instead.
// The tests that play real videos from Bilibili only run when BTR_TEST_BVID and
// BTR_TEST_CID name one.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const unit = ["shared-core-test", "vod-selection-test", "auto-concurrency-test", "live-core-test", "replay-hook-test", "optimization-test", "contributors-test", "bilibili-site-test", "diagnostic-report-test", "region-companion-test", "session-benchmark-test", "download-scheduling-test", "live-copies-test", "page-takeover-test",
  ...["nova", "region"].flatMap((folder) => fs.readdirSync(path.join(__dirname, folder)).filter((name) => name.endsWith(".test.js")).map((name) => `${folder}/${name.slice(0, -3)}`))];
const browser = ["regression-smoke-test", "nova-browser-test", "userscript-test", "international-site-test", "safari-userscripts-test", "media-record-test"];
const SMOKE_PARTS = 7;
const WORKERS = 12;
// Measures how long a start takes: nothing else may run beside it.
const alone = ["nova-episode-latency"];
const network = process.env.BTR_TEST_BVID && process.env.BTR_TEST_CID ? ["native-mse-end-test"] : [];

// `node dev/run-tests.js --list` prints the groups, for the workflow that runs them in parallel.
if (process.argv.includes("--list")) {
  console.log(JSON.stringify({ unit, browser, alone }));
  process.exit(0);
}

function serverUp() {
  return new Promise((resolve) => {
    const socket = net.connect(18763, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => resolve(false));
  });
}

(async () => {
  let server = null;
  if (!(await serverUp())) {
    server = spawn(process.execPath, [path.join(root, "dev/server.js")], { cwd: root, stdio: "ignore" });
    for (let i = 0; i < 50 && !(await serverUp()); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const failed = [];
  const chosen = process.argv.slice(2);
  const wanted = (name) => !chosen.length || chosen.some((part) => name.startsWith(part));
  const run = (label, file, args = []) => new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(process.execPath, [path.join(root, "dev", `${file}.js`), ...args], { cwd: root, env: process.env });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk; });
    child.on("close", (code) => {
      console.log(`${code === 0 ? "PASS" : "FAIL"} ${label} (${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
      if (code !== 0) {
        failed.push(label);
        console.log(output.trim().split("\n").slice(-60).map((line) => line.slice(0, 300)).join("\n"));
      }
      resolve();
    });
  });
  try {
    const jobs = [...browser, "optimization-test", ...network, ...unit.filter((name) => name !== "optimization-test")].filter(wanted).flatMap((name) => (name === "regression-smoke-test"
      ? Array.from({ length: SMOKE_PARTS }, (_item, index) => [`${name} ${index + 1}/${SMOKE_PARTS}`, name, [`--shard=${index + 1}/${SMOKE_PARTS}`]])
      : [[name, name]]));
    await Promise.all(Array.from({ length: WORKERS }, async () => { while (jobs.length) await run(...jobs.shift()); }));
    for (const name of alone.filter(wanted)) await run(name, name);
  } finally {
    server?.kill();
  }
  if (!network.length) console.log("没有设置 BTR_TEST_BVID / BTR_TEST_CID，跳过需要真实视频的测试");
  console.log(failed.length ? `${failed.length} 项失败：${failed.join("、")}` : "全部通过");
  process.exitCode = failed.length ? 1 : 0;
})();
