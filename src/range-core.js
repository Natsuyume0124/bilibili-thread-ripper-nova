(function installRangeCore(root) {
  "use strict";

  const MEDIA_SUFFIX_RE = /\.(?:m4s|mp4|flv)$/i;
  const MEDIA_HOST_RE = /(?:^|\.)(?:bilivideo\.(?:com|cn|net)|akamaized\.net|szbdyd\.com|hdslb\.com|xycdn\.com|mountaintoys\.cn|nexusedgeio\.com|ahdohpiechei\.com)$/i;
  let livePieceBuffers = 0;
  let activeAssemblyBytes = 0;
  let peakAssemblyBytes = 0;

  function parseByteRange(value) {
    if (typeof value !== "string") return null;
    const match = /^(\d+)-(\d+)$/.exec(value.trim());
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
    return { start, end, length: end - start + 1 };
  }

  function parseRangeHeader(value) {
    if (typeof value !== "string") return null;
    const match = /^bytes=(\d+)-(\d+)$/i.exec(value.trim());
    return match ? parseByteRange(`${match[1]}-${match[2]}`) : null;
  }

  function parseContentRange(value) {
    if (typeof value !== "string") return null;
    const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(value.trim());
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = match[3] === "*" ? null : Number(match[3]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
    if (total !== null && (!Number.isSafeInteger(total) || total <= end)) return null;
    return { start, end, total, length: end - start + 1 };
  }

  function splitRange(start, end, concurrency, minChunkBytes = 128 * 1024) {
    const length = end - start + 1;
    const limit = Math.max(1, Math.min(512, Math.trunc(concurrency) || 1));
    const minimum = Math.max(32 * 1024, Math.trunc(minChunkBytes) || 128 * 1024);
    const count = Math.max(1, Math.min(limit, Math.ceil(length / minimum)));
    const base = Math.floor(length / count);
    const remainder = length % count;
    const pieces = [];
    let cursor = start;
    for (let index = 0; index < count; index += 1) {
      const size = base + (index < remainder ? 1 : 0);
      pieces.push({ index, start: cursor, end: cursor + size - 1, length: size });
      cursor += size;
    }
    return pieces;
  }

  class PieceBuffer {
    constructor(expectedLength) {
      const size = Number(expectedLength);
      if (!Number.isSafeInteger(size) || size < 0) throw new RangeError("PieceBuffer 长度无效");
      this.expectedLength = size;
      this.buffer = new Uint8Array(size);
      this.validBytes = 0;
      livePieceBuffers += 1;
      activeAssemblyBytes += size;
      peakAssemblyBytes = Math.max(peakAssemblyBytes, activeAssemblyBytes);
    }

    get complete() { return this.validBytes === this.expectedLength; }

    write(chunk, offset = this.validBytes) {
      if (!this.buffer) throw new TypeError("PieceBuffer 已释放");
      const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
      const position = Number(offset);
      if (!Number.isSafeInteger(position) || position !== this.validBytes || position + bytes.byteLength > this.expectedLength) {
        throw new RangeError("PieceBuffer 只接受连续字节");
      }
      this.buffer.set(bytes, position);
      this.validBytes += bytes.byteLength;
      return this.validBytes;
    }

    copyPrefixFrom(source, byteLength = source?.validBytes) {
      if (!(source instanceof PieceBuffer) || !source.buffer) throw new TypeError("PieceBuffer 前缀来源无效");
      const length = Number(byteLength);
      if (!Number.isSafeInteger(length) || length < 0 || length > source.validBytes || length > this.expectedLength || this.validBytes !== 0) {
        throw new RangeError("PieceBuffer 前綴長度無效");
      }
      if (length) this.write(source.buffer.subarray(0, length));
      return this.validBytes;
    }

    finish() {
      if (!this.buffer || !this.complete) throw new RangeError(`PieceBuffer 未完成：${this.validBytes}/${this.expectedLength}`);
      const result = this.buffer;
      this.release();
      return result;
    }

    release() {
      if (!this.buffer) return;
      activeAssemblyBytes = Math.max(0, activeAssemblyBytes - this.expectedLength);
      livePieceBuffers = Math.max(0, livePieceBuffers - 1);
      this.buffer = null;
      this.validBytes = 0;
    }
  }

  function concatChunks(chunks, expectedLength) {
    if (chunks instanceof PieceBuffer) {
      if (expectedLength !== undefined && chunks.expectedLength !== expectedLength) throw new RangeError("PieceBuffer 长度不符");
      return chunks.finish();
    }
    if (!Array.isArray(chunks) || chunks.length === 0) throw new RangeError("没有可拼接的数据块");
    const expected = Number(expectedLength);
    if (!Number.isSafeInteger(expected) || expected < 0) throw new RangeError("目标长度无效");
    if (chunks.length === 1) {
      const only = chunks[0] instanceof Uint8Array ? chunks[0] : new Uint8Array(chunks[0]);
      if (only.byteLength === expected) return only;
    }
    const output = new PieceBuffer(expected);
    let offset = 0;
    try {
      for (const chunk of chunks) {
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        if (offset + bytes.byteLength > expected) throw new RangeError("子区间超出目标长度");
        output.write(bytes, offset);
        offset += bytes.byteLength;
      }
      if (offset !== expected) throw new RangeError(`子区间长度不符：${offset}/${expected}`);
      return output.finish();
    } catch (error) {
      output.release();
      throw error;
    }
  }

  function isBilibiliMediaUrl(value) {
    try {
      const url = new URL(value, root.location?.href);
      return url.protocol === "https:" && MEDIA_SUFFIX_RE.test(url.pathname) && MEDIA_HOST_RE.test(url.hostname);
    } catch (_error) {
      return false;
    }
  }

  // A server added by hand in the custom CDN mode. Only its host name is kept, and only for
  // the Bilibili video servers isBilibiliMediaUrl accepts: the signed download addresses
  // must never be sent to anyone else.
  function normalizeCdnHost(value) {
    const text = String(value || "").trim().toLowerCase();
    if (!text || text.length > 253) return "";
    let host = "";
    try { host = new URL(/^[a-z][a-z\d+.-]*:\/\//.test(text) ? text : `https://${text}`).hostname; }
    catch (_error) { return ""; }
    return /^[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)+$/.test(host) && MEDIA_HOST_RE.test(host) ? host : "";
  }

  function normalizeSettings(input) {
    const source = input && typeof input === "object" ? input : {};
    const allowed = [4, 8, 16, 32, 64, 128];
    const requested = Math.trunc(Number(source.concurrency));
    return {
      enabled: source.enabled !== false,
      // The live module on live.bilibili.com; the master switch above still rules.
      liveEnabled: source.liveEnabled !== false,
      // "full" replaces Bilibili's playback core; "compat" leaves it in charge and only
      // downloads its media requests.
      takeover: source.takeover === "compat" ? "compat" : "full",
      // Smart starts from a small, measured route set and keeps one exploration slot.
      // Existing saved mainland/overseas/custom choices remain untouched.
      mode: ["mainland", "overseas", "custom", "smart"].includes(source.mode) ? source.mode : "smart",
      customHosts: (Array.isArray(source.customHosts) ? source.customHosts : [])
        .map(normalizeCdnHost)
        .filter((host, index, all) => host && all.indexOf(host) === index)
        .slice(0, 32),
      // The round button in the page corner that opens the settings panel, and where the
      // viewer dragged it: which side, and how far down as a share of the window height.
      floatingButton: source.floatingButton !== false,
      // Where the viewer dragged it, as shares of the window (0 = flush left, 1 = flush
      // right); null when it was never moved.
      floatingButtonLeft: source.floatingButtonLeft != null && Number(source.floatingButtonLeft) >= 0 && Number(source.floatingButtonLeft) <= 1 ? Number(source.floatingButtonLeft) : null,
      floatingButtonTop: source.floatingButtonTop != null && Number(source.floatingButtonTop) >= 0 && Number(source.floatingButtonTop) <= 1 ? Number(source.floatingButtonTop) : null,
      debugNotices: source.debugNotices === true,
      errorNotices: source.errorNotices === true,
      debugCategories: Object.fromEntries(["takeover", "playback", "download", "buffer", "settings", "other"].map(key => [key, source.debugCategories?.[key] !== false])),
      concurrency: allowed.includes(requested) ? requested : 8,
      // 自动线程数: the downloader picks the thread count itself, between 8 and 32, and
      // `concurrency` above is only what the viewer set by hand. Off unless asked for.
      autoConcurrency: source.autoConcurrency === true,
      minChunkBytes: 64 * 1024,
      firstByteTimeoutMs: 5500,
      stallTimeoutMs: 4000,
      attemptTimeoutMs: 15000,
      hedgeDelayMs: 900,
      bufferAheadSeconds: 45
    };
  }

  root.__BILI_RANGE_CORE__ = Object.freeze({
    PieceBuffer,
    concatChunks,
    isBilibiliMediaUrl,
    normalizeCdnHost,
    normalizeSettings,
    parseByteRange,
    parseContentRange,
    parseRangeHeader,
    splitRange,
    pieceBufferMemory: () => ({ liveBuffers: livePieceBuffers, activeAssemblyBytes, peakAssemblyBytes })
  });
})(globalThis);
