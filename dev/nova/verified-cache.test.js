"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { webcrypto } = require("node:crypto");
const { createVerifiedCache, MAX_BUDGET_BYTES, MAX_ENTRY_BYTES, DIRECTORY_NAME } = require("../../src/nova/verified-cache.js");

function bytesOf(value) {
  if (value instanceof Uint8Array) return value.slice();
  if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
  return new Uint8Array(value);
}

function makeOpfs({ quota = 10 * 1024 * 1024, failWrites = new Set(), failDeletes = new Set() } = {}) {
  const files = new Map();
  let usageEstimate = null;

  function fileHandle(name) {
    return {
      async getFile() {
        if (!files.has(name)) throw new Error("NotFoundError");
        const data = files.get(name).slice();
        return {
          size: data.byteLength,
          async arrayBuffer() { return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength); },
          async text() { return new TextDecoder().decode(data); }
        };
      },
      async createWritable() {
        let pending = new Uint8Array();
        return {
          async write(value) {
            if (typeof failWrites === "function" ? failWrites(name) : failWrites.has(name)) throw new Error("QuotaExceededError");
            pending = bytesOf(value);
          },
          async close() { files.set(name, pending); },
          async abort() { pending = new Uint8Array(); }
        };
      }
    };
  }

  const directory = {
    async getFileHandle(name, options = {}) {
      if (!files.has(name) && options.create !== true) throw new Error("NotFoundError");
      if (!files.has(name)) files.set(name, new Uint8Array());
      return fileHandle(name);
    },
    async removeEntry(name) {
      if (typeof failDeletes === "function" ? failDeletes(name) : failDeletes.has(name)) throw new Error("NoModificationAllowedError");
      if (!files.delete(name)) throw new Error("NotFoundError");
    },
    async *entries() {
      for (const [name] of files) yield [name, fileHandle(name)];
    }
  };
  let directoryExists = false;
  const root = {
    async getDirectoryHandle(name, options = {}) {
      assert.equal(name, DIRECTORY_NAME);
      if (options.create === true) directoryExists = true;
      if (!directoryExists) throw new Error("NotFoundError");
      return directory;
    }
  };
  const storage = {
    async getDirectory() { return root; },
    async estimate() {
      const usage = usageEstimate ?? [...files.values()].reduce((total, bytes) => total + bytes.byteLength, 0);
      return { quota, usage };
    }
  };
  let lockQueue = Promise.resolve();
  const locks = {
    request(_name, options, callback) {
      assert.equal(options.mode, "exclusive");
      const result = lockQueue.then(callback);
      lockQueue = result.catch(() => {});
      return result;
    }
  };
  return {
    files,
    failWrites,
    failDeletes,
    storage,
    locks,
    setUsage(value) { usageEstimate = value; },
    mutate(name, callback) { files.set(name, callback(files.get(name).slice())); }
  };
}

function descriptor(overrides = {}) {
  return {
    contentIdDigest: "a".repeat(64),
    representationId: "rep_80",
    codecKey: "avc1",
    rangeStart: 0,
    rangeEnd: 3,
    totalLength: 16,
    etagDigest: "b".repeat(64),
    cacheUntilMs: 9000,
    ...overrides
  };
}

function payload(bytes = new Uint8Array([1, 2, 3, 4]), overrides = {}) {
  return {
    provenance: "actual_request",
    responseStatus: 206,
    contentRange: { start: 0, end: 3, total: 16 },
    bytes,
    ...overrides
  };
}

function makeCache(opfs, options = {}) {
  return createVerifiedCache({
    storage: opfs.storage,
    locks: opfs.locks,
    crypto: webcrypto,
    clock: () => 1000,
    enabled: true,
    ...options
  });
}

test("N6 defaults OFF, does not touch OPFS until explicitly opened, and caps budgets", async () => {
  const opfs = makeOpfs();
  const cache = createVerifiedCache({ storage: opfs.storage, locks: opfs.locks, crypto: webcrypto });
  const result = await cache.open();
  assert.equal(result.available, false);
  assert.equal(result.reason, "flag_off");
  assert.equal(opfs.files.size, 0);
  assert.equal(cache.limits.maxBudgetBytes, MAX_BUDGET_BYTES);
  assert.equal(cache.limits.maxEntryBytes, MAX_ENTRY_BYTES);
  assert.equal(createVerifiedCache({ enabled: true, maxBytes: Number.MAX_SAFE_INTEGER }).limits.maxBudgetBytes, MAX_BUDGET_BYTES);
});

