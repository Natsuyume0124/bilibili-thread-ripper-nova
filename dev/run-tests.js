"use strict";
// Runs the tests one after another: `node dev/run-tests.js` (or `npm test`).
// The browser tests need dev/server.js; it is started here unless one is already running.
// Playwright comes from NODE_PATH, Chrome from BTR_CHROME_PATH (see the tests).
// The tests that play real videos from Bilibili only run when BTR_TEST_BVID and
// BTR_TEST_CID name one.
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const crypto = require("node:crypto");
const net = require("node:net");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "..");
const unit = ["shared-core-test", "vod-selection-test", "auto-concurrency-test", "live-core-test", "optimization-test", "stability-test", "compat-parity-test", "fallback-policy-test", "takeover-breaker-test", "region-bridge-test", "region-session-test", "region-companion-test", "region-bootstrap-test", "visible-handoff-repair-test", "native-handoff-test"];
// node:test suites, run with `node --test`: the extension and the NOVA modules. They need the
// extension directory, which a packaged release candidate does not contain, so they run only
// in a full source checkout.
const nodeTestSuites = (fs.existsSync(path.join(root, "extension")) ? [
  ["extension-tests", "extension/tests"],
  ["nova-tests", "dev/nova"]
] : []).map(([name, dir]) => [name, fs.readdirSync(path.join(root, dir)).filter((file) => file.endsWith(".test.js")).sort().map((file) => path.join(dir, file))]);
const browser = ["notification-smoke-test", "notification-error-test", "userscript-test", "regression-smoke-test"];
const network = process.env.BTR_TEST_BVID && process.env.BTR_TEST_CID ? ["native-mse-end-test"] : [];
const argValue = name => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const executionId = argValue('--execution-id') || crypto.randomBytes(24).toString('hex');
const candidateVersion = argValue('--candidate-version') || 'UNSPECIFIED';
const groupResults = [];
const nodeTestResults = [];
const startedAt = new Date().toISOString();
const jsonIndex = process.argv.indexOf("--json-output");
const jsonPath = jsonIndex >= 0 ? process.argv[jsonIndex + 1] : "";
const jsonStdout = process.argv.includes("--json");
if (jsonIndex >= 0 && !jsonPath) throw new Error("--json-output requires a path");

const { detectEnvironment } = require("./test-environment");
const environment = detectEnvironment();

function serverUp() {
  return new Promise((resolve) => {
    const socket = net.connect(18763, "127.0.0.1");
    socket.once("connect", () => { socket.destroy(); resolve(true); });
    socket.once("error", () => { socket.destroy(); resolve(false); });
    socket.setTimeout(1000, () => { socket.destroy(); resolve(false); });
  });
}

(async () => {
  let server = null;
  const failed = [];
  const executedGroups = [];
  const passedGroups = [];
  const notRun = [];
  let unitPassed = 0;
  try {
  if (!(await serverUp())) {
    server = spawn(process.execPath, [path.join(root, "dev/server.js")], { cwd: root, stdio: "ignore" });
    let startupError = null;
    server.once("error", error => { startupError = error; });
    for (let i = 0; i < 50 && !startupError && !(await serverUp()); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    if (startupError) throw startupError;
  }
    for (const name of unit) {
      const started = Date.now();
      const result = spawnSync(process.execPath, [path.join(root, "dev", `${name}.js`)], { cwd: root, encoding: "utf8", timeout: 180000, env: { ...process.env, BTR_NATIVE_HANDOFF_STRESS: "1" } });
      const skipped = /# SKIP|ℹ skipped [1-9]|# skipped [1-9]/.test(`${result.stdout || ""}${result.stderr || ""}`);
      const ok = result.status === 0 && !skipped;
      const counts = [...String(result.stdout || "").matchAll(/(?:#|ℹ) (tests|pass|fail|skipped|cancelled) (\d+)/g)];
      groupResults.push({ group: name, status: ok ? "PASS" : skipped ? "SKIPPED" : "FAIL", exitCode: result.status, counts: Object.fromEntries(counts.map(m => [m[1], Number(m[2])])), stdoutSha256: crypto.createHash("sha256").update(result.stdout || "").digest("hex"), stderrSha256: crypto.createHash("sha256").update(result.stderr || "").digest("hex") });
      executedGroups.push(name);
      if (ok) passedGroups.push(name);
      console.log(`${ok ? "PASS" : "FAIL"} ${name} (${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
      if (ok) unitPassed += 1;
      if (!ok) {
        failed.push(name);
        console.log(`${result.stdout || ""}${result.stderr || ""}`.trim().split("\n").slice(-20).join("\n"));
      }
    }
    for (const [name, files] of nodeTestSuites) {
      const started = Date.now();
      const result = spawnSync(process.execPath, ["--test", ...files], { cwd: root, encoding: "utf8", timeout: 180000 });
      const output = `${result.stdout || ""}${result.stderr || ""}`;
      const counts = Object.fromEntries([...output.matchAll(/ℹ (tests|pass|fail|skipped|cancelled) (\d+)/g)].map(m => [m[1], Number(m[2])]));
      const ok = result.status === 0 && counts.tests > 0 && !counts.skipped;
      // Kept apart from the release gate's group list, which the packaged candidate defines;
      // a failure still fails the run.
      nodeTestResults.push({ group: name, status: ok ? "PASS" : "FAIL", exitCode: result.status, counts });
      console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${counts.pass || 0}/${counts.tests || 0} (${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
      if (!ok) {
        failed.push(name);
        console.log(output.trim().split("\n").slice(-20).join("\n"));
      }
    }
    const chrome = environment.chrome;
    const browserReason = environment.browser.reason;
    if (browserReason) {
      for (const name of browser) {
        notRun.push({ group: name, reason: browserReason });
        console.log(`NOT RUN ${name} (${browserReason})`);
      }
    } else {
      for (const name of browser) {
        const started = Date.now();
        const result = spawnSync(process.execPath, [path.join(root, "dev", `${name}.js`)], { cwd: root, encoding: "utf8", timeout: 180000, env: { ...process.env, BTR_CHROME_PATH: chrome } });
        const ok = result.status === 0;
        executedGroups.push(name);
        if (ok) passedGroups.push(name);
        console.log(`${ok ? "PASS" : "FAIL"} ${name} (${((Date.now() - started) / 1000).toFixed(1)} 秒)`);
        if (!ok) {
          failed.push(name);
          console.log(`${result.stdout || ""}${result.stderr || ""}`.trim().split("\n").slice(-20).join("\n"));
        }
      }
    }
    if (network.length) {
      for (const name of network) {
        const result = spawnSync(process.execPath, [path.join(root, "dev", `${name}.js`)], { cwd: root, encoding: "utf8", timeout: 180000, env: { ...process.env, BTR_NATIVE_HANDOFF_STRESS: "1" } });
        const ok = result.status === 0;
        executedGroups.push(name);
        if (ok) passedGroups.push(name);
        console.log(`${ok ? "PASS" : "FAIL"} ${name}`);
        if (!ok) failed.push(name);
      }
    } else {
      notRun.push({ group: "native-mse-end-test", reason: "BTR_TEST_BVID/BTR_TEST_CID unavailable" });
    }
  } finally {
    if (server && server.exitCode === null) {
      await new Promise(resolve => {
        const limit = setTimeout(() => { server.kill("SIGKILL"); resolve(); }, 2000);
        server.once("exit", () => { clearTimeout(limit); resolve(); });
        server.kill();
      });
    }
  }
  const browserReason = environment.browser.reason;
  const browserResult = browserReason
    ? { status: "NOT RUN", reason: browserReason, requiredGroups: browser, executedGroups: [] }
    : { status: browser.some((name) => failed.includes(name)) ? "FAIL" : "PASS", reason: "", requiredGroups: browser, executedGroups: browser.filter((name) => executedGroups.includes(name)) };
  const realVideoResult = network.length
    ? { status: failed.includes("native-mse-end-test") ? "FAIL" : "PASS", reason: "", requiredGroups: network, executedGroups: network }
    : { status: "NOT RUN", reason: "BTR_TEST_BVID/BTR_TEST_CID unavailable", requiredGroups: ["native-mse-end-test"], executedGroups: [] };
  const summary = { schemaVersion: 2, executionId, candidateVersion, startedAt, completedAt: new Date().toISOString(), groupResults, requiredGroups: unit, executedGroups, passed: passedGroups.length, failed: failed.length, failedGroups: failed, notRun, nodeTests: nodeTestResults, browser: browserResult, realVideo: realVideoResult };
  console.log(`RELEASE TEST STATUS: deterministic=${unitPassed}/${unit.length} ${unitPassed === unit.length && !failed.length ? "PASS" : "FAIL"}; node-tests=${nodeTestResults.filter((item) => item.status === "PASS").length}/${nodeTestResults.length}; browser=${browserResult.status}${browserReason ? ` (${browserReason}; ${browser.length} tests)` : ""}; real-video=${realVideoResult.status}${realVideoResult.reason ? ` (${realVideoResult.reason})` : ""}`);
  console.log(failed.length ? `${failed.length} 項失敗：${failed.join("、")}` : "所有已執行測試通過");
  if (jsonPath) fs.writeFileSync(path.resolve(jsonPath), `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  if (jsonStdout) process.stdout.write(`${JSON.stringify(summary)}\n`);
  process.exitCode = failed.length ? 1 : 0;
})();
