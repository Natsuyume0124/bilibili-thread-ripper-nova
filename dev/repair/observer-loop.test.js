"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = process.env.BTR_REPAIR_SOURCE_ROOT || path.resolve(__dirname, "../..");

function observe({ position = 99.9, loop = true, duration = 100 } = {}) {
  const context = vm.createContext({ TextEncoder });
  for (const mod of ["feature-flags", "telemetry", "legacy-adapter"]) {
    const file = path.join(root, "src/nova", mod + ".js");
    vm.runInContext(fs.readFileSync(file, "utf8"), context, { filename: file });
  }
  let now = 0;
  const video = Object.assign(new EventTarget(), {
    currentTime: position, duration, loop, paused: false, seeking: false, ended: false,
    playbackRate: 1, networkState: 2, readyState: 4, played: { length: 1 }, ranges: [[0, 100]]
  });
  video.buffered = {
    get length() { return video.ranges.length; },
    start: i => video.ranges[i][0], end: i => video.ranges[i][1]
  };
  const clock = () => now;
  const telemetry = context.__BTR_NOVA_TELEMETRY__.createTelemetry({ enabled: true, clock });
  const observer = context.__BTR_NOVA_LEGACY_ADAPTER__.attachVideoObserver(video, telemetry, { clock });
  const fire = (type, at, values = {}) => {
    now = at;
    Object.assign(video, values);
    video.dispatchEvent(new Event(type));
  };
  const stalls = () => Array.from(telemetry.snapshot().events).filter(e => e.type.startsWith("stall_"))
    .map(e => [e.type, e.duration_ms ?? null]);
  return { video, fire, stalls, stop: () => observer.stop(),
    wait(at = 10) { fire("waiting", at, { readyState: 2, ranges: [] }); }
  };
}
const started = ["stall_started", null];

test("an exhausted tail that wraps without seeking, playing or ended requires forward progress at the head", () => {
  const h = observe();
  h.wait();
  h.fire("timeupdate", 100, { currentTime: 0, readyState: 2, ranges: [] });
  h.fire("timeupdate", 110, { currentTime: 0, readyState: 4, ranges: [[0, 4]] });
  assert.deepEqual(h.stalls(), [started], "the reset and buffer refill alone prove no progress");
  h.fire("timeupdate", 150, { currentTime: 0.04 });
  h.fire("timeupdate", 155, { currentTime: 0.05 });
  h.stop();
  assert.deepEqual(h.stalls(), [started, ["stall_recovered", 140]]);
});

for (const [label, options, target] of [
  ["loop disabled at the end", { loop: false }, 0],
  ["backward move far from the end", { position: 50 }, 0],
  ["backward move to the middle", {}, 60],
  ["unknown duration", { duration: NaN }, 0],
  ["unbounded live duration", { duration: Infinity }, 0]
]) {
  test(label + " interrupts a wait without reporting recovery", () => {
    const h = observe(options);
    h.wait();
    h.fire("timeupdate", 30, { currentTime: target });
    h.fire("timeupdate", 50, { currentTime: target + 0.1 });
    h.stop();
    assert.deepEqual(h.stalls(), [started, ["stall_interrupted", 20]]);
  });
}

test("one low sample followed by a return to the prior tail does not prove a loop", () => {
  const h = observe();
  h.wait();
  h.fire("timeupdate", 25, { currentTime: 0 });
  h.fire("timeupdate", 35, { currentTime: 99.7 });
  assert.deepEqual(h.stalls(), [started, ["stall_interrupted", 25]]);
});

test("forward time advances cumulatively past jitter; nonfinite samples do not close a wait", () => {
  const h = observe({ position: 10 });
  h.wait();
  for (const pos of [9.999, 10.002, NaN, Infinity, -1, 10.004]) {
    h.fire("timeupdate", 20, { currentTime: pos });
  }
  assert.deepEqual(h.stalls(), [started]);
  h.fire("timeupdate", 55, { currentTime: 10.01 });
  assert.deepEqual(h.stalls(), [started, ["stall_recovered", 45]]);
});

test("first finite position after an invalid initial sample establishes an anchor", () => {
  const h = observe();
  h.video.currentTime = NaN;
  h.wait();
  h.fire("timeupdate", 30, { currentTime: 30 });
  assert.deepEqual(h.stalls(), [started]);
  h.fire("timeupdate", 40, { currentTime: 30.02 });
  assert.deepEqual(h.stalls(), [started, ["stall_recovered", 30]]);
});

for (const [event, flag] of [["pause", "paused"], ["seeking", "seeking"], ["ended", "ended"]]) {
  test(event + " wins over a potential loop and cannot be counted twice", () => {
    const h = observe();
    h.wait();
    h.fire("timeupdate", 20, { currentTime: 0 });
    h.fire("timeupdate", 35, { currentTime: 0.04, [flag]: true });
    h.fire(event, 40);
    h.fire("playing", 200, { [flag]: false });
    h.stop();
    assert.deepEqual(h.stalls(), [started, ["stall_interrupted", 25]]);
  });
}

test("ready playback with buffered headroom does not open a wait merely because a loop wraps", () => {
  const h = observe();
  h.fire("waiting", 10);
  h.fire("timeupdate", 15, { currentTime: 0 });
  h.fire("timeupdate", 20, { currentTime: 0.1 });
  assert.deepEqual(h.stalls(), []);
});


test("playing arriving before timeupdate after a backward jump interrupts an unobserved seek", () => {
  const h = observe({ loop: false });
  h.wait();
  h.fire("playing", 30, { currentTime: 5, readyState: 4 });
  h.fire("timeupdate", 50, { currentTime: 5.1 });
  assert.deepEqual(h.stalls(), [started, ["stall_interrupted", 20]]);
});