test("N6 stores only actual 206 ranges under a collision-resistant metadata key and rebuilds after restart", async () => {
  const opfs = makeOpfs();
  let networkCalls = 0;
  const oldFetch = global.fetch;
  global.fetch = () => { networkCalls += 1; throw new Error("cache must never fetch"); };
  try {
    const cache = makeCache(opfs);
    assert.equal((await cache.open()).available, true);
    assert.equal((await cache.put(descriptor(), payload())).stored, true);
    const metaName = [...opfs.files.keys()].find((name) => name.startsWith("meta-"));
    const metadataText = new TextDecoder().decode(opfs.files.get(metaName));
    assert.ok(!/https?:|token=|signed_url|cookie|bvid|cid/i.test(metadataText));
    const restarted = makeCache(opfs);
    assert.equal((await restarted.open()).entryCount, 1);
    const hit = await restarted.get(descriptor());
    assert.equal(hit.hit, true);
    assert.deepEqual([...hit.bytes], [1, 2, 3, 4]);
    assert.deepEqual(hit.contentRange, { start: 0, end: 3, total: 16 });
    assert.equal(networkCalls, 0);
  } finally {
    global.fetch = oldFetch;
  }
});

test("N6 rejects counterfactual, non-206, wrong range, wrong length, and oversized input", async () => {
  const cache = makeCache(makeOpfs());
  await cache.open();
  for (const input of [
    payload(undefined, { provenance: "counterfactual" }),
    payload(undefined, { responseStatus: 200 }),
    payload(undefined, { contentRange: { start: 1, end: 3, total: 16 } }),
    payload(new Uint8Array([1, 2, 3])),
    payload(new Uint8Array(MAX_ENTRY_BYTES + 1))
  ]) {
    const result = await cache.put(descriptor(), input);
    assert.equal(result.stored, false);
    assert.equal(result.fallback, "NETWORK");
  }
  assert.equal(cache.snapshot().entryCount, 0);
});

test("N6 isolates representation, codec, ETag, content digest, and byte range", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs);
  await cache.open();
  await cache.put(descriptor(), payload());
  for (const alternate of [
    descriptor({ representationId: "rep_120" }),
    descriptor({ codecKey: "hevc" }),
    descriptor({ etagDigest: "c".repeat(64) }),
    descriptor({ contentIdDigest: "d".repeat(64) }),
    descriptor({ rangeStart: 4, rangeEnd: 7 })
  ]) {
    assert.equal((await cache.get(alternate)).hit, false);
  }
  assert.equal((await cache.get(descriptor())).hit, true);
});

test("N6 verifies the stored block digest on every read and evicts corrupt bytes", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs);
  await cache.open();
  const stored = await cache.put(descriptor(), payload());
  const dataName = `data-${stored.cacheKey}.bin`;
  opfs.mutate(dataName, (data) => { data[0] ^= 255; return data; });
  const result = await cache.get(descriptor());
  assert.equal(result.hit, false);
  assert.equal(result.reason, "integrity_mismatch");
  assert.equal(opfs.files.has(dataName), false);
  assert.equal(cache.snapshot().entryCount, 0);
});

test("N6 enforces TTL and rejects stale data across a new cache instance", async () => {
  const opfs = makeOpfs();
  const writer = makeCache(opfs, { clock: () => 1000 });
  await writer.open();
  await writer.put(descriptor(), payload());
  const expired = makeCache(opfs, { clock: () => 10000 });
  assert.equal((await expired.open()).entryCount, 0);
  assert.equal((await expired.get(descriptor({ cacheUntilMs: 12000 }))).hit, false);
});

