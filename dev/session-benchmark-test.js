"use strict";
// A short run of the session benchmark: whole sessions finish on the current code, and the same
// seed gives the same figures every time, which paired comparisons depend on.
const assert = require("node:assert/strict");
const { runAll } = require("./session-benchmark.js");

(async () => {
  const sessions = ["hand3", "uniform", "capped"].flatMap((scenario) => [1, 2].map((seed) => ({ scenario, seed, options: { perHost: 6 } })));
  const results = await runAll([...sessions, ...sessions]);
  for (const [index, session] of sessions.entries()) {
    const name = `${session.scenario} ${session.seed}`;
    const first = results[index];
    assert.equal(first.error, undefined, `${name} 没有跑完`);
    assert.deepEqual(results[index + sessions.length], first, `${name} 两次结果不同`);
    for (const step of ["start", "seek", "quality", "next"]) assert.ok(first[step] > 0, `${name} 缺少 ${step}`);
    assert.equal(first.stall, 0, `${name} 不该卡顿`);
  }
  console.log("session benchmark: OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });
