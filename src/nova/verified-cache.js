(function installNovaVerifiedCache(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_VERIFIED_CACHE__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaVerifiedCacheModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n6-cache-0.5.0";
  const SCHEMA_VERSION = 1;
  const DIRECTORY_NAME = "btr-nova-cache-v1";
  const LOCK_NAME = "btr-nova-verified-cache-v1";
  const MAX_BUDGET_BYTES = 512 * 1024 * 1024;
  const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
  const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
  const MAX_ENTRIES = 256;
  const SHA256 = /^[a-f0-9]{64}$/i;
  const SAFE_IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/;

  function finite(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function integer(value, min, max) {
    const number = finite(value, min, max);
    return number !== null && Number.isInteger(number) ? number : null;
  }

  function defaultClock() {
    return Date.now();
  }

  function toBytes(value) {
    if (value instanceof Uint8Array) return value.slice();
    if (value instanceof ArrayBuffer) return new Uint8Array(value.slice(0));
    if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
    return null;
  }

  function toHex(bytes) {
    return [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  function parseContentRange(value) {
    if (typeof value === "string") {
      const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/i.exec(value.trim());
      if (!match) return null;
      return { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) };
    }
    if (!value || typeof value !== "object") return null;
    const start = integer(value.start, 0, Number.MAX_SAFE_INTEGER);
    const end = integer(value.end, 0, Number.MAX_SAFE_INTEGER);
    const total = integer(value.total, 1, Number.MAX_SAFE_INTEGER);
    return start === null || end === null || total === null ? null : { start, end, total };
  }

  function createVerifiedCache({
    storage = globalThis.navigator?.storage,
    locks = globalThis.navigator?.locks,
    crypto = globalThis.crypto,
    clock = defaultClock,
    enabled = false,
    maxBytes = MAX_BUDGET_BYTES,
    ttlMs = DEFAULT_TTL_MS,
    maxEntries = MAX_ENTRIES
  } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const requestedBudget = integer(maxBytes, 0, Number.MAX_SAFE_INTEGER);
    const budget = requestedBudget === null ? 0 : Math.min(MAX_BUDGET_BYTES, requestedBudget);
    const ttl = integer(ttlMs, 1000, 7 * DEFAULT_TTL_MS) ?? DEFAULT_TTL_MS;
    const entryLimit = integer(maxEntries, 1, 4096) ?? MAX_ENTRIES;
    const records = new Map();
    const encoder = new TextEncoder();
    let directory = null;
    let initialized = false;
    let available = false;
    let active = enabled === true;
    let cleanupBlocked = false;

    function unavailable(reason) {
      available = false;
      initialized = false;
      directory = null;
      records.clear();
      return Object.freeze({ available: false, reason, mode: "fail-open" });
    }

    async function digest(bytes) {
      if (!crypto?.subtle?.digest) throw new Error("digest_unavailable");
      const result = await crypto.subtle.digest("SHA-256", bytes);
      return toHex(result);
    }

    async function exclusive(callback) {
      if (typeof locks?.request !== "function") throw new Error("exclusive_lock_unavailable");
      return locks.request(LOCK_NAME, { mode: "exclusive" }, callback);
    }

    function normalizeDescriptor(input) {
      if (!input || typeof input !== "object") return null;
      const contentIdDigest = String(input.contentIdDigest || "").toLowerCase();
      const etagDigest = String(input.etagDigest || "").toLowerCase();
      const representationId = String(input.representationId || "");
      const codecKey = String(input.codecKey || "");
      const rangeStart = integer(input.rangeStart, 0, Number.MAX_SAFE_INTEGER);
      const rangeEnd = integer(input.rangeEnd, 0, Number.MAX_SAFE_INTEGER);
      const totalLength = integer(input.totalLength, 1, Number.MAX_SAFE_INTEGER);
      const cacheUntilMs = integer(input.cacheUntilMs, 1, Number.MAX_SAFE_INTEGER);
      if (!SHA256.test(contentIdDigest) || !SHA256.test(etagDigest)
        || !SAFE_IDENTIFIER.test(representationId) || !SAFE_IDENTIFIER.test(codecKey)
        || rangeStart === null || rangeEnd === null || rangeEnd < rangeStart
        || totalLength === null || rangeEnd >= totalLength || cacheUntilMs === null) return null;
      return Object.freeze({
        schemaVersion: SCHEMA_VERSION,
        contentIdDigest,
        representationId,
        codecKey,
        rangeStart,
        rangeEnd,
        totalLength,
        etagDigest
      });
    }

    async function keyFor(descriptor) {
      const canonical = [
        SCHEMA_VERSION,
        descriptor.contentIdDigest,
        descriptor.representationId,
        descriptor.codecKey,
        descriptor.rangeStart,
        descriptor.rangeEnd,
        descriptor.totalLength,
        descriptor.etagDigest
      ].join("\n");
      return digest(encoder.encode(canonical));
    }

    function expectedNames(key) {
      return { metaName: `meta-${key}.json`, dataName: `data-${key}.bin` };
    }

    async function writeFile(name, bytes) {
      const handle = await directory.getFileHandle(name, { create: true });
      const writer = await handle.createWritable({ keepExistingData: false });
      try {
        await writer.write(bytes);
        await writer.close();
      } catch (error) {
        try { await writer.abort?.(); } catch (_ignored) {}
        throw error;
      }
    }

    function notFound(error) {
      return error?.name === "NotFoundError" || error?.message === "NotFoundError";
    }

    async function removeName(name) {
      if (!name || typeof name !== "string") return true;
      try {
        await directory.removeEntry(name);
        return true;
      } catch (error) {
        return notFound(error);
      }
    }

    async function storedRecordValid(record, metaName) {
      if (!record || typeof record !== "object" || record.schemaVersion !== SCHEMA_VERSION
        || !SHA256.test(String(record.key || "")) || metaName !== `meta-${record.key}.json`) return false;
      const descriptor = normalizeDescriptor({
        contentIdDigest: record.contentIdDigest,
        etagDigest: record.etagDigest,
        representationId: record.representationId,
        codecKey: record.codecKey,
        rangeStart: record.rangeStart,
        rangeEnd: record.rangeEnd,
        totalLength: record.totalLength,
        cacheUntilMs: record.expiresAt
      });
      if (!descriptor || record.responseStatus !== 206 || record.dataName !== expectedNames(record.key).dataName
        || record.bytes !== descriptor.rangeEnd - descriptor.rangeStart + 1
        || record.bytes < 1 || record.bytes > MAX_ENTRY_BYTES || !SHA256.test(String(record.contentDigest || ""))) return false;
      if (!Number.isFinite(record.expiresAt) || !Number.isFinite(record.lastAccessAt)) return false;
      if (await keyFor(descriptor) !== record.key) return false;
      try {
        const handle = await directory.getFileHandle(record.dataName);
        const file = await handle.getFile();
        return file.size === record.bytes;
      } catch (_error) {
        return false;
      }
    }

    async function deleteRecord(key, record = records.get(key)) {
      const dataRemoved = !record?.dataName || await removeName(record.dataName);
      const metadataRemoved = await removeName(`meta-${key}.json`);
      if (dataRemoved) records.delete(key);
      else if (record) records.set(key, record);
      if (!dataRemoved || !metadataRemoved) cleanupBlocked = true;
      return Object.freeze({ dataRemoved, metadataRemoved, complete: dataRemoved && metadataRemoved });
    }

    async function rebuildIndex() {
      records.clear();
      cleanupBlocked = false;
      const pending = [];
      for await (const [name, handle] of directory.entries()) {
        if (!/^meta-[a-f0-9]{64}\.json$/i.test(name)) continue;
        pending.push((async () => {
          let record = null;
          try {
            const file = await handle.getFile();
            if (file.size > 8192) throw new Error("metadata_too_large");
            record = JSON.parse(await file.text());
            const key = name.slice(5, -5).toLowerCase();
            if (record.key !== key || record.expiresAt <= now() || !(await storedRecordValid(record, name))) {
              await deleteRecord(key, record);
              return;
            }
            records.set(key, record);
          } catch (_error) {
            const key = name.slice(5, -5).toLowerCase();
            await deleteRecord(key, record);
          }
        })());
      }
      await Promise.all(pending);

      const referenced = new Set([...records.values()].map((record) => record.dataName));
      for await (const [name] of directory.entries()) {
        if (/^(?:data|tmp)-[a-f0-9-]+\.(?:bin|tmp)$/i.test(name) && !referenced.has(name) && !(await removeName(name))) {
          cleanupBlocked = true;
        }
      }
      while (records.size > entryLimit || storedBytes() > budget) {
        const oldest = [...records.entries()].sort((left, right) => left[1].lastAccessAt - right[1].lastAccessAt)[0];
        if (!oldest) break;
        const removed = await deleteRecord(oldest[0], oldest[1]);
        if (!removed.dataRemoved) break;
      }
    }

    function storedBytes() {
      let total = 0;
      for (const record of records.values()) total += record.bytes;
      return total;
    }

    async function open() {
      if (!active) return unavailable("flag_off");
      if (budget <= 0) return unavailable("zero_cache_budget");
      if (initialized && available) return Object.freeze({ available: true, entryCount: records.size, bytes: storedBytes(), mode: "opfs" });
      if (typeof storage?.getDirectory !== "function") return unavailable("opfs_unavailable");
      if (typeof locks?.request !== "function") return unavailable("exclusive_lock_unavailable");
      if (!crypto?.subtle?.digest) return unavailable("sha256_unavailable");
      try {
        return await exclusive(async () => {
          if (initialized && available) return Object.freeze({ available: true, entryCount: records.size, bytes: storedBytes(), mode: "opfs" });
          const rootDirectory = await storage.getDirectory();
          directory = await rootDirectory.getDirectoryHandle(DIRECTORY_NAME, { create: true });
          await rebuildIndex();
          initialized = true;
          available = true;
          return Object.freeze({ available: true, entryCount: records.size, bytes: storedBytes(), mode: "opfs" });
        });
      } catch (_error) {
        return unavailable("opfs_open_failed");
      }
    }

    async function failOpen(reason) {
      return Object.freeze({ hit: false, stored: false, reason, fallback: "NETWORK", mode: "fail-open" });
    }

    async function pruneExpired(at = now()) {
      for (const [key, record] of [...records]) {
        if (record.expiresAt <= at) await deleteRecord(key, record);
      }
    }

    async function evictFor(requiredBytes, exceptKey = "") {
      await pruneExpired();
      if (cleanupBlocked) return false;
      while (records.size + (records.has(exceptKey) ? 0 : 1) > entryLimit || storedBytes() - (records.get(exceptKey)?.bytes || 0) + requiredBytes > budget) {
        const candidates = [...records.entries()].filter(([key]) => key !== exceptKey)
          .sort((left, right) => left[1].lastAccessAt - right[1].lastAccessAt);
        if (!candidates.length) return false;
        const removed = await deleteRecord(candidates[0][0], candidates[0][1]);
        if (!removed.complete) return false;
      }
      return !cleanupBlocked;
    }

    async function checkOriginQuota(requiredBytes) {
      if (typeof storage?.estimate !== "function") return true;
      const estimate = await storage.estimate();
      const quota = finite(estimate?.quota, 0, Number.MAX_SAFE_INTEGER);
      const usage = finite(estimate?.usage, 0, Number.MAX_SAFE_INTEGER);
      if (quota === null || usage === null) return false;
      return quota - usage >= requiredBytes;
    }

    async function put(descriptorInput, payload = {}) {
      if (!active) return failOpen("flag_off");
      if (!(await open()).available) return failOpen("opfs_unavailable");
      const descriptor = normalizeDescriptor(descriptorInput);
      const bytes = toBytes(payload.bytes);
      const contentRange = parseContentRange(payload.contentRange);
      const requestedAt = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const cacheUntilMs = integer(descriptorInput?.cacheUntilMs, 1, Number.MAX_SAFE_INTEGER);
      if (!descriptor || !bytes || bytes.byteLength > MAX_ENTRY_BYTES || requestedAt === null || cacheUntilMs === null
        || cacheUntilMs <= requestedAt || payload.provenance !== "actual_request" || payload.responseStatus !== 206 || !contentRange
        || contentRange.start !== descriptor.rangeStart || contentRange.end !== descriptor.rangeEnd
        || contentRange.total !== descriptor.totalLength
        || bytes.byteLength !== descriptor.rangeEnd - descriptor.rangeStart + 1) {
        return failOpen("range_or_metadata_validation_failed");
      }
      if (bytes.byteLength > budget) return failOpen("entry_expired_or_over_budget");

      try {
        return await exclusive(async () => {
          if (!initialized || !available) return failOpen("opfs_unavailable");
          const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
          if (at === null || cacheUntilMs <= at) return failOpen("entry_expired_before_write");
          const expiresAt = Math.min(cacheUntilMs, at + ttl);
          if (expiresAt <= at) return failOpen("entry_expired_before_write");
          await rebuildIndex();
          if (cleanupBlocked) return failOpen("cache_cleanup_incomplete");
          const key = await keyFor(descriptor);
          const names = expectedNames(key);
          const previous = records.get(key);
          if (previous) {
            const removed = await deleteRecord(key, previous);
            if (!removed.complete) return failOpen("cache_cleanup_incomplete");
          }
          if (!(await evictFor(bytes.byteLength, key))) return failOpen(cleanupBlocked ? "cache_cleanup_incomplete" : "cache_budget_exhausted");
          if (!(await checkOriginQuota(bytes.byteLength))) return failOpen("origin_quota_low");
          const contentDigest = await digest(bytes);
          const record = {
            schemaVersion: SCHEMA_VERSION,
            key,
            dataName: names.dataName,
            contentIdDigest: descriptor.contentIdDigest,
            representationId: descriptor.representationId,
            codecKey: descriptor.codecKey,
            rangeStart: descriptor.rangeStart,
            rangeEnd: descriptor.rangeEnd,
            totalLength: descriptor.totalLength,
            etagDigest: descriptor.etagDigest,
            bytes: bytes.byteLength,
            contentDigest,
            responseStatus: 206,
            expiresAt,
            lastAccessAt: at
          };
          try {
            await writeFile(names.dataName, bytes);
            await writeFile(names.metaName, encoder.encode(JSON.stringify(record)));
            records.set(key, record);
            return Object.freeze({ stored: true, hit: false, cacheKey: key, bytes: bytes.byteLength, expiresAt, mode: "opfs" });
          } catch (_error) {
            const cleaned = await deleteRecord(key, record);
            return failOpen(cleaned.complete ? "opfs_write_failed" : "opfs_write_cleanup_failed");
          }
        });
      } catch (_error) {
        unavailable("opfs_write_failed");
        return failOpen("opfs_write_failed");
      }
    }

    async function get(descriptorInput) {
      if (!active) return failOpen("flag_off");
      if (!(await open()).available) return failOpen("opfs_unavailable");
      const descriptor = normalizeDescriptor(descriptorInput);
      const requestedAt = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const cacheUntilMs = integer(descriptorInput?.cacheUntilMs, 1, Number.MAX_SAFE_INTEGER);
      if (!descriptor || requestedAt === null || cacheUntilMs === null) {
        return failOpen("invalid_lookup_metadata");
      }
      try {
        return await exclusive(async () => {
          await rebuildIndex();
          const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
          if (at === null || cacheUntilMs <= at) return failOpen("lookup_expired");
          const key = await keyFor(descriptor);
          const record = records.get(key);
          if (!record) return failOpen("cache_miss");
          if (record.expiresAt <= at) {
            await deleteRecord(key, record);
            return failOpen("entry_expired");
          }
          if (record.schemaVersion !== SCHEMA_VERSION || record.responseStatus !== 206
            || record.bytes !== descriptor.rangeEnd - descriptor.rangeStart + 1
            || record.rangeStart !== descriptor.rangeStart || record.rangeEnd !== descriptor.rangeEnd
            || record.totalLength !== descriptor.totalLength || record.etagDigest !== descriptor.etagDigest) {
            await deleteRecord(key, record);
            return failOpen("stored_metadata_mismatch");
          }
          if (record.expiresAt > Math.min(cacheUntilMs, at + ttl)) return failOpen("entry_ttl_exceeds_lookup");
          let bytes;
          try {
            const handle = await directory.getFileHandle(record.dataName);
            const file = await handle.getFile();
            if (file.size !== record.bytes) throw new Error("length_mismatch");
            bytes = new Uint8Array(await file.arrayBuffer());
          } catch (_error) {
            await deleteRecord(key, record);
            return failOpen("stored_block_unavailable");
          }
          const actualDigest = await digest(bytes);
          if (actualDigest !== record.contentDigest) {
            await deleteRecord(key, record);
            return failOpen("integrity_mismatch");
          }
          const verifiedAt = finite(now(), 0, Number.MAX_SAFE_INTEGER);
          if (verifiedAt === null || record.expiresAt <= verifiedAt || cacheUntilMs <= verifiedAt) {
            await deleteRecord(key, record);
            return failOpen("entry_expired_during_read");
          }
          if (record.expiresAt > Math.min(cacheUntilMs, verifiedAt + ttl)) return failOpen("entry_ttl_exceeds_lookup");
          record.lastAccessAt = verifiedAt;
          try { await writeFile(expectedNames(key).metaName, encoder.encode(JSON.stringify(record))); }
          catch (_error) { /* A verified hit remains safe if its LRU refresh cannot be saved. */ }
          return Object.freeze({
            hit: true,
            stored: false,
            bytes,
            contentDigest: record.contentDigest,
            contentRange: Object.freeze({ start: record.rangeStart, end: record.rangeEnd, total: record.totalLength }),
            expiresAt: record.expiresAt,
            fallback: null,
            mode: "opfs"
          });
        });
      } catch (_error) {
        unavailable("opfs_read_failed");
        return failOpen("opfs_read_failed");
      }
    }

    async function clear() {
      if (typeof storage?.getDirectory !== "function") return Object.freeze({ cleared: false, reason: "opfs_unavailable" });
      if (typeof locks?.request !== "function") return Object.freeze({ cleared: false, reason: "exclusive_lock_unavailable" });
      try {
        return await exclusive(async () => {
          const rootDirectory = await storage.getDirectory();
          try {
            directory = await rootDirectory.getDirectoryHandle(DIRECTORY_NAME);
          } catch (error) {
            if (error?.name !== "NotFoundError" && error?.message !== "NotFoundError") throw error;
            records.clear();
            initialized = false;
            available = false;
            directory = null;
            return Object.freeze({ cleared: true, entryCount: 0, bytes: 0 });
          }
          let removed = 0;
          let removeFailed = false;
          for await (const [name] of directory.entries()) {
            try {
              await directory.removeEntry(name);
              removed += 1;
            } catch (_error) {
              removeFailed = true;
            }
          }
          let remaining = 0;
          for await (const _entry of directory.entries()) remaining += 1;
          records.clear();
          initialized = false;
          available = false;
          directory = null;
          if (removeFailed || remaining > 0) {
            active = false;
            return Object.freeze({ cleared: false, reason: "opfs_clear_partial", removedEntries: removed, remainingEntries: remaining });
          }
          return Object.freeze({ cleared: true, removedEntries: removed, entryCount: 0, bytes: 0 });
        });
      } catch (_error) {
        unavailable("opfs_clear_failed");
        return Object.freeze({ cleared: false, reason: "opfs_clear_failed" });
      }
    }

    function snapshot() {
      return Object.freeze({
        enabled: active,
        available,
        initialized,
        entryCount: records.size,
        bytes: storedBytes(),
        budgetBytes: budget,
        maxEntryBytes: MAX_ENTRY_BYTES,
        strategyVersion: STRATEGY_VERSION,
        writeBlocked: cleanupBlocked
      });
    }

    return Object.freeze({
      open,
      put,
      get,
      clear,
      setEnabled(value) { active = value === true; return active; },
      snapshot,
      limits: Object.freeze({ maxBudgetBytes: MAX_BUDGET_BYTES, maxEntryBytes: MAX_ENTRY_BYTES, maxEntries: entryLimit, ttlMs: ttl })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, SCHEMA_VERSION, DIRECTORY_NAME, MAX_BUDGET_BYTES, MAX_ENTRY_BYTES, createVerifiedCache });
});