test("N6 never serves beyond the current lookup expiry and can clear persisted data while disabled", async () => {
  const opfs = makeOpfs();
  const writer = makeCache(opfs);
  await writer.open();
  assert.equal((await writer.put(descriptor(), payload())).stored, true);

  const disabled = makeCache(opfs);
  disabled.setEnabled(false);
  const shortLookup = await makeCache(opfs).get(descriptor({ cacheUntilMs: 1500 }));
  assert.equal(shortLookup.hit, false);
  assert.equal(shortLookup.reason, "entry_ttl_exceeds_lookup");
  assert.equal(opfs.files.size > 1, true);

  const cleared = await disabled.clear();
  assert.equal(cleared.cleared, true);
  assert.equal(opfs.files.size, 0);
  assert.equal((await writer.get(descriptor())).hit, false);
});

test("N6 reports partial clear failures and disables cache use until an explicit retry succeeds", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs);
  await cache.open();
  const stored = await cache.put(descriptor(), payload());
  opfs.failDeletes.add(`data-${stored.cacheKey}.bin`);

  const partial = await cache.clear();
  assert.equal(partial.cleared, false);
  assert.equal(partial.reason, "opfs_clear_partial");
  assert.equal(cache.snapshot().enabled, false);
  assert.equal((await cache.get(descriptor())).hit, false);

  opfs.failDeletes.clear();
  assert.equal((await cache.clear()).cleared, true);
  assert.equal(opfs.files.size, 0);
});

test("N6 does not report a clear as successful when OPFS access is denied", async () => {
  const opfs = makeOpfs();
  opfs.storage.getDirectory = async () => { throw new Error("SecurityError"); };
  const cache = makeCache(opfs);
  assert.deepEqual(await cache.clear(), { cleared: false, reason: "opfs_clear_failed" });
});

test("N6 evicts least-recently-used entries to remain within the true cache budget", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs, { maxBytes: 5 });
  await cache.open();
  const first = descriptor();
  const second = descriptor({ rangeStart: 4, rangeEnd: 7 });
  assert.equal((await cache.put(first, payload())).stored, true);
  assert.equal((await cache.put(second, payload(new Uint8Array([5, 6, 7, 8]), { contentRange: { start: 4, end: 7, total: 16 } }))).stored, true);
  assert.equal(cache.snapshot().bytes, 4);
  assert.equal((await cache.get(first)).hit, false);
  assert.equal((await cache.get(second)).hit, true);
});

test("N6 fails open on missing locks, low origin quota, and storage write errors", async () => {
  const noLock = createVerifiedCache({ storage: makeOpfs().storage, locks: null, crypto: webcrypto, enabled: true, clock: () => 1000 });
  assert.equal((await noLock.put(descriptor(), payload())).fallback, "NETWORK");

  const lowQuotaOpfs = makeOpfs({ quota: 100 });
  lowQuotaOpfs.setUsage(99);
  const lowQuota = makeCache(lowQuotaOpfs);
  await lowQuota.open();
  assert.equal((await lowQuota.put(descriptor(), payload())).reason, "origin_quota_low");

  const failingOpfs = makeOpfs({ failWrites: (name) => name.startsWith("data-") });
  const failing = makeCache(failingOpfs);
  await failing.open();
  const failedWrite = await failing.put(descriptor(), payload());
  assert.equal(failedWrite.reason, "opfs_write_failed");
  assert.equal(failing.snapshot().entryCount, 0);
  assert.equal([...failingOpfs.files.keys()].some((name) => name.startsWith("data-")), false);
});

test("N6 serializes concurrent same-key writes and returns a digest-verified complete block", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs);
  await cache.open();
  const first = payload(new Uint8Array([1, 1, 1, 1]));
  const second = payload(new Uint8Array([2, 2, 2, 2]));
  const results = await Promise.all([cache.put(descriptor(), first), cache.put(descriptor(), second)]);
  assert.ok(results.every((result) => result.stored));
  const hit = await cache.get(descriptor());
  assert.equal(hit.hit, true);
  assert.deepEqual([...hit.bytes], [2, 2, 2, 2]);
});


test("N6 F10: failed data eviction does not release budget or authorize replacement writes", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs, { maxBytes: 4 });
  await cache.open();
  const first = await cache.put(descriptor(), payload());
  const dataName = `data-${first.cacheKey}.bin`;
  opfs.failDeletes.add(dataName);

  const secondDescriptor = descriptor({ contentIdDigest: "c".repeat(64) });
  const second = await cache.put(secondDescriptor, payload());
  const physicalDataBytes = [...opfs.files.entries()]
    .filter(([name]) => name.startsWith("data-"))
    .reduce((sum, [, bytes]) => sum + bytes.byteLength, 0);

  assert.equal(second.stored, false);
  assert.equal(second.reason, "cache_cleanup_incomplete");
  assert.equal(physicalDataBytes, 4);
  assert.equal(cache.snapshot().bytes, 4);
  assert.equal(cache.snapshot().writeBlocked, true);
});

test("N6 F10: metadata deletion failure blocks new writes after reclaiming media bytes", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs, { maxBytes: 4 });
  await cache.open();
  const first = await cache.put(descriptor(), payload());
  opfs.failDeletes.add(`meta-${first.cacheKey}.json`);

  const second = await cache.put(descriptor({ contentIdDigest: "c".repeat(64) }), payload());
  const physicalDataBytes = [...opfs.files.entries()]
    .filter(([name]) => name.startsWith("data-"))
    .reduce((sum, [, bytes]) => sum + bytes.byteLength, 0);

  assert.equal(second.stored, false);
  assert.equal(second.reason, "cache_cleanup_incomplete");
  assert.equal(physicalDataBytes, 0);
  assert.equal(cache.snapshot().writeBlocked, true);
});

test("N6 F10: restart fails closed on undeletable orphan media", async () => {
  const opfs = makeOpfs();
  const writer = makeCache(opfs, { maxBytes: 4 });
  await writer.open();
  const first = await writer.put(descriptor(), payload());
  const dataName = `data-${first.cacheKey}.bin`;
  opfs.files.delete(`meta-${first.cacheKey}.json`);
  opfs.failDeletes.add(dataName);

  const restarted = makeCache(opfs, { maxBytes: 4 });
  const opened = await restarted.open();
  assert.equal(opened.available, true);
  assert.equal(restarted.snapshot().writeBlocked, true);
  const result = await restarted.put(descriptor({ contentIdDigest: "c".repeat(64) }), payload());
  assert.equal(result.stored, false);
  assert.equal(result.reason, "cache_cleanup_incomplete");
  assert.equal(opfs.files.get(dataName).byteLength, 4);
});

test("N6 F10: failed cleanup after partial write preserves uncertainty and blocks later writes", async () => {
  const opfs = makeOpfs({
    failWrites: (name) => name.startsWith("meta-"),
    failDeletes: (name) => name.startsWith("data-")
  });
  const cache = makeCache(opfs, { maxBytes: 8 });
  await cache.open();

  const first = await cache.put(descriptor(), payload());
  assert.equal(first.stored, false);
  assert.equal(first.reason, "opfs_write_cleanup_failed");
  assert.equal(cache.snapshot().writeBlocked, true);
  assert.equal([...opfs.files.entries()].filter(([name]) => name.startsWith("data-")).length, 1);

  const second = await cache.put(descriptor({ contentIdDigest: "c".repeat(64) }), payload());
  assert.equal(second.stored, false);
  assert.equal(second.reason, "cache_cleanup_incomplete");
  assert.equal([...opfs.files.entries()].filter(([name]) => name.startsWith("data-")).length, 1);
});

test("N6 F10: repeated persistent deletion failures terminate without duplicate media growth", async () => {
  const opfs = makeOpfs();
  const cache = makeCache(opfs, { maxBytes: 4 });
  await cache.open();
  const first = await cache.put(descriptor(), payload());
  opfs.failDeletes.add(`data-${first.cacheKey}.bin`);

  for (const digest of ["c", "d", "e"]) {
    const result = await cache.put(descriptor({ contentIdDigest: digest.repeat(64) }), payload());
    assert.equal(result.stored, false);
    assert.equal(result.reason, "cache_cleanup_incomplete");
  }
  const physicalData = [...opfs.files.entries()].filter(([name]) => name.startsWith("data-"));
  assert.equal(physicalData.length, 1);
  assert.equal(physicalData[0][1].byteLength, 4);
  assert.equal(cache.snapshot().writeBlocked, true);
});
