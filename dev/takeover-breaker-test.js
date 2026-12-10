"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const pageHook = fs.readFileSync(path.resolve(__dirname, "../src/page-hook.js"), "utf8");

let now = 1000;
const context = vm.createContext({ Object, Set, Map, Math, Boolean, Date: { now: () => now } });
context.globalThis = context;
vm.runInContext(fs.readFileSync(path.resolve(__dirname, "../src/takeover-breaker.js"), "utf8"), context);
const registry = context.__BTR_TAKEOVER_BREAKER__.createTakeoverBreakerRegistry({ now: () => now, threshold: 2, maxEntries: 3 });
const full = "BV1:p1|full|off";
const compat = "BV1:p1|compat|off";

assert.equal(registry.snapshot(full).state, "CLOSED");
assert.equal(registry.recordFailure(full, { domain: "transport" }).state, "CLOSED");
for (const cancellation of [
  { domain: "transport", errorName: "AbortError" },
  { domain: "mse", cancelled: true },
  { domain: "region" },
  { domain: "transport", errorName: "CanceledError" }
]) assert.equal(registry.recordFailure(full, cancellation).counted, false, "cancellation and region failure never reach the player breaker");
assert.equal(registry.snapshot(full).failures, 1);
assert.equal(registry.recordFailure(full, { domain: "mse" }).state, "OPEN");
assert.equal(registry.snapshot(full).retryAfterMs, 30000);
assert.equal(registry.snapshot(full).lastDomain, "mse");
assert.equal(registry.snapshot(compat).state, "CLOSED", "Full and Compat breaker identities stay separate");
assert.equal(registry.snapshot("BV1:p1|full|hkmt").state, "CLOSED", "region failure identities stay separate");

now += 29999;
assert.equal(registry.snapshot(full).state, "OPEN");
now += 1;
assert.equal(registry.snapshot(full).state, "HALF_OPEN");
const probe = registry.acquireProbe(full);
assert.equal(probe.allowed, true);
assert.ok(probe.probeId);
assert.equal(registry.acquireProbe(full).allowed, false, "HALF_OPEN is single-flight");
assert.equal(registry.markProbe(full, probe.probeId, "created"), true);
assert.equal(registry.markProbe(full, probe.probeId, "media-range"), true);
assert.equal(registry.markProbe(full, probe.probeId, "ready"), true);
assert.equal(registry.probeSuccess(full, probe.probeId, 4999), false, "stability must last at least five seconds");
assert.equal(registry.probeSuccess(full, probe.probeId, 5000), true);
assert.equal(registry.snapshot(full).state, "CLOSED");
assert.equal(registry.snapshot(full).failures, 0);

registry.recordFailure(full, { domain: "transport" });
registry.recordFailure(full, { domain: "mse" });
now += 30000;
assert.equal(registry.snapshot(full).state, "HALF_OPEN");
const failedProbe = registry.acquireProbe(full);
assert.equal(registry.recordFailure(full, { domain: "transport" }).counted, false,
  "an unrelated request cannot fail an idle HALF_OPEN breaker");
assert.equal(registry.probeFailure(full, failedProbe.probeId), true);
assert.equal(registry.snapshot(full).state, "OPEN");
assert.equal(registry.snapshot(full).retryAfterMs, 60000, "a failed probe advances the bounded cooldown");

now += 60000;
const cancelledProbe = registry.acquireProbe(full);
assert.equal(cancelledProbe.state, "HALF_OPEN");
assert.equal(registry.cancelProbe(full, cancelledProbe.probeId), true);
assert.equal(registry.snapshot(full).state, "HALF_OPEN", "cancelled probes are released without counting as failure");
assert.equal(registry.acquireProbe(full).allowed, true);

for (const key of ["BV2|full|off", "BV3|full|off", "BV4|full|off", "BV5|full|off"]) {
  registry.recordFailure(key, { domain: "transport" });
}
assert.ok(registry.size <= 3, "the breaker registry is bounded across long SPA sessions");
assert.match(pageHook, /if \(takeoverCircuitOpen\(route\)\)\s*\{\s*scheduleBreakerProbe\(route\);\s*return;/,
  "auto-retake cannot schedule around an OPEN breaker");
assert.match(pageHook, /const probeTicket = acquireProbe\(identity\);[\s\S]{0,220}if \(!probeTicket\.allowed\)/,
  "all transport starts pass through the HALF_OPEN single-flight gate");

console.log("CLOSED / OPEN / HALF_OPEN breaker, identity, and probe tests passed");
