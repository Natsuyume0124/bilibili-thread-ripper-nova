"use strict";
// Which nodes are asked for a file's header, what a node that stops answering costs, and which
// segment gets the connections first. In virtual time, so the waits are exact.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createClock, loadCore } = require("./session-benchmark.js");

const KB = 1024;
const NODES = ["mirrorali", "mirrorhw", "mirrorbos", "mirror08c", "mirrorbd", "mirror14b", "estgoss", "mirrorcos", "mirrorcoso1"];
const hostOf = (name) => `upos-sz-${name}.bilivideo.com`;
const nameOf = (url) => /^upos-sz-(\w+)\./.exec(new URL(url).hostname)[1];
const address = (name, file = "1-1-30080") => `https://${hostOf(name)}/upgcxcode/00/00/1/${file}.m4s?deadline=1&os=x`;
const HANDED_OUT = ["mirrorali", "mirrorhw", "mirror08c"];

// answers(name) gives a node's delay in ms, or null when it never answers.
function setup(answers, { mode = "mainland", customHosts = [], concurrency = 8 } = {}) {
  const clock = createClock();
  const core = loadCore(clock);
  const requests = [];
  const nativeFetch = (url, init) => new Promise((resolve, reject) => {
    const name = nameOf(url);
    const [, start, end] = /bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
    requests.push({ name, start, at: clock.now() });
    if (init.signal.aborted) { reject(init.signal.reason); return; }
    const delay = answers(name, start);
    const timer = delay === null ? null : clock.setTimeout(() => resolve(new Response(new Uint8Array(end - start + 1), {
      status: 206, headers: { "Content-Range": `bytes ${start}-${end}/${1024 * 1024 * KB}` }
    })), delay);
    init.signal.addEventListener("abort", () => { clock.clearTimeout(timer); reject(init.signal.reason); }, { once: true });
  });
  const downloader = core.idm.createDownloader({ getSettings: () => ({ concurrency, mode }), nativeFetch });
  const createResolver = (file) => core.cdn.createResolver(
    { baseUrl: address(HANDED_OUT[0], file), backupUrl: HANDED_OUT.slice(1).map((name) => address(name, file)) },
    () => mode, null, () => customHosts);
  const read = (resolver, start, length, options) => downloader.downloadRange({ start, end: start + length - 1, length }, resolver, options);
  const header = (resolver, options = {}) => read(resolver, 0, 1200, { parallel: false, kind: "meta", ...options });
  const wait = (ms) => new Promise((resolve) => { clock.setTimeout(resolve, ms); });
  return { clock, createResolver, header, read, requests, wait, run: (work) => clock.run(work(), 400000) };
}
const names = (urls) => Array.from(urls, nameOf);

test("a header comes from a further node when the three handed-out ones are silent", async () => {
  const h = setup((name) => (HANDED_OUT.includes(name) ? null : 100));
  await h.run(async () => {
    const since = h.clock.now();
    const result = await h.header(h.createResolver());
    assert.equal(result.bytes.byteLength, 1200);
    assert.ok(h.clock.now() - since < 2000, `用了 ${h.clock.now() - since} ms`);
  });
});

test("the header race stops growing once a node has answered", async () => {
  const h = setup(() => 100);
  await h.run(async () => {
    await h.header(h.createResolver());
    await h.wait(5000);
    assert.deepEqual(h.requests.map((request) => request.name), ["mirrorali"]);
  });
});

test("a node that hangs until its copy wins is not used first again, until it delivers or a minute passes", async () => {
  for (const recovery of ["delivers", "waits"]) {
    const h = setup((name) => (name === "mirrorali" ? null : 900));
    await h.run(async () => {
      const resolver = h.createResolver();
      await h.header(resolver);
      assert.ok(!names(resolver.rangeCandidates()).includes("mirrorali"));
      assert.equal(names(resolver.rescueCandidates()).at(-1), "mirrorali", "它排在补救地址的最后");
      const other = h.createResolver("2-1-30080");
      assert.notEqual(names(other.startupCandidates())[0], "mirrorali", "别的文件也知道");
      assert.equal(resolver.status().find((item) => item.host === hostOf("mirrorali")).state, "untested", "不算失败，也不屏蔽");
      if (recovery === "delivers") resolver.success(address("mirrorali"), 0, 1200);
      else await h.wait(60001);
      assert.ok(names(resolver.rangeCandidates()).includes("mirrorali"));
    });
  }
});

test("a request cancelled early says nothing about its node", async () => {
  const h = setup(() => null);
  await h.run(async () => {
    const resolver = h.createResolver();
    const viewer = new AbortController();
    const reading = h.header(resolver, { signal: viewer.signal }).catch((error) => error.name);
    await h.wait(300);
    viewer.abort(new DOMException("seek", "AbortError"));
    assert.equal(await reading, "AbortError");
    assert.equal(names(resolver.rangeCandidates())[0], "mirrorali");
  });
});

test("downloads go on when every node was silent", async () => {
  const h = setup(() => 50);
  await h.run(async () => {
    const resolver = h.createResolver();
    for (const name of NODES) resolver.silent(address(name));
    assert.equal(names(resolver.rangeCandidates()).length, NODES.length);
    assert.equal((await h.read(resolver, 0, 256 * KB, { parallel: true, kind: "video" })).byteLength, 256 * KB);
  });
});

