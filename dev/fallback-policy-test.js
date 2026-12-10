"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.resolve(__dirname, "../src/fallback-policy.js"), "utf8");
const pageHook = fs.readFileSync(path.resolve(__dirname, "../src/page-hook.js"), "utf8");
const msePlayer = fs.readFileSync(path.resolve(__dirname, "../src/native-mse-player.js"), "utf8");
const context = vm.createContext({ Object, Set });
context.globalThis = context;
vm.runInContext(source, context);
const shouldDowngrade = context.__BTR_FALLBACK_POLICY__.shouldDowngradeToCompat;

assert.equal(shouldDowngrade({ transportMode: "full", failureDomain: "mse", compatAvailable: true }), true);
assert.equal(shouldDowngrade({ transportMode: "full", failureDomain: "integration", compatAvailable: true }), true);
for (const failureDomain of ["transport", "region", "cdn", "abort", "unknown"]) {
  assert.equal(shouldDowngrade({ transportMode: "full", failureDomain, compatAvailable: true }), false,
    `${failureDomain} failure cannot cause a Full-to-Compat downgrade`);
}
assert.equal(shouldDowngrade({ transportMode: "compat", failureDomain: "mse", compatAvailable: true }), false);
assert.equal(shouldDowngrade({ transportMode: "full", failureDomain: "mse", compatAvailable: false }), false);
assert.equal(shouldDowngrade({ transportMode: "full", failureDomain: "mse", compatAvailable: true, alreadyUsed: true }), false,
  "one video identity receives at most one architecture downgrade");
assert.match(pageHook, /if \(tryFullToCompat\(route, error, failureDomain, identity, container\)\) return;/,
  "the live Full fatal path consults the failure-domain policy before native fallback");
assert.match(msePlayer, /markFailureDomain\(error, "transport"\)/,
  "download and PlayURL range errors stay distinguishable from SourceBuffer failures");

console.log("Fallback policy failure-domain and one-way transition tests passed");
