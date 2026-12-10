'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const sourceRoot = process.env.BTR_REPAIR_SOURCE_ROOT || path.resolve(__dirname, '../..');
// The NOVA build gives the shim its own storage namespace (scripts/nova/build.mjs); test that build's text.
const source = fs.readFileSync(path.join(sourceRoot, 'user_scripts/adapter/storage-shim.js'), 'utf8')
  .replace('const PREFIX = "BTR_Userscript.";', 'const PREFIX = "BTR_NOVA_Experimental.";');

function harness(initial = { enabled: true, debugNotices: false, mode: 'smart' }) {
  const globalEvents = new EventTarget(), doc = new EventTarget();
  doc.documentElement = { getAttribute: () => '' };
  const values = new Map([['BTR_NOVA_Experimental.sync', JSON.stringify(initial)]]);
  let writeFailure = false;
  const context = vm.createContext({
    console, setTimeout, clearTimeout, CustomEvent,
    document: doc, addEventListener: globalEvents.addEventListener.bind(globalEvents),
    localStorage: { getItem: key => values.get(key) ?? null, setItem(key, value) {
      if (writeFailure) throw new Error('simulated storage write failure');
      values.set(key, value);
    } }
  });
  vm.runInContext(source + '\nglobalThis.api = chrome;', context);
  const observed = [];
  context.api.storage.onChanged.addListener((changes, area) => observed.push(JSON.parse(JSON.stringify({ changes, area }))));
  return { api: context.api, observed, values, failWrites(value) { writeFailure = value; },
    external(value) {
      values.set('BTR_NOVA_Experimental.sync', JSON.stringify(value));
      const event = new Event('storage');
      Object.assign(event, { key: 'BTR_NOVA_Experimental.sync', newValue: JSON.stringify(value) });
      globalEvents.dispatchEvent(event);
    }
  };
}

test('get returns acknowledged state and unrelated settings never toggle enabled', async () => {
  const h = harness();
  await h.api.storage.sync.get(null);
  await h.api.storage.sync.set({ enabled: false });
  assert.equal((await h.api.storage.sync.get(null)).enabled, false);
  h.observed.length = 0;
  await h.api.storage.sync.set({ debugNotices: true });
  assert.equal((await h.api.storage.sync.get(null)).enabled, false);
  assert.equal(h.observed.some(x => Object.hasOwn(x.changes, 'enabled')), false);
});

test('cross-tab updates are read and preserved by the next mutation', async () => {
  const h = harness();
  await h.api.storage.sync.get(null);
  h.external({ enabled: false, mode: 'overseas', debugNotices: false });
  assert.equal((await h.api.storage.sync.get(null)).mode, 'overseas');
  h.observed.length = 0;
  await h.api.storage.sync.set({ debugNotices: true });
  assert.equal(h.observed.some(x => x.changes.enabled || x.changes.mode), false);
  assert.equal((await h.api.storage.sync.get(null)).mode, 'overseas');
});

test('queued writes and remove retain unrelated latest state', async () => {
  const h = harness();
  await h.api.storage.sync.get(null);
  await Promise.all([
    h.api.storage.sync.set({ enabled: false }),
    h.api.storage.sync.set({ mode: 'overseas' }),
    h.api.storage.sync.remove('debugNotices')
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(await h.api.storage.sync.get(null))), { enabled: false, mode: 'overseas' });
  assert.equal(h.observed.some(x => x.changes.enabled?.newValue === true), false);
});

test('failed optimistic mutation rolls back and does not poison following writes', async () => {
  const h = harness();
  await h.api.storage.sync.get(null);
  h.failWrites(true);
  await assert.rejects(h.api.storage.sync.set({ enabled: false }), /simulated storage/);
  assert.equal((await h.api.storage.sync.get(null)).enabled, true);
  h.failWrites(false);
  await h.api.storage.sync.set({ enabled: false });
  assert.equal((await h.api.storage.sync.get(null)).enabled, false);
});

// 0.7.3 review: writes go one at a time per area, so a manager that stops answering must not
// hold every later write for ever. Simulated manager: answers loads, then goes silent for one write.
test('a write the manager never answers releases the next write after 3 s and is not rolled back', async () => {
  const doc = new EventTarget();
  doc.documentElement = { getAttribute: name => (name === 'data-btr-userscript-storage' ? 'manager' : '') };
  const stored = { enabled: true, mode: 'smart' };
  const silent = new Set();
  const late = [];
  doc.addEventListener('btr-userscript-storage-request', event => {
    const request = JSON.parse(event.detail);
    const reply = value => doc.dispatchEvent(new CustomEvent('btr-userscript-storage-reply',
      { detail: JSON.stringify({ id: request.id, value: JSON.stringify(value) }) }));
    if (request.op === 'get') return queueMicrotask(() => reply({ ...stored }));
    if (request.op === 'set' && silent.has(Object.keys(request.items)[0])) {
      late.push(() => { Object.assign(stored, request.items); reply({ ...stored }); });
      return;
    }
    Object.assign(stored, request.items);
    queueMicrotask(() => reply({ ...stored }));
  });
  const context = vm.createContext({
    console, setTimeout, clearTimeout, CustomEvent, document: doc, addEventListener() {},
    localStorage: { getItem: () => null, setItem() {} }
  });
  vm.runInContext(source + '\nglobalThis.api = chrome;', context);
  const sync = context.api.storage.sync;
  await sync.get(null);
  silent.add('mode');
  const started = Date.now();
  const stuck = sync.set({ mode: 'overseas' }).then(() => 'answered', error => String(error.message));
  assert.equal(await stuck, 'no answer');
  assert.ok(Date.now() - started >= 2900, 'released by the timeout');
  assert.equal((await sync.get(null)).mode, 'overseas', 'the unanswered write is not rolled back');
  // The next write is not held, and the manager's answer to it is its own state.
  await sync.set({ enabled: false });
  const shown = await sync.get(null);
  assert.equal(shown.enabled, false, 'the next write went through');
  assert.equal(shown.mode, 'smart', 'the manager never stored the unanswered write');
  // A late answer for a state that has since been superseded changes nothing.
  late.shift()();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await sync.get(null)).enabled, false);
});
