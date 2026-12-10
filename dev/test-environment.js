"use strict";
const fs = require("node:fs");
const { spawnSync } = require("node:child_process");
function detectEnvironment() {
  const candidates = process.env.BTR_CHROME_PATH ? [process.env.BTR_CHROME_PATH]
    : process.platform === "win32" ? ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"]
    : process.platform === "darwin" ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
    : ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/snap/bin/chromium"];
  const chrome = candidates.find(p => fs.existsSync(p)) || null;
  const probe = spawnSync(process.execPath, ["-e", "require.resolve('playwright')"], { timeout: 5000, stdio: "ignore" });
  const reason = !chrome ? "Chromium unavailable" : probe.status !== 0 ? "Playwright unavailable" : "";
  return { chrome, browser: { status: reason ? "NOT RUN" : "PASS", reason }, realVideo: {
    status: process.env.BTR_TEST_BVID && process.env.BTR_TEST_CID ? "PASS" : "NOT RUN",
    reason: process.env.BTR_TEST_BVID && process.env.BTR_TEST_CID ? "" : "BTR_TEST_BVID/BTR_TEST_CID unavailable"
  } };
}
module.exports = { detectEnvironment };
if (require.main === module) console.log(JSON.stringify(detectEnvironment()));