test("the speed of a node on earlier files only orders the header race", async () => {
  const h = setup(() => 50);
  await h.run(async () => {
    const earlier = h.createResolver("1-1-30080");
    const speeds = { mirrorbd: 9e6, mirrorcos: 8e6, mirrorbos: 7e6, mirror14b: 6e6, mirrorali: 1e5 };
    for (const [name, bps] of Object.entries(speeds)) earlier.success(address(name), bps, 512 * KB);
    const next = h.createResolver("2-1-30080");
    assert.deepEqual(names(next.startupCandidates()).slice(0, 5), ["mirrorbd", "mirrorcos", "mirrorali", "mirrorbos", "mirror14b"], "原始地址一直在前三个");
    assert.equal(next.speed(address("mirrorbd", "2-1-30080")), 0);
    assert.equal(names(next.rangeCandidates())[0], "mirrorali", "媒体数据不按别的文件的速度选节点");
    await h.wait(300001);
    assert.equal(names(next.startupCandidates())[0], "mirrorali", "五分钟后不再算数");
  });
});

test("the custom mode keeps to the picked servers, in their order", async () => {
  const picked = ["mirrorbos", "mirrorcos"];
  const h = setup(() => 50, { mode: "custom", customHosts: picked.map(hostOf) });
  await h.run(async () => {
    const resolver = h.createResolver();
    resolver.success(address("mirrorcos"), 9e6, 512 * KB);
    resolver.silent(address("mirrorbos"));
    assert.deepEqual(names(resolver.startupCandidates()), picked);
  });
});

// One piece on one node: each segment below is a single request, told apart by its start.
function schedule(options) {
  const h = setup(() => 1000, options);
  const url = address("mirrorali");
  const resolver = { urls: () => [url], ordered: () => [url], rescueCandidates: () => [url], rangeCandidates: () => [url], allows: () => true, success() {}, failure() {}, sample() {}, speed: () => 0 };
  const segment = (index, request = {}) => h.read(resolver, index * 64 * KB, 64 * KB, { parallel: true, kind: "video", maxConcurrency: 1, ...request });
  const startedAt = (index) => h.requests.find((request) => request.start === index * 64 * KB)?.at;
  return { ...h, segment, startedAt };
}

test("a segment needed much later waits for the one playback needs next", async () => {
  const h = schedule();
  await h.run(async () => {
    const since = h.clock.now();
    const soon = h.segment(0, { deadlineMs: 2000 });
    const near = h.segment(1, { deadlineMs: 2900 });
    const far = h.segment(2, { deadlineMs: 20000 });
    await h.wait(900);
    assert.equal(h.startedAt(0), since);
    assert.equal(h.startedAt(1), since, "相差不到一秒的不用等");
    assert.equal(h.startedAt(2), undefined);
    await Promise.all([soon, near]);
    const free = h.clock.now();
    await far;
    assert.ok(h.startedAt(2) - free <= 200, `又等了 ${h.startedAt(2) - free} ms`);
  });
});

test("nothing waits while playback has more than eight seconds in hand", async () => {
  const h = schedule();
  await h.run(async () => {
    const since = h.clock.now();
    await Promise.all([h.segment(0, { deadlineMs: 9000 }), h.segment(1, { deadlineMs: 30000 })]);
    assert.equal(h.startedAt(1), since);
  });
});

test("a held segment starts once the playhead has moved, without any other request ending", async () => {
  const h = schedule();
  await h.run(async () => {
    let deadline = h.clock.now() + 3000;
    const soon = h.segment(0, { deadlineAt: () => deadline });
    const far = h.segment(1, { deadlineMs: 20000 });
    await h.wait(300);
    assert.equal(h.startedAt(1), undefined);
    deadline += 60000;
    const changed = h.clock.now();
    await h.wait(250);
    assert.ok(h.startedAt(1) - changed <= 200);
    await Promise.all([soon, far]);
  });
});

test("requests without a deadline keep their order and are never held", async () => {
  const h = schedule({ concurrency: 4 });
  await h.run(async () => {
    const since = h.clock.now();
    const running = [0, 1, 2, 3].map((index) => h.segment(index, index ? {} : { deadlineMs: 1000 }));
    const queued = [[4, 30], [5, 50], [6, 40], [7, 50], [8, 45]].map(([index, priority]) => h.segment(index, { priority }));
    await Promise.all([...running, ...queued]);
    assert.equal(h.startedAt(3), since);
    assert.deepEqual(h.requests.map((request) => request.start / (64 * KB)), [0, 1, 2, 3, 5, 7, 8, 6, 4]);
  });
});

test("a held segment that is cancelled rejects and leaves no timer behind", async () => {
  const h = schedule();
  await h.run(async () => {
    const viewer = new AbortController();
    const soon = h.segment(0, { deadlineMs: 2000 });
    await h.wait(10);
    const quiet = h.clock.pending();
    const far = h.segment(1, { deadlineMs: 20000, signal: viewer.signal }).catch((error) => error.name);
    await h.wait(300);
    viewer.abort(new DOMException("seek", "AbortError"));
    assert.equal(await far, "AbortError");
    assert.ok(h.clock.pending() <= quiet, "没有留下计时器");
    await soon;
  });
});
