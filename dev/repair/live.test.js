'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sourceRoot = process.env.BTR_REPAIR_SOURCE_ROOT || path.resolve(__dirname, '../..');
const primary = 'd1--ov-gotcha207.bilivideo.com';
const secondary = 'd1--ov-gotcha208.bilivideo.com';
const base = `https://${primary}/live-bvc/123/live_1_2/`;
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(setImmediate); };

async function harness() {
  let now = 0, timerSequence = 0;
  const timers = new Map(), requests = [], listeners = new Map();
  const setTimer = (fn, ms = 0) => { const id = ++timerSequence; timers.set(id, { at: now + Math.max(0, ms), fn }); return id; };
  class ClockDate extends Date { static now() { return 1e12 + now; } }
  const playlist = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-TARGETDURATION:1', '#EXT-X-MAP:URI="init.m4s"',
    ...Array.from({ length: 6 }, (_, i) => `#EXTINF:1,\n${i + 1}.m4s`), ''].join('\n');
  const nativeFetch = (input, init = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('index.m3u8')) return Promise.resolve({ url: url.href, clone: () => ({ text: async () => playlist }) });
    if (url.pathname.endsWith('init.m4s')) return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    return new Promise((resolve, reject) => {
      const request = { url: url.href, host: url.hostname, segment: Number(/\/(\d+)\.m4s$/.exec(url.pathname)?.[1]), at: now, settled: false };
      const aborted = () => { if (!request.settled) { request.settled = true; reject(init.signal.reason || new DOMException('Aborted', 'AbortError')); } };
      request.complete = () => { if (!request.settled) { request.settled = true; init.signal?.removeEventListener('abort', aborted); resolve(new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Length': '3' } })); } };
      requests.push(request);
      init.signal?.addEventListener('abort', aborted, { once: true });
      if (init.signal?.aborted) aborted();
    });
  };
  const context = vm.createContext({
    console, URL, Headers, Request, Response, AbortController, DOMException, Uint8Array,
    Date: ClockDate, performance: { now: () => now },
    setTimeout: setTimer, clearTimeout: id => timers.delete(id),
    location: { hostname: 'live.bilibili.com' }, fetch: nativeFetch,
    addEventListener(type, listener) { listeners.set(type, listener); }, postMessage() {}
  });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot, 'src/range-core.js'), 'utf8'), context, { filename: 'range-core.js' });
  vm.runInContext(fs.readFileSync(path.join(sourceRoot, 'src/live-core.js'), 'utf8'), context, { filename: 'live-core.js' });
  const realCore = context.__BILI_LIVE_CORE__;
  context.__BILI_LIVE_CORE__ = { ...realCore, createHostPool: () => ({
    add() {}, pick: count => [primary, secondary].slice(0, count), unproven: () => [], status: () => [], success() {}, failure() {}
  }) };
  vm.runInContext(fs.readFileSync(path.join(sourceRoot, 'src/live-hook.js'), 'utf8'), context, { filename: 'live-hook.js' });
  const settings = payload => listeners.get('message')({ source: vm.runInContext('globalThis', context), data: { channel: '__BILI_RANGE_ACCELERATOR_V1__', type: 'settings', payload } });
  settings({});
  const h = {
    requests,
    fetch(segment, options) { return context.fetch(`${base}${segment}.m4s`, options); },
    async playlist() { await context.fetch(`${base}index.m3u8`); await flush(); },
    complete(segment, host = primary) {
      const request = requests.find(item => item.segment === segment && item.host === host && !item.settled);
      assert.ok(request, `active ${segment} on ${host}`); request.complete();
    },
    async advance(ms) {
      const until = now + ms;
      for (;;) {
        const entry = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!entry) break;
        now = entry[1].at; timers.delete(entry[0]); entry[1].fn(); await flush();
      }
      now = until; await flush();
    },
    async close() { settings({ enabled: false }); await flush(); timers.clear(); }
  };
  await h.playlist();
  return h;
}

test('pending prefetch joined by player promotes the existing hedge to 150 ms', async t => {
  const h = await harness(); t.after(() => h.close());
  const pending = h.fetch(1);
  await h.advance(149);
  assert.equal(h.requests.filter(r => r.segment === 1).length, 1);
  await h.advance(1);
  assert.equal(h.requests.filter(r => r.segment === 1).length, 2, 'the cached promise needs urgent hedge scheduling');
  assert.equal(h.requests.find(r => r.segment === 1 && r.host === secondary).at, 150);
  h.complete(1, secondary);
  assert.deepEqual(new Uint8Array(await (await pending).arrayBuffer()), new Uint8Array([1, 2, 3]));
});

test('pending cached player wait throttles queue admission and resumes after completion', async t => {
  const h = await harness(); t.after(() => h.close());
  assert.deepEqual(h.requests.map(r => r.segment), [1, 2, 3]);
  const pending = h.fetch(1);
  h.complete(2); await flush();
  assert.equal(h.requests.some(r => r.segment === 4), false, 'do not replace completed background work while player waits');
  h.complete(1); await pending; await flush();
  assert.equal(h.requests.some(r => r.segment === 4), true, 'queue resumes when urgent wait ends');
});

test('one aborted waiter releases its urgency and leaves the cache transfer alive', async t => {
  const h = await harness(); t.after(() => h.close());
  const controller = new AbortController();
  const pending = h.fetch(1, { signal: controller.signal });
  const rejection = assert.rejects(pending, error => error.name === 'AbortError');
  controller.abort(); await rejection;
  h.complete(2); await flush();
  assert.equal(h.requests.some(r => r.segment === 4), true);
  assert.equal(h.requests.find(r => r.segment === 1 && r.host === primary).settled, false);
  h.complete(1); await flush();
  const calls = h.requests.length;
  await h.fetch(1);
  assert.equal(h.requests.length, calls, 'the completed response remains cached');
});

test('multiple waiters keep admission throttled until the last active waiter ends', async t => {
  const h = await harness(); t.after(() => h.close());
  const controller = new AbortController();
  const first = h.fetch(1, { signal: controller.signal });
  const rejection = assert.rejects(first, error => error.name === 'AbortError');
  const second = h.fetch(1);
  controller.abort(); await rejection;
  h.complete(2); await flush();
  assert.equal(h.requests.some(r => r.segment === 4), false);
  h.complete(1); await second; await flush();
  assert.equal(h.requests.some(r => r.segment === 4), true);
});
