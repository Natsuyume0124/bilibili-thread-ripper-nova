// ==UserScript==
// @name        BTR NOVA Experimental
// @namespace   https://btr-nova.invalid/experimental
// @version     0.7.3
// @description Experimental BTR fork with opt-in, local-only NOVA telemetry and an opt-in NOVA route takeover switch
// @author       MrTangLuyao (original author)
// @contributor BTR NOVA experimental research branch
// @license      MIT
// @homepageURL  https://github.com/MrTangLuyao/Bilibili-thread-ripper
// @source       https://github.com/MrTangLuyao/Bilibili-thread-ripper
// @match        https://*.bilibili.com/*
// @run-at       document-start
// @grant        GM_registerMenuCommand
// @grant        GM_addElement
// @grant        unsafeWindow
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_addValueChangeListener
// @sandbox      JavaScript
// @inject-into  content
// ==/UserScript==

// 这个文件由 scripts/build.mjs 生成，不要直接修改。
/*
FORK NOTICE

This project is an independent fork of Bilibili-thread-ripper by MrTangLuyao.
Original project: https://github.com/MrTangLuyao/Bilibili-thread-ripper
Original upstream baseline: 2026.9.29.2 / e64553b1ea911946387a1cf14992ac3fc008e07d
The original attribution and MIT license notice are preserved.
This fork adds stability, anti-stall, transport, memory-management and optional
region-unlock changes. This is not an official upstream release.
Region-unlock behavior was researched with reference to 哔哩助手 / UfunR 0.0.12;
no AGPL-3.0 source code was copied into this project.
*/

(function () {
"use strict";

function pageCode() {
"use strict";
if (window.top !== window && !/^live\.bilibili\.com$/i.test(location.hostname)) return;
if (document.documentElement?.hasAttribute("data-btr-userscript") || document.documentElement?.hasAttribute("data-btr-nova-userscript")) return;
document.documentElement?.setAttribute("data-btr-nova-userscript", "");
document.documentElement?.setAttribute("data-btr-userscript", "");

/* user_scripts/adapter/storage-shim.js */
// This small stand-in keeps the parts of the chrome.* API that bridge.js uses: storage,
// and runtime.lastError for its callbacks.
//
// The settings live in the script manager's storage, which every bilibili subdomain shares.
// Only the manager's side of the script (loader.js) can reach it, so this page code asks it
// with events. loader.js marks the page when it answers them; without that mark, or when it
// does not answer, the settings stay in this site's localStorage as before, which is kept per
// subdomain. Changes made in another tab arrive from the manager, or, where the manager does
// not report them, are read again when this tab comes back into view.
//
// What the manager holds is also copied to this site's localStorage. Each manager keeps its
// own storage, so a viewer who moves to another one (say from Tampermonkey to
// Violentmonkey) would otherwise start over: the new one takes the settings over from that
// copy the first time it runs.
const chrome = (() => {
  const PREFIX = "BTR_NOVA_Experimental.";
  const AREAS = ["sync", "local"];
  const mark = document.documentElement?.getAttribute("data-btr-userscript-storage") || "";
  const listeners = new Set();
  const parse = (text) => {
    try {
      const value = typeof text === "string" ? JSON.parse(text || "{}") : text;
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch (_error) {
      return {};
    }
  };
  const diff = (before, after) => {
    const changes = {};
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) changes[key] = { oldValue: before[key], newValue: after[key] };
    }
    return changes;
  };
  const notify = (changes, area) => {
    if (!Object.keys(changes).length) return;
    for (const listener of listeners) {
      try { listener(changes, area); }
      catch (error) { console.error("BTR settings listener", error); }
    }
  };

  // This site's localStorage: the fallback, and what every version before 2026 used.
  const localBackend = {
    load: (area) => {
      try { return Promise.resolve(parse(localStorage.getItem(PREFIX + area))); }
      catch (_error) { return Promise.resolve({}); }
    },
    change: (area, op, value) => {
      let next = {};
      try { next = parse(localStorage.getItem(PREFIX + area)); } catch (_error) {}
      if (op === "set") Object.assign(next, value);
      else for (const key of value) delete next[key];
      try { localStorage.setItem(PREFIX + area, JSON.stringify(next)); }
      catch (error) { return Promise.reject(error); }
      return Promise.resolve(next);
    }
  };

  // The manager's storage, through loader.js. Requests and answers are JSON text: objects
  // would not cross Firefox's boundary between the page and the manager's sandbox.
  let requestCount = 0;
  const pending = new Map();
  const managerBackend = {
    request(message) {
      return new Promise((resolve, reject) => {
        const id = String(++requestCount);
        pending.set(id, { resolve, reject });
        document.dispatchEvent(new CustomEvent("btr-userscript-storage-request", { detail: JSON.stringify({ ...message, id }) }));
      });
    },
    load(area) { return this.request({ op: "get", area }); },
    change(area, op, value) { return this.request(op === "set" ? { op, area, items: value } : { op, area, keys: value }); }
  };
  document.addEventListener("btr-userscript-storage-reply", (event) => {
    let reply = null;
    try { reply = JSON.parse(event.detail); } catch (_error) { return; }
    const entry = pending.get(String(reply?.id));
    if (!entry) return;
    pending.delete(String(reply.id));
    if (reply.error) entry.reject(new Error(reply.error));
    else entry.resolve(parse(reply.value));
  });

  const cache = {};
  const loads = {};
  const writes = {};
  let backend = mark ? managerBackend : localBackend;
  const keepCopy = (area, value) => {
    if (backend !== managerBackend) return;
    try { localStorage.setItem(PREFIX + area, JSON.stringify(value)); } catch (_error) {}
  };
  // A manager that marked the page but never answers must not keep the settings from loading.
  const load = (area) => {
    loads[area] ||= (backend === managerBackend
      ? Promise.race([backend.load(area), new Promise((_resolve, reject) => setTimeout(() => reject(new Error("no answer")), 3000))])
        .catch(() => { backend = localBackend; return backend.load(area); })
      : backend.load(area)).then((value) => { cache[area] = value; keepCopy(area, value); });
    // The promise is an initialization barrier, not a permanently cached snapshot.
    // Cross-tab notifications and completed writes replace cache[area].
    return loads[area].then(() => cache[area]);
  };
  // What the storage now holds after a change, from this tab or from another one.
  const settle = (area, value) => {
    const before = cache[area] || {};
    cache[area] = value;
    keepCopy(area, value);
    notify(diff(before, value), area);
  };

  const runtime = { lastError: null };
  // Callers either pass a callback and read runtime.lastError, or await the promise.
  const finish = (promise, callback) => {
    const done = promise.then((value) => [value, null], (error) => [undefined, error]);
    if (typeof callback !== "function") return done.then(([value, error]) => (error ? Promise.reject(error) : value));
    return done.then(([value, error]) => {
      runtime.lastError = error ? { message: String(error.message || error) } : null;
      try { callback(value); }
      finally { runtime.lastError = null; }
      return value;
    });
  };
  // The change shows at once in this tab; the storage's own answer, which may also carry
  // another tab's change, settles it.
  const change = (area, op, value) => {
    // Serialize mutations per area so an older backend acknowledgement cannot
    // roll back a newer optimistic write in this tab.
    const operation = (writes[area] || Promise.resolve()).catch(() => {}).then(() => load(area)).then(async () => {
      const before = cache[area] || {};
      const next = { ...before };
      if (op === "set") Object.assign(next, value);
      else for (const key of value) delete next[key];
      settle(area, next);
      // A manager that stops answering (updated or disabled while the tab is open) must not hold
      // every later write in this area for ever. After 3 s the write is left as shown and the
      // next one may start; the outcome is unknown, so nothing is rolled back. A late answer
      // still settles the area, unless a newer state has been seen meanwhile.
      const answer = backend.change(area, op, value);
      let timer = 0;
      const unanswered = {};
      const outcome = await Promise.race([
        answer.then((result) => ({ result }), (error) => ({ error })),
        new Promise((resolve) => { timer = setTimeout(() => resolve(unanswered), 3000); })
      ]);
      clearTimeout(timer);
      if (outcome === unanswered) {
        answer.then((result) => { if (cache[area] === next) settle(area, result); }, () => {});
        throw new Error("no answer");
      }
      if ("error" in outcome) {
        // Preserve any independently observed newer state while the write was pending.
        if (cache[area] === next) settle(area, before);
        throw outcome.error;
      }
      settle(area, outcome.result);
    });
    writes[area] = operation;
    return operation;
  };
  const storageArea = (area) => ({
    get(keys, callback) {
      return finish(load(area).then((stored) => {
        if (keys === null || keys === undefined) return { ...stored };
        if (typeof keys === "string") return keys in stored ? { [keys]: stored[keys] } : {};
        if (Array.isArray(keys)) return Object.fromEntries(keys.filter((key) => key in stored).map((key) => [key, stored[key]]));
        return Object.fromEntries(Object.keys(keys).map((key) => [key, key in stored ? stored[key] : keys[key]]));
      }), callback);
    },
    set(items, callback) {
      return finish(change(area, "set", { ...items }), callback);
    },
    remove(keys, callback) {
      return finish(change(area, "remove", [].concat(keys)), callback);
    }
  });

  // Another tab changed something.
  addEventListener("storage", (event) => {
    if (backend !== localBackend || !event.key?.startsWith(PREFIX)) return;
    const area = event.key.slice(PREFIX.length);
    if (AREAS.includes(area) && cache[area]) settle(area, parse(event.newValue));
  });
  document.addEventListener("btr-userscript-storage-change", (event) => {
    let message = null;
    try { message = JSON.parse(event.detail); } catch (_error) { return; }
    if (backend === managerBackend && AREAS.includes(message?.area) && cache[message.area]) settle(message.area, parse(message.value));
  });
  // Managers that do not report other tabs' changes ("live" is missing from the mark): read
  // the storage again whenever this tab comes back.
  if (mark && !mark.split(" ").includes("live")) {
    const refresh = () => {
      if (document.visibilityState !== "visible" || backend !== managerBackend) return;
      for (const area of AREAS) if (cache[area]) backend.load(area).then((value) => settle(area, value), () => {});
    };
    addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
  }

  return Object.freeze({
    runtime,
    storage: Object.freeze({
      sync: storageArea("sync"),
      local: storageArea("local"),
      onChanged: { addListener: (listener) => listeners.add(listener), removeListener: (listener) => listeners.delete(listener) }
    })
  });
})();

/* src/range-core.js */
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

/* src/region-session.js */
(function installRegionSessionTools(root) {
  "use strict";

  const REGION_MODES = new Set(["off", "hkmt", "mainland"]);

  function createSessionIdentity(videoPartKey, transportMode, regionMode) {
    const videoPart = String(videoPartKey || "");
    if (!videoPart) throw new TypeError("videoPartKey is required");
    const transport = transportMode === "compat" ? "compat" : "full";
    const region = REGION_MODES.has(regionMode) ? regionMode : "off";
    return Object.freeze({
      videoPartKey: videoPart,
      transportMode: transport,
      regionMode: region,
      key: `${videoPart}|${transport}|${region}`
    });
  }

  function abortError(message = "Session generation replaced") {
    try { return new DOMException(message, "AbortError"); }
    catch (_error) {
      const error = new Error(message);
      error.name = "AbortError";
      return error;
    }
  }

  // One generation scope owns the page-control requests that must stop when identity changes.
  // Keeping only live controllers here makes cancellation bounded by in-flight work.
  function createGenerationScope() {
    let generation = 0;
    const controllers = new Map();

    function release(controller) {
      const entry = controllers.get(controller);
      if (!entry) return;
      controllers.delete(controller);
      if (entry.onAbort) controller.signal?.removeEventListener("abort", entry.onAbort);
    }

    return Object.freeze({
      get current() { return generation; },
      isCurrent(token) { return token === generation; },
      track(controller, token = generation) {
        if (!controller || typeof controller.abort !== "function") return () => {};
        if (token !== generation) {
          try { controller.abort(abortError()); } catch (_error) {}
          return () => {};
        }
        const entry = { onAbort: null };
        controllers.set(controller, entry);
        entry.onAbort = () => release(controller);
        controller.signal?.addEventListener("abort", entry.onAbort, { once: true });
        return () => release(controller);
      },
      advance(reason = abortError()) {
        generation += 1;
        const active = [...controllers.entries()];
        controllers.clear();
        for (const [controller, entry] of active) {
          if (entry.onAbort) controller.signal?.removeEventListener("abort", entry.onAbort);
          try { controller.abort(reason); } catch (_error) {}
        }
        return generation;
      }
    });
  }

  root.__BTR_REGION_SESSION__ = Object.freeze({ createGenerationScope, createSessionIdentity });
})(globalThis);

/* src/cdn-resolver.js */
(function installCdnResolver(root) {
  "use strict";

  const core = root.__BILI_RANGE_CORE__;
  if (!core) return;

  const MAINLAND_HOSTS = Object.freeze([
    "upos-sz-mirrorali.bilivideo.com",
    "upos-sz-mirrorhw.bilivideo.com",
    "upos-sz-mirrorbos.bilivideo.com",
    "upos-sz-mirror08c.bilivideo.com",
    "upos-sz-mirrorbd.bilivideo.com",
    "upos-sz-mirror14b.bilivideo.com",
    "upos-sz-estgoss.bilivideo.com",
    "upos-sz-mirrorcos.bilivideo.com"
  ]);

  const OVERSEAS_HOSTS = Object.freeze([
    "upos-sz-mirrorcosov.bilivideo.com",
    "upos-sz-mirroraliov.bilivideo.com",
    "cn-hk-eq-01-01.bilivideo.com",
    "cn-hk-eq-01-03.bilivideo.com"
  ]);

  const SMALL_RANGE_TTFB_WEIGHT = 1.6;
  const LARGE_RANGE_TTFB_WEIGHT = 0.8;
  const ZERO_BYTE_FAILURE_PENALTY_MS = 5500;
  const MID_TRANSFER_STALL_PENALTY_MS = 3000;

  const GLOBAL_HOSTS = Object.freeze([
    ...OVERSEAS_HOSTS,
    ...MAINLAND_HOSTS
  ]);

  function isAkamaiUrl(value) {
    try { return new URL(value).hostname.toLowerCase().endsWith(".akamaized.net"); }
    catch (_error) { return false; }
  }

  function safeMediaUrl(value) {
    try {
      const url = new URL(String(value));
      return core.isBilibiliMediaUrl(url.href) ? url.href : null;
    } catch (_error) {
      return null;
    }
  }

  function swapOrdinaryHost(rawUrl, targetHost, allowAkamai = false) {
    if (!allowAkamai && isAkamaiUrl(rawUrl)) return null;
    const host = String(targetHost || "").toLowerCase();
    if (core.normalizeCdnHost(host) !== host) return null;
    try {
      const url = new URL(rawUrl);
      // Assigning url.host alone keeps a non-standard port, such as a peer CDN's :4483.
      url.hostname = host;
      url.port = "";
      return url.href;
    } catch (_error) {
      return null;
    }
  }

  // The custom mode uses only the servers picked in the settings. Without any, it works like
  // the mainland mode.
  function customServers(mode, customHosts) {
    return mode === "custom" && Array.isArray(customHosts) ? customHosts.map(core.normalizeCdnHost).filter(Boolean) : [];
  }

  function representationUrls(representation, mode, customHosts = []) {
    const primary = representation?.baseUrl || representation?.base_url;
    const backup = representation?.backupUrl || representation?.backup_url || representation?.backup_url_list || [];
    const originals = [primary, ...(Array.isArray(backup) ? backup : [])]
      .map(safeMediaUrl)
      .filter(Boolean)
      .filter((value, index, all) => all.indexOf(value) === index);
    const custom = customServers(mode, customHosts);
    const hosts = custom.length ? custom : mode === "smart"
      ? GLOBAL_HOSTS
      : mode === "overseas" ? OVERSEAS_HOSTS : MAINLAND_HOSTS;
    const donor = originals.find((url) => !isAkamaiUrl(url));
    // Some overseas accounts are given nothing but akamaized.net addresses. That used to leave
    // no node at all in mainland mode and a single one in overseas mode. The nodes accept
    // those signatures too, so only in that case the akamaized.net addresses are the donors.
    // Bilibili may hand out an address that every node refuses (HTTP 403) next to one that
    // works, so each of them is tried; the ban list drops the refused one. Node-major order
    // keeps the first requests spread over several nodes.
    const synthetic = (donor
      ? hosts.map((host) => swapOrdinaryHost(donor, host))
      : hosts.flatMap((host) => originals.map((url) => swapOrdinaryHost(url, host, true))))
      .map(safeMediaUrl)
      .filter(Boolean);
    const allowedOriginals = mode === "smart"
      ? originals
      : custom.length
      ? originals.filter((url) => custom.includes(hostOf(url)))
      : mode === "overseas"
        ? originals.filter((url) => !MAINLAND_HOSTS.includes(hostOf(url)))
        : originals.filter((url) => MAINLAND_HOSTS.includes(hostOf(url)));
    return [...allowedOriginals, ...synthetic].filter((value, index, all) => all.indexOf(value) === index);
  }

  function hostOf(value) {
    try { return new URL(value).hostname.toLowerCase(); }
    catch (_error) { return ""; }
  }

  // The signed address without its node: the same address can be asked of any node.
  function addressOf(value) {
    try {
      const url = new URL(value);
      return url.pathname + url.search;
    } catch (_error) {
      return "";
    }
  }

  // How long a measured speed counts. A node in use is measured again with every segment; one
  // that was left out for being slow goes back to the untested ones after this, and gets
  // another try through the exploration slot.
  const MEASUREMENT_TTL_MS = 90000;
  const ROUTE_CACHE_TTL_MS = 3 * 60 * 1000;
  const ROUTE_CACHE_MAX_HOSTS = 32;

  function fresh(at, now, ttl = MEASUREMENT_TTL_MS) {
    return Number.isFinite(at) && now >= at && now - at < ttl;
  }

  // Page-lifetime only: a short route prior avoids relearning a healthy edge after SPA
  // navigation. Host names are the only keys; signed paths, queries, cookies and IPs never
  // enter this cache. The size and age bounds keep long-running SPA sessions predictable.
  function createRoutePerformanceCache({ now = () => Date.now(), ttlMs = ROUTE_CACHE_TTL_MS, maxHosts = ROUTE_CACHE_MAX_HOSTS } = {}) {
    const items = new Map();

    function safeHost(value) {
      const candidate = String(value || "").toLowerCase();
      const safe = safeMediaUrl(`https://${candidate}/route-check.m4s`);
      return safe ? hostOf(safe) : "";
    }

    function prune(at = now()) {
      for (const [host, item] of items) {
        if (!fresh(item.lastMeasuredAt, at, ttlMs)) { items.delete(host); continue; }
        if (!fresh(item.lastBpsAt, at)) { item.bpsEwma = 0; item.bpsConfidence = 0; }
        if (!fresh(item.lastTtfbAt, at)) { item.ttfbEwma = 0; item.ttfbConfidence = 0; }
        item.confidence = Math.max(item.bpsConfidence, item.ttfbConfidence, item.healthConfidence);
      }
      while (items.size > maxHosts) items.delete(items.keys().next().value);
    }

    function read(host) {
      const key = safeHost(host);
      if (!key) return null;
      prune();
      const item = items.get(key);
      if (!item) return null;
      items.delete(key);
      items.set(key, item);
      return { ...item };
    }

    function update(host, mutate) {
      const key = safeHost(host);
      if (!key) return null;
      const at = now();
      prune(at);
      const old = items.get(key) || {
        host: key, bpsEwma: 0, ttfbEwma: 0, zeroByteFailureRate: 0,
        midTransferStallRate: 0, successfulBytes: 0, successCount: 0,
        lastSuccessAt: 0, lastMeasuredAt: at, confidence: 0,
        lastBpsAt: null, lastTtfbAt: null, bpsConfidence: 0, ttfbConfidence: 0, healthConfidence: 0
      };
      const item = mutate({ ...old }, at);
      item.lastMeasuredAt = at;
      items.delete(key);
      items.set(key, item);
      prune(at);
      return { ...item };
    }

    return Object.freeze({
      read,
      ttfb(host, ms) {
        if (!(Number(ms) >= 0) || !Number.isFinite(Number(ms))) return;
        update(host, (item, at) => {
          item.lastTtfbAt = at;
          item.ttfbEwma = item.ttfbEwma ? item.ttfbEwma * 0.7 + Number(ms) * 0.3 : Number(ms);
          item.ttfbConfidence = Math.min(1, item.ttfbConfidence + 0.12);
          return item;
        });
      },
      success(host, { bps = 0, bytes = 0 } = {}) {
        update(host, (item, at) => {
          if (bps > 0 && Number.isFinite(bps)) {
            item.bpsEwma = item.bpsEwma ? item.bpsEwma * 0.65 + bps * 0.35 : bps;
            item.lastBpsAt = at;
            item.bpsConfidence = Math.min(1, item.bpsConfidence + 0.2);
          }
          item.successfulBytes = Math.min(Number.MAX_SAFE_INTEGER, item.successfulBytes + Math.max(0, Number(bytes) || 0));
          item.successCount += 1;
          item.zeroByteFailureRate *= 0.72;
          item.midTransferStallRate *= 0.72;
          item.lastSuccessAt = at;
          item.healthConfidence = Math.min(1, item.healthConfidence + 0.08);
          return item;
        });
      },
      failure(host, error, receivedBytes = 0) {
        const status = Number(error?.status) || 0;
        if (error?.name === "AbortError" || error?.rangeMismatch || [403, 412, 429].includes(status)) return;
        if (receivedBytes > 0 && error?.name !== "TimeoutError") return;
        if (receivedBytes > 0 && error?.name === "TimeoutError") {
          update(host, (item) => {
            item.midTransferStallRate = item.midTransferStallRate * 0.72 + 0.28;
            item.healthConfidence = Math.min(1, item.healthConfidence + 0.12);
            return item;
          });
        } else if (error?.name === "TimeoutError" || error?.name === "TypeError" || status >= 500) {
          update(host, (item) => {
            item.zeroByteFailureRate = item.zeroByteFailureRate * 0.72 + 0.28;
            item.healthConfidence = Math.min(1, item.healthConfidence + 0.12);
            return item;
          });
        }
      },
      degrade(factor = 0.5) {
        const scale = Math.max(0, Math.min(1, factor));
        for (const [host, item] of items) {
          item.bpsConfidence *= scale;
          item.ttfbConfidence *= scale;
          item.healthConfidence *= scale;
          item.confidence *= scale;
          if (item.confidence < 0.05) items.delete(host);
        }
      },
      snapshot() {
        prune();
        return [...items.values()].map((item) => ({ ...item }));
      },
      clear() { items.clear(); },
      get size() { prune(); return items.size; }
    });
  }

  const pageRouteCache = createRoutePerformanceCache();
  let hiddenAt = 0;
  root.addEventListener?.("offline", () => pageRouteCache.degrade(0.25));
  root.addEventListener?.("online", () => pageRouteCache.degrade(0.5));
  root.addEventListener?.("pageshow", (event) => { if (event.persisted) pageRouteCache.degrade(0.25); });
  root.document?.addEventListener?.("visibilitychange", () => {
    if (root.document.visibilityState === "hidden") hiddenAt = Date.now();
    else if (hiddenAt && Date.now() - hiddenAt > 2 * 60 * 1000) pageRouteCache.degrade(0.25);
    if (root.document.visibilityState !== "hidden") hiddenAt = 0;
  });
  root.navigator?.connection?.addEventListener?.("change", () => pageRouteCache.degrade(0.5));

  // A CDN node that twice fails without sending a single byte is skipped for the
  // rest of the current video. The owner resets the list when the video changes.
  //
  // HTTP 4xx means the node answered and refused the signed address, and either side can be
  // at fault: a node may lack the file, or Bilibili may have handed out an address that every
  // node refuses. What has delivered data decides it. Refused by a node that serves other
  // addresses, the address is dropped; refused where other nodes serve it, the node is.
  // With neither known yet, the reply counts against nobody until one of them delivers.
  function createBanList(options = {}) {
    const limit = Math.max(1, Math.trunc(Number(options.limit)) || 2);
    const emptyReplies = new Map();
    const goodNodes = new Set();
    const goodAddresses = new Set();
    const reported = new Set();
    let banned = new Set();

    function judge(url, error) {
      const strikes = new Map();
      for (const [key, count] of emptyReplies) {
        const [node, address, refused] = key.split("\n");
        // A node that serves other addresses and refuses one that other nodes serve loses only
        // that pair; it is often the fastest node for the addresses it does serve.
        const blamed = !refused ? `node:${node}`
          : goodNodes.has(node) ? (goodAddresses.has(address) ? `pair:${node} ${address}` : `address:${address}`)
            : goodAddresses.has(address) ? `node:${node}` : "";
        if (blamed) strikes.set(blamed, (strikes.get(blamed) || 0) + count);
      }
      banned = new Set([...strikes].filter(([, count]) => count >= limit).map(([key]) => key));
      let added = false;
      for (const key of banned) {
        if (reported.has(key)) continue;
        reported.add(key);
        added = true;
        const isNode = key.startsWith("node:");
        try { options.onBan?.(isNode ? key.slice(5) : hostOf(url), strikes.get(key), error, isNode ? "node" : "address"); } catch (_error) {}
      }
      return added;
    }

    return Object.freeze({
      record(url, receivedBytes, error) {
        if (error?.name === "AbortError" || Number(receivedBytes) > 0) return false;
        const node = hostOf(url);
        if (!node) return false;
        const status = Number(error?.status) || 0;
        const key = `${node}\n${addressOf(url)}\n${status >= 400 && status < 500 || error?.rangeMismatch ? "refused" : ""}`;
        emptyReplies.set(key, (emptyReplies.get(key) || 0) + 1);
        return judge(url, error);
      },
      success(url) {
        const node = hostOf(url);
        const address = addressOf(url);
        if (!node || (goodNodes.has(node) && goodAddresses.has(address))) return;
        goodNodes.add(node);
        goodAddresses.add(address);
        judge(url, null);
      },
      allows: (url) => !banned.has(`node:${hostOf(url)}`) && !banned.has(`address:${addressOf(url)}`) && !banned.has(`pair:${hostOf(url)} ${addressOf(url)}`),
      allowsNode: (url) => !banned.has(`node:${hostOf(url)}`),
      allowsAddress: (url) => !banned.has(`address:${addressOf(url)}`),
      hosts: () => [...banned].filter((key) => key.startsWith("node:")).map((key) => key.slice(5)),
      reset() {
        emptyReplies.clear();
        goodNodes.clear();
        goodAddresses.clear();
        reported.clear();
        banned = new Set();
      }
    });
  }

  function createResolver(representation, getMode, bans = null, getCustomHosts = null) {
    const health = new Map();
    const hostFailures = new Map();
    // What is known about a node's speed, per node and file, without the query. An address
    // with a fresh signature is the same route, so it starts with what its predecessor
    // measured. Failures are not kept here: those belong to the address they happened on.
    const routes = new Map();
    const routeKeys = new Map();
    const routeOf = (url) => {
      let key = routeKeys.get(url);
      if (!key) {
        try {
          const parsed = new URL(url);
          key = `${parsed.host}${parsed.pathname}`;
        } catch (_error) { key = String(url); }
        if (routeKeys.size > 512) routeKeys.clear();
        routeKeys.set(url, key);
      }
      return key;
    };
    const measurement = (url) => routes.get(routeOf(url)) || null;
    // Only a transfer long enough to measure a speed renews the speed. The short tail of a
    // resumed piece, or a first byte, proves the node works, and must not keep an old speed alive.
    const speedFresh = (url, now = Date.now()) => fresh(measurement(url)?.lastBpsAt, now);
    // A node counts as measured while its speed or its first-byte time is fresh. One that
    // answers and then stalls has a first-byte time but no speed: it stays among the measured
    // at speed 0, rather than taking an exploration place in every segment.
    const measuredNow = (url, now = Date.now()) => {
      const item = measurement(url);
      return fresh(item?.lastBpsAt, now) || fresh(item?.lastTtfbAt, now);
    };
    let cursor = 0;
    let mediaRangeCount = 0;
    let rangeCursor = 0;

    function allUrls() {
      return representationUrls(representation, getMode?.(), getCustomHosts?.() || []);
    }

    function originalCandidates() {
      const primary = representation?.baseUrl || representation?.base_url;
      const backup = representation?.backupUrl || representation?.backup_url || representation?.backup_url_list || [];
      return [primary, ...(Array.isArray(backup) ? backup : [])]
        .map(safeMediaUrl)
        .filter((url, index, all) => url && all.indexOf(url) === index);
    }

    // Banned nodes are left out. If every node is banned, keep using them rather
    // than leaving the video with no download address at all.
    function unbanned(list) {
      if (!bans) return list;
      const allowed = list.filter(bans.allows);
      return allowed.length ? allowed : list;
    }

    function urls() {
      return unbanned(allUrls());
    }

    function routeMetrics(url) {
      const local = measurement(url) || {};
      const global = pageRouteCache.read(hostOf(url)) || {};
      const now = Date.now();
      const bpsFresh = fresh(local.lastBpsAt, now), ttfbFresh = fresh(local.lastTtfbAt, now);
      return {
        bps: bpsFresh && local.bps > 0 ? local.bps : global.bpsEwma || 0,
        ttfb: ttfbFresh && local.ttfbEwma >= 0 ? local.ttfbEwma : global.ttfbEwma || 0,
        zeroByteFailureRate: global.zeroByteFailureRate || 0,
        midTransferStallRate: global.midTransferStallRate || 0,
        confidence: global.confidence || (bpsFresh || ttfbFresh ? 0.5 : 0),
        lastSuccessAt: Math.max(local.lastSuccessAt || 0, global.lastSuccessAt || 0)
      };
    }

    function expectedCompletionMs(url, remainingBytes = 0, requestClass = "media") {
      const metrics = routeMetrics(url);
      const size = Math.max(0, Number(remainingBytes) || 0);
      const small = requestClass === "meta" || size <= 128 * 1024;
      const ttfb = metrics.ttfb || 0;
      // Untested candidates are explored separately; the fallback rate only makes a
      // TTFB-only sample comparable until its first sufficiently large transfer arrives.
      const throughputMs = metrics.bps > 0 ? size * 1000 / metrics.bps : size ? size * 1000 / (512 * 1024) : 0;
      const reliabilityMs = metrics.zeroByteFailureRate * ZERO_BYTE_FAILURE_PENALTY_MS
        + metrics.midTransferStallRate * MID_TRANSFER_STALL_PENALTY_MS;
      return ttfb * (small ? SMALL_RANGE_TTFB_WEIGHT : LARGE_RANGE_TTFB_WEIGHT) + throughputMs + reliabilityMs;
    }

    function schedulingScore(url, remainingBytes = 0, requestClass = "media") {
      const metrics = routeMetrics(url);
      // Keep unmeasured routes available as exploration candidates, but do not let the
      // fallback rate masquerade as a real sample when distributing primary media work.
      if (!(metrics.confidence > 0)) return 0;
      return 1 / Math.max(1, expectedCompletionMs(url, remainingBytes, requestClass));
    }

    function ranked(list, remainingBytes = 0, requestClass = "media") {
      const unique = list.filter((url, index, all) => all.indexOf(url) === index);
      return unique.map((url, index) => {
        const metrics = routeMetrics(url);
        const measured = metrics.confidence > 0 && (metrics.ttfb > 0 || metrics.bps > 0 || metrics.zeroByteFailureRate > 0 || metrics.midTransferStallRate > 0);
        return { url, index, measured, ect: expectedCompletionMs(url, remainingBytes, requestClass) };
      }).sort((a, b) => {
        // Runtime measurements outrank all cold candidates. With no measurement, preserve
        // server-provided order then deterministic host order without inferring geography.
        return Number(b.measured) - Number(a.measured)
          || (a.measured ? a.ect - b.ect : 0)
          || a.index - b.index;
      }).map((item) => item.url);
    }

    function ordered(pieceIndex = 0, exclude = new Set()) {
      const now = Date.now();
      const candidates = urls().filter((url) => !exclude.has(url));
      const available = candidates.filter((url) => (health.get(url)?.blockedUntil || 0) <= now);
      const pool = available.length ? available : candidates;
      if (!pool.length) return [];
      const offset = (cursor + pieceIndex) % pool.length;
      const rotated = pool.slice(offset).concat(pool.slice(0, offset));
      cursor = (cursor + 1) % pool.length;
      return rotated;
    }

    function rangeCandidates() {
      const now = Date.now();
      if (getMode?.() === "smart") {
        const pool = urls().filter((url) => (health.get(url)?.blockedUntil || 0) <= now);
        if (!pool.length) return urls().slice(0, 5);
        const ordered = ranked(pool, 4 * 1024 * 1024, "media");
        const measured = ordered.filter((url) => routeMetrics(url).confidence > 0
          && (routeMetrics(url).bps > 0 || routeMetrics(url).ttfb > 0));
        if (!measured.length) {
          const primary = safeMediaUrl(representation?.baseUrl || representation?.base_url);
          const originals = originalCandidates().filter((url) => pool.includes(url));
          const serverCandidates = originals.slice(0, Math.min(2, originals.length));
          const exploration = ordered.filter((url) => !serverCandidates.includes(url));
          const width = Math.min(4, pool.length);
          const selected = [...serverCandidates];
          if (primary && pool.includes(primary) && !selected.includes(primary)) selected.unshift(primary);
          const slots = Math.max(0, width - selected.length);
          for (let index = 0; index < Math.min(slots, exploration.length); index += 1) {
            selected.push(exploration[(rangeCursor + index) % exploration.length]);
          }
          rangeCursor = (rangeCursor + Math.max(1, slots)) % Math.max(1, exploration.length);
          mediaRangeCount += 1;
          return selected.slice(0, width);
        }
        const unmeasured = ordered.filter((url) => !measured.includes(url));
        const selected = measured.slice(0, 4);
        // Once a route has been measured, keep per-range discovery to one spare route.
        // Filling the pool with every unmeasured CDN would multiply requests and memory.
        const explorationCount = 1;
        for (let index = 0; index < Math.min(explorationCount, unmeasured.length); index += 1) {
          selected.push(unmeasured[(rangeCursor + index) % unmeasured.length]);
        }
        rangeCursor = (rangeCursor + Math.max(1, explorationCount)) % Math.max(1, unmeasured.length);
        mediaRangeCount += 1;
        return selected.length ? selected.slice(0, 5) : ordered.slice(0, 4);
      }
      const pool = urls()
        .filter((url) => (health.get(url)?.blockedUntil || 0) <= now)
        .sort((a, b) => {
          const am = measurement(a) || {};
          const bm = measurement(b) || {};
          return Number(Boolean(bm.lastSuccessAt)) - Number(Boolean(am.lastSuccessAt)) || speed(b) - speed(a);
        });
      if (!pool.length) return urls();
      const firstRange = mediaRangeCount === 0;
      const width = Math.min(firstRange ? pool.length : 6, pool.length);
      let selected;
      const warmupRanges = getMode?.() === "mainland" ? 1 : 4;
      if (mediaRangeCount < warmupRanges) {
        selected = pool.slice(0, width);
        rangeCursor = width % pool.length;
      } else {
        // After the warm-up the measured nodes carry the segments in speed order; the
        // downloader gives the fast ones the larger share. One other node rides along per
        // segment: one that never answered, or one whose measurement has gone stale because
        // it was too slow to be used. Routes change, so a slow node is not slow for good.
        // While fewer nodes are measured than a segment uses, the free places go to the others
        // as well: the downloader gives an unmeasured node only a trial piece or two, so
        // finding the good nodes quickly costs little.
        const measured = pool.filter((url) => measuredNow(url, now));
        const rest = pool.filter((url) => !measuredNow(url, now));
        const places = Math.min(rest.length, Math.max(1, width - measured.length));
        const explore = Array.from({ length: places }, (_item, index) => rest[(rangeCursor + index) % rest.length]);
        rangeCursor = (rangeCursor + places) % Math.max(1, pool.length);
        selected = [...measured.slice(0, width - explore.length), ...explore];
        for (const url of pool) {
          if (selected.length >= Math.min(3, pool.length)) break;
          if (!selected.includes(url)) selected.push(url);
        }
      }
      mediaRangeCount += 1;
      return selected;
    }

    function startupCandidates() {
      const now = Date.now();
      // The first request also races the addresses Bilibili handed out, except in the custom
      // mode, which keeps to the picked servers.
      const originals = customServers(getMode?.(), getCustomHosts?.()).length ? [] : originalCandidates();
      const candidates = unbanned([...originals, ...allUrls()]
        .filter((url, index, all) => all.indexOf(url) === index))
        .filter((url) => (health.get(url)?.blockedUntil || 0) <= now);
      if (getMode?.() !== "smart") return candidates.slice(0, 8);
      if (candidates.some((url) => routeMetrics(url).confidence > 0)) {
        return ranked(candidates, 16 * 1024, "meta").slice(0, 4);
      }
      const firstOriginal = originals.find((url) => candidates.includes(url));
      const coldPrior = ranked(candidates.filter((url) => url !== firstOriginal), 16 * 1024, "meta");
      return [firstOriginal, ...coldPrior].filter(Boolean).slice(0, 4);
    }

    function rescueCandidates() {
      const now = Date.now();
      const candidates = urls()
        .filter((url) => (health.get(url)?.blockedUntil || 0) <= now)
        .sort((a, b) => {
          const am = measurement(a) || {};
          const bm = measurement(b) || {};
          return Number(Boolean(bm.lastSuccessAt)) - Number(Boolean(am.lastSuccessAt)) || speed(b) - speed(a);
        });
      return getMode?.() === "smart" ? ranked(candidates, 1024 * 1024, "media") : candidates;
    }

    function firstByte(url, ttfbMs) {
      if (!(ttfbMs >= 0) || !Number.isFinite(ttfbMs)) return;
      const old = measurement(url) || {};
      const now = Date.now();
      const ttfbEwma = fresh(old.lastTtfbAt, now) ? old.ttfbEwma * 0.7 + ttfbMs * 0.3 : ttfbMs;
      routes.set(routeOf(url), { ...old, ttfbEwma, lastTtfbAt: now });
      pageRouteCache.ttfb(hostOf(url), ttfbMs);
    }

    function success(url, bps, bytes = 0) {
      bans?.success?.(url);
      const old = measurement(url) || {};
      const now = Date.now();
      const measured = Number.isFinite(bps) && bps > 0;
      health.set(url, { failures: 0, blockedUntil: 0, lastSuccessAt: now });
      routes.set(routeOf(url), {
        ...old,
        lastSuccessAt: now,
        // No speed comes with a transfer too short to measure one; the last one stays, and
        // keeps its age.
        lastBpsAt: measured ? now : old.lastBpsAt,
        bps: !measured ? old.bps || 0 : fresh(old.lastBpsAt, now) ? old.bps * 0.65 + bps * 0.35 : bps,
        successfulBytes: Math.min(Number.MAX_SAFE_INTEGER, (old.successfulBytes || 0) + Math.max(0, Number(bytes) || 0)),
        successCount: (old.successCount || 0) + 1
      });
      pageRouteCache.success(hostOf(url), { bps: measured ? bps : 0, bytes });
    }

    // The speed of a transfer that was cut off before its end. It says how fast the node is
    // and nothing more: the address has not proven itself, and earlier failures stay.
    function sample(url, bps) {
      if (!(bps > 0) || !Number.isFinite(bps)) return;
      const old = measurement(url) || {};
      const now = Date.now();
      routes.set(routeOf(url), {
        ...old,
        lastSuccessAt: old.lastSuccessAt || 0,
        lastBpsAt: now,
        bps: fresh(old.lastBpsAt, now) ? old.bps * 0.65 + bps * 0.35 : bps
      });
    }

    function failure(url, error, receivedBytes = 0) {
      if (error?.name === "AbortError") return;
      bans?.record(url, receivedBytes, error);
      pageRouteCache.failure(hostOf(url), error, receivedBytes);
      const host = hostOf(url);
      if (host) {
        const counts = hostFailures.get(host) || { zeroByteTimeouts: 0, midTransferStalls: 0, rangeMismatches: 0, http403: 0, http412: 0, http429: 0, http5xx: 0, networkErrors: 0 };
        const status = Number(error?.status) || 0;
        if (error?.rangeMismatch) counts.rangeMismatches += 1;
        else if (status === 403) counts.http403 += 1;
        else if (status === 412) counts.http412 += 1;
        else if (status === 429) counts.http429 += 1;
        else if (status >= 500) counts.http5xx += 1;
        else if (error?.name === "TimeoutError" && receivedBytes > 0) counts.midTransferStalls += 1;
        else if (error?.name === "TimeoutError" && receivedBytes === 0) counts.zeroByteTimeouts += 1;
        else counts.networkErrors += 1;
        hostFailures.delete(host);
        hostFailures.set(host, counts);
        while (hostFailures.size > 64) hostFailures.delete(hostFailures.keys().next().value);
      }
      const old = health.get(url) || {};
      const failures = (old.failures || 0) + 1;
      health.set(url, {
        ...old,
        failures,
        blockedUntil: Date.now() + Math.min(60000, 3000 * (2 ** Math.min(failures, 4)))
      });
    }

    function status() {
      const now = Date.now();
      // A refused address says nothing about its node, so it is left out of the node list.
      const all = allUrls();
      const usable = bans?.allowsAddress ? all.filter(bans.allowsAddress) : all;
      return (usable.length ? usable : all).map((url) => {
        const item = health.get(url) || {};
        const nodeBanned = bans && !(bans.allowsNode ? bans.allowsNode(url) : bans.allows(url));
        return {
          host: new URL(url).hostname,
          state: nodeBanned ? "banned" : (item.blockedUntil || 0) > now ? "blocked" : measurement(url)?.lastSuccessAt ? "healthy" : "untested",
          blocked: Boolean(nodeBanned || (item.blockedUntil || 0) > now),
          ...routeMetrics(url),
          successCount: measurement(url)?.successCount || pageRouteCache.read(new URL(url).hostname)?.successCount || 0,
          ...(hostFailures.get(new URL(url).hostname) || {})
        };
      });
    }

    const allows = (url) => !bans || bans.allows(url);
    // The measured download speed of an address, for weighting piece assignments. 0 when
    // there is none or it has gone stale.
    const speed = (url) => (speedFresh(url) ? measurement(url)?.bps || 0 : 0);
    return Object.freeze({ allows, expectedCompletionMs, failure, firstByte, ordered, originalCandidates, rangeCandidates, rescueCandidates, sample, schedulingScore, speed, startupCandidates, status, success, urls, usesSmartScheduling: () => getMode?.() === "smart" });
  }

  root.__BILI_CDN_RESOLVER_FACTORY__ = Object.freeze({
    GLOBAL_HOSTS,
    MAINLAND_HOSTS,
    OVERSEAS_HOSTS,
    createRoutePerformanceCache,
    routeCacheDiagnostics: () => pageRouteCache.snapshot(),
    createBanList,
    createResolver,
    isAkamaiUrl,
    representationUrls,
    swapOrdinaryHost
  });
})(globalThis);

/* src/sidx.js */
(function installSidx(root) {
  "use strict";

  function readUint64(view, offset) {
    const value = view.getUint32(offset) * (2 ** 32) + view.getUint32(offset + 4);
    return Number.isSafeInteger(value) ? value : null;
  }

  function readType(bytes, offset) {
    return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  }

  function parseSidx(buffer, absoluteStart = 0) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let boxOffset = 0;

    while (boxOffset + 8 <= bytes.byteLength) {
      let boxSize = view.getUint32(boxOffset);
      const type = readType(bytes, boxOffset + 4);
      let headerSize = 8;
      if (boxSize === 1) {
        if (boxOffset + 16 > bytes.byteLength) return null;
        boxSize = readUint64(view, boxOffset + 8);
        headerSize = 16;
      } else if (boxSize === 0) {
        boxSize = bytes.byteLength - boxOffset;
      }
      if (!boxSize || boxSize < headerSize || boxOffset + boxSize > bytes.byteLength) return null;

      if (type === "sidx") {
        let cursor = boxOffset + headerSize;
        if (cursor + 12 > boxOffset + boxSize) return null;
        const version = view.getUint8(cursor);
        cursor += 4;
        cursor += 4;
        const timescale = view.getUint32(cursor);
        cursor += 4;
        if (!timescale) return null;

        let earliestPresentationTime;
        let firstOffset;
        if (version === 0) {
          if (cursor + 8 > boxOffset + boxSize) return null;
          earliestPresentationTime = view.getUint32(cursor);
          firstOffset = view.getUint32(cursor + 4);
          cursor += 8;
        } else if (version === 1) {
          if (cursor + 16 > boxOffset + boxSize) return null;
          earliestPresentationTime = readUint64(view, cursor);
          firstOffset = readUint64(view, cursor + 8);
          cursor += 16;
          if (earliestPresentationTime === null || firstOffset === null) return null;
        } else {
          return null;
        }

        cursor += 2;
        if (cursor + 2 > boxOffset + boxSize) return null;
        const referenceCount = view.getUint16(cursor);
        cursor += 2;
        if (referenceCount < 1 || referenceCount > 10000 || cursor + referenceCount * 12 > boxOffset + boxSize) return null;

        let byteCursor = absoluteStart + boxOffset + boxSize + firstOffset;
        let timeCursor = earliestPresentationTime;
        const segments = [];
        for (let index = 0; index < referenceCount; index += 1) {
          const reference = view.getUint32(cursor);
          const referenceType = reference >>> 31;
          const referencedSize = reference & 0x7fffffff;
          const duration = view.getUint32(cursor + 4);
          cursor += 12;
          if (!referencedSize) return null;
          if (referenceType === 0) {
            segments.push({
              index: segments.length,
              start: byteCursor,
              end: byteCursor + referencedSize - 1,
              length: referencedSize,
              time: timeCursor,
              duration,
              startTime: timeCursor / timescale,
              endTime: (timeCursor + duration) / timescale,
              durationSeconds: duration / timescale
            });
          }
          byteCursor += referencedSize;
          timeCursor += duration;
        }
        if (!segments.length) return null;
        return { earliestPresentationTime, firstOffset, segments, timescale };
      }
      boxOffset += boxSize;
    }
    return null;
  }

  function segmentIndexAt(segments, seconds) {
    if (!Array.isArray(segments) || !segments.length) return -1;
    const target = Math.max(0, Number(seconds) || 0);
    let low = 0;
    let high = segments.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const segment = segments[middle];
      if (target < segment.startTime) high = middle - 1;
      else if (target >= segment.endTime) low = middle + 1;
      else return middle;
    }
    return Math.max(0, Math.min(segments.length - 1, low));
  }

  root.__BILI_SIDX__ = Object.freeze({ parseSidx, segmentIndexAt });
})(globalThis);

/* src/idm-downloader.js */
(function installIdmDownloader(root) {
  "use strict";

  const core = root.__BILI_RANGE_CORE__;
  if (!core) return;

  const PIECE_ROUNDS = 3;
  const PIECE_RETRY_WINDOW_MS = 25000;
  // Below this a resumed request saves less than its own round trip costs.
  const RESUME_MIN_BYTES = 32 * 1024;
  // Hedging a piece with a playback deadline (see hedgeDue): a first copy projected to finish
  // this long before the deadline gets no copy yet; one receiving at least HEDGE_PACE of the
  // usual connection speed is on pace; a copy's node measured HEDGE_FASTER times faster than the
  // first copy is receiving is worth a copy anyway.
  const HEDGE_SLACK_MS = 1500;
  const HEDGE_PACE = 0.6;
  const HEDGE_FASTER = 1.5;
  // Queue classes, served in this order: the startup probe and init/index, then startup
  // pieces, then everything else. A class never waits behind a lower one.
  const QUEUE_CRITICAL = 0, QUEUE_STARTUP = 1, QUEUE_ORDINARY = 2;
  // Priority an ordinary request with a playback deadline gains per millisecond of waiting:
  // 20 (a hedge copy's boost) in 0.9 s.
  const QUEUE_AGING_PER_MS = 20 / 900;
  // A shorter transfer is mostly round trip. The tail of a resumed piece can be a few KiB,
  // and counting it would mark down the very node that came to the rescue.
  const SPEED_SAMPLE_MIN_BYTES = 48 * 1024;
  const META_FIRST_BYTE_TIMEOUT_MS = 2200;
  const META_STALL_TIMEOUT_MS = 1800;
  const META_ATTEMPT_TIMEOUT_MS = 5000;
  const STARTUP_RACE_DELAYS_MS = Object.freeze([0, 120, 280, 620]);
  const MAX_STARTUP_RACE_CANDIDATES = 4;
  const OUT_OF_ORDER_BUFFER_LIMIT_BYTES = 8 * 1024 * 1024;
  const OUT_OF_ORDER_BUFFER_HIGH_WATERMARK_BYTES = 7 * 1024 * 1024;
  const OUT_OF_ORDER_BUFFER_SCHEDULE_LIMIT_BYTES = Math.min(OUT_OF_ORDER_BUFFER_LIMIT_BYTES, OUT_OF_ORDER_BUFFER_HIGH_WATERMARK_BYTES);
  const OUT_OF_ORDER_RESCUE_THRESHOLD_BYTES = 2 * 1024 * 1024;
  const OUT_OF_ORDER_RESCUE_PIECES = 2;
  const MAX_HOL_RESCUES_PER_RANGE = 1;
  const MAX_EARLY_HEDGE_BUDGET_PER_RANGE = 6;
  const HEDGE_BUFFER_SAFE_SECONDS = 20;
  const HEDGE_BUFFER_HEALTHY_SECONDS = 10;
  const HEDGE_BUFFER_LOW_SECONDS = 6;
  const HEDGE_STARTUP_DELAY_SCALE = 0.75;
  const HEDGE_UNKNOWN_BUFFER_SECONDS = 15;

  function abortError(reason) {
    if (reason instanceof Error || reason instanceof DOMException) return reason;
    return new DOMException("播放器任务已取消", "AbortError");
  }

  // Init and SIDX requests are tiny, so a multi-second first-byte wait cannot be
  // recovered by useful transfer throughput. Media pieces keep their existing timeouts.
  function requestTimeouts(settings, kind) {
    if (kind !== "meta") return settings;
    return {
      ...settings,
      firstByteTimeoutMs: META_FIRST_BYTE_TIMEOUT_MS,
      stallTimeoutMs: META_STALL_TIMEOUT_MS,
      attemptTimeoutMs: META_ATTEMPT_TIMEOUT_MS
    };
  }

  class Semaphore {
    constructor(limit) {
      this.limit = limit;
      this.active = 0;
      this.queue = [];
      this.sequence = 0;
    }

    setLimit(limit) {
      this.limit = Math.max(1, Math.min(512, Math.trunc(limit) || 1));
      this.drain();
    }

    drain() {
      try { this.drainQueue(); } finally { this.onChange?.(this.active, this.limit, this.queue.length); }
    }

    drainQueue() {
      while (this.active < this.limit && this.queue.length) {
        const now = performance.now();
        const urgency = entry => {
          // Read again at every pass: the player's deadline moves with the playhead and the
          // playback rate, and a queued piece may have become due while it waited.
          const deadlineAt = entry.deadline ? entry.deadline() : entry.deadlineAt;
          if (!Number.isFinite(deadlineAt)) return 0;
          const remaining = deadlineAt - now;
          if (remaining <= 0) return 12;
          if (remaining <= 750) return 9;
          if (remaining <= 2000) return 6;
          return 0;
        };
        // A bounded, recomputed boost prevents overdue primaries from sitting behind
        // prefetch work without turning the queue back into strict deadline ordering. A
        // request with a deadline also gains priority while it waits, so a piece queued long
        // ago is not passed over again and again by newer ones of a slightly higher priority;
        // requests without one (compatibility mode, the desktop client) keep the fixed order.
        // Sorting inside the class keeps the startup probe, init and index, and then the
        // startup pieces, ahead of ordinary media whatever the boosts add up to.
        const rank = entry => entry.priority + urgency(entry)
          + (entry.ages ? (now - entry.queuedAt) * QUEUE_AGING_PER_MS : 0);
        this.queue.sort((a, b) => a.queueClass - b.queueClass || rank(b) - rank(a)
          || a.sequence - b.sequence);
        const entry = this.queue.shift();
        entry.signal?.removeEventListener("abort", entry.cancel);
        if (entry.signal?.aborted) {
          entry.reject(abortError(entry.signal.reason));
          continue;
        }
        this.active += 1;
        entry.resolve(() => {
          if (entry.released) return;
          entry.released = true;
          this.active = Math.max(0, this.active - 1);
          this.drain();
        });
      }
    }

    // deadline: a function giving the clock time playback needs this request, or null; the
    // fixed deadlineAt is what callers without one pass.
    acquire(signal, priority = 0, deadlineAt = Infinity, queueClass = QUEUE_CRITICAL, ages = false, deadline = null) {
      if (signal?.aborted) return Promise.reject(abortError(signal.reason));
      return new Promise((resolve, reject) => {
        const entry = {
          reject,
          resolve,
          signal,
          released: false,
          priority: Number(priority) || 0,
          deadlineAt: Number.isFinite(deadlineAt) ? deadlineAt : Infinity,
          deadline,
          queueClass,
          ages,
          queuedAt: performance.now(),
          sequence: this.sequence++
        };
        entry.cancel = () => {
          const index = this.queue.indexOf(entry);
          if (index < 0) return;
          this.queue.splice(index, 1);
          signal.removeEventListener("abort", entry.cancel);
          reject(abortError(signal.reason));
        };
        signal?.addEventListener("abort", entry.cancel, { once: true });
        this.queue.push(entry);
        this.drain();
        this.onChange?.(this.active, this.limit, this.queue.length);
      });
    }
  }

  // 自动线程数. One controller for the whole page: the thread count starts at 8 and climbs a
  // ladder towards 32 on every sign that the download is not keeping up with playback
  // (the player stalls; a low buffer stops growing while bytes keep arriving; a
  // connection waits too long for its first byte while every slot is busy). Every step up
  // is a trial: ten seconds later the bytes per second must have grown, otherwise the
  // step is taken back to where it started and that level rests for a while — more
  // connections that bring nothing only add risk. A server refusing the load (412, 429)
  // steps it back too, and nothing climbs past a refused level until it has rested. The
  // level is kept across videos on the same page; a new page starts at 8 again.
  //
  // Each start (a new video, a seek outside the buffer) opens with at least 16 threads: the
  // first seconds are when a slow node turns into a spinning wheel. Once the buffer is well
  // ahead, the count steps back down to the level the page had before. A sign of not keeping
  // up meanwhile climbs as usual and ends the start there; so does half a minute without
  // catching up. From then on the rules above carry on.
  const AUTO_LADDER = Object.freeze([8, 12, 16, 24, 32]);
  const AUTO_STARTUP_LEVEL = 2;
  const AUTO_STARTUP_COMFORT_SECONDS = 15;
  const AUTO_STARTUP_MAX_MS = 30000;
  const AUTO_STEP_COOLDOWN_MS = 2500;
  const AUTO_TRIAL_MS = 10000;
  const AUTO_WINDOW_MS = 5000;
  const AUTO_BUCKET_MS = 250;
  const AUTO_REST_MS = 90000;
  const AUTO_PUSHBACK_REST_MS = 180000;
  const AUTO_LOW_BUFFER_SECONDS = 6;
  const AUTO_PRESSURE_MS = 1000;
  const AUTO_ACTIVITY_MS = 1500;
  const AUTO_DEMAND_BUFFER_SECONDS = 12;
  const AUTO_DEMAND_RATIO_FLOOR = 1.35;

  function createAutoConcurrency({ now = () => performance.now() } = {}) {
    const listeners = new Set();
    const state = {
      level: 0, changedAt: 0, reason: "起步", steps: 0, trial: null,
      // level index -> { until, hard }: hard rests (refusals) also cap every level above.
      resting: new Map(),
      buckets: [], lastActivityAt: -Infinity,
      // Time the connections spent saturated: intervals of { from, to } within the window.
      saturated: false, saturatedSince: 0, saturatedSpans: [],
      aheadSamples: [], pressureSince: 0, demandPressureSince: 0, requiredRate: 0, demandRatio: null,
      // The start of a session while it runs above the page's own level: { base, until }.
      startup: null
    };
    const threads = () => AUTO_LADDER[state.level];

    function pruneBuckets(at) {
      while (state.buckets.length && at - state.buckets[0].at > AUTO_WINDOW_MS) state.buckets.shift();
    }

    // Bytes per second over the window, from completed pieces only: a hedge copy that lost
    // its race is not delivery.
    function throughput(at = now()) {
      pruneBuckets(at);
      if (!state.buckets.length) return 0;
      const bytes = state.buckets.reduce((sum, item) => sum + item.bytes, 0);
      // Over the time between the first and the last delivery in the window: an idle tail
      // (nothing wanted) is not slowness.
      return bytes * 1000 / Math.max(1000, state.buckets.at(-1).at - state.buckets[0].at + AUTO_BUCKET_MS);
    }

    // The share of the window during which every slot was busy and pieces were queued.
    function saturation(at = now()) {
      const from = at - AUTO_WINDOW_MS;
      state.saturatedSpans = state.saturatedSpans.filter((span) => span.to > from);
      let busy = state.saturatedSpans.reduce((sum, span) => sum + Math.max(0, span.to - Math.max(span.from, from)), 0);
      if (state.saturated) busy += Math.max(0, at - Math.max(state.saturatedSince, from));
      return Math.min(1, busy / AUTO_WINDOW_MS);
    }

    function resting(level, at) {
      const rest = state.resting.get(level);
      if (!rest) return null;
      if (rest.until <= at) { state.resting.delete(level); return null; }
      return rest;
    }

    function setLevel(level, reason, trial) {
      const previous = threads();
      const at = now();
      state.level = level;
      state.changedAt = at;
      state.reason = reason;
      state.steps += 1;
      state.trial = trial || null;
      state.pressureSince = 0;
      state.demandPressureSince = 0;
      for (const listener of listeners) {
        try { listener({ threads: threads(), previous, reason }); } catch (_error) {}
      }
    }

    // Up one level. A level resting after a refusal caps the climb; one resting after a
    // fruitless trial is skipped only by a strong signal (a stall), not by pressure.
    function stepUp(reason, strong) {
      const at = now();
      if (at - state.changedAt < AUTO_STEP_COOLDOWN_MS) return false;
      if (resting(state.level, at)?.hard) return false;
      let next = state.level + 1;
      while (next < AUTO_LADDER.length) {
        const rest = resting(next, at);
        if (!rest) break;
        if (rest.hard || !strong) return false;
        next += 1;
      }
      if (next >= AUTO_LADDER.length) return false;
      setLevel(next, reason, { from: state.level, level: next, at, baseline: throughput(at), stalled: false });
      // Not keeping up even with the start's threads: the start ends at this level.
      state.startup = null;
      return true;
    }

    // How high a start may go: up to 16 threads, but not onto or past a level the server
    // refused (a fruitless trial does not hold it back; the start comes down on its own).
    function startupLevel(at) {
      if (resting(state.level, at)?.hard) return state.level;
      let level = state.level;
      while (level < AUTO_STARTUP_LEVEL && !resting(level + 1, at)?.hard) level += 1;
      return level;
    }

    function stepDown(target, restLevel, reason, restMs, hard) {
      state.resting.set(restLevel, { until: now() + restMs, hard });
      if (target >= state.level) return false;
      setLevel(target, reason, null);
      return true;
    }

    // A step up has had its time: did the extra connections deliver? Only judged when the
    // connections were busy meanwhile; an idle download (buffer full) proves nothing, and
    // so does a stall in between. Without any gain the step goes back to where it started.
    function judgeTrial(at) {
      const trial = state.trial;
      if (!trial || at - trial.at < AUTO_TRIAL_MS) return;
      state.trial = null;
      if (trial.stalled || saturation(at) < 0.6 || trial.baseline <= 0) return;
      if (throughput(at) < trial.baseline) {
        stepDown(trial.from, trial.level, `${AUTO_LADDER[trial.level]} 线程没有比 ${AUTO_LADDER[trial.from]} 线程更快`, AUTO_REST_MS, false);
      }
    }

    return Object.freeze({
      ladder: AUTO_LADDER,
      threads,
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      // A piece arrived whole.
      delivered(bytes, at = now()) {
        const last = state.buckets.at(-1);
        if (last && at - last.at < AUTO_BUCKET_MS) last.bytes += bytes;
        else state.buckets.push({ at, bytes });
        pruneBuckets(at);
        judgeTrial(at);
      },
      // Bytes are flowing on some connection right now.
      activity(at = now()) {
        state.lastActivityAt = at;
      },
      // The connections' state whenever it changes.
      demand(active, limit, queued, at = now()) {
        const saturated = active >= limit && queued > 0;
        if (saturated === state.saturated) return;
        if (state.saturated) state.saturatedSpans.push({ from: state.saturatedSince, to: at });
        state.saturated = saturated;
        state.saturatedSince = at;
        saturation(at);
      },
      // The player stalled: more threads at once.
      stall(reason = "播放卡了一下") {
        if (state.trial) state.trial.stalled = true;
        return stepUp(reason, true);
      },
      // The buffer ahead of the playhead, a few times a second while playing. A low buffer
      // that has not grown over the last second although bytes keep arriving, for a whole
      // second, means the connections are too few.
      buffer(ahead, playing, at = now(), requiredRate = 0) {
        state.requiredRate = Math.max(0, Number(requiredRate) || 0);
        const delivered = throughput(at);
        state.demandRatio = state.requiredRate > 0 && delivered > 0 ? delivered / state.requiredRate : null;
        state.aheadSamples.push({ at, ahead });
        while (state.aheadSamples.length && at - state.aheadSamples[0].at > AUTO_PRESSURE_MS + AUTO_BUCKET_MS) state.aheadSamples.shift();
        // The start: once well ahead, one step back down per cooldown towards the page's level.
        const start = state.startup;
        if (start && at >= start.until) state.startup = null;
        else if (start && ahead >= AUTO_STARTUP_COMFORT_SECONDS && at - state.changedAt >= AUTO_STEP_COOLDOWN_MS) {
          if (state.level > start.base) setLevel(state.level - 1, `开头已经跟上，线程数降到 ${AUTO_LADDER[state.level - 1]}`, null);
          if (state.level <= start.base) state.startup = null;
        }
        const earlier = state.aheadSamples.find((item) => at - item.at >= AUTO_PRESSURE_MS);
        const downloading = at - state.lastActivityAt < AUTO_ACTIVITY_MS;
        const pressuredByDemand = playing && downloading && ahead < AUTO_DEMAND_BUFFER_SECONDS
          && state.demandRatio !== null && state.demandRatio < AUTO_DEMAND_RATIO_FLOOR
          && (state.saturated || saturation(at) >= 0.4);
        if (pressuredByDemand) {
          if (!state.demandPressureSince) state.demandPressureSince = at;
          if (at - state.demandPressureSince >= AUTO_PRESSURE_MS) {
            state.demandPressureSince = 0;
            state.pressureSince = 0;
            return stepUp("吞吐低于媒体码率", false);
          }
        } else state.demandPressureSince = 0;
        const pressed = playing && downloading && ahead < AUTO_LOW_BUFFER_SECONDS && earlier && ahead <= earlier.ahead + 0.05;
        if (!pressed) { state.pressureSince = 0; return false; }
        if (!state.pressureSince) { state.pressureSince = at; return false; }
        if (at - state.pressureSince < AUTO_PRESSURE_MS) return false;
        state.pressureSince = 0;
        return stepUp("缓冲跟不上播放", false);
      },
      // A connection waited too long for its first byte while every slot was busy.
      slow() {
        return saturation() >= 0.6 ? stepUp("连接排队等太久", false) : false;
      },
      // The server refused the load: back one level, and nothing climbs past this one for
      // a while.
      pushback(status) {
        return stepDown(Math.max(0, state.level - 1), state.level, `服务器返回 ${status}`, AUTO_PUSHBACK_REST_MS, true);
      },
      // A new playback session: what the buffer did before means nothing now, and the start
      // runs with more threads. A session that begins while another one's start is still
      // running keeps the page's own level to come back to.
      newSession() {
        const at = now();
        state.aheadSamples.length = 0;
        state.pressureSince = 0;
        state.demandPressureSince = 0;
        state.requiredRate = 0;
        state.demandRatio = null;
        state.trial = null;
        state.buckets.length = 0;
        state.saturatedSpans.length = 0;
        if (state.saturated) state.saturatedSince = at;
        const base = state.startup ? state.startup.base : state.level;
        const target = startupLevel(at);
        if (target > state.level) setLevel(target, `开头先用 ${AUTO_LADDER[target]} 线程`, null);
        state.startup = state.level > base ? { base, until: at + AUTO_STARTUP_MAX_MS } : null;
      },
      status() {
        const at = now();
        return {
          threads: threads(), level: state.level, reason: state.reason, steps: state.steps, changedAt: state.changedAt,
          throughputBps: Math.round(throughput(at)), saturation: Math.round(saturation(at) * 100) / 100,
          requiredRateBps: Math.round(state.requiredRate), throughputDemandRatio: state.demandRatio === null ? null : Math.round(state.demandRatio * 100) / 100,
          buckets: state.buckets.length, activityAgeMs: Math.round(at - state.lastActivityAt),
          resting: [...state.resting.entries()].filter(([, rest]) => rest.until > at).map(([level, rest]) => ({ threads: AUTO_LADDER[level], hard: rest.hard, forMs: Math.round(rest.until - at) })),
          trial: state.trial ? { from: AUTO_LADDER[state.trial.from], level: AUTO_LADDER[state.trial.level], ageMs: Math.round(at - state.trial.at), baselineBps: Math.round(state.trial.baseline), stalled: state.trial.stalled } : null,
          startup: state.startup ? { base: AUTO_LADDER[state.startup.base], forMs: Math.round(state.startup.until - at) } : null
        };
      },
      reset() {
        state.level = 0; state.changedAt = 0; state.reason = "起步"; state.steps = 0; state.trial = null;
        state.resting.clear(); state.buckets.length = 0; state.lastActivityAt = -Infinity;
        state.saturated = false; state.saturatedSince = 0; state.saturatedSpans.length = 0;
        state.aheadSamples.length = 0; state.pressureSince = 0; state.demandPressureSince = 0; state.requiredRate = 0; state.demandRatio = null; state.startup = null;
      }
    });
  }
  const autoConcurrency = createAutoConcurrency();
  // Every downloader on the page follows the controller's count at once.
  const autoFollowers = new Set();
  autoConcurrency.subscribe(() => {
    for (const ref of autoFollowers) {
      const follow = ref.deref();
      if (follow) follow(); else autoFollowers.delete(ref);
    }
  });

  // NOVA's local shadow statistics get one record per network attempt, made inside attempt()
  // where the attempt is known exactly: which downloader (one per player), which attempt,
  // which copy. It receives copied scalars and the host only, after the attempt has released
  // its connection slot, and whatever it does or throws stays out of the download.
  // Registration is open only while the script that loads this file is still running: NOVA
  // registers in that same turn, and a page script, which runs later, cannot register at all.
  // In a build without NOVA nothing registers and the hooks stay unused.
  let hooksOpen = true;
  Promise.resolve().then(() => { hooksOpen = false; }, () => { hooksOpen = false; });
  let attemptObserver = null;
  let downloaderSequence = 0;
  function registerAttemptObserver(observer) {
    if (!hooksOpen || attemptObserver || typeof observer !== "function") return false;
    attemptObserver = observer;
    return true;
  }
  // NOVA's takeover switch (0.7.0, off by default) may reorder the addresses a piece tries
  // after its first one. Registered once like the observer; it sees hosts only and answers
  // with an order of indices, or anything else to keep this file's own order.
  let routeAdvisor = null;
  function registerRouteAdvisor(advisor) {
    if (!hooksOpen || routeAdvisor || typeof advisor !== "function") return false;
    routeAdvisor = advisor;
    return true;
  }
  function attemptHost(url) {
    try { return new URL(String(url)).hostname; }
    catch (_error) { return ""; }
  }
  function attemptOutcome(error) {
    if (!error) return "success";
    if (error.name === "AbortError") return "abort";
    if (error.name === "TimeoutError") return "timeout";
    if (error.rangeMismatch) return "range-mismatch";
    if (Number.isInteger(error.status) && error.status >= 300) return "http-refused";
    if (error.status === 200 || error.status === 204) return "range-mismatch";
    return "network-error";
  }

  function createDownloader(options) {
    const nativeFetch = options.nativeFetch || root.fetch.bind(root);
    const attemptGeneration = ++downloaderSequence;
    let attemptSequence = 0;
    const getSettings = options.getSettings;
    const onTransfer = typeof options.onTransfer === "function" ? options.onTransfer : () => null;
    const hedgeAssemblies = new Set();
    const outOfOrderMemoryWindows = new Set();
    let resumePrefixBytesLive = 0;
    const diagnostics = {
      hedgeStarted: 0, hedgeWon: 0, hedgeLost: 0, hedgeBytesWasted: 0, hedgeBytesUseful: 0,
      probeStarted: 0, probeWon: 0, probeLost: 0, probeCanceled: 0, hedgeCanceled: 0,
      pieceRetryRounds: 0, partialResumeAttempts: 0, partialResumeBytes: 0,
      outOfOrderBytes: 0,
      deadlineRescues: 0, holGapEvents: 0, holGapRescues: 0, holGapSavedMs: 0,
      lastChanceOriginalAttempts: 0, lastChanceOriginalSuccesses: 0, lastChanceOriginalFailures: 0,
      startupMetaAttempts: 0, startupMetaFailures: 0, startupMetaWins: 0, startupMetaWinnerHost: "",
      startupMetaWinnerLatencyMs: 0, startupMetaLoserWastedBytes: 0, lastStartupMetaRace: null
    };
    const hedgeHostMetrics = new Map();
    function hedgeHostMetric(url, field, bytes = 0) {
      let host = "";
      try { host = new URL(url).hostname; } catch (_error) { return; }
      if (!host) return;
      const metric = hedgeHostMetrics.get(host) || { host, starts: 0, wins: 0, losses: 0, usefulBytes: 0, wastedBytes: 0 };
      if (field === "start") metric.starts += 1;
      else if (field === "win") { metric.wins += 1; metric.usefulBytes += Math.max(0, bytes); }
      else if (field === "loss") { metric.losses += 1; metric.wastedBytes += Math.max(0, bytes); }
      hedgeHostMetrics.delete(host);
      hedgeHostMetrics.set(host, metric);
      while (hedgeHostMetrics.size > 32) hedgeHostMetrics.delete(hedgeHostMetrics.keys().next().value);
    }
    // The page replaces its settings object when something changes, so the reference
    // tells whether the previous normalization is still valid.
    let rawSettings = null;
    let normalizedSettings = null;
    let autoView = null;
    function config() {
      const raw = getSettings();
      if (raw !== rawSettings || !normalizedSettings) {
        rawSettings = raw;
        normalizedSettings = core.normalizeSettings(raw);
        autoView = null;
      }
      if (!normalizedSettings.autoConcurrency) return normalizedSettings;
      // In the automatic mode the thread count is the controller's, everything else the viewer's.
      const threads = autoConcurrency.threads();
      if (!autoView || autoView.concurrency !== threads) autoView = { ...normalizedSettings, concurrency: threads };
      return autoView;
    }
    const semaphore = new Semaphore(config().concurrency);
    const applySettings = () => semaphore.setLimit(config().concurrency);
    autoFollowers.add(new WeakRef(applySettings));
    semaphore.onChange = (active, limit, queued) => { if (config().autoConcurrency) autoConcurrency.demand(active, limit, queued); };

    // What one connection typically delivers here and how long a sub-chunk typically
    // takes. Sub-chunk sizing and the hedge delay follow these measurements.
    const meter = { connectionBps: 0, pieceMs: 0 };
    function recordMeter(bytes, elapsedMs) {
      if (bytes < SPEED_SAMPLE_MIN_BYTES || elapsedMs <= 0) return;
      const bps = bytes * 1000 / elapsedMs;
      meter.connectionBps = meter.connectionBps ? meter.connectionBps * 0.7 + bps * 0.3 : bps;
      meter.pieceMs = meter.pieceMs ? meter.pieceMs * 0.7 + elapsedMs * 0.3 : elapsedMs;
    }

    // A sub-chunk should keep its connection busy for a good part of a second, otherwise
    // request round trips dominate on high-latency routes. 64 KiB stays the floor while
    // the speed is still unknown, and a range still splits into at least one piece per
    // node: the total bandwidth only grows by spreading over hosts, and the hedges
    // against a stalling one need more than a single request to work with.
    function adaptiveMinChunk(settings, rangeLength, pieceLimit, hostCount = 4) {
      if (!meter.connectionBps) return settings.minChunkBytes;
      const target = Math.floor(meter.connectionBps * 0.6 / (64 * 1024)) * 64 * 1024;
      const spread = Math.ceil(rangeLength / Math.max(1, Math.min(Math.max(4, hostCount), pieceLimit)));
      return Math.max(settings.minChunkBytes, Math.min(1024 * 1024, target, spread));
    }

    // A second copy starts once a piece takes clearly longer than pieces have been
    // taking, instead of always waiting the full fixed delay.
  function hedgeDelayMs(settings, startup = false, bufferAhead = Infinity) {
    const measured = meter.pieceMs
        ? Math.max(250, Math.min(settings.hedgeDelayMs, Math.round(meter.pieceMs * 1.5)))
        : settings.hedgeDelayMs;
    let scale = startup ? HEDGE_STARTUP_DELAY_SCALE : 1;
    if (bufferAhead > HEDGE_BUFFER_SAFE_SECONDS) scale = Math.max(scale, 1.5);
    else if (bufferAhead > HEDGE_BUFFER_HEALTHY_SECONDS) scale = Math.max(scale, 1);
    else if (bufferAhead > HEDGE_BUFFER_LOW_SECONDS) scale = Math.min(scale, 0.75);
    else scale = Math.min(scale, 0.5);
    return Math.max(200, Math.min(settings.hedgeDelayMs * 1.5, Math.round(measured * scale)));
  }

    // Whether the second copy of a piece with a playback deadline should start now. Checked
    // every 50 ms once the first copy holds a connection (a copy of a request still queued
    // would only queue as well, and with its higher priority take the connection meant for
    // it). first: the first copy (when it started, bytes received, bytes asked for); the delay
    // counts from its start. copyBps: the measured speed of the copy's node, 0 when unknown.
    // - No data yet, or nothing new for a whole delay (stopped): copy.
    // - A deadline it meets with time to spare at its speed so far: no copy yet, the bandwidth
    //   goes to pieces needed sooner.
    // - The copy's node known to be clearly faster: copy.
    // - Slower than connections usually are: copy.
    // - On pace: a copy on a node known to be no faster only takes the next piece's connection
    //   and bandwidth; one on a node not measured yet is tried, as the chance of a faster one.
    //   A piece that will miss its deadline even so may spend one of the range's rescue slots
    //   on that node anyway: its measurement can be stale (a node that was slow a minute ago
    //   may have recovered), and waiting for the request to time out costs far more.
    function hedgeDue(first, delayMs, deadlineAt, copyBps, rescue) {
      const now = performance.now(), ran = now - first.startedAt;
      const got = first.recorder.bytes;
      if (got !== first.seenBytes) {
        first.seenBytes = got;
        first.seenAt = now;
      }
      if (ran < delayMs) return false;
      if (!got || now - first.seenAt >= delayMs) return true;
      const rate = got * 1000 / ran;
      if (now + Math.max(0, first.length - got) * 1000 / rate <= deadlineAt - HEDGE_SLACK_MS) return false;
      if (copyBps > rate * HEDGE_FASTER) return true;
      if (!(meter.connectionBps > 0) || rate < meter.connectionBps * HEDGE_PACE) return true;
      if (!(copyBps > 0)) return true;
      return now + Math.max(0, first.length - got) * 1000 / rate > deadlineAt
        && Boolean(rescue?.claimStale?.());
    }

    // When playback needs a range, as a clock time; Infinity when the caller did not say.
    // options.deadlineAt is that time, options.deadlineMs the time left; either can be a
    // function, read again at every check, so a new playback rate or position also moves the
    // deadline of pieces already on their way.
    function deadlineOf(options) {
      const read = (value, relative) => {
        const ms = Number(value);
        if (value == null || !Number.isFinite(ms)) return Infinity;
        return relative ? performance.now() + Math.max(0, ms) : ms;
      };
      const live = (value, relative) => () => {
        try { return read(value(), relative); } catch (_error) { return Infinity; }
      };
      if (typeof options.deadlineAt === "function") return live(options.deadlineAt, false);
      if (options.deadlineAt != null && Number.isFinite(Number(options.deadlineAt))) {
        const fixed = Number(options.deadlineAt);
        return () => fixed;
      }
      if (typeof options.deadlineMs === "function") return live(options.deadlineMs, true);
      const fixed = read(options.deadlineMs, true);
      return () => fixed;
    }

    // Only measured per-request progress can spend this bounded rescue budget. The second
    // budget is for pieces that will miss their deadline while their copy's node is measured
    // as no faster: that measurement can be stale, and a bounded number of such copies per
    // range is far cheaper than waiting for a timeout.
    function createEarlyHedge(limit, bufferAhead = Infinity, startup = false) {
      const holListeners = new Set();
      let holIndex = null;
      let holRequestedAt = 0;
      let holRemaining = MAX_HOL_RESCUES_PER_RANGE;
      const riskBudget = startup ? 1 : bufferAhead < HEDGE_BUFFER_LOW_SECONDS ? 2
        : bufferAhead < HEDGE_BUFFER_HEALTHY_SECONDS ? 1 : 0;
      let earlyRemaining = Math.min(MAX_EARLY_HEDGE_BUDGET_PER_RANGE, Math.max(1, limit + riskBudget));
      return {
        progressRemaining: earlyRemaining,
        claimProgress() {
          if (earlyRemaining <= 0) return false;
          earlyRemaining -= 1;
          this.progressRemaining = earlyRemaining;
          return true;
        },
        // At least one per range, even where no connection is held back (a single-piece
        // download): one request is much cheaper than waiting out a timeout.
        staleRemaining: earlyRemaining,
        claimStale() {
          if (earlyRemaining <= 0) return false;
          earlyRemaining -= 1;
          this.progressRemaining = earlyRemaining;
          this.staleRemaining = earlyRemaining;
          return true;
        },
        requestHol(index) {
          if (holRemaining <= 0) return false;
          holRemaining -= 1;
          holIndex = index;
          holRequestedAt = performance.now();
          diagnostics.holGapRescues += 1;
          for (const listener of holListeners) if (listener.index === index) listener.callback();
          return true;
        },
        subscribeHol(index, callback) {
          const entry = { index, callback };
          holListeners.add(entry);
          if (holIndex === index) callback();
          return () => holListeners.delete(entry);
        },
        resolveHol(index, expectedHedgeDelayMs) {
          if (holIndex !== index || !holRequestedAt) return;
          diagnostics.holGapSavedMs += Math.max(0, expectedHedgeDelayMs - (performance.now() - holRequestedAt));
          holIndex = null;
          holRequestedAt = 0;
        }
      };
    }

    async function readBody(response, controller, transferId, settings, received, expectedLength, report = onTransfer) {
      const assembly = received.assembly || (received.assembly = new core.PieceBuffer(expectedLength));
      const offset = Number(received.offset) || 0;
      if (assembly.expectedLength < offset + expectedLength) throw new RangeError("PieceBuffer 小于 Range 长度");
      if (!response.body?.getReader) {
        const bytes = await response.arrayBuffer();
        assembly.write(new Uint8Array(bytes), offset + received.bytes);
        received.bytes += bytes.byteLength;
        if (settings.autoConcurrency) autoConcurrency.activity();
        report({ phase: "progress", id: transferId, bytes: bytes.byteLength });
        if (received.bytes !== expectedLength) throw new RangeError(`响应长度不符：${received.bytes}/${expectedLength}`);
        return assembly.finish();
      }
      const reader = response.body.getReader();
      // Do not rely on fetch implementations to unblock read() after abort. A
      // pending reader must release its concurrency slot before a quality change.
      const cancelReader = () => { reader.cancel(controller.signal.reason).catch(() => {}); };
      controller.signal.addEventListener("abort", cancelReader, { once: true });
      if (controller.signal.aborted) cancelReader();
      let stallTimer = null;
      const armStall = () => {
        clearTimeout(stallTimer);
        stallTimer = setTimeout(() => controller.abort(new DOMException("CDN 子块停止传输", "TimeoutError")), settings.stallTimeoutMs);
      };
      armStall();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (controller.signal.aborted) throw abortError(controller.signal.reason);
          if (done) break;
          armStall();
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          assembly.write(chunk, offset + received.bytes);
          received.bytes += chunk.byteLength;
          if (settings.autoConcurrency) autoConcurrency.activity();
          report({ phase: "progress", id: transferId, bytes: chunk.byteLength });
        }
      } finally {
        clearTimeout(stallTimer);
        controller.signal.removeEventListener("abort", cancelReader);
        reader.releaseLock?.();
      }
      if (received.bytes !== expectedLength) throw new RangeError(`响应长度不符：${received.bytes}/${expectedLength}`);
      return assembly.finish();
    }

    // begin: called once the request has its connection slot, and returns what to ask for.
    // A copy that waited in the queue resumes from what the first copy has received by then,
    // not from what it had when the copy was queued.
    async function attempt(piece, url, signal, kind, resolver, priority = 0, begin = null,
      deadline = null, observeProgress = null, queueClass = QUEUE_CRITICAL, telemetry = null) {
      const settings = requestTimeouts(config(), kind);
      const deadlineAt = deadline ? deadline() : Infinity;
      const release = await semaphore.acquire(signal, priority, deadlineAt, queueClass,
        queueClass === QUEUE_ORDINARY && Number.isFinite(deadlineAt), deadline);
      // A slot granted to a request cancelled while it queued goes straight back.
      if (signal?.aborted) { release(); throw abortError(signal.reason); }
      let received = null;
      if (begin) {
        try {
          const plan = begin();
          piece = plan.part;
          received = plan.recorder;
        } catch (error) {
          release();
          throw error;
        }
      } else received = { bytes: 0, offset: 0, assembly: new core.PieceBuffer(piece.length) };
      const controller = new AbortController();
      const cancel = () => controller.abort(abortError(signal?.reason));
      if (signal?.aborted) cancel();
      else signal?.addEventListener("abort", cancel, { once: true });
      const firstByteTimer = setTimeout(() => controller.abort(new DOMException("CDN 首字节超时", "TimeoutError")), settings.firstByteTimeoutMs);
      const totalTimer = setTimeout(() => controller.abort(new DOMException("CDN 子块总耗时超限", "TimeoutError")), settings.attemptTimeoutMs);
      const startedAt = performance.now();
      const attemptId = ++attemptSequence;
      let attemptError = null;
      let attemptStatus = 0;
      let attemptFirstByteMs = null;
      const report = event => {
        const elapsedMs = Math.max(1, performance.now() - startedAt);
        const bps = received.bytes * 1000 / elapsedMs;
        const remaining = Math.max(0, piece.length - received.bytes);
        const payload = { ...event, receivedBytes: received.bytes, totalBytes: piece.length,
          bps, etaMs: bps > 0 ? Math.round(remaining * 1000 / bps) : null };
        observeProgress?.({ ...payload, elapsedMs });
        return onTransfer(payload);
      };
      if (telemetry?.probe) diagnostics.probeStarted += 1;
      if (telemetry?.isHedge) {
        diagnostics.hedgeStarted += 1;
        hedgeHostMetric(url, "start");
      }
      const transferId = report({ phase: "start", kind, totalBytes: piece.length, url,
        deadlineAt: Number.isFinite(deadlineAt) ? deadlineAt : null, ...(telemetry || {}) });
      try {
        const response = await nativeFetch(url, {
          method: "GET",
          headers: { Range: `bytes=${piece.start}-${piece.end}` },
          credentials: "omit",
          cache: "no-store",
          mode: "cors",
          referrer: root.location?.href,
          referrerPolicy: "strict-origin-when-cross-origin",
          priority: priority >= 100 ? "high" : "auto",
          signal: controller.signal
        });
        clearTimeout(firstByteTimer);
        const firstByteMs = Math.max(0, performance.now() - startedAt);
        attemptStatus = Number(response.status) || 0;
        attemptFirstByteMs = firstByteMs;
        if (response.status === 206) resolver.firstByte?.(url, firstByteMs);
        const contentRange = core.parseContentRange(response.headers.get("content-range"));
        if (response.status !== 206 || !contentRange || contentRange.start !== piece.start || contentRange.end !== piece.end) {
          // The status tells a refused signed address (4xx) apart from a node that is down.
          const rangeMismatch = response.status === 206;
          throw Object.assign(new Error(`Range 校验失败：HTTP ${response.status}`), { status: response.status, rangeMismatch });
        }
        const bytes = await readBody(response, controller, transferId, settings, received, piece.length, report);
        if (received.bytes !== piece.length) throw new Error(`子块长度不符：${received.bytes}/${piece.length}`);
        const elapsedMs = Math.max(1, performance.now() - startedAt);
        recordMeter(received.bytes, elapsedMs);
        // The node answered either way; only a large enough transfer says how fast it is.
        resolver.success(url, received.bytes >= SPEED_SAMPLE_MIN_BYTES ? received.bytes * 1000 / elapsedMs : 0, received.bytes);
        report({ phase: "done", id: transferId });
        return { bytes, total: contentRange.total, url, transferId };
      } catch (error) {
        attemptError = error || new Error("unknown");
        const canceled = error?.name === "AbortError";
        // A copy that lost the race was cut off, not broken, and what it had received by then
        // is a measurement of its node. Without it a slow node is never measured at all: its
        // pieces are always finished by a faster copy first, and an unmeasured node only ever
        // gets trial pieces.
        if (canceled && received.bytes >= SPEED_SAMPLE_MIN_BYTES && typeof resolver.sample === "function") {
          resolver.sample(url, received.bytes * 1000 / Math.max(1, performance.now() - startedAt));
        }
        // Received bytes tell a dead node (0 KiB) apart from a transfer that stalled midway.
        resolver.failure(url, error, received.bytes);
        if (settings.autoConcurrency) {
          if (error?.status === 412 || error?.status === 429) autoConcurrency.pushback(error.status);
          else if (!canceled && error?.name === "TimeoutError" && received.bytes === 0) autoConcurrency.slow();
        }
        report({ phase: canceled ? "cancel" : "error", id: transferId, error });
        throw error;
      } finally {
        clearTimeout(firstByteTimer);
        clearTimeout(totalTimer);
        // Invalid headers can reject before readBody obtains a reader. Stop that
        // response too, otherwise it keeps downloading after releasing the slot.
        controller.abort();
        signal?.removeEventListener("abort", cancel);
        release();
        if (attemptObserver) {
          try {
            attemptObserver(Object.freeze({
              generation: attemptGeneration,
              attempt: attemptId,
              kind: kind === "video" || kind === "audio" ? kind : "meta",
              role: telemetry?.probe ? "probe" : telemetry?.isHedge ? "hedge" : telemetry?.lastChanceOriginal ? "last_chance"
                : telemetry?.startupMeta ? "startup_meta" : telemetry?.retry ? "retry" : "primary",
              copyIndex: Number.isInteger(telemetry?.copyIndex) ? telemetry.copyIndex : 0,
              host: attemptHost(url),
              status: attemptStatus,
              outcome: attemptOutcome(attemptError),
              errorName: attemptError && typeof attemptError.name === "string" && !Number.isInteger(attemptError.status) ? attemptError.name.slice(0, 40) : "",
              bytes: received.bytes,
              pieceBytes: piece.length,
              firstByteMs: attemptFirstByteMs,
              elapsedMs: Math.max(0, performance.now() - startedAt)
            }));
          } catch (_error) {}
        }
      }
    }

    function pause(delayMs, signal) {
      return new Promise((resolve, reject) => {
        const timer = setTimeout(done, delayMs);
        function done() {
          signal?.removeEventListener("abort", canceled);
          resolve();
        }
        function canceled() {
          clearTimeout(timer);
          reject(abortError(signal.reason));
        }
        if (signal?.aborted) canceled();
        else signal?.addEventListener("abort", canceled, { once: true });
      });
    }

    // The first address stays the node this piece was assigned to by speed, so pieces still
    // spread over hosts; the advisor may only change which node a hedge copy or a retry goes
    // to next. Its answer is used only when it is exactly a reordering of what it was given.
    function adviseOrder(candidates, kind, pieceBytes) {
      if (!routeAdvisor || candidates.length < 3 || (kind !== "video" && kind !== "audio")) return candidates;
      const rest = candidates.slice(1);
      // The answer is copied once, inside the try, and only the copy is checked and used: an
      // answer that throws or changes while it is read keeps this file's order.
      let order = null;
      try {
        const answer = routeAdvisor(Object.freeze({
          generation: attemptGeneration, kind, pieceBytes, hosts: Object.freeze(rest.map(attemptHost))
        }));
        if (!Array.isArray(answer)) return candidates;
        order = Array.from(answer);
      } catch (_error) { return candidates; }
      if (order.length !== rest.length) return candidates;
      const seen = new Set();
      for (const index of order) {
        if (!Number.isInteger(index) || index < 0 || index >= rest.length || seen.has(index)) return candidates;
        seen.add(index);
      }
      return [candidates[0], ...order.map((index) => rest[index])];
    }

    function pieceCandidates(piece, resolver, preferredUrls, round, kind = "") {
      const preferred = Array.isArray(preferredUrls) ? preferredUrls : [];
      // The first preferred address is the node this piece was assigned to by speed;
      // only a retry round moves past it.
      const preferredOffset = preferred.length ? round % preferred.length : 0;
      const rotatedPreferred = preferred.slice(preferredOffset).concat(preferred.slice(0, preferredOffset));
      const rescue = (typeof resolver.rescueCandidates === "function" ? resolver.rescueCandidates() : resolver.ordered(piece.index))
        .filter((url) => !rotatedPreferred.includes(url));
      if (typeof resolver.speed === "function") {
        // The copies after the first go to the fastest known nodes, wherever they were
        // listed: a hedge that lands on the slowest node saves nothing.
        const useEct = typeof resolver.schedulingScore === "function"
          && (typeof resolver.usesSmartScheduling !== "function" || resolver.usesSmartScheduling());
        const rest = [...rotatedPreferred.slice(1), ...rescue]
          .sort((left, right) => {
            if (useEct) {
              return resolver.schedulingScore(right, piece.length, "media") - resolver.schedulingScore(left, piece.length, "media");
            }
            return resolver.speed(right) - resolver.speed(left);
          });
        const candidates = rotatedPreferred.length ? [rotatedPreferred[0], ...rest] : rest;
        for (const url of resolver.ordered(piece.index)) {
          if (!candidates.includes(url)) candidates.push(url);
        }
        return adviseOrder(candidates, kind, piece.length);
      }
      const candidates = [];
      const width = Math.max(rotatedPreferred.length, rescue.length);
      for (let index = 0; index < width; index += 1) {
        if (rotatedPreferred[index]) candidates.push(rotatedPreferred[index]);
        if (rescue[index]) candidates.push(rescue[index]);
      }
      for (const url of resolver.ordered(piece.index)) {
        if (!candidates.includes(url)) candidates.push(url);
      }
      return adviseOrder(candidates, kind, piece.length);
    }

    async function downloadPiece(piece, resolver, signal, kind, preferredUrls, startupMode = false, priority = 0,
      deadline = null, earlyHedge = null, lastChanceBudget = null, schedulingContext = null) {
      const hasDeadline = Boolean(deadline) && Number.isFinite(deadline());
      const deadlineNow = () => (deadline ? deadline() : Infinity);
      const settings = config();
      const allowed = (url) => typeof resolver.allows !== "function" || resolver.allows(url);
      const startup = startupMode === true || startupMode === "probe";
      const probe = startupMode === "probe";
      const readBufferAhead = () => {
        try {
          if (schedulingContext?.bufferAhead == null) return HEDGE_UNKNOWN_BUFFER_SECONDS;
          const value = typeof schedulingContext?.bufferAhead === "function" ? Number(schedulingContext.bufferAhead()) : Number(schedulingContext?.bufferAhead);
          return Number.isFinite(value) && value >= 0 ? value : HEDGE_UNKNOWN_BUFFER_SECONDS;
        } catch (_error) { return Infinity; }
      };
      const startedAt = performance.now();
      let lastError = null;
      const attemptedUrls = new Set();
      const releaseAssembly = (assembly, keep = null) => {
        if (assembly?.buffer && assembly !== keep) assembly.release();
        hedgeAssemblies.delete(assembly);
      };
      const setPrefix = (next) => {
        resumePrefixBytesLive = Math.max(0, resumePrefixBytesLive - (prefix?.bytes || 0) + (next?.bytes || 0));
        prefix = next;
      };
      const releasePrefix = () => {
        releaseAssembly(prefix?.assembly);
        setPrefix(null);
      };

      // The longest contiguous run of bytes fetched from the front of this piece so far.
      // A retry or a hedge copy asks only for what is still missing and splices the two
      // halves, instead of downloading the whole piece again. Every kept byte came out
      // of a response whose 206 Content-Range was verified against this piece.
      let prefix = null;
      const keepProgress = (base, recorder) => {
        const assembly = recorder?.assembly;
        const bytes = assembly?.validBytes || 0;
        if (assembly?.buffer && bytes > (prefix?.bytes || 0) && bytes < piece.length) {
          // The new assembly already contains the older prefix. Drop its wrapper now so a
          // retry does not retain two full-piece backing stores while only one is useful.
          releaseAssembly(prefix?.assembly, assembly);
          setPrefix({ bytes, assembly });
        }
      };
      const liveProgress = (context) => {
        if (!context) return null;
        const assembly = context.recorder?.assembly;
        return assembly?.buffer ? { bytes: assembly.validBytes, assembly } : null;
      };
      const releaseContexts = (contexts, keepAssembly = prefix?.assembly) => {
        for (const context of contexts) {
          const assembly = context?.recorder?.assembly;
          releaseAssembly(assembly, keepAssembly);
          // Resume copies a verified prefix into a fresh logical-piece assembly. Once this
          // copy settles, the original prefix must not stay live through context references.
          releaseAssembly(context?.base?.assembly, keepAssembly);
          if (context) { context.base = null; context.recorder = null; }
        }
      };

      // Failing a piece ends acceleration for the whole video, and the list can be as short as
      // one working address. One slow reply must not decide that, so the list is walked again
      // after a pause; node health and bans have changed by then, so it is rebuilt each time.
      for (let round = 0; round < PIECE_ROUNDS; round += 1) {
        if (round) {
          diagnostics.pieceRetryRounds += 1;
          if (performance.now() - startedAt > PIECE_RETRY_WINDOW_MS) break;
          try { await pause(Math.min(2000, 500 * (2 ** (round - 1))), signal); }
          catch (error) { releasePrefix(); throw error; }
        }
        const candidates = pieceCandidates(piece, resolver, preferredUrls, round, kind);
        const limit = Math.min(8, candidates.length);
        const batchWidth = probe ? limit : 2;
        const tried = new Set();
        while (tried.size < limit) {
          if (signal?.aborted) { releasePrefix(); throw abortError(signal.reason); }
          // A node banned while this piece was waiting is skipped, unless only banned nodes are left.
          const untried = candidates.filter((url) => !tried.has(url));
          const open = untried.filter(allowed);
          const pair = (open.length ? open : untried).slice(0, batchWidth);
          if (!pair.length) break;
          // Only the first copy of a piece's first pair is its first try; later pairs and rounds retry.
          const retryPair = round > 0 || tried.size > 0;
          pair.forEach((url) => { tried.add(url); attemptedUrls.add(url); });
          const controllers = pair.map(() => new AbortController());
          const cancelAll = () => controllers.forEach((controller) => controller.abort(abortError(signal?.reason)));
          if (signal?.aborted) cancelAll();
          else signal?.addEventListener("abort", cancelAll, { once: true });
          // A first copy that is refused at once (HTTP 403) should not leave the piece idle
          // for the rest of the hedge delay.
          let firstFailed = () => {};
          const firstFailure = new Promise((resolve) => { firstFailed = resolve; });
          let firstStartedAt = 0, deadlineDeficitSamples = 0, firstBecameStraggler = () => {};
          const firstStraggler = new Promise((resolve) => { firstBecameStraggler = resolve; });
          const observeFirst = event => {
            if (!hasDeadline || event.phase !== "progress" || !Number.isFinite(event.etaMs)) return;
            const deadlineAt = deadlineNow();
            const missesDeadline = Number.isFinite(deadlineAt)
              && event.etaMs >= Math.max(0, deadlineAt - performance.now());
            const slowerThanPeers = meter.connectionBps > 0 && event.bps < meter.connectionBps * 0.5
              && event.etaMs >= 500;
            const remainingToDeadline = deadlineAt - performance.now();
            deadlineDeficitSamples = Number.isFinite(deadlineAt)
              && event.etaMs - remainingToDeadline >= 250
              ? deadlineDeficitSamples + 1
              : 0;
            // A clearly slow node is rescued immediately. If the whole route is slow,
            // two consecutive deficit samples may spend the same one-per-range budget.
            if (Number.isFinite(deadlineAt)
              && ((missesDeadline && slowerThanPeers) || deadlineDeficitSamples >= 2)) {
              firstBecameStraggler();
            }
          };
          const contexts = [];
          const attempts = pair.map((url, pairIndex) => (async () => {
            if (pairIndex) await new Promise((resolve, reject) => {
              let timer = null, settled = false, earlyClaimed = false;
              let unsubscribeHol = () => {};
              const finish = (operation) => {
                if (settled) return;
                settled = true;
                if (timer) clearTimeout(timer);
                unsubscribeHol();
                controllers[pairIndex].signal.removeEventListener("abort", canceled);
                operation();
              };
              const measured = hedgeDelayMs(settings, startup, readBufferAhead());
              const delay = probe ? 0 : startup
                ? Math.min(hasDeadline ? 200 : 250, measured)
                : measured;
              const copyBps = () => (typeof resolver.speed === "function" ? resolver.speed(url) || 0 : 0);
              // A playback-deadline request decides once its first copy has a connection (see
              // hedgeDue); one without a deadline (compatibility mode, the desktop client)
              // keeps main's delay from the moment the piece asked, queue time included.
              const check = () => {
                if (settled) return;
                const dynamicDelay = probe ? delay : hedgeDelayMs(settings, startup, readBufferAhead());
                if (contexts[0] && hedgeDue(contexts[0], dynamicDelay, deadlineNow(), copyBps(), earlyHedge)) return finish(resolve);
                timer = setTimeout(check, 50);
              };
              if (hasDeadline && !probe) timer = setTimeout(check, 0);
              else timer = setTimeout(() => finish(resolve), delay);
              firstStraggler.then(() => {
                if (settled || probe || earlyClaimed || !earlyHedge?.claimProgress?.()) return;
                earlyClaimed = true;
                if (timer) clearTimeout(timer);
                const grace = Math.max(0, 250 - (performance.now() - firstStartedAt));
                timer = setTimeout(() => finish(resolve), grace);
              });
              firstFailure.then(() => finish(resolve));
              const canceled = () => {
                finish(() => reject(abortError(controllers[pairIndex].signal.reason)));
              };
              if (controllers[pairIndex].signal.aborted) canceled();
              else controllers[pairIndex].signal.addEventListener("abort", canceled, { once: true });
              unsubscribeHol = earlyHedge?.subscribeHol?.(piece.index, () => {
                if (settled || probe || earlyClaimed) return;
                earlyClaimed = true;
                finish(resolve);
              }) || (() => {});
            });
            // Resume from the longest prefix known when the request really starts: an earlier
            // failed attempt, or what the still-running first copy has received by then.
            let base = null;
            let recorder = null;
            const begin = () => {
              if (!pairIndex) firstStartedAt = performance.now();
              base = prefix && prefix.bytes >= RESUME_MIN_BYTES ? prefix : null;
              if (pairIndex) {
                const live = liveProgress(contexts[0]);
                if (live && live.bytes >= RESUME_MIN_BYTES && live.bytes > (base?.bytes || 0)) base = live;
              }
              if (base && base.bytes >= piece.length) base = null;
              if (base) {
                diagnostics.partialResumeAttempts += 1;
                diagnostics.partialResumeBytes += base.bytes;
              }
              const assembly = new core.PieceBuffer(piece.length);
              if (pairIndex) hedgeAssemblies.add(assembly);
              if (base) assembly.copyPrefixFrom(base.assembly, base.bytes);
              recorder = { bytes: 0, offset: base?.bytes || 0, assembly };
              const startedAt = performance.now();
              contexts[pairIndex] = { base, recorder, startedAt, seenBytes: 0, seenAt: startedAt, length: piece.length - (base?.bytes || 0) };
              return {
                recorder,
                part: base
                  ? { index: piece.index, start: piece.start + base.bytes, end: piece.end, length: piece.length - base.bytes }
                  : piece
              };
            };
            try {
              const result = await attempt(piece, url, controllers[pairIndex].signal, kind, resolver,
                priority + (pairIndex ? 20 : 0), begin, deadline, pairIndex ? null : observeFirst,
                probe ? QUEUE_CRITICAL : startup ? QUEUE_STARTUP : QUEUE_ORDINARY,
                probe ? { isHedge: false, copyIndex: pairIndex, probe: true }
                  : { isHedge: pairIndex > 0, copyIndex: pairIndex, retry: retryPair && pairIndex === 0 });
              const completed = result;
              // A winner's backing buffer is the logical piece. Drop every losing or
              // superseded assembly immediately after its request is aborted below.
              return { ...completed, copyIndex: pairIndex, isHedge: pairIndex > 0 && !probe };
            } catch (error) {
              keepProgress(base, recorder);
              if (!pairIndex) firstFailed();
              throw error;
            }
          })());
          try {
            const winner = await Promise.any(attempts);
            // A startup probe races several copies at once: its losers are probe losses,
            // not hedges, and say nothing about hedging.
            if (probe) {
              diagnostics.probeWon += 1;
              diagnostics.probeLost += contexts.filter(Boolean).length - 1;
            }
            const startedHedges = probe ? [] : contexts.slice(1).filter(Boolean);
            if (startedHedges.length) {
              if (winner.isHedge) {
                diagnostics.hedgeWon += 1;
                const winningContext = contexts[winner.copyIndex];
                diagnostics.hedgeBytesUseful += winningContext?.recorder.bytes || 0;
                hedgeHostMetric(winner.url, "win", winningContext?.recorder.bytes || 0);
                diagnostics.hedgeBytesWasted += Math.max(0,
                  (contexts[0]?.recorder.bytes || 0) - (winningContext?.base?.bytes || 0));
                if (hasDeadline) diagnostics.deadlineRescues += 1;
              } else {
                diagnostics.hedgeLost += startedHedges.length;
                startedHedges.forEach((context) => {
                  const index = contexts.indexOf(context);
                  hedgeHostMetric(pair[index], "loss", context.recorder.bytes);
                });
              }
              if (!winner.isHedge) diagnostics.hedgeBytesWasted += startedHedges.reduce((sum, context) => sum + context.recorder.bytes, 0);
            }
            controllers.forEach((controller) => {
              if (!controller.signal.aborted) controller.abort(new DOMException("并发副本已取消", "AbortError"));
            });
            if (settings.autoConcurrency) autoConcurrency.delivered(piece.length);
            releaseContexts(contexts, null);
            releasePrefix();
            return winner;
          } catch (aggregate) {
            lastError = aggregate?.errors?.at?.(-1) || aggregate;
            if (signal?.aborted) {
              if (probe) diagnostics.probeCanceled += contexts.filter(Boolean).length;
              else diagnostics.hedgeCanceled += contexts.slice(1).filter(Boolean).length;
              releaseContexts(contexts, null);
              releasePrefix();
              throw abortError(signal.reason);
            }
            if (probe) diagnostics.probeLost += contexts.filter(Boolean).length;
            else contexts.forEach((context, index) => {
              if (index === 0 || !context) return;
              diagnostics.hedgeLost += 1;
              diagnostics.hedgeBytesWasted += context.recorder.bytes;
              hedgeHostMetric(pair[index], "loss", context.recorder.bytes);
            });
            releaseContexts(contexts);
          } finally {
            signal?.removeEventListener("abort", cancelAll);
          }
        }
      }

      // A synthetic host can fail as a group for a short period. Spend one bounded final
      // attempt on the unmodified PlayURL address, resuming any verified prefix already read.
      if (!signal?.aborted && lastChanceBudget && !lastChanceBudget.used && typeof resolver.originalCandidates === "function") {
        const original = resolver.originalCandidates().find((url) => !attemptedUrls.has(url) && allowed(url));
        if (original) {
          lastChanceBudget.used = true;
          diagnostics.lastChanceOriginalAttempts += 1;
          let base = null;
          let recorder = null;
          const begin = () => {
            base = prefix && prefix.bytes >= RESUME_MIN_BYTES ? prefix : null;
            const assembly = new core.PieceBuffer(piece.length);
            if (base) assembly.copyPrefixFrom(base.assembly, base.bytes);
            recorder = { bytes: 0, offset: base?.bytes || 0, assembly };
            return {
              recorder,
              part: base
                ? { index: piece.index, start: piece.start + base.bytes, end: piece.end, length: piece.length - base.bytes }
                : piece
            };
          };
          try {
            const result = await attempt(piece, original, signal, kind, resolver, priority + 80, begin, deadline, null,
              QUEUE_CRITICAL, { lastChanceOriginal: true });
            diagnostics.lastChanceOriginalSuccesses += 1;
            if (settings.autoConcurrency) autoConcurrency.delivered(piece.length);
            releaseAssembly(base?.assembly);
            releasePrefix();
            return result;
          } catch (error) {
            diagnostics.lastChanceOriginalFailures += 1;
            keepProgress(base, recorder);
            releaseAssembly(recorder?.assembly, prefix?.assembly);
            releaseAssembly(base?.assembly, prefix?.assembly);
            recorder = null;
            base = null;
            lastError = error;
            if (signal?.aborted) {
              releasePrefix();
              throw abortError(signal.reason);
            }
          }
        }
      }
      releasePrefix();
      throw lastError || new Error("没有可用 CDN");
    }

    async function delayedAttempt(piece, url, delayMs, signal, kind, resolver, controller, priority = 0, recorder = null, candidateIndex = -1) {
      if (delayMs > 0) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          const canceled = () => {
            clearTimeout(timer);
            reject(abortError(controller.signal.reason));
          };
          if (controller.signal.aborted) canceled();
          else controller.signal.addEventListener("abort", canceled, { once: true });
        });
      }
      if (signal?.aborted) throw abortError(signal.reason);
      const begin = recorder ? () => ({ part: piece, recorder }) : null;
      if (candidateIndex >= 0) diagnostics.startupMetaAttempts += 1;
      try {
        return await attempt(piece, url, controller.signal, kind, resolver, priority, begin, null, null, QUEUE_CRITICAL,
          candidateIndex >= 0 ? { startupMeta: true, candidateIndex } : null);
      } catch (error) {
        if (candidateIndex >= 0 && error?.name !== "AbortError") diagnostics.startupMetaFailures += 1;
        throw error;
      }
    }

    async function startupAttempt(piece, candidates, resolver, options) {
      candidates = candidates.slice(0, MAX_STARTUP_RACE_CANDIDATES);
      const controllers = candidates.map(() => new AbortController());
      const progress = candidates.map(() => ({ bytes: 0, offset: 0, assembly: null }));
      const startedAt = performance.now();
      const cancelAll = () => controllers.forEach((controller) => {
        if (!controller.signal.aborted) controller.abort(abortError(options.signal?.reason));
      });
      if (options.signal?.aborted) cancelAll();
      else options.signal?.addEventListener("abort", cancelAll, { once: true });
      try {
        let winner;
        try {
          winner = await Promise.any(candidates.map((url, index) => delayedAttempt(
            piece,
            url,
            STARTUP_RACE_DELAYS_MS[index],
            options.signal,
            options.kind || "meta",
            resolver,
            controllers[index],
            220,
            progress[index],
            index
          )));
        } catch (aggregate) {
          if (options.signal?.aborted) throw abortError(options.signal.reason);
          throw aggregate?.errors?.at?.(-1) || aggregate;
        }
        const winnerIndex = candidates.indexOf(winner.url);
        const winnerHost = new URL(winner.url).hostname;
        const winnerLatencyMs = Math.max(0, Math.round(performance.now() - startedAt));
        const loserWastedBytes = progress.reduce((total, item, index) => total + (index === winnerIndex ? 0 : item.bytes), 0);
        diagnostics.startupMetaWins += 1;
        diagnostics.startupMetaWinnerHost = winnerHost;
        diagnostics.startupMetaWinnerLatencyMs = winnerLatencyMs;
        diagnostics.startupMetaLoserWastedBytes += loserWastedBytes;
        diagnostics.lastStartupMetaRace = { winnerHost, winnerLatencyMs, loserWastedBytes, candidateCount: candidates.length };
        controllers.forEach((controller) => {
          if (!controller.signal.aborted) controller.abort(new DOMException("并发副本已取消", "AbortError"));
        });
        return winner;
      } finally {
        for (const item of progress) {
          item.assembly?.release();
          item.assembly = null;
        }
        options.signal?.removeEventListener("abort", cancelAll);
      }
    }

    // Which address each piece tries first. The fastest node gets the most pieces, and a node
    // measured at under a twelfth of the best is left out entirely: a piece it starts has to
    // be rescued anyway. Its measurement goes stale after a while, and the resolver's
    // exploration slot then gives it, like any untested node, another try.
    let assignTurn = 0;
    // Trials are counted per resolver: the video and the audio track take turns on this
    // downloader, and one shared count could leave a track without a trial for good.
    const trialStates = new WeakMap();
    function assignPrimaries(urls, resolver, count) {
      if (!urls.length || count <= 0) return [];
      if (urls.length === 1) return new Array(count).fill(urls[0]);
      // Each range opens one node further on, so ranges in flight together do not all
      // send their first pieces to the same node.
      const turn = assignTurn;
      assignTurn = (assignTurn + 1) % 4096;
      const useEct = typeof resolver.schedulingScore === "function"
        && (typeof resolver.usesSmartScheduling !== "function" || resolver.usesSmartScheduling());
      const measure = useEct
        ? (url) => Math.max(0, Number(resolver.schedulingScore(url, 1024 * 1024, "media")) || 0)
        : typeof resolver.speed === "function" ? (url) => Math.max(0, Number(resolver.speed(url)) || 0) : () => 0;
      let known = urls.map(measure);
      const positive = known.filter((value) => value > 0);
      if (!positive.length) return Array.from({ length: count }, (_ignored, index) => urls[(index + turn) % urls.length]);
      const top = Math.max(...known);
      const eligible = urls.filter((_url, index) => !known[index] || known[index] >= top / 12);
      if (eligible.length && eligible.length < urls.length) {
        urls = eligible;
        known = urls.map(measure);
      }
      // A node without a measurement is a trial. It gets a piece or two from the end of the
      // range, which are needed last and may take longest, enough to measure it and cheap
      // when it turns out to be slow. With very few pieces there is none to spare.
      const unknown = urls.filter((_url, index) => !known[index]);
      let trials = Math.min(unknown.length * 2, Math.floor(count / 4));
      let trialState = trialStates.get(resolver);
      if (!trialState) trialStates.set(resolver, trialState = { waited: 0, cursor: 0 });
      // Small segments never have a piece to spare, and a node left out for being slow would
      // stay unmeasured for good. Every fourth such range gives up its last piece for a trial.
      if (!trials && unknown.length && count >= 2) {
        trialState.waited += 1;
        if (trialState.waited >= 4) trials = 1;
      }
      if (trials) trialState.waited = 0;
      if (unknown.length) {
        urls = urls.filter((_url, index) => known[index]);
        known = urls.map(measure);
        count -= trials;
      }
      const weights = known.map((value) => Math.max(value, top * 0.05));
      const total = weights.reduce((sum, value) => sum + value, 0);
      // Handed out in turns (smooth weighted round-robin), not in one block per node. The
      // pieces with the lowest numbers get the free connections first, and the player has
      // several segments in flight: with blocks, every segment's first pieces went to the
      // same node and the others sat idle.
      const primaries = [];
      const credit = weights.map(() => 0);
      const order = urls.map((_url, index) => (index + turn) % urls.length);
      for (let index = 0; index < count; index += 1) {
        let best = order[0];
        for (const urlIndex of order) {
          credit[urlIndex] += weights[urlIndex];
          if (credit[urlIndex] > credit[best]) best = urlIndex;
        }
        credit[best] -= total;
        primaries.push(urls[best]);
      }
      for (let index = 0; index < trials; index += 1) primaries.push(unknown[(index + trialState.cursor) % unknown.length]);
      trialState.cursor = (trialState.cursor + trials) % 4096;
      return primaries;
    }

    function preferredFor(primary, urls) {
      return primary ? [primary, ...urls.filter((url) => url !== primary)] : urls;
    }

    async function downloadStartupRange(range, resolver, options) {
      semaphore.setLimit(config().concurrency);
      const piece = { index: 0, start: range.start, end: range.end, length: range.length };
      const startedAt = performance.now();
      let lastError = null;
      // The addresses that just failed are backing off by the next round, so each round
      // moves on to the next three.
      for (let round = 0; round < PIECE_ROUNDS; round += 1) {
        if (round) {
          if (performance.now() - startedAt > PIECE_RETRY_WINDOW_MS) break;
          await pause(Math.min(2000, 500 * (2 ** (round - 1))), options.signal);
        }
        let candidates = (typeof resolver.startupCandidates === "function" ? resolver.startupCandidates() : resolver.urls())
          .filter((url, index, all) => all.indexOf(url) === index)
          .slice(0, MAX_STARTUP_RACE_CANDIDATES);
        if (!candidates.length && round) candidates = resolver.ordered(round).slice(0, MAX_STARTUP_RACE_CANDIDATES);
        if (!candidates.length) break;
        try {
          const winner = await startupAttempt(piece, candidates, resolver, options);
          return {
            bytes: winner.bytes,
            pieceCount: 1,
            total: winner.total || null,
            hosts: [new URL(winner.url).hostname]
          };
        } catch (error) {
          if (options.signal?.aborted) throw abortError(options.signal.reason);
          lastError = error;
        }
      }
      throw lastError || new Error("没有可用 CDN");
    }

    async function downloadStartupMediaRange(range, resolver, options, settings) {
      const effectiveConcurrency = settings.concurrency;
      semaphore.setLimit(effectiveConcurrency);
      const lastChanceBudget = { used: false };
      const candidateUrls = (typeof resolver.rangeCandidates === "function" ? resolver.rangeCandidates() : resolver.urls())
        .filter((url, index, all) => all.indexOf(url) === index);
      const headLength = Math.min(range.length, Math.max(64 * 1024, settings.minChunkBytes));
      const head = {
        index: 0,
        start: range.start,
        end: range.start + headLength - 1,
        length: headLength
      };
      let headResult = await downloadPiece(
        head,
        resolver,
        options.signal,
        options.kind || "media",
        candidateUrls,
        "probe",
        220,
        options.deadline,
        null,
        lastChanceBudget
      );
      const headMeta = { total: headResult.total, url: headResult.url };
      await options.onOrderedChunk(headResult.bytes, head, headResult.total);
      headResult = null;
      if (head.end >= range.end) {
        options.onStartupScheduled?.();
        return {
          bytes: null,
          byteLength: range.length,
          pieceCount: 1,
          streamed: true,
          total: headMeta.total || null,
          hosts: [new URL(headMeta.url).hostname]
        };
      }

      const rescueReserve = Math.max(1, Math.min(16, Math.ceil(effectiveConcurrency / 8)));
      const mediaBudget = Math.max(1, effectiveConcurrency - rescueReserve);
      const audioBudget = Math.max(1, Math.min(mediaBudget, Math.ceil(effectiveConcurrency / 8)));
      const pieceBudget = options.kind === "audio"
        ? audioBudget
        : Math.max(1, mediaBudget - audioBudget);
      const pieces = core.splitRange(
        head.end + 1,
        range.end,
        pieceBudget,
        adaptiveMinChunk(settings, range.end - head.end, pieceBudget, candidateUrls.length)
      ).map((piece, index) => ({ ...piece, index: index + 1 }));
      const readBufferAhead = () => {
        try {
          if (options.bufferAhead == null) return HEDGE_UNKNOWN_BUFFER_SECONDS;
          const value = typeof options.bufferAhead === "function" ? Number(options.bufferAhead()) : Number(options.bufferAhead);
          return Number.isFinite(value) && value >= 0 ? value : HEDGE_UNKNOWN_BUFFER_SECONDS;
        } catch (_error) { return Infinity; }
      };
      const earlyHedge = createEarlyHedge(rescueReserve, readBufferAhead(), true);
      const ordered = new Array(pieces.length);
      const accountedOutOfOrder = new Set();
      const capacityWaiters = new Set();
      const outOfOrderReservations = new Map();
      let nextOrderedIndex = 0;
      let appendingIndex = -1;
      let reservedOutOfOrderBytes = 0;
      let outOfOrderBytes = 0;
      const memoryWindow = { get bytes() { return outOfOrderBytes; } };
      outOfOrderMemoryWindows.add(memoryWindow);
      let holTriggered = false;
      let flushOperation = Promise.resolve();
      const wakeCapacityWaiters = () => {
        for (const wake of capacityWaiters) wake();
      };
      const releaseCapacity = (index) => {
        const bytes = outOfOrderReservations.get(index) || 0;
        if (!bytes) return;
        outOfOrderReservations.delete(index);
        reservedOutOfOrderBytes = Math.max(0, reservedOutOfOrderBytes - bytes);
        wakeCapacityWaiters();
      };
      const waitForCapacity = async (index, signal) => {
        while (index > nextOrderedIndex && reservedOutOfOrderBytes + pieces[index].length > OUT_OF_ORDER_BUFFER_SCHEDULE_LIMIT_BYTES) {
          await new Promise((resolve, reject) => {
            const wake = () => { capacityWaiters.delete(wake); signal?.removeEventListener("abort", cancel); resolve(); };
            const cancel = () => { capacityWaiters.delete(wake); reject(abortError(signal.reason)); };
            capacityWaiters.add(wake);
            if (signal?.aborted) cancel();
            else signal?.addEventListener("abort", cancel, { once: true });
          });
        }
        // Reserve before starting a request. Completed buffers and still-running pieces both
        // consume this budget, so a batch of fast later pieces cannot overshoot the cap while
        // the missing head piece is being rescued.
        if (index > nextOrderedIndex && !outOfOrderReservations.has(index)) {
          outOfOrderReservations.set(index, pieces[index].length);
          reservedOutOfOrderBytes += pieces[index].length;
        }
      };
      const observeOutOfOrder = (index, item) => {
        if (index <= nextOrderedIndex || index === appendingIndex) return;
        if (!accountedOutOfOrder.has(index)) {
          accountedOutOfOrder.add(index);
          outOfOrderBytes += item.bytes.byteLength;
        }
        // A previous append may still be resolving while this download completes. Find
        // the first true gap after it, otherwise a microtask race can spend the one rescue
        // on piece 0 even though piece 0 has already won and piece 1 is the real HOL gap.
        let gapIndex = nextOrderedIndex;
        if (gapIndex === appendingIndex) gapIndex += 1;
        while (ordered[gapIndex]) gapIndex += 1;
        const laterComplete = ordered.slice(gapIndex + 1).filter(Boolean).length;
        if (!holTriggered && (laterComplete >= OUT_OF_ORDER_RESCUE_PIECES || outOfOrderBytes >= OUT_OF_ORDER_RESCUE_THRESHOLD_BYTES)) {
          holTriggered = true;
          diagnostics.holGapEvents += 1;
          const missing = pieces[gapIndex];
          if (missing) earlyHedge.requestHol(missing.index);
        }
      };
      const flushOrdered = () => {
        flushOperation = flushOperation.then(async () => {
          while (ordered[nextOrderedIndex]) {
            const index = nextOrderedIndex;
            const item = ordered[index];
            appendingIndex = index;
            ordered[index] = null;
            await options.onOrderedChunk(item.bytes, pieces[index], item.total);
            if (accountedOutOfOrder.delete(index)) outOfOrderBytes = Math.max(0, outOfOrderBytes - item.bytes.byteLength);
            releaseCapacity(index);
            nextOrderedIndex += 1;
            appendingIndex = -1;
            wakeCapacityWaiters();
          }
        });
        return flushOperation;
      };
      // The probe measured at least its own winner, so the pieces spread over the nodes by
      // speed at once; the proven address stays each piece's first fallback. Only addresses
      // that have delivered carry the first segment: a node whose probe never finished would
      // otherwise get a share of it and hold up the start. The others stay available for
      // rescue, and later ranges try them.
      const measured = typeof resolver.speed === "function" ? (url) => resolver.speed(url) > 0 : () => false;
      const provenUrls = candidateUrls.filter((url) => url === headMeta.url || measured(url));
      const primaries = assignPrimaries(provenUrls.length ? provenUrls : [headMeta.url], resolver, pieces.length);
      const pendingPieces = pieces.map(async (piece, orderedIndex) => {
        await waitForCapacity(orderedIndex, options.signal);
        let result;
        try {
          result = await downloadPiece(
            piece,
            resolver,
            options.signal,
            options.kind || "media",
            preferredFor(primaries[orderedIndex], [headMeta.url, ...candidateUrls.filter((url) => url !== headMeta.url)]),
            true,
            120 - Math.min(30, piece.index),
          options.deadline,
          earlyHedge,
          lastChanceBudget,
          { bufferAhead: options.bufferAhead }
          );
        } catch (error) {
          releaseCapacity(orderedIndex);
          throw error;
        }
        ordered[orderedIndex] = result;
        earlyHedge.resolveHol(piece.index, hedgeDelayMs(settings, true, readBufferAhead()));
        observeOutOfOrder(orderedIndex, result);
        await flushOrdered();
        return { total: result.total, url: result.url };
      });
      options.onStartupScheduled?.();
      let allSettled = false;
      try {
        const results = await Promise.all(pendingPieces);
        allSettled = true;
        await flushOperation;
        const totals = [headMeta, ...results].map((item) => item.total).filter(Number.isSafeInteger);
        if (totals.length && totals.some((value) => value !== totals[0])) throw new Error("不同 CDN 返回的文件总长度不一致");
        return {
          bytes: null,
          byteLength: range.length,
          pieceCount: pieces.length + 1,
          streamed: true,
          total: totals[0] || null,
          hosts: [...new Set([headMeta, ...results].map((item) => new URL(item.url).hostname))]
        };
      } catch (error) {
        if (!allSettled) Promise.allSettled(pendingPieces).then(() => outOfOrderMemoryWindows.delete(memoryWindow));
        throw error;
      } finally { if (allSettled) outOfOrderMemoryWindows.delete(memoryWindow); }
    }

    async function downloadRange(range, resolver, options = {}) {
      const settings = config();
      if (options.kind === "meta") return downloadStartupRange(range, resolver, options);
      // One deadline for the whole range, resolved at its boundary: every piece, including work
      // scheduled after the startup probe, refers to the same playback instant.
      const deadline = deadlineOf(options);
      const parallel = options.parallel !== false;
      if (options.startup === true && parallel && typeof options.onOrderedChunk === "function") {
        return downloadStartupMediaRange(range, resolver, { ...options, deadline }, settings);
      }
      const preferredUrls = parallel && typeof resolver.rangeCandidates === "function"
        ? resolver.rangeCandidates()
        : resolver.urls();
      const globalConcurrency = parallel ? settings.concurrency : 1;
      const requestedConcurrency = Number.isFinite(Number(options.maxConcurrency))
        ? Math.max(1, Math.trunc(Number(options.maxConcurrency)))
        : globalConcurrency;
      const effectiveConcurrency = parallel ? Math.min(globalConcurrency, requestedConcurrency) : 1;
      // Fewer primary pieces than slots is not a hard-reserved connection: it gives a
      // stalled piece's hedge/retry room to start immediately while the other primaries run.
      semaphore.setLimit(globalConcurrency);
      const basePriority = Number.isFinite(Number(options.priority)) ? Number(options.priority) : 50;
      const rescueReserve = parallel && effectiveConcurrency >= 8
        ? Math.min(8, Math.max(1, Math.ceil(effectiveConcurrency / 8)))
        : 0;
      const pieceConcurrency = options.startup === true
        ? Math.max(1, Math.min(22, effectiveConcurrency))
        : Math.max(1, effectiveConcurrency - rescueReserve);
      const pieces = core.splitRange(
        range.start,
        range.end,
        pieceConcurrency,
        parallel ? adaptiveMinChunk(settings, range.length, pieceConcurrency, preferredUrls.length) : Number.MAX_SAFE_INTEGER
      );
      const primaries = parallel ? assignPrimaries(preferredUrls, resolver, pieces.length) : [];
      const readBufferAhead = () => {
        try {
          if (options.bufferAhead == null) return HEDGE_UNKNOWN_BUFFER_SECONDS;
          const value = typeof options.bufferAhead === "function" ? Number(options.bufferAhead()) : Number(options.bufferAhead);
          return Number.isFinite(value) && value >= 0 ? value : HEDGE_UNKNOWN_BUFFER_SECONDS;
        } catch (_error) { return Infinity; }
      };
      const earlyHedge = createEarlyHedge(rescueReserve, readBufferAhead(), options.startup === true);
      const lastChanceBudget = { used: false };
      const progressive = typeof options.onOrderedChunk === "function";
      const ordered = new Array(pieces.length);
      const accountedOutOfOrder = new Set();
      const capacityWaiters = new Set();
      const outOfOrderReservations = new Map();
      let nextOrderedIndex = 0;
      let appendingIndex = -1;
      let reservedOutOfOrderBytes = 0;
      let outOfOrderBytes = 0;
      const memoryWindow = progressive ? { get bytes() { return outOfOrderBytes; } } : null;
      if (memoryWindow) outOfOrderMemoryWindows.add(memoryWindow);
      let holTriggered = false;
      let flushOperation = Promise.resolve();
      const wakeCapacityWaiters = () => { for (const wake of capacityWaiters) wake(); };
      const releaseCapacity = (index) => {
        const bytes = outOfOrderReservations.get(index) || 0;
        if (!bytes) return;
        outOfOrderReservations.delete(index);
        reservedOutOfOrderBytes = Math.max(0, reservedOutOfOrderBytes - bytes);
        wakeCapacityWaiters();
      };
      const waitForCapacity = async (index, signal) => {
        while (progressive && index > nextOrderedIndex && reservedOutOfOrderBytes + pieces[index].length > OUT_OF_ORDER_BUFFER_SCHEDULE_LIMIT_BYTES) {
          await new Promise((resolve, reject) => {
            const wake = () => { capacityWaiters.delete(wake); signal?.removeEventListener("abort", cancel); resolve(); };
            const cancel = () => { capacityWaiters.delete(wake); reject(abortError(signal?.reason)); };
            capacityWaiters.add(wake);
            if (signal?.aborted) cancel();
            else signal?.addEventListener("abort", cancel, { once: true });
          });
        }
        if (progressive && index > nextOrderedIndex && !outOfOrderReservations.has(index)) {
          outOfOrderReservations.set(index, pieces[index].length);
          reservedOutOfOrderBytes += pieces[index].length;
        }
      };
      const observeOutOfOrder = (index, item) => {
        if (!progressive || index <= nextOrderedIndex || index === appendingIndex) return;
        if (!accountedOutOfOrder.has(index)) {
          accountedOutOfOrder.add(index);
          outOfOrderBytes += item.bytes.byteLength;
        }
        // ordered[] may complete out of order while the preceding SourceBuffer append is
        // still in flight. Skip that append when locating the gap so the rescue targets
        // the actual missing byte range.
        let gapIndex = nextOrderedIndex;
        if (gapIndex === appendingIndex) gapIndex += 1;
        while (ordered[gapIndex]) gapIndex += 1;
        const laterComplete = ordered.slice(gapIndex + 1).filter(Boolean).length;
        if (!holTriggered && (laterComplete >= OUT_OF_ORDER_RESCUE_PIECES || outOfOrderBytes >= OUT_OF_ORDER_RESCUE_THRESHOLD_BYTES)) {
          holTriggered = true;
          diagnostics.holGapEvents += 1;
          const missing = pieces[gapIndex];
          if (missing) earlyHedge.requestHol(missing.index);
        }
      };
      const flushOrdered = () => {
        flushOperation = flushOperation.then(async () => {
          while (ordered[nextOrderedIndex]) {
            const index = nextOrderedIndex;
            const item = ordered[index];
            appendingIndex = index;
            ordered[index] = null;
            await options.onOrderedChunk(item.bytes, pieces[index], item.total);
            if (accountedOutOfOrder.delete(index)) outOfOrderBytes = Math.max(0, outOfOrderBytes - item.bytes.byteLength);
            releaseCapacity(index);
            nextOrderedIndex += 1;
            appendingIndex = -1;
            wakeCapacityWaiters();
          }
        });
        return flushOperation;
      };
      const pendingPieces = pieces.map(async (piece) => {
        await waitForCapacity(piece.index, options.signal);
        let result;
        try {
          result = await downloadPiece(
            piece,
            resolver,
            options.signal,
            options.kind || "media",
            preferredFor(primaries[piece.index], preferredUrls),
            options.startup === true,
            basePriority - Math.min(20, piece.index),
            deadline,
            earlyHedge,
            lastChanceBudget,
            { bufferAhead: options.bufferAhead }
          );
        } catch (error) {
          releaseCapacity(piece.index);
          throw error;
        }
        if (progressive) {
          ordered[piece.index] = result;
          earlyHedge.resolveHol(piece.index, hedgeDelayMs(settings, options.startup === true, readBufferAhead()));
          observeOutOfOrder(piece.index, result);
          await flushOrdered();
          return { total: result.total, url: result.url };
        }
        return result;
      });
      let allSettled = false;
      try {
      const results = await Promise.all(pendingPieces);
      allSettled = true;
      if (progressive) await flushOperation;
      const totals = results.map((item) => item.total).filter(Number.isSafeInteger);
      if (totals.length && totals.some((value) => value !== totals[0])) throw new Error("不同 CDN 返回的文件总长度不一致");
      return {
        bytes: progressive ? null : core.concatChunks(results.map((item) => item.bytes), range.length),
        byteLength: range.length,
        pieceCount: pieces.length,
        streamed: progressive,
        total: totals[0] || null,
        hosts: [...new Set(results.map((item) => new URL(item.url).hostname))]
      };
      } catch (error) {
        if (!allSettled && memoryWindow) Promise.allSettled(pendingPieces).then(() => outOfOrderMemoryWindows.delete(memoryWindow));
        throw error;
      } finally { if (allSettled && memoryWindow) outOfOrderMemoryWindows.delete(memoryWindow); }
    }

    return Object.freeze({
      downloadRange,
      applySettings,
      getConcurrency: () => semaphore.limit,
      getDiagnostics: () => ({ ...diagnostics, hedgeHosts: [...hedgeHostMetrics.values()].map((item) => ({ ...item })),
        memory: {
          ...core.pieceBufferMemory(),
          resumePrefixBytes: resumePrefixBytesLive,
          hedgeLiveBytes: [...hedgeAssemblies].reduce((sum, assembly) => sum + (assembly?.buffer ? assembly.expectedLength : 0), 0),
          outOfOrderBytes: [...outOfOrderMemoryWindows].reduce((sum, window) => sum + window.bytes, 0)
        },
        lastStartupMetaRace: diagnostics.lastStartupMetaRace ? { ...diagnostics.lastStartupMetaRace } : null,
        active: semaphore.active, queued: semaphore.queue.length, concurrency: semaphore.limit, autoConcurrency: config().autoConcurrency ? autoConcurrency.status() : null })
    });
  }

  root.__BILI_IDM_DOWNLOADER_FACTORY__ = Object.freeze({ createDownloader, createAutoConcurrency, autoConcurrency, timeoutProfile: requestTimeouts, registerAttemptObserver, registerRouteAdvisor });
})(globalThis);

/* NOVA 0.7.3 transport observer and takeover advisor, fed by the downloader's attempt records */
(function installNovaFeatureFlags(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_FEATURE_FLAGS__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaFeatureFlagsModule() {
  "use strict";
  // Captured at load, at document-start: the flags are reachable from the page, and a page
  // script that later replaces Object.hasOwn or Object.freeze must not be able to change what
  // isEnabled answers, or make the flags object writable (0.7.3 review).
  const freeze = Object.freeze;
  const hasOwn = Object.hasOwn;

  const DEFAULT_FLAGS = freeze({
    n1RouteIntelligence: false,
    n2BufferForecast: false,
    n3StartupPolicy: false,
    n4RangePolicy: false,
    n5HedgeController: false,
    n6VerifiedCache: false,
    n7FlowPacer: false,
    n8AbrLab: false,
    n9Telemetry: false,
    shadowMode: false,
    controlledMode: false
  });
  const FLAG_NAMES = freeze(Object.keys(DEFAULT_FLAGS));

  function createFeatureFlags() {
    const values = { ...DEFAULT_FLAGS };

    function recomputeShadowMode() {
      values.shadowMode = values.n1RouteIntelligence || values.n2BufferForecast || values.n3StartupPolicy
        || values.n4RangePolicy || values.n5HedgeController || values.n7FlowPacer || values.n9Telemetry;
    }

    // Compared with ===, not looked up through a Set: the session's flags are reachable from the
    // page, and a page script that patched Set.prototype.has could otherwise name the takeover
    // switch here (0.7.3 review).
    function isShadowFlag(name) {
      return name === "n1RouteIntelligence" || name === "n2BufferForecast" || name === "n3StartupPolicy"
        || name === "n4RangePolicy" || name === "n5HedgeController" || name === "n7FlowPacer" || name === "n9Telemetry";
    }

    function setShadowFlag(name, enabled) {
      if (!isShadowFlag(name)) return false;
      values[name] = enabled === true;
      recomputeShadowMode();
      return true;
    }

    const setShadowRouteIntelligence = (enabled) => setShadowFlag("n1RouteIntelligence", enabled);
    const setShadowBufferForecast = (enabled) => setShadowFlag("n2BufferForecast", enabled);
    const setShadowStartupPolicy = (enabled) => setShadowFlag("n3StartupPolicy", enabled);
    const setShadowRangePolicy = (enabled) => setShadowFlag("n4RangePolicy", enabled);
    const setShadowHedgeController = (enabled) => setShadowFlag("n5HedgeController", enabled);
    const setShadowFlowPacer = (enabled) => setShadowFlag("n7FlowPacer", enabled);
    const enableShadowTelemetry = () => setShadowFlag("n9Telemetry", true);
    const disableShadowTelemetry = () => setShadowFlag("n9Telemetry", false);

    function set(name, enabled) {
      return setShadowFlag(name, enabled);
    }

    // The takeover switch (0.7.0). Only this explicit call turns it on: no shadow flag does.
    // While on, N1 orders the routes a piece tries after its first; every proposal is still
    // checked by the downloader, and anything it cannot use keeps BTR's own order.
    function setControlledMode(enabled) {
      values.controlledMode = enabled === true;
      return true;
    }

    return freeze({
      isEnabled(name) { return hasOwn(values, name) && values[name] === true; },
      set,
      setControlledMode,
      setShadowRouteIntelligence,
      setShadowBufferForecast,
      setShadowStartupPolicy,
      setShadowRangePolicy,
      setShadowHedgeController,
      setShadowFlowPacer,
      enableShadowTelemetry,
      disableShadowTelemetry,
      snapshot() { return freeze({ ...values }); }
    });
  }

  return freeze({ DEFAULT_FLAGS, FLAG_NAMES, createFeatureFlags });
});

(function installNovaTelemetry(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_TELEMETRY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaTelemetryModule() {
  "use strict";

  const MAX_BYTES = 10 * 1024 * 1024;
  const MAX_ENTRIES = 2000;
  const MAX_AGE_MS = 24 * 60 * 60 * 1000;
  const EVENT_TYPES = Object.freeze([
    "observer_attached", "observer_detached", "media_load_start", "data_ready", "data_loaded",
    "can_play", "play_requested", "playing", "paused", "rate_changed", "seek_started",
    "seek_completed", "stall_started", "stall_recovered", "media_ended", "media_error",
    "page_hidden", "page_visible", "first_frame_presented", "frame_telemetry_unsupported",
    "network_sample", "network_stalled", "playback_waiting", "stall_interrupted", "media_emptied"
  ]);
  const EVENT_TYPE_SET = new Set(EVENT_TYPES);
  const NETWORK_OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata", "unknown"]);
  const VISIBILITY = new Set(["visible", "hidden"]);
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function finiteRange(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function encodedBytes(text) {
    try { return new TextEncoder().encode(text).byteLength; }
    catch (_error) { return text.length * 2; }
  }

  function defaultClock() {
    try { return Number(globalThis.performance?.now?.()) || 0; }
    catch (_error) { return 0; }
  }

  function createTelemetry(options = {}) {
    const clock = typeof options.clock === "function" ? options.clock : defaultClock;
    const maxEntries = boundedInteger(options.maxEntries, MAX_ENTRIES, 1, MAX_ENTRIES);
    const maxBytes = boundedInteger(options.maxBytes, MAX_BYTES, 256, MAX_BYTES);
    const maxAgeMs = boundedInteger(options.maxAgeMs, MAX_AGE_MS, 1000, MAX_AGE_MS);
    let enabled = options.enabled === true;
    let sequence = 0;
    let storedBytes = 0;
    let startAt = 0;
    let lastNow = 0;
    let entries = new Array(maxEntries);
    let head = 0;
    let count = 0;

    function readNow() {
      let value;
      try { value = Number(clock()); } catch (_error) { value = lastNow; }
      if (!Number.isFinite(value)) value = lastNow;
      lastNow = Math.max(lastNow, value);
      return lastNow;
    }

    startAt = readNow();

    function dropFirst() {
      const entry = entries[head];
      entries[head] = undefined; // Release evicted event immediately.
      head = (head + 1) % maxEntries;
      count -= 1;
      storedBytes = Math.max(0, storedBytes - entry.bytes);
    }

    function prune(now) {
      while (count && now - entries[head].absoluteAt > maxAgeMs) dropFirst();
    }

    function orderedEvents() {
      const events = new Array(count);
      for (let index = 0; index < count; index += 1) events[index] = entries[(head + index) % maxEntries].event;
      return events;
    }

    function copyAllowedFields(input, event) {
      const readyState = finiteRange(input.readyState, 0, 4);
      if (readyState !== null && Number.isInteger(readyState)) event.ready_state = readyState;

      const networkState = finiteRange(input.networkState, 0, 3);
      if (networkState !== null && Number.isInteger(networkState)) event.network_state = networkState;

      const bufferAhead = finiteRange(input.bufferAheadSeconds, 0, 3600);
      if (bufferAhead !== null) event.buffer_ahead_seconds = Math.round(bufferAhead * 1000) / 1000;

      const playbackRate = finiteRange(input.playbackRate, 0.0625, 16);
      if (playbackRate !== null) event.playback_rate = Math.round(playbackRate * 1000) / 1000;

      const duration = finiteRange(input.durationMs, 0, MAX_AGE_MS);
      if (duration !== null) event.duration_ms = Math.round(duration * 1000) / 1000;

      if (typeof input.paused === "boolean") event.paused = input.paused;
      if (VISIBILITY.has(input.visibilityState)) event.visibility = input.visibilityState;

      if (input.type === "network_sample") {
        if (input.provenance !== "actual_request" || typeof input.routeId !== "string" || !ROUTE_ID.test(input.routeId)) return false;
        if (!REQUEST_CLASSES.has(input.requestClass) || !NETWORK_OUTCOMES.has(input.outcome)) return false;
        event.source = "actual_request";
        event.route_id = input.routeId;
        event.request_class = input.requestClass;
        event.outcome = input.outcome;
        const status = finiteRange(input.status, 100, 599);
        if (status !== null && Number.isInteger(status)) event.http_status = status;
        const bytes = finiteRange(input.bytes, 0, Number.MAX_SAFE_INTEGER);
        if (bytes !== null) event.bytes = Math.trunc(bytes);
      }
      return true;
    }

    function record(input) {
      if (!enabled || !input || typeof input !== "object") return false;
      try {
        const type = input.type;
        if (!EVENT_TYPE_SET.has(type)) return false;
        const event = {
          schema_version: 1,
          sequence: sequence + 1,
          at_ms: 0,
          type
        };
        // Validate and copy the complete candidate before mutating the retained ring.
        if (!copyAllowedFields(input, event)) return false;
        const now = readNow();
        event.at_ms = Math.round(Math.max(0, now - startAt) * 1000) / 1000;
        const json = JSON.stringify(event);
        const bytes = encodedBytes(json);
        if (bytes > maxBytes) return false;
        prune(now);
        while (count && (count >= maxEntries || storedBytes + bytes > maxBytes)) dropFirst();
        sequence += 1;
        entries[(head + count) % maxEntries] = { absoluteAt: now, event: Object.freeze(event), bytes };
        count += 1;
        storedBytes += bytes;
        return true;
      } catch (_error) {
        return false;
      }
    }

    function clear() {
      entries = new Array(maxEntries);
      head = 0;
      count = 0;
      storedBytes = 0;
      sequence = 0;
      startAt = readNow();
    }

    function snapshot() {
      prune(readNow());
      return Object.freeze({
        enabled,
        eventCount: count,
        estimatedBytes: storedBytes,
        maxEntries,
        maxBytes,
        maxAgeMs,
        events: Object.freeze(orderedEvents())
      });
    }

    function exportJSONL() {
      prune(readNow());
      return orderedEvents().map((event) => JSON.stringify(event)).join("\n");
    }

    return Object.freeze({
      setEnabled(value) { enabled = value === true; return enabled; },
      isEnabled() { return enabled; },
      record,
      clear,
      snapshot,
      exportJSONL
    });
  }

  return Object.freeze({ MAX_BYTES, MAX_ENTRIES, MAX_AGE_MS, EVENT_TYPES, createTelemetry });
});

(function installNovaRouteIntelligence(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_ROUTE_INTELLIGENCE__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaRouteIntelligenceModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n1-range-0.3.0";
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata"]);
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g", "unknown"]);
  const OUTCOMES = new Set([
    "primary_success", "primary_failure", "backup_success", "backup_failure", "hedge_race_win", "serial_failover",
    "cancelled_race", "partial_bytes", "latency_sample", "http_refused", "rate_limited"
  ]);
  const PRIOR_ALPHA = 8;
  const PRIOR_BETA = 2;
  const BACKUP_ROLES = new Set(["hedge", "probe", "retry", "last_chance"]);
  const MIN_BODY_SAMPLE_BYTES = 48 * 1024; // Same transfer-size floor as the downloader's speed meter.

  function finite(value, min, max) {
    if (typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function clampUnit(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0.5;
    return Math.max(Number.EPSILON, Math.min(1 - Number.EPSILON, number));
  }

  function createRandomSource(source) {
    return typeof source === "function" ? source : Math.random;
  }

  function sampleNormal(random) {
    const first = clampUnit(random());
    const second = clampUnit(random());
    return Math.sqrt(-2 * Math.log(first)) * Math.cos(2 * Math.PI * second);
  }

  function sampleGamma(shape, random) {
    if (!(shape > 0) || !Number.isFinite(shape)) return 1;
    if (shape < 1) return sampleGamma(shape + 1, random) * Math.pow(clampUnit(random()), 1 / shape);

    const d = shape - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const normal = sampleNormal(random);
      const base = 1 + c * normal;
      if (base <= 0) continue;
      const cube = base * base * base;
      const uniform = clampUnit(random());
      if (uniform < 1 - 0.0331 * normal ** 4
        || Math.log(uniform) < 0.5 * normal * normal + d * (1 - cube + Math.log(cube))) {
        return d * cube;
      }
    }
    return shape;
  }

  function sampleBeta(alpha, beta, random) {
    const left = sampleGamma(alpha, random);
    const right = sampleGamma(beta, random);
    const sum = left + right;
    return Number.isFinite(sum) && sum > 0 ? left / sum : alpha / (alpha + beta);
  }

  function createRouteIntelligence({
    clock = defaultClock,
    random = Math.random,
    enabled = false,
    ttlMs = 15 * 60 * 1000,
    maxRecords = 256,
    minSamples = 3,
    proposalTtlMs = 5000,
    explorationBufferFloorSeconds = 8
  } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const rng = createRandomSource(random);
    const maxAge = boundedInteger(ttlMs, 15 * 60 * 1000, 1000, 24 * 60 * 60 * 1000);
    const recordLimit = boundedInteger(maxRecords, 256, 8, 2048);
    const requiredSamples = boundedInteger(minSamples, 3, 1, 100);
    const proposalAge = boundedInteger(proposalTtlMs, 5000, 100, 30000);
    const explorationFloor = finite(explorationBufferFloorSeconds, 0, 600) ?? 8;
    const records = new Map();
    let activeGeneration = null;
    let isEnabled = enabled === true;

    function recordKey(routeId, requestClass, ect) {
      return `${routeId}|${requestClass}|${ect}`;
    }

    function prune(at = now()) {
      for (const [key, record] of records) {
        if (at - record.lastMeasuredAt >= maxAge) records.delete(key);
      }
      while (records.size > recordLimit) records.delete(records.keys().next().value);
    }

    function getRecord(routeId, requestClass, ect, at) {
      const key = recordKey(routeId, requestClass, ect);
      const old = records.get(key) || {
        routeId,
        requestClass,
        ect,
        alpha: PRIOR_ALPHA,
        beta: PRIOR_BETA,
        eligibleSamples: 0,
        primarySuccesses: 0,
        primaryFailures: 0,
        backupSuccesses: 0,
        backupFailures: 0,
        hedgeRaceWins: 0,
        serialFailovers: 0,
        cancelledRaces: 0,
        partialBytes: 0,
        httpRefusals: 0,
        rateLimited: 0,
        ttfbEwmaMs: null,
        jitterEwmaMs: 0,
        goodputEwmaBps: null,
        lastGoodputAt: null,
        lastTtfbMs: null,
        lastMeasuredAt: at
      };
      records.delete(key);
      records.set(key, old);
      return old;
    }

    function updateLatency(record, sample, at, fullSuccess) {
      const ttfbMs = finite(sample.ttfbMs, 0, 120000);
      const durationMs = finite(sample.durationMs, 0, 24 * 60 * 60 * 1000);
      if (ttfbMs !== null && durationMs !== null && ttfbMs > durationMs) return;
      if (ttfbMs !== null) {
        if (record.lastTtfbMs !== null) {
          const delta = Math.abs(ttfbMs - record.lastTtfbMs);
          record.jitterEwmaMs = record.eligibleSamples === 0
            ? delta
            : record.jitterEwmaMs * 0.75 + delta * 0.25;
        }
        record.ttfbEwmaMs = record.ttfbEwmaMs === null
          ? ttfbMs
          : record.ttfbEwmaMs * 0.7 + ttfbMs * 0.3;
        record.lastTtfbMs = ttfbMs;
      }

      // The downloader timestamps response headers. Its elapsedMs includes that latency.
      // A resumed attempt reports only its own Range bytes. Tiny tails, missing headers
      // and sub-millisecond body intervals do not establish sustainable throughput.
      const bytes = finite(sample.bytes, MIN_BODY_SAMPLE_BYTES, 2 ** 31);
      const bodyMs = ttfbMs !== null && durationMs !== null ? durationMs - ttfbMs : 0;
      const measuredGoodput = finite(sample.goodputBytesPerSecond, 1, 2 ** 31)
        ?? (bytes !== null && bodyMs >= 1 ? finite(bytes * 1000 / bodyMs, 1, 2 ** 31) : null);
      if (fullSuccess && measuredGoodput !== null) {
        record.goodputEwmaBps = record.lastGoodputAt === null || at - record.lastGoodputAt >= maxAge
          ? measuredGoodput
          : record.goodputEwmaBps * 0.65 + measuredGoodput * 0.35;
        record.lastGoodputAt = at;
      }
      record.lastMeasuredAt = at;
    }

    function beginSession(generation) {
      const value = finite(generation, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (activeGeneration !== value) records.clear();
      activeGeneration = value;
      return true;
    }

    function recordSample(sample) {
      if (!isEnabled) return false;
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      if (!sample || sample.provenance !== "actual_request") return false;
      if (activeGeneration === null || sample.sessionGeneration !== activeGeneration) return false;
      if (typeof sample.routeId !== "string" || typeof sample.requestClass !== "string"
        || typeof sample.ect !== "string" || typeof sample.outcome !== "string") return false;
      const routeId = sample.routeId;
      const requestClass = sample.requestClass;
      const ect = sample.ect;
      const outcome = sample.outcome;
      if (!ROUTE_ID.test(routeId) || !REQUEST_CLASSES.has(requestClass) || !ECTS.has(ect) || !OUTCOMES.has(outcome)) return false;
      if (at === null) return false;

      const measuredStatus = sample.httpStatus === undefined || sample.httpStatus === null
        ? 0
        : finite(sample.httpStatus, 0, 599);
      if (measuredStatus === null || !Number.isInteger(measuredStatus)) return false;
      const status = measuredStatus;
      const isFailure = outcome === "primary_failure" || outcome === "backup_failure";
      const isSuccess = outcome === "primary_success" || outcome === "backup_success";
      if ((outcome === "backup_failure" || outcome === "backup_success") && !BACKUP_ROLES.has(sample.role)) return false;
      if (outcome === "backup_success" && (status !== 206 || !Number.isSafeInteger(sample.bytes)
        || sample.bytes <= 0 || sample.bytes > 2 ** 31 || sample.bytes !== sample.pieceBytes)) return false;

      // Keep the public N1 API fail-closed: callers cannot turn a refusal, generic
      // abort, or unsupported error into Bayesian route failure by choosing a label.
      if (status === 429 ? outcome !== "rate_limited" : outcome === "rate_limited") return false;
      if (status >= 400 && status < 500 && status !== 429 && outcome !== "http_refused") return false;
      if (outcome === "http_refused" && !(status >= 400 && status < 500 && status !== 429)) return false;
      if (status >= 500 && status <= 599
        && (!isFailure || sample.failureClass !== "http_5xx" || sample.failureEvidence !== "http_status")) return false;
      if (isSuccess && !(status >= 200 && status < 300)) return false;
      if (outcome === "cancelled_race") {
        const winnerCopyIndex = sample.winnerCopyIndex;
        const cancelledCopyIndex = sample.cancelledCopyIndex;
        const copyIndex = sample.copyIndex;
        const hasWinnerEvidence = sample.raceProvenance === "baseline_winner_observed"
          && sample.winnerOutcome === "success"
          && Number.isInteger(winnerCopyIndex) && winnerCopyIndex >= 0
          && sample.isHedge === true
          && Number.isInteger(copyIndex) && copyIndex > 0
          && Number.isInteger(cancelledCopyIndex) && cancelledCopyIndex === copyIndex
          && cancelledCopyIndex !== winnerCopyIndex;
        if (status !== 0 || sample.errorName !== "AbortError" || !hasWinnerEvidence) return false;
      }
      if (isFailure) {
        const failureClass = sample.failureClass;
        const hasTimeoutEvidence = failureClass === "timeout" && status === 0
          && sample.failureEvidence === "timeout_error" && sample.errorName === "TimeoutError";
        const hasNetworkEvidence = failureClass === "network" && status === 0
          && sample.failureEvidence === "fetch_rejection" && sample.errorName === "TypeError";
        const hasHttpEvidence = failureClass === "http_5xx" && status >= 500 && status <= 599
          && sample.failureEvidence === "http_status";
        if (!hasTimeoutEvidence && !hasNetworkEvidence && !hasHttpEvidence) return false;
      }

      const record = getRecord(routeId, requestClass, ect, at);
      record.lastMeasuredAt = at;
      if (status === 429) {
        record.rateLimited += 1;
      } else if ((status >= 400 && status < 500) || outcome === "http_refused") {
        record.httpRefusals += 1;
      } else if (outcome === "hedge_race_win") {
        record.hedgeRaceWins += 1;
      } else if (outcome === "serial_failover") {
        record.serialFailovers += 1;
      } else if (outcome === "cancelled_race") {
        record.cancelledRaces += 1;
      } else if (outcome === "partial_bytes") {
        record.partialBytes += 1;
      } else if (isSuccess) {
        record.alpha += 1;
        if (outcome === "primary_success") record.primarySuccesses += 1;
        else record.backupSuccesses += 1;
        record.eligibleSamples += 1;
        updateLatency(record, sample, at, true);
      } else if (isFailure) {
        record.beta += 1;
        if (outcome === "primary_failure") record.primaryFailures += 1;
        else record.backupFailures += 1;
        record.eligibleSamples += 1;
        record.lastMeasuredAt = at;
      } else if (outcome === "latency_sample") {
        updateLatency(record, sample, at, false);
      }

      prune(at);
      return true;
    }

    function fallbackProposal({ baseline, generation, at, mode, reason }) {
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(generation) ? generation : null,
        orderedApprovedRouteIds: Object.freeze([...baseline]),
        predictedCompletionMs: null,
        confidence: 0,
        confidenceKind: "uncalibrated_sample_support",
        explorationRouteId: null,
        reasonCodes: Object.freeze([mode === "shadow" ? "n1.shadow_only" : "n1.backup_advice", "n1.baseline_ect_fallback", reason]),
        expiryMonotonicMs: (at ?? 0) + proposalAge,
        fallback: "BASELINE_ECT",
        mode
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const generation = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const rawApproved = Array.isArray(context.approvedRouteIds) ? context.approvedRouteIds : [];
      const approved = [...new Set(rawApproved.map((id) => String(id || "")))].filter((id) => ROUTE_ID.test(id)).slice(0, 16);
      const rawBaseline = Array.isArray(context.baselineEctRouteIds) ? context.baselineEctRouteIds : approved;
      const approvedSet = new Set(approved);
      const baseline = [...new Set([...rawBaseline, ...approved].map((id) => String(id || "")))].filter((id) => approvedSet.has(id));
      const requestClass = String(context.requestClass || "");
      const ect = String(context.ect || "");
      const expectedBytes = finite(context.expectedBytes, 1, 2 ** 31);
      const bufferAheadSeconds = finite(context.bufferAheadSeconds, 0, 3600);
      const mode = context.backupAdvice === true ? "backup_advice" : "shadow";
      const keep = reason => fallbackProposal({ baseline, generation, at, mode, reason });

      prune(at ?? 0);
      if (!isEnabled) return keep("n1.flag_off");
      if (at === null || generation === null || !Number.isInteger(generation) || generation !== activeGeneration) {
        return keep("n1.stale_or_invalid_generation");
      }
      if (approved.length === 0 || baseline.length === 0 || !REQUEST_CLASSES.has(requestClass)
        || !ECTS.has(ect) || expectedBytes === null || bufferAheadSeconds === null) {
        return keep("n1.missing_or_invalid_context");
      }

      const routeRecords = new Map();
      let eligibleCount = 0;
      for (const routeId of approved) {
        const record = records.get(recordKey(routeId, requestClass, ect)) || null;
        routeRecords.set(routeId, record);
        eligibleCount += record?.eligibleSamples || 0;
      }
      if (eligibleCount < requiredSamples) {
        return keep("n1.cold_start_or_insufficient_samples");
      }

      const scoreByRoute = new Map();
      const completionByRoute = new Map();
      for (const routeId of approved) {
        const record = routeRecords.get(routeId);
        if (!record || record.eligibleSamples < requiredSamples) continue;
        if (record.primarySuccesses + record.backupSuccesses === 0) {
          scoreByRoute.set(routeId, -Infinity); // Repeated failure may demote, never promote.
          continue;
        }
        if (record.ttfbEwmaMs === null || record.lastGoodputAt === null || at - record.lastGoodputAt >= maxAge) continue;
        const sampledReliability = sampleBeta(record.alpha, record.beta, rng);
        const ttfbMs = record.ttfbEwmaMs;
        const goodput = record.goodputEwmaBps;
        const completionMs = ttfbMs + (expectedBytes / goodput) * 1000 + record.jitterEwmaMs * 2;
        const reliability = Math.max(0.01, Math.min(0.999, sampledReliability));
        const score = Math.log(reliability) - Math.log(Math.max(1, completionMs));
        if (Number.isFinite(score) && Number.isFinite(completionMs)) {
          scoreByRoute.set(routeId, score);
          completionByRoute.set(routeId, completionMs);
        }
      }
      if (completionByRoute.size === 0) {
        return keep("n1.model_unavailable");
      }

      // Cold entries are barriers: moving a measured route across one would rank a pair
      // without comparable evidence. Within a measured run ties retain baseline order.
      const ranked = [...baseline];
      for (let start = 0; start < ranked.length;) {
        if (!scoreByRoute.has(ranked[start])) { start += 1; continue; }
        let end = start + 1;
        while (end < ranked.length && scoreByRoute.has(ranked[end])) end += 1;
        const ordered = ranked.slice(start, end).sort((left, right) => {
          const a = scoreByRoute.get(left), b = scoreByRoute.get(right);
          return a === b ? 0 : b - a;
        });
        ranked.splice(start, ordered.length, ...ordered);
        start = end;
      }

      let explorationRouteId = null;
      if (mode === "shadow" && context.allowExploration === true && bufferAheadSeconds >= explorationFloor && ranked.length > 1) {
        const verifiedPrimary = ranked[0];
        const coldRoute = completionByRoute.has(verifiedPrimary)
          && baseline.find((id) => id !== verifiedPrimary && !routeRecords.get(id));
        if (coldRoute) {
          explorationRouteId = coldRoute;
          ranked.splice(ranked.indexOf(coldRoute), 1);
          ranked.splice(1, 0, coldRoute);
        }
      }

      const support = Math.min(1, eligibleCount / (approved.length * requiredSamples));
      const reasonCodes = [mode === "shadow" ? "n1.shadow_only" : "n1.backup_advice", "n1.thompson_sample_frozen_per_round", "n1.confidence_uncalibrated"];
      if (explorationRouteId) reasonCodes.push("n1.one_bounded_exploration_slot");
      if (bufferAheadSeconds < explorationFloor) reasonCodes.push("n1.exploration_suppressed_low_buffer");

      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: generation,
        orderedApprovedRouteIds: Object.freeze(ranked),
        predictedCompletionMs: completionByRoute.get(ranked[0]) ?? null,
        confidence: support,
        confidenceKind: "uncalibrated_sample_support",
        explorationRouteId,
        reasonCodes: Object.freeze(reasonCodes),
        expiryMonotonicMs: at + proposalAge,
        fallback: "BASELINE_ECT",
        mode
      });
    }

    function snapshot() {
      prune();
      return Object.freeze({
        enabled: isEnabled,
        sessionGeneration: activeGeneration,
        recordCount: records.size,
        records: Object.freeze([...records.values()].map((record) => Object.freeze({ ...record })))
      });
    }

    return Object.freeze({
      beginSession,
      recordSample,
      propose,
      setEnabled(value) {
        isEnabled = value === true;
        if (!isEnabled) records.clear();
        return isEnabled;
      },
      clear() { records.clear(); },
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, createRouteIntelligence });
});

(function installNovaBufferForecaster(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_BUFFER_FORECASTER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaBufferForecasterModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n2-buffer-0.3.1";
  const REQUEST_CLASSES = new Set(["audio", "video"]);
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g", "unknown"]);
  const MAX_RANGES = 64;
  const RANGE_JOIN_EPSILON = 0.05;

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function boundedInteger(value, fallback, min, max) {
    const number = Math.trunc(Number(value));
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function normalizeRanges(ranges) {
    if (!Array.isArray(ranges) || ranges.length > MAX_RANGES) return null;
    const intervals = [];
    for (const range of ranges) {
      const start = Array.isArray(range) ? finite(range[0], 0, 1e9) : finite(range?.start, 0, 1e9);
      const end = Array.isArray(range) ? finite(range[1], 0, 1e9) : finite(range?.end, 0, 1e9);
      if (start === null || end === null || end < start) return null;
      intervals.push([start, end]);
    }
    intervals.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    return mergeRanges(intervals);
  }

  function mergeRanges(intervals) {
    const merged = [];
    for (const [start, end] of intervals) {
      const last = merged.at(-1);
      if (last && start <= last[1] + RANGE_JOIN_EPSILON) last[1] = Math.max(last[1], end);
      else merged.push([start, end]);
    }
    return merged;
  }

  function intersectionRanges(left, right) {
    const intersections = [];
    let leftIndex = 0;
    let rightIndex = 0;
    while (leftIndex < left.length && rightIndex < right.length) {
      const start = Math.max(left[leftIndex][0], right[rightIndex][0]);
      const end = Math.min(left[leftIndex][1], right[rightIndex][1]);
      if (end >= start) intersections.push([start, end]);
      if (left[leftIndex][1] < right[rightIndex][1]) leftIndex += 1;
      else rightIndex += 1;
    }
    return mergeRanges(intersections);
  }

  function commonPlayableCoverageSeconds({ audioRanges, videoRanges, positionSeconds } = {}) {
    const position = finite(positionSeconds, 0, 1e9);
    const audio = normalizeRanges(audioRanges);
    const video = normalizeRanges(videoRanges);
    if (position === null || audio === null || video === null) return null;
    const common = intersectionRanges(audio, video);
    for (const [start, end] of common) {
      if (start <= position + RANGE_JOIN_EPSILON && end >= position - RANGE_JOIN_EPSILON) {
        return Math.max(0, end - position);
      }
    }
    return 0;
  }

  function wilsonHalfWidth(successes, total) {
    if (!(total > 0)) return 1;
    const z = 1.96;
    const proportion = successes / total;
    const denominator = 1 + (z * z) / total;
    const half = z * Math.sqrt((proportion * (1 - proportion) + (z * z) / (4 * total)) / total) / denominator;
    return Math.min(1, half);
  }

  function createBufferForecaster({
    clock = defaultClock,
    enabled = false,
    ttlMs = 15 * 60 * 1000,
    maxSamplesPerClass = 200,
    minSamplesPerClass = 8,
    horizonSeconds = 5
  } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = boundedInteger(ttlMs, 15 * 60 * 1000, 1000, 24 * 60 * 60 * 1000);
    const sampleLimit = boundedInteger(maxSamplesPerClass, 200, 8, 1000);
    const required = boundedInteger(minSamplesPerClass, 8, 1, sampleLimit);
    const horizon = finite(horizonSeconds, 0.5, 30) ?? 5;
    const samples = new Map();
    let generation = null;
    let active = enabled === true;
    let lastPlaybackRate = null;

    function cohortKey(requestClass, ect) {
      return `${requestClass}|${ect}`;
    }

    function prune(at = now()) {
      for (const [key, entries] of samples) {
        const fresh = entries.filter((entry) => at - entry.at < ttl);
        if (fresh.length) samples.set(key, fresh);
        else samples.delete(key);
      }
    }

    function beginSession(sessionGeneration) {
      const value = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (generation !== value) {
        samples.clear();
        lastPlaybackRate = null;
      }
      generation = value;
      return true;
    }

    function recordDeliverySample(sample) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      if (!active || !sample || sample.provenance !== "actual_request" || sample.outcome !== "primary_success") return false;
      if (generation === null || sample.sessionGeneration !== generation) return false;
      const requestClass = String(sample.requestClass || "");
      const ect = String(sample.ect || "");
      const durationMs = finite(sample.durationMs, 1, 120000);
      const status = finite(sample.httpStatus, 200, 299);
      if (at === null || !REQUEST_CLASSES.has(requestClass) || !ECTS.has(ect) || durationMs === null || status === null) return false;
      const key = cohortKey(requestClass, ect);
      const entries = samples.get(key) || [];
      entries.push({ durationMs, at });
      while (entries.length > sampleLimit) entries.shift();
      samples.set(key, entries);
      return true;
    }

    function unknown({ reason, commonBufferSeconds = null, playbackRate = null, generationValue = generation, at = now() }) {
      const rate = finite(playbackRate, 0.25, 4);
      const buffer = finite(commonBufferSeconds, 0, 3600);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(generationValue) ? generationValue : null,
        pStallWithinH: null,
        riskKind: "unknown",
        calibrationStatus: "uncalibrated",
        expectedRemainingBufferSeconds: buffer === null || rate === null ? null : Math.max(0, buffer - rate * horizon),
        commonPlayableBufferSeconds: buffer,
        horizonSeconds: horizon,
        uncertainty: null,
        confidence: "low",
        sampleCounts: Object.freeze({ audio: 0, video: 0 }),
        reasonCodes: Object.freeze(["n2.shadow_only", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + 3000,
        mode: "shadow"
      });
    }

    function predict(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      prune(at ?? 0);
      const contextGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const rate = finite(context.playbackRate, 0.25, 4);
      const fallback = (reason, commonBufferSeconds = null) => unknown({ reason, commonBufferSeconds, playbackRate: rate, generationValue: contextGeneration, at });

      if (!active) return fallback("n2.flag_off");
      if (at === null || contextGeneration === null || !Number.isInteger(contextGeneration) || contextGeneration !== generation) {
        return fallback("n2.stale_or_invalid_generation");
      }
      if (context.hidden === true || context.paused === true) return fallback("n2.hidden_or_paused");
      if (context.hidden !== false || context.paused !== false || typeof context.seeking !== "boolean"
        || typeof context.sourceSwitching !== "boolean") return fallback("n2.activity_state_unknown");
      if (context.seeking === true || context.sourceSwitching === true) return fallback("n2.transition_in_progress");
      if (rate === null || !ECTS.has(context.ect)) {
        return fallback("n2.missing_or_invalid_context");
      }
      const position = finite(context.positionSeconds, 0, 1e9);
      if (position === null) return fallback("n2.position_unknown");
      const avOffset = finite(context.audioVideoOffsetSeconds, 0, 3600);
      if (avOffset === null) return fallback("n2.av_alignment_unknown");
      if (avOffset > 0.25) return fallback("n2.av_alignment_out_of_bounds");
      const commonBuffer = commonPlayableCoverageSeconds({
        audioRanges: context.audioRanges,
        videoRanges: context.videoRanges,
        positionSeconds: position
      });
      if (commonBuffer === null) return fallback("n2.missing_or_invalid_context");
      const rateChanged = lastPlaybackRate !== null && Math.abs(lastPlaybackRate - rate) > 0.05;
      lastPlaybackRate = rate;
      if (rateChanged) return fallback("n2.playback_rate_changed");

      const expectedRemainingBufferSeconds = Math.max(0, commonBuffer - rate * horizon);
      const depletionMs = commonBuffer / rate * 1000;
      if (depletionMs > horizon * 1000) {
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration: contextGeneration,
          pStallWithinH: 0,
          riskKind: "known_common_buffer_exceeds_horizon",
          calibrationStatus: "deterministic_bound",
          expectedRemainingBufferSeconds,
          commonPlayableBufferSeconds: commonBuffer,
          horizonSeconds: horizon,
          uncertainty: 0,
          confidence: "deterministic",
          sampleCounts: Object.freeze({ audio: 0, video: 0 }),
          reasonCodes: Object.freeze(["n2.shadow_only", "n2.buffer_covers_horizon"]),
          expiryMonotonicMs: at + 3000,
          mode: "shadow"
        });
      }

      const ect = String(context.ect);
      const audio = samples.get(cohortKey("audio", ect)) || [];
      const video = samples.get(cohortKey("video", ect)) || [];
      const counts = Object.freeze({ audio: audio.length, video: video.length });
      if (audio.length < required || video.length < required) {
        return Object.freeze({
          ...unknown({ reason: "n2.insufficient_delivery_samples", commonBufferSeconds: commonBuffer, playbackRate: rate, generationValue: contextGeneration, at }),
          sampleCounts: counts
        });
      }

      function estimate(entries) {
        const events = entries.reduce((count, entry) => count + Number(entry.durationMs > depletionMs), 0);
        const probability = (events + 0.5) / (entries.length + 1);
        return { probability, uncertainty: wilsonHalfWidth(events, entries.length) };
      }
      const audioRisk = estimate(audio);
      const videoRisk = estimate(video);
      const successDurationProxy = Math.min(1, audioRisk.probability + videoRisk.probability);
      const samplingPrecisionHalfWidth = Math.min(1, Math.max(audioRisk.uncertainty, videoRisk.uncertainty));
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        pStallWithinH: null,
        successDurationProxy,
        riskKind: "uncalibrated_success_duration_proxy",
        calibrationStatus: "uncalibrated",
        expectedRemainingBufferSeconds,
        commonPlayableBufferSeconds: commonBuffer,
        horizonSeconds: horizon,
        uncertainty: null,
        samplingPrecisionHalfWidth,
        confidence: "uncalibrated",
        sampleCounts: counts,
        reasonCodes: Object.freeze(["n2.shadow_only", "n2.audio_video_common_buffer", "n2.success_duration_proxy_uncalibrated"]),
        expiryMonotonicMs: at + 3000,
        mode: "shadow"
      });
    }

    function snapshot() {
      prune();
      return Object.freeze({
        enabled: active,
        sessionGeneration: generation,
        sampleCount: [...samples.values()].reduce((count, entries) => count + entries.length, 0)
      });
    }

    return Object.freeze({
      beginSession,
      recordDeliverySample,
      predict,
      setEnabled(value) { active = value === true; return active; },
      clear() { samples.clear(); lastPlaybackRate = null; },
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, commonPlayableCoverageSeconds, createBufferForecaster });
});

(function installNovaTransportObserver(root, factory) {
  "use strict";
  const commonJs = typeof module === "object" && module.exports;
  const routeApi = commonJs ? require("./route-intelligence.js") : root?.__BTR_NOVA_ROUTE_INTELLIGENCE__;
  const bufferApi = commonJs ? require("./buffer-forecaster.js") : root?.__BTR_NOVA_BUFFER_FORECASTER__;
  const api = factory(root, routeApi, bufferApi);
  if (commonJs) module.exports = api;
  if (root) root.__BTR_NOVA_TRANSPORT_OBSERVER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaTransportObserverModule(defaultRoot, defaultRouteApi, defaultBufferApi) {
  "use strict";

  // 0.7.0 connects NOVA to the downloader's own per-attempt records (registerAttemptObserver in
  // idm-downloader.js). Each record names its downloader (one per player, the generation) and
  // its attempt, so nothing has to be inferred from URLs, timing or callback order, which is
  // why 0.6.0 had to leave this unavailable. N9 keeps local samples, N1 learns route order and
  // N2 learns delivery times. Nothing reaches the download unless the takeover switch is on
  // (controlledMode, off by default): then N1 orders the routes a piece tries after its first,
  // through the downloader's registerRouteAdvisor, which uses only an exact reordering.
  const CAPABILITIES = Object.freeze({
    transportAttribution: "downloader_attempt",
    asyncRequestProvenance: "downloader_attempt_id",
    automaticN1Ingestion: "shadow",
    resolverOutcomeObservation: "disabled"
  });
  const OFF_CAPABILITIES = Object.freeze({
    transportAttribution: "unavailable",
    asyncRequestProvenance: "unavailable",
    automaticN1Ingestion: "disabled",
    resolverOutcomeObservation: "disabled"
  });
  const ECTS = new Set(["slow-2g", "2g", "3g", "4g"]);
  const OUTCOMES = new Set(["success", "timeout", "http-refused", "range-mismatch", "abort", "network-error"]);
  const ROLES = new Set(["primary", "hedge", "probe", "last_chance", "startup_meta", "retry"]);
  const MAX_ADVISED_HOSTS = 16;
  const MAX_ROUTES = 999;
  const MAX_QUEUE = 512;

  const finite = (value, min, max) => {
    if (typeof value !== "number") return null;
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  };

  function readEct(root) {
    try {
      const value = root?.navigator?.connection?.effectiveType;
      return ECTS.has(value) ? value : "unknown";
    } catch (_error) { return "unknown"; }
  }

  function readBufferAhead(root) {
    try {
      const video = root?.document?.querySelector?.("video");
      if (!video) return null;
      const playhead = Number(video.currentTime);
      const ranges = video.buffered;
      if (!Number.isFinite(playhead) || !ranges) return null;
      for (let index = 0; index < Math.min(128, ranges.length); index += 1) {
        if (ranges.start(index) <= playhead && playhead <= ranges.end(index)) return Math.min(3600, ranges.end(index) - playhead);
      }
      return 0;
    } catch (_error) { return null; }
  }

  // What N2 needs from the page's video element. The element's buffered ranges are already the
  // intersection of its audio and video source buffers, so they serve as both, aligned.
  function readPlaybackContext(root) {
    try {
      const doc = root?.document;
      const video = doc?.querySelector?.("video");
      if (!video) return null;
      const ranges = [];
      const buffered = video.buffered;
      for (let index = 0; index < Math.min(64, buffered?.length || 0); index += 1) ranges.push([buffered.start(index), buffered.end(index)]);
      return {
        hidden: doc.visibilityState === "hidden",
        paused: video.paused === true,
        seeking: video.seeking === true,
        sourceSwitching: !(Number(video.readyState) >= 3),
        playbackRate: Number(video.playbackRate),
        positionSeconds: Number(video.currentTime),
        audioRanges: ranges,
        videoRanges: ranges,
        audioVideoOffsetSeconds: 0
      };
    } catch (_error) { return null; }
  }

  // Only the fields the downloader is known to send, checked one by one.
  function readRecord(record) {
    if (!record || typeof record !== "object") return null;
    const generation = finite(record.generation, 1, Number.MAX_SAFE_INTEGER);
    const attempt = finite(record.attempt, 1, Number.MAX_SAFE_INTEGER);
    if (generation === null || !Number.isInteger(generation) || attempt === null || !Number.isInteger(attempt)) return null;
    const kind = record.kind === "video" || record.kind === "audio" ? record.kind : record.kind === "meta" ? "metadata" : null;
    if (!kind || !ROLES.has(record.role) || !OUTCOMES.has(record.outcome)) return null;
    const host = typeof record.host === "string" && /^[a-z0-9.-]{1,253}$/i.test(record.host) ? record.host.toLowerCase() : null;
    if (!host) return null;
    const status = finite(record.status, 0, 599);
    return {
      generation, kind, host,
      role: record.role,
      outcome: record.outcome,
      status: status !== null && Number.isInteger(status) ? status : 0,
      errorName: typeof record.errorName === "string" ? record.errorName.slice(0, 40) : "",
      bytes: finite(record.bytes, 0, 2 ** 31) ?? 0,
      pieceBytes: finite(record.pieceBytes, 0, 2 ** 31) ?? 0,
      firstByteMs: finite(record.firstByteMs, 0, 120000),
      elapsedMs: finite(record.elapsedMs, 0, 24 * 60 * 60 * 1000) ?? 0
    };
  }

  // N1's own validation is strict and fail-closed; this builds only samples it can accept.
  // Copies cut off after another copy won carry no winner evidence here, so they stay in N9.
  // A timeout, a rejected fetch or a 5xx is the route's own failure whichever copy met it, so
  // hedges and retries count too: BTR reacts to every failure, and N1 must not lag behind it.
  // A completed backup Range counts on the same terms, including a resumed suffix. The
  // downloader supplies the *requested suffix* length, never the inherited prefix length.
  function n1Sample(item, routeId, ect) {
    const base = { provenance: "actual_request", sessionGeneration: item.generation, routeId, requestClass: item.kind, ect, httpStatus: item.status, role: item.role };
    const firstTry = item.role === "primary" || item.role === "startup_meta";
    const failure = firstTry ? "primary_failure" : "backup_failure";
    if (item.outcome === "success") {
      if (item.status !== 206 || !Number.isSafeInteger(item.bytes) || item.bytes <= 0 || item.bytes !== item.pieceBytes) return null;
      return { ...base, outcome: firstTry ? "primary_success" : "backup_success",
        ttfbMs: item.firstByteMs, bytes: item.bytes, pieceBytes: item.pieceBytes, durationMs: item.elapsedMs };
    }
    if (item.outcome === "http-refused") {
      if (item.status === 429) return { ...base, outcome: "rate_limited" };
      if (item.status >= 400 && item.status < 500) return { ...base, outcome: "http_refused" };
      if (item.status >= 500) return { ...base, outcome: failure, failureClass: "http_5xx", failureEvidence: "http_status" };
      return null;
    }
    if (item.outcome === "timeout" && item.errorName === "TimeoutError") {
      return { ...base, httpStatus: 0, outcome: failure, failureClass: "timeout", failureEvidence: "timeout_error", errorName: "TimeoutError" };
    }
    if (item.outcome === "network-error" && item.errorName === "TypeError") {
      return { ...base, httpStatus: 0, outcome: failure, failureClass: "network", failureEvidence: "fetch_rejection", errorName: "TypeError" };
    }
    return null;
  }

  function createTransportObserver({ root = defaultRoot, routeIntelligence = defaultRouteApi, bufferForecaster = defaultBufferApi, schedule = null, clock = null, random = null } = {}) {
    if (!root) return null;
    let installed = false;
    let registered = false;
    let advising = false;
    let currentAdvise = null;
    let currentSession = null;
    // Kept out of the session object, which the page can reach: nothing but the downloader's
    // registered observer can feed evidence in.
    let currentAccept = null;
    const later = typeof schedule === "function" ? schedule
      : typeof root.setTimeout === "function" ? (callback) => root.setTimeout(callback, 0)
        : (callback) => Promise.resolve().then(callback);

    function onAttempt(record) {
      currentAccept?.(record);
    }
    function onAdvise(request) {
      return currentAdvise ? currentAdvise(request) : null;
    }
    const capabilities = () => (registered
      ? Object.freeze({ ...CAPABILITIES, routeOrderControl: advising ? "takeover_switch" : "unavailable" })
      : Object.freeze({ ...OFF_CAPABILITIES, routeOrderControl: "unavailable" }));

    // Reads the downloader factory once to register; replaces nothing and wraps nothing.
    function install() {
      if (installed) return true;
      installed = true;
      let factory = null;
      try { factory = root.__BILI_IDM_DOWNLOADER_FACTORY__; } catch (_error) { factory = null; }
      try { registered = factory?.registerAttemptObserver?.(onAttempt) === true; }
      catch (_error) { registered = false; }
      try { advising = registered && factory?.registerRouteAdvisor?.(onAdvise) === true; }
      catch (_error) { advising = false; }
      return true;
    }

    // One session only: a second caller, such as a page script, gets nothing and cannot take
    // over the records or the advice.
    function connect({ flags, telemetry } = {}) {
      if (currentSession) return null;
      const queue = [];
      let flushScheduled = false;
      let generation = null;
      let n1 = null;
      let n2 = null;
      const aliases = new Map();
      const routes = new Map();
      const roles = new Map();
      const counts = { attempts: 0, dropped: 0, late: 0, n9Samples: 0, n1Accepted: 0, n1Rejected: 0, n1NoEct: 0, n2Accepted: 0 };
      const takeover = { asked: 0, applied: 0, unchanged: 0, hedgeTargetChanged: 0, fallbacks: Object.create(null) };
      const comparison = { proposals: 0, modelProposals: 0, agreements: 0, disagreements: 0, agreeAbsErrorMs: 0, disagreeActualMs: 0, disagreePredictedMs: 0, timedAgreements: 0, timedDisagreements: 0 };

      const flag = (name) => {
        try { return flags?.isEnabled?.(name) === true; }
        catch (_error) { return false; }
      };
      const n9On = () => flag("n9Telemetry");
      const takeoverOn = () => flag("controlledMode");
      // Learning runs while either is on: the switch needs N1's samples even with N9 off.
      const active = () => n9On() || takeoverOn();

      function ensureN1() {
        if (n1 || typeof routeIntelligence?.createRouteIntelligence !== "function") return n1;
        try {
          n1 = routeIntelligence.createRouteIntelligence({
            enabled: true, ...(typeof clock === "function" ? { clock } : {}), ...(typeof random === "function" ? { random } : {})
          });
        }
        catch (_error) { n1 = null; }
        return n1;
      }

      function ensureN2() {
        if (n2 || typeof bufferForecaster?.createBufferForecaster !== "function") return n2;
        try { n2 = bufferForecaster.createBufferForecaster({ enabled: true, ...(typeof clock === "function" ? { clock } : {}) }); }
        catch (_error) { n2 = null; }
        return n2;
      }

      function alias(host) {
        let id = aliases.get(host);
        if (!id && aliases.size < MAX_ROUTES) {
          id = `route_${aliases.size + 1}`;
          aliases.set(host, id);
        }
        return id || null;
      }

      function routeStats(routeId) {
        let stats = routes.get(routeId);
        if (!stats) {
          stats = { routeId, attempts: 0, successes: 0, refused: 0, timeouts: 0, networkErrors: 0, aborts: 0, rangeMismatches: 0, hedges: 0, bytes: 0, successMs: 0, successBytes: 0, firstByteMsTotal: 0, firstByteCount: 0 };
          routes.set(routeId, stats);
        }
        return stats;
      }

      function compare(engine, item, routeId, ect) {
        const approved = [...new Set([routeId, ...[...routes.keys()]])];
        let proposal = null;
        try {
          proposal = engine.propose({
            sessionGeneration: generation, approvedRouteIds: approved, baselineEctRouteIds: approved,
            requestClass: item.kind, ect, expectedBytes: Math.max(1, item.pieceBytes), bufferAheadSeconds: readBufferAhead(root) ?? 0
          });
        } catch (_error) { return; }
        if (!proposal) return;
        comparison.proposals += 1;
        if (proposal.reasonCodes?.includes?.("n1.baseline_ect_fallback")) return;
        comparison.modelProposals += 1;
        const pick = proposal.orderedApprovedRouteIds?.[0];
        const predicted = finite(proposal.predictedCompletionMs, 0, 24 * 60 * 60 * 1000);
        const timed = item.outcome === "success" && predicted !== null && item.elapsedMs > 0;
        if (pick === routeId) {
          comparison.agreements += 1;
          if (timed) { comparison.timedAgreements += 1; comparison.agreeAbsErrorMs += Math.abs(predicted - item.elapsedMs); }
        } else {
          comparison.disagreements += 1;
          if (timed) { comparison.timedDisagreements += 1; comparison.disagreeActualMs += item.elapsedMs; comparison.disagreePredictedMs += predicted; }
        }
      }

      function ingest(item) {
        const routeId = alias(item.host);
        if (!routeId) return;
        counts.attempts += 1;
        const stats = routeStats(routeId);
        stats.attempts += 1;
        stats.bytes += item.bytes;
        if (item.role === "hedge") stats.hedges += 1;
        if (item.outcome === "success") {
          stats.successes += 1;
          stats.successMs += item.elapsedMs;
          stats.successBytes += item.bytes;
        } else if (item.outcome === "http-refused") stats.refused += 1;
        else if (item.outcome === "timeout") stats.timeouts += 1;
        else if (item.outcome === "network-error") stats.networkErrors += 1;
        else if (item.outcome === "abort") stats.aborts += 1;
        else if (item.outcome === "range-mismatch") stats.rangeMismatches += 1;
        if (item.firstByteMs !== null) { stats.firstByteMsTotal += item.firstByteMs; stats.firstByteCount += 1; }
        let role = roles.get(item.role);
        if (!role) { role = { attempts: 0, successes: 0, successMs: 0, successBytes: 0, firstByteMsTotal: 0, firstByteCount: 0 }; roles.set(item.role, role); }
        role.attempts += 1;
        if (item.outcome === "success") { role.successes += 1; role.successMs += item.elapsedMs; role.successBytes += item.bytes; }
        if (item.firstByteMs !== null) { role.firstByteMsTotal += item.firstByteMs; role.firstByteCount += 1; }

        if (n9On()) try {
          if (telemetry?.record?.({
            type: "network_sample", provenance: "actual_request", routeId, requestClass: item.kind,
            outcome: item.outcome, status: item.status >= 100 ? item.status : undefined, bytes: item.bytes, durationMs: item.elapsedMs
          })) counts.n9Samples += 1;
        } catch (_error) {}

        // One generation per player: a seek keeps what N1 learned, a new video or part starts
        // afresh, and an attempt still finishing for the previous player is not counted.
        const engine = ensureN1();
        if (!engine) return;
        if (generation === null || item.generation > generation) {
          generation = item.generation;
          engine.beginSession(generation);
          try { ensureN2()?.beginSession(generation); } catch (_error) {}
        } else if (item.generation < generation) {
          counts.late += 1;
          return;
        }
        const ect = item.ect;
        if (ect === "unknown") counts.n1NoEct += 1; // Observed without a browser ECT label; still eligible.
        if (item.outcome === "success" && (item.kind === "video" || item.kind === "audio")
          && (item.role === "primary" || item.role === "startup_meta")) {
          try {
            if (ensureN2()?.recordDeliverySample({
              provenance: "actual_request", outcome: "primary_success", sessionGeneration: generation,
              requestClass: item.kind, ect, durationMs: item.elapsedMs, httpStatus: item.status
            }) === true) counts.n2Accepted += 1;
          } catch (_error) {}
        }
        const sample = n1Sample(item, routeId, ect);
        if (!sample) return;
        if (item.role === "primary") compare(engine, item, routeId, ect);
        let accepted = false;
        try { accepted = engine.recordSample(sample) === true; } catch (_error) {}
        if (accepted) counts.n1Accepted += 1;
        else counts.n1Rejected += 1;
      }

      function flush() {
        flushScheduled = false;
        const batch = queue.splice(0);
        if (!active()) return;
        for (const record of batch) {
          try { ingest(record); } catch (_error) {}
        }
      }

      function reset() {
        queue.length = 0;
        aliases.clear();
        routes.clear();
        roles.clear();
        generation = null;
        try { n1?.clear?.(); } catch (_error) {}
        try { n2?.clear?.(); } catch (_error) {}
        for (const key of Object.keys(counts)) counts[key] = 0;
        for (const key of Object.keys(comparison)) comparison[key] = 0;
        takeover.asked = takeover.applied = takeover.unchanged = takeover.hedgeTargetChanged = 0;
        for (const key of Object.keys(takeover.fallbacks)) delete takeover.fallbacks[key];
      }

      // The takeover switch. The downloader asks with the hosts a piece would try after its
      // first, in its own order; N1 answers with an order of those indices, or null to keep
      // BTR's. Hosts stay inside this observer: N1 sees route aliases only.
      function advise(request) {
        if (!takeoverOn()) return null;
        takeover.asked += 1;
        const keep = (reason) => {
          takeover.fallbacks[reason] = (takeover.fallbacks[reason] || 0) + 1;
          return null;
        };
        const engine = n1;
        if (!engine || generation === null) return keep("not_learned_yet");
        if (!request || request.generation !== generation) return keep("other_player");
        const kind = request.kind === "video" || request.kind === "audio" ? request.kind : null;
        const hosts = Array.isArray(request.hosts) ? request.hosts : null;
        if (!kind || !hosts || hosts.length < 2 || hosts.length > MAX_ADVISED_HOSTS) return keep("invalid_request");
        const ids = [];
        for (const host of hosts) {
          const clean = typeof host === "string" && /^[a-z0-9.-]{1,253}$/i.test(host) ? host.toLowerCase() : null;
          const id = clean ? alias(clean) : null;
          if (!id) return keep("invalid_request");
          ids.push(id);
        }
        const unique = [...new Set(ids)];
        if (unique.length < 2) return keep("single_route");
        if (unique.length !== ids.length) return keep("ambiguous_same_host");
        const expectedBytes = finite(request.pieceBytes, 1, 2 ** 31);
        if (expectedBytes === null) return keep("invalid_request");
        const ect = readEct(root);
        let proposal = null;
        try {
          proposal = engine.propose({
            sessionGeneration: generation, approvedRouteIds: unique, baselineEctRouteIds: unique, requestClass: kind, ect,
            expectedBytes, bufferAheadSeconds: readBufferAhead(root) ?? 0, allowExploration: false, backupAdvice: true
          });
        } catch (_error) { return keep("n1_error"); }
        const ordered = proposal?.orderedApprovedRouteIds;
        if (!Array.isArray(ordered) || proposal.reasonCodes?.includes?.("n1.baseline_ect_fallback")) {
          const reason = proposal?.reasonCodes?.find?.((code) => code !== "n1.baseline_ect_fallback" && code !== "n1.shadow_only" && code !== "n1.backup_advice");
          return keep(typeof reason === "string" ? reason.replace(/^n1\./, "") : "n1_fallback");
        }
        if (ordered.length !== ids.length || new Set(ordered).size !== ids.length || !ordered.every(id => ids.includes(id))) {
          return keep("invalid_proposal");
        }
        const order = ordered.map(id => ids.indexOf(id));
        if (order.every((value, index) => value === index)) takeover.unchanged += 1;
        else {
          takeover.applied += 1;
          if (ids[order[0]] !== ids[0]) takeover.hedgeTargetChanged += 1;
        }
        return order;
      }

      function forecast(ect) {
        if (!n2 || generation === null) return null;
        const context = readPlaybackContext(root);
        if (!context) return null;
        try {
          const result = n2.predict({ ...context, sessionGeneration: generation, ect });
          return Object.freeze({
            riskKind: result.riskKind,
            commonPlayableBufferSeconds: result.commonPlayableBufferSeconds === null ? null : Math.round(result.commonPlayableBufferSeconds * 10) / 10,
            expectedRemainingBufferSeconds: result.expectedRemainingBufferSeconds === null ? null : Math.round(result.expectedRemainingBufferSeconds * 10) / 10,
            successDurationProxy: typeof result.successDurationProxy === "number" ? Math.round(result.successDurationProxy * 1000) / 1000 : null,
            sampleCounts: result.sampleCounts,
            reasonCodes: result.reasonCodes
          });
        } catch (_error) { return null; }
      }

      function accept(record) {
        if (!active()) return;
        const item = readRecord(record);
        if (!item) return;
        if (queue.length >= MAX_QUEUE) { counts.dropped += 1; return; }
        // Capture the cohort at attempt completion; a connection change before flush
        // must not relabel the measurements already waiting in this queue.
        item.ect = readEct(root);
        queue.push(item);
        if (!flushScheduled) {
          flushScheduled = true;
          try { later(flush); } catch (_error) { flushScheduled = false; }
        }
      }

      const session = Object.freeze({
        clear() { reset(); },
        // A flag change: with N9 and the takeover switch both off, everything learned is forgotten.
        sync() {
          if (!active()) reset();
          return true;
        },
        snapshot() {
          const n1Snapshot = (() => { try { return n1?.snapshot?.() || null; } catch (_error) { return null; } })();
          const isActive = active();
          const ectBucket = isActive ? readEct(root) : null;
          return Object.freeze({
            sessionGeneration: generation,
            ectBucket,
            routeCount: routes.size,
            transferCount: counts.attempts,
            pendingTransferCount: queue.length,
            n1Requested: (() => { try { return flags?.isEnabled?.("n1RouteIntelligence") === true; } catch (_error) { return false; } })(),
            connected: registered,
            active: isActive,
            capabilities: capabilities(),
            takeover: Object.freeze({
              enabled: takeoverOn(),
              available: advising,
              asked: takeover.asked,
              applied: takeover.applied,
              unchanged: takeover.unchanged,
              hedgeTargetChanged: takeover.hedgeTargetChanged,
              fallbacks: Object.freeze({ ...takeover.fallbacks })
            }),
            byRole: Object.freeze(Object.fromEntries([...roles].map(([name, stats]) => [name, Object.freeze({
              attempts: stats.attempts, successes: stats.successes,
              meanSuccessMs: stats.successes ? Math.round(stats.successMs / stats.successes) : null,
              meanMBps: stats.successMs > 0 ? Math.round(stats.successBytes / stats.successMs * 1000 / 1048576 * 100) / 100 : null,
              meanFirstByteMs: stats.firstByteCount ? Math.round(stats.firstByteMsTotal / stats.firstByteCount) : null
            })]))),
            bufferForecast: Object.freeze({
              sampleCount: (() => { try { return n2?.snapshot?.().sampleCount || 0; } catch (_error) { return 0; } })(),
              now: forecast(ectBucket)
            }),
            counts: Object.freeze({ ...counts }),
            routes: Object.freeze([...routes.values()].map((stats) => Object.freeze({
              routeId: stats.routeId, attempts: stats.attempts, successes: stats.successes, refused: stats.refused,
              timeouts: stats.timeouts, networkErrors: stats.networkErrors, aborts: stats.aborts, rangeMismatches: stats.rangeMismatches,
              hedges: stats.hedges, bytes: stats.bytes,
              meanMBps: stats.successMs > 0 ? Math.round(stats.successBytes / stats.successMs * 1000 / 1048576 * 100) / 100 : null,
              meanFirstByteMs: stats.firstByteCount ? Math.round(stats.firstByteMsTotal / stats.firstByteCount) : null
            }))),
            routeIntelligence: Object.freeze({ enabled: Boolean(n1Snapshot?.enabled), recordCount: n1Snapshot?.recordCount || 0 }),
            n1Comparison: Object.freeze({
              proposals: comparison.proposals,
              modelProposals: comparison.modelProposals,
              agreements: comparison.agreements,
              disagreements: comparison.disagreements,
              meanAbsErrorMsWhenAgreeing: comparison.timedAgreements ? Math.round(comparison.agreeAbsErrorMs / comparison.timedAgreements) : null,
              meanActualMsWhenDisagreeing: comparison.timedDisagreements ? Math.round(comparison.disagreeActualMs / comparison.timedDisagreements) : null,
              meanPredictedMsForN1PickWhenDisagreeing: comparison.timedDisagreements ? Math.round(comparison.disagreePredictedMs / comparison.timedDisagreements) : null
            })
          });
        }
      });
      currentSession = session;
      currentAccept = accept;
      currentAdvise = advise;
      return session;
    }

    return Object.freeze({
      install,
      connect,
      snapshot() {
        return currentSession?.snapshot() || Object.freeze({ sessionGeneration: null, routeCount: 0, transferCount: 0, pendingTransferCount: 0, n1Requested: false, connected: registered, active: false, capabilities: capabilities(), routeIntelligence: Object.freeze({ enabled: false, recordCount: 0 }) });
      }
    });
  }

  return Object.freeze({ createTransportObserver, CAPABILITIES });
});

(function installNovaCommandMac(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && "exports" in module) module.exports = api;
  else if (root) root.__BTR_NOVA_COMMAND_MAC__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaCommandMacApi() {
  "use strict";

  // HMAC-SHA256 for the userscript menu's commands (NOVA 0.7.3), in plain JavaScript and
  // synchronous. The manager tags each command and the page bridge checks it in the same turn.
  // Every built-in it needs is captured when this file runs, at document-start, before any
  // page script; at call time it uses only operators, typed-array elements and those captured
  // functions. A page script that later patches String, Array, Promise, Object or WebCrypto
  // cannot change a result, see the key, or hand back a key of its own through a promise.
  // Commands are rare and short, so speed does not matter.
  const Bytes = Uint8Array;
  const Words = Uint32Array;
  const freeze = Object.freeze;
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  const HEX = "0123456789abcdef";
  const MAX_TEXT = 200;
  const ROUND = new Words([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const START = new Words([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

  const rotate = (value, count) => (value >>> count) | (value << (32 - count));

  // SHA-256 of the first "length" bytes (under 2^29) of "input".
  function sha256(input, length) {
    const blocks = (length + 9 + 63) >>> 6;
    const padded = new Bytes(blocks * 64);
    for (let index = 0; index < length; index += 1) padded[index] = input[index];
    padded[length] = 0x80;
    const bits = length * 8;
    const end = blocks * 64;
    padded[end - 4] = (bits >>> 24) & 255;
    padded[end - 3] = (bits >>> 16) & 255;
    padded[end - 2] = (bits >>> 8) & 255;
    padded[end - 1] = bits & 255;
    const state = new Words(8);
    for (let index = 0; index < 8; index += 1) state[index] = START[index];
    const schedule = new Words(64);
    for (let offset = 0; offset < end; offset += 64) {
      for (let index = 0; index < 16; index += 1) {
        const at = offset + index * 4;
        schedule[index] = (padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3];
      }
      for (let index = 16; index < 64; index += 1) {
        const before15 = schedule[index - 15];
        const before2 = schedule[index - 2];
        const s0 = rotate(before15, 7) ^ rotate(before15, 18) ^ (before15 >>> 3);
        const s1 = rotate(before2, 17) ^ rotate(before2, 19) ^ (before2 >>> 10);
        schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) | 0;
      }
      let a = state[0]; let b = state[1]; let c = state[2]; let d = state[3];
      let e = state[4]; let f = state[5]; let g = state[6]; let h = state[7];
      for (let index = 0; index < 64; index += 1) {
        const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choose = (e & f) ^ (~e & g);
        const first = (h + sum1 + choose + ROUND[index] + schedule[index]) | 0;
        const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const second = (sum0 + majority) | 0;
        h = g; g = f; f = e; e = (d + first) | 0;
        d = c; c = b; b = a; a = (first + second) | 0;
      }
      state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
      state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
      state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0;
      state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
    }
    const digest = new Bytes(32);
    for (let index = 0; index < 8; index += 1) {
      const word = state[index];
      digest[index * 4] = (word >>> 24) & 255;
      digest[index * 4 + 1] = (word >>> 16) & 255;
      digest[index * 4 + 2] = (word >>> 8) & 255;
      digest[index * 4 + 3] = word & 255;
    }
    return digest;
  }

  function hexDigit(code) {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
  }

  // HMAC-SHA256 of ASCII "text" under a key already folded into the inner and outer pads.
  function hmacHex(innerPad, outerPad, text) {
    const length = text.length;
    if (length > MAX_TEXT) return "";
    const inner = new Bytes(64 + length);
    for (let index = 0; index < 64; index += 1) inner[index] = innerPad[index];
    for (let index = 0; index < length; index += 1) {
      const code = charCodeAt(text, index);
      if (code > 127) return "";
      inner[64 + index] = code;
    }
    const innerDigest = sha256(inner, 64 + length);
    const outer = new Bytes(96);
    for (let index = 0; index < 64; index += 1) outer[index] = outerPad[index];
    for (let index = 0; index < 32; index += 1) outer[64 + index] = innerDigest[index];
    const digest = sha256(outer, 96);
    let hex = "";
    for (let index = 0; index < 32; index += 1) hex += HEX[digest[index] >>> 4] + HEX[digest[index] & 15];
    return hex;
  }

  // The keyed signer and checker for one page load. "keyHex" is 64 lowercase hex digits; the
  // key is folded into its pads at once and not kept. Anything else gives null.
  function createCommandMac(keyHex) {
    if (typeof keyHex !== "string" || keyHex.length !== 64) return null;
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index < 32) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return null;
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    const message = (command, sequence) => "btr-nova-command|2|" + command + "|" + sequence;
    function tag(command, sequence) {
      if (typeof command !== "string" || typeof sequence !== "number") return "";
      return hmacHex(innerPad, outerPad, message(command, sequence));
    }
    function verify(command, sequence, macHex) {
      if (typeof macHex !== "string" || macHex.length !== 64) return false;
      const expected = tag(command, sequence);
      if (expected.length !== 64) return false;
      let difference = 0;
      for (let index = 0; index < 64; index += 1) difference |= charCodeAt(expected, index) ^ charCodeAt(macHex, index);
      return difference === 0;
    }
    return freeze({ tag, verify });
  }

  // Exposed for tests: HMAC-SHA256 of ASCII text under a hex key of 64 digits or fewer bytes.
  function hmacSha256Hex(keyHex, text) {
    if (typeof keyHex !== "string" || keyHex.length > 128 || keyHex.length % 2 || typeof text !== "string") return "";
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index * 2 < keyHex.length) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return "";
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    return hmacHex(innerPad, outerPad, text);
  }

  return freeze({ createCommandMac, hmacSha256Hex });
});

(function installNovaLegacyAdapter(root, factory) {
  "use strict";
  const commonJs = typeof module === "object" && module.exports;
  const flagsApi = commonJs ? require("./feature-flags.js") : root.__BTR_NOVA_FEATURE_FLAGS__;
  const telemetryApi = commonJs ? require("./telemetry.js") : root.__BTR_NOVA_TELEMETRY__;
  const macApi = commonJs ? require("./command-mac.js") : root.__BTR_NOVA_COMMAND_MAC__;
  const api = factory(flagsApi, telemetryApi, macApi, root);
  if (commonJs) module.exports = api;
  if (root) root.__BTR_NOVA_LEGACY_ADAPTER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaLegacyAdapter(flagsApi, telemetryApi, macApi, root) {
  "use strict";
  // Captured at load, at document-start, so the session and its flags stay frozen even if a
  // page script has replaced Object.freeze by the time a session is created (0.7.3 review).
  const freeze = Object.freeze;

  const PREFERENCE_KEY = "n9TelemetryEnabled";
  const TAKEOVER_PREFERENCE_KEY = "novaTakeoverEnabled";
  // What each NOVA module does in this build, shown with the diagnostics.
  const MODULE_STATUS = freeze({
    n1: "uses validated ranges and attributable failures; with takeover on, ranks comparable backups and preserves cold-route order",
    n2: "learns delivery times; forecasts the playable buffer (uncalibrated, display only)",
    n3: "not connected: startup control requires a calibrated N2 stall probability",
    n4: "not connected: smaller pieces cost extra round trips on slow routes",
    n5: "not connected: its stricter hedge policy permits fewer rescues",
    n6: "not connected: persistent video storage stays off",
    n7: "not connected: pacing can add delay",
    n8: "no code"
  });
  const VIDEO_EVENTS = freeze({
    loadstart: "media_load_start",
    emptied: "media_emptied",
    loadedmetadata: "data_ready",
    loadeddata: "data_loaded",
    canplay: "can_play",
    play: "play_requested",
    playing: "playing",
    pause: "paused",
    ratechange: "rate_changed",
    seeking: "seek_started",
    seeked: "seek_completed",
    waiting: "playback_waiting",
    stalled: "network_stalled",
    ended: "media_ended",
    error: "media_error"
  });

  function monotonicClock() {
    try { return Number(root?.performance?.now?.()) || 0; }
    catch (_error) { return 0; }
  }

  function bufferAheadSeconds(video) {
    try {
      const playhead = Number(video.currentTime);
      const ranges = video.buffered;
      if (!Number.isFinite(playhead) || !ranges || !Number.isInteger(ranges.length)) return null;
      const limit = Math.min(128, Math.max(0, ranges.length));
      for (let index = 0; index < limit; index += 1) {
        const start = Number(ranges.start(index));
        const end = Number(ranges.end(index));
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start && playhead >= start && playhead <= end) {
          return Math.max(0, Math.min(3600, end - playhead));
        }
      }
      return 0;
    } catch (_error) {
      return null;
    }
  }

  function attachVideoObserver(video, telemetry, options = {}) {
    if (!video || typeof video.addEventListener !== "function" || !telemetry || typeof telemetry.record !== "function") return null;
    const clock = typeof options.clock === "function" ? options.clock : monotonicClock;
    let stopped = false;
    let waiting = null;
    let playRequestedAt = null;
    // When observation starts mid-playback, a later resume has no known startup origin.
    let startupAvailable = !(video.played?.length > 0 || (video.paused === false && video.currentTime > 0));
    let activePlayback = !startupAvailable && video.paused === false && video.readyState >= 3 && !video.seeking && !video.ended;
    let pendingFrame = null;
    const removeListeners = [];

    const fields = () => {
      const sample = {};
      const readyState = Number(video.readyState);
      const networkState = Number(video.networkState);
      const playbackRate = Number(video.playbackRate);
      if (Number.isInteger(readyState)) sample.readyState = readyState;
      if (Number.isInteger(networkState)) sample.networkState = networkState;
      if (Number.isFinite(playbackRate)) sample.playbackRate = playbackRate;
      if (typeof video.paused === "boolean") sample.paused = video.paused;
      const ahead = bufferAheadSeconds(video);
      if (ahead !== null) sample.bufferAheadSeconds = ahead;
      return sample;
    };

    function record(type, extra = {}) {
      if (stopped) return false;
      try { return telemetry.record({ type, ...fields(), ...extra }); }
      catch (_error) { return false; }
    }

    function cancelStartup() {
      playRequestedAt = null;
      const frame = pendingFrame;
      pendingFrame = null;
      if (frame) {
        try { video.cancelVideoFrameCallback?.(frame.id); } catch (_error) {}
      }
    }

    function schedulePresentedFrame() {
      if (pendingFrame || playRequestedAt === null || typeof video.requestVideoFrameCallback !== "function") return;
      const frame = { id: null };
      pendingFrame = frame;
      try {
        frame.id = video.requestVideoFrameCallback((at) => {
          if (pendingFrame !== frame) return; // A queued callback can outlive cancel or load.
          pendingFrame = null;
          if (video.paused || video.seeking || video.ended) return;
          const frameAt = Number.isFinite(at) ? at : Number(clock());
          record("first_frame_presented", { durationMs: Math.max(0, frameAt - playRequestedAt) });
          playRequestedAt = null;
        });
      } catch (_error) {
        pendingFrame = null;
      }
    }

    function finishWait(type, at) {
      if (!waiting) return;
      record(type, { durationMs: Math.max(0, at - waiting.at) });
      waiting = null;
    }

    // Compare against a fixed sample so multiple small genuine advances add up.
    // A single sub-frame clock wobble is insufficient evidence of resumed playback.
    const positionTolerance = 0.005; // media seconds
    function updateWaitFromPlayhead(at) {
      if (!Number.isFinite(at)) return;
      if (video.paused || video.seeking || video.ended) {
        finishWait("stall_interrupted", at);
        activePlayback = false;
        return;
      }
      const position = video.currentTime;
      if (!Number.isFinite(position) || position < 0) return;
      if (waiting.position === null) {
        waiting.position = position;
        return;
      }
      const delta = position - waiting.position;
      if (Math.abs(delta) <= positionTolerance) return;
      const duration = waiting.loopDuration;
      const edge = Math.min(1, duration / 4);
      if (delta > 0) {
        // Returning to the old tail after one low timestamp does not establish a loop.
        const returnedToTail = waiting.wrapped && (video.duration !== duration || position >= duration - edge);
        finishWait(returnedToTail ? "stall_interrupted" : "stall_recovered", at);
        return;
      }

      if (!waiting.wrapped && video.loop === true && video.playbackRate > 0
        && duration > 0 && duration === video.duration && waiting.position >= duration - edge
        && waiting.position <= duration + positionTolerance && position <= edge) {
        // A seamless wrap may have no observable seeking or playing event. The jump
        // establishes a new anchor; only subsequent forward motion confirms recovery.
        waiting.wrapped = true;
        waiting.position = position;
        return;
      }
      finishWait("stall_interrupted", at);
    }

    function onVideoEvent(event) {
      const type = VIDEO_EVENTS[event.type];
      if (event.type === "timeupdate") {
        if (waiting) updateWaitFromPlayhead(Number(clock()));
        return;
      }
      const at = Number(clock());

      if (["loadstart", "emptied", "pause", "seeking", "ended", "error"].includes(event.type)) {
        finishWait("stall_interrupted", at);
        cancelStartup();
        activePlayback = false;
        if (event.type === "loadstart" || event.type === "emptied") startupAvailable = true;
      } else if (event.type === "play") {
        if (startupAvailable) {
          startupAvailable = false;
          if (Number.isFinite(at)) playRequestedAt = at;
        }
      } else if (event.type === "playing") {
        startupAvailable = false;
        activePlayback = !video.paused && !video.seeking && !video.ended;
        if (activePlayback && waiting) {
          // A playing event can arrive before timeupdate after a discontinuity.
          updateWaitFromPlayhead(at);
          finishWait("stall_recovered", at);
        }
      } else if (event.type === "waiting") {
        if (waiting) return;
        const ahead = bufferAheadSeconds(video);
        if (activePlayback && !video.paused && !video.seeking && !video.ended
          && (video.readyState < 4 || ahead === 0) && Number.isFinite(at)) {
          const position = video.currentTime;
          waiting = {
            at, position: Number.isFinite(position) && position >= 0 ? position : null,
            loopDuration: video.loop === true && Number.isFinite(video.duration) ? video.duration : 0,
            wrapped: false
          };
          record("stall_started");
          return;
        }
      }

      record(type);
      if (event.type === "play" || event.type === "playing") schedulePresentedFrame();
    }

    for (const eventName of [...Object.keys(VIDEO_EVENTS), "timeupdate"]) {
      video.addEventListener(eventName, onVideoEvent, { passive: true });
      removeListeners.push(() => video.removeEventListener?.(eventName, onVideoEvent, { passive: true }));
    }

    if (typeof video.requestVideoFrameCallback !== "function") record("frame_telemetry_unsupported");
    record("observer_attached");

    return freeze({
      stop() {
        if (stopped) return;
        finishWait("stall_interrupted", Number(clock()));
        cancelStartup();
        stopped = true;
        for (const remove of removeListeners) {
          try { remove(); } catch (_error) {}
        }
        try { telemetry.record({ type: "observer_detached" }); } catch (_error) {}
      }
    });
  }

  function relevantVideoMutation(node) {
    if (!node || node.nodeType !== 1) return false;
    try { return node.matches?.("video") === true || Boolean(node.querySelector?.("video")); }
    catch (_error) { return false; }
  }

  // The takeover switch's setter is returned beside the session, never put on an object a page
  // script can reach, nor in a shared map a patched prototype could read: only the userscript
  // menu, through the page bridge, can change how BTR downloads.
  function createSession(options = {}) {
    return openSession(options).session;
  }

  function openSession(options = {}) {
    const doc = options.document || root?.document || null;
    const clock = typeof options.clock === "function" ? options.clock : monotonicClock;
    const rawFlags = flagsApi.createFeatureFlags();
    const telemetry = telemetryApi.createTelemetry({ clock, enabled: false });
    // Handed over privately by the bundle; never read from the page's global object.
    const transportObserver = options.transportBridge || null;
    let transportSession = null;
    const flags = freeze({
      isEnabled: (name) => rawFlags.isEnabled(name),
      snapshot: () => rawFlags.snapshot(),
      set(name, enabled) {
        const result = rawFlags.set(name, enabled);
        if (result && name === "n9Telemetry") setN9Enabled(enabled === true);
        transportSession?.sync?.();
        return result;
      },
      setShadowRouteIntelligence(enabled) { return flags.set("n1RouteIntelligence", enabled); },
      setShadowBufferForecast(enabled) { return flags.set("n2BufferForecast", enabled); },
      setShadowStartupPolicy(enabled) { return flags.set("n3StartupPolicy", enabled); },
      setShadowRangePolicy(enabled) { return flags.set("n4RangePolicy", enabled); },
      setShadowHedgeController(enabled) { return flags.set("n5HedgeController", enabled); },
      setShadowFlowPacer(enabled) { return flags.set("n7FlowPacer", enabled); },
      enableShadowTelemetry() { return flags.set("n9Telemetry", true); },
      disableShadowTelemetry() { return flags.set("n9Telemetry", false); }
    });
    transportSession = transportObserver?.connect?.({ flags, telemetry }) || null;
    const MutationObserverCtor = options.MutationObserver || root?.MutationObserver;
    let videoObserver = null;
    let mutationObserver = null;
    let domReadyListener = null;
    let visibilityListener = null;
    let observedVideo = null;
    let started = false;

    function reconcileVideo() {
      if (!doc || !flags.isEnabled("n9Telemetry")) return;
      let next = null;
      try { next = doc.querySelector("video"); } catch (_error) {}
      if (next === observedVideo) return;
      videoObserver?.stop();
      videoObserver = null;
      observedVideo = next;
      if (next) videoObserver = attachVideoObserver(next, telemetry, { clock });
    }

    function stopObservation() {
      mutationObserver?.disconnect();
      mutationObserver = null;
      if (visibilityListener && doc) doc.removeEventListener?.("visibilitychange", visibilityListener);
      visibilityListener = null;
      if (domReadyListener && doc) doc.removeEventListener?.("DOMContentLoaded", domReadyListener);
      domReadyListener = null;
      videoObserver?.stop();
      videoObserver = null;
      observedVideo = null;
      started = false;
    }

    function startObservation() {
      if (started || !doc || !flags.isEnabled("n9Telemetry")) return;
      started = true;
      const startWhenReady = () => {
        if (!flags.isEnabled("n9Telemetry")) return;
        reconcileVideo();
        if (!visibilityListener && typeof doc.addEventListener === "function") {
          visibilityListener = () => {
            const visibilityState = doc.visibilityState === "hidden" ? "hidden" : "visible";
            telemetry.record({ type: visibilityState === "hidden" ? "page_hidden" : "page_visible", visibilityState });
          };
          doc.addEventListener("visibilitychange", visibilityListener, { passive: true });
        }
        if (typeof MutationObserverCtor === "function" && doc.documentElement) {
          mutationObserver = new MutationObserverCtor((records) => {
            const changed = records.some((record) => [...record.addedNodes, ...record.removedNodes].some(relevantVideoMutation));
            if (changed) reconcileVideo();
          });
          try { mutationObserver.observe(doc.documentElement, { childList: true, subtree: true }); }
          catch (_error) { mutationObserver = null; }
        }
      };

      if (!doc.documentElement && typeof doc.addEventListener === "function") {
        domReadyListener = () => {
          domReadyListener = null;
          startWhenReady();
        };
        doc.addEventListener("DOMContentLoaded", domReadyListener, { once: true });
      } else {
        startWhenReady();
      }
    }

    function enable() {
      flags.enableShadowTelemetry();
      return true;
    }

    function disable() {
      flags.disableShadowTelemetry();
      return true;
    }

    function clear() {
      telemetry.clear();
      transportSession?.clear?.();
    }

    function setTakeover(enabled) {
      const result = rawFlags.setControlledMode(enabled === true);
      transportSession?.sync?.();
      return result;
    }

    function setFlag(name, enabled) {
      return flags.set(name, enabled);
    }

    function setN9Enabled(enabled) {
      telemetry.setEnabled(enabled);
      if (enabled) startObservation();
      else {
        telemetry.clear();
        stopObservation();
      }
    }

    function summary() {
      const snapshot = telemetry.snapshot();
      const counts = Object.create(null);
      for (const event of snapshot.events) counts[event.type] = (counts[event.type] || 0) + 1;
      return freeze({
        enabled: flags.isEnabled("n9Telemetry"),
        takeover: flags.isEnabled("controlledMode"),
        storage: "memory-only",
        eventCount: snapshot.eventCount,
        estimatedBytes: snapshot.estimatedBytes,
        maxBytes: snapshot.maxBytes,
        maxEntries: snapshot.maxEntries,
        maxAgeMs: snapshot.maxAgeMs,
        counts: freeze({ ...counts }),
        // Route aliases and counts only: no host, address or signature.
        transport: (() => { try { return transportSession?.snapshot?.() || null; } catch (_error) { return null; } })(),
        modules: MODULE_STATUS
      });
    }

    const session = freeze({
      flags,
      telemetry,
      transportObserver: transportSession,
      enable,
      disable,
      clear,
      setFlag,
      summary,
      exportJSONL: () => telemetry.exportJSONL(),
      startObservation,
      stopObservation
    });
    return { session, setTakeover };
  }

  function renderDashboard(doc, session) {
    if (!doc?.createElement || !session) return null;
    try { doc.getElementById?.("btr-nova-diagnostics-panel")?.remove(); } catch (_error) {}
    const panel = doc.createElement("section");
    panel.id = "btr-nova-diagnostics-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "BTR NOVA local diagnostics");
    panel.style.cssText = "position:fixed;z-index:2147483647;right:16px;top:16px;width:min(360px,calc(100vw - 32px));max-height:70vh;overflow:auto;padding:16px;background:#111827;color:#f9fafb;border:1px solid #64748b;border-radius:10px;font:13px/1.5 system-ui,sans-serif;box-shadow:0 8px 32px #0008";
    const title = doc.createElement("strong");
    title.textContent = "BTR NOVA · Local N9 trace";
    const summary = doc.createElement("pre");
    summary.style.cssText = "white-space:pre-wrap;overflow-wrap:anywhere;margin:12px 0";
    summary.textContent = JSON.stringify(session.summary(), null, 2);
    const close = doc.createElement("button");
    close.type = "button";
    close.textContent = "Close";
    close.addEventListener("click", () => panel.remove(), { once: true });
    panel.append(title, summary, close);
    (doc.body || doc.documentElement)?.append(panel);
    return panel;
  }

  function downloadTrace(doc, session, BlobCtor = root?.Blob, URLApi = root?.URL) {
    if (!doc?.createElement || typeof BlobCtor !== "function" || !URLApi?.createObjectURL) return false;
    const jsonl = session?.exportJSONL?.();
    if (!jsonl) return false;
    let objectUrl = "";
    try {
      objectUrl = URLApi.createObjectURL(new BlobCtor([jsonl], { type: "application/x-ndjson" }));
      const anchor = doc.createElement("a");
      anchor.href = objectUrl;
      anchor.download = "btr-nova-local-trace.jsonl";
      anchor.hidden = true;
      (doc.body || doc.documentElement)?.append(anchor);
      anchor.click();
      anchor.remove();
      root?.setTimeout?.(() => URLApi.revokeObjectURL(objectUrl), 0);
      return true;
    } catch (_error) {
      if (objectUrl) {
        try { URLApi.revokeObjectURL(objectUrl); } catch (_ignored) {}
      }
      return false;
    }
  }

  // Why N1 left BTR's order as it was, in the panel's words; any other reason shows as is.
  const FALLBACK_LABELS = freeze({
    not_learned_yet: "還在學習", other_player: "換了播放器", single_route: "只有一個節點",
    ambiguous_same_host: "節點重複", invalid_request: "請求不適用", invalid_proposal: "建議不適用",
    n1_error: "N1 出錯", n1_fallback: "樣本不足"
  });

  // One line for BTR's settings panel: is the takeover on, and is it doing anything.
  function describeTakeover(session) {
    let takeover = null;
    try { takeover = session?.summary?.().transport?.takeover || null; } catch (_error) { takeover = null; }
    if (!takeover) return "無法使用：下載器沒有連上 NOVA";
    if (!takeover.enabled) return "關閉 · 使用 BTR 原本的節點順序";
    if (!takeover.asked) return "開啟 · 等待下載";
    let line = `開啟 · 已調整 ${takeover.applied}/${takeover.asked} 次備用節點順序`;
    let top = null;
    for (const [reason, count] of Object.entries(takeover.fallbacks || {})) {
      if (!top || count > top[1]) top = [reason, count];
    }
    if (top) line += ` · 未調整主因：${FALLBACK_LABELS[top[0]] || top[0]}（${top[1]}）`;
    return line;
  }

  let pageBridgeInstalled = false;
  let pageBridge = null;

  function isManagerCommand(command) {
    return command === "enable" || command === "disable" || command === "diagnostics" || command === "export"
      || command === "clear" || command === "takeover-on" || command === "takeover-off";
  }

  // One bridge per page load. The first call is BTR's own, from the page code it injects at
  // document-start. A later call, from a page script with a root, document, key or session of
  // its own choosing, gets that first bridge (or nothing) and changes nothing (0.7.3 review).
  function installPageBridge(options = {}) {
    if (pageBridgeInstalled) return pageBridge;
    pageBridgeInstalled = true;
    const pageRoot = options.root || root;
    const doc = options.document || pageRoot?.document || null;
    if (!pageRoot || !doc || typeof doc.addEventListener !== "function") return null;
    try {
      const existing = pageRoot.__BTR_NOVA_PAGE_BRIDGE__;
      if (existing) return (pageBridge = existing);
    } catch (_error) {}

    // Manager commands carry a rising sequence number and an HMAC-SHA256 under a per-load key
    // that the loader writes into this page code; the key never crosses the DOM. The check is
    // synchronous plain JavaScript whose built-ins were captured when it loaded, so no promise,
    // WebCrypto object or page-patchable method lies between a command and its check, and
    // BTR's start waits for nothing. Without a valid key, commands stay off.
    const mac = typeof options.commandKey === "string" && typeof macApi?.createCommandMac === "function"
      ? macApi.createCommandMac(options.commandKey) : null;
    const authStatus = mac ? "ready" : "unavailable";
    let ready = false;
    let session = null;
    let setTakeover = null;
    let lastSequence = 0;
    const state = freeze({
      get ready() { return ready; },
      get session() { return session; },
      get commandAuth() { return authStatus; }
    });
    try { Object.defineProperty(pageRoot, "__BTR_NOVA_PAGE_BRIDGE__", { configurable: false, value: state }); }
    catch (_error) {
      try { pageRoot.__BTR_NOVA_PAGE_BRIDGE__ = state; } catch (_ignored) { return null; }
    }
    pageBridge = state;
    let observer = null;

    function run(command) {
      if (command === "enable") session.enable();
      else if (command === "disable") session.disable();
      else if (command === "diagnostics") renderDashboard(doc, session);
      else if (command === "export") downloadTrace(doc, session, pageRoot.Blob, pageRoot.URL);
      else if (command === "clear") session.clear();
      else if (command === "takeover-on") setTakeover(true);
      else if (command === "takeover-off") setTakeover(false);
    }

    function onCommand(event) {
      if (!mac || !session) return;
      let command;
      let sequence;
      let tag;
      try {
        const detail = event.detail;
        if (typeof detail !== "string" || detail.length > 256) return;
        const message = JSON.parse(detail);
        if (!message || typeof message !== "object" || message.v !== 2 || Object.keys(message).length !== 4) return;
        command = message.command;
        sequence = message.sequence;
        tag = message.mac;
      } catch (_error) { return; }
      // Each value is read once into a local; only operators check them from here on.
      if (typeof command !== "string" || !isManagerCommand(command)) return;
      if (typeof sequence !== "number" || !(sequence > lastSequence) || !(sequence <= 9007199254740991) || sequence % 1 !== 0) return;
      if (typeof tag !== "string" || mac.verify(command, sequence, tag) !== true) return;
      // A replayed or older command counts for nothing.
      lastSequence = sequence;
      try { run(command); } catch (_error) {}
    }

    function startWhenReady() {
      if (ready || !doc.documentElement) return ready;
      try {
        // Always this bridge's own session: one found on the page's global object is not adopted.
        const opened = openSession({ document: doc, clock: options.clock, MutationObserver: options.MutationObserver, transportBridge: options.transportBridge });
        session = opened.session;
        setTakeover = opened.setTakeover;
        pageRoot.__BTR_NOVA_SESSION__ = session;
        // BTR's settings panel shows the switch and what it is doing. It only reads: the switch
        // itself is handled by the manager, which sees the user's real click.
        try {
          options.panelView?.(freeze({
            isOn: () => session.flags.isEnabled("controlledMode"),
            describe: () => describeTakeover(session)
          }));
        } catch (_error) {}
        if (mac) doc.addEventListener("btr-nova-manager-command", onCommand);
        ready = true;
        doc.documentElement.setAttribute?.("data-btr-nova-page-ready", "1");
        const EventCtor = options.CustomEvent || pageRoot.CustomEvent;
        if (typeof EventCtor === "function") {
          doc.dispatchEvent(new EventCtor("btr-nova-page-ready", {
            detail: JSON.stringify({ v: 2, ready: true })
          }));
        }
        observer?.disconnect?.();
        observer = null;
        doc.removeEventListener?.("DOMContentLoaded", startWhenReady);
        return true;
      } catch (_error) {
        return false;
      }
    }

    if (!startWhenReady()) {
      doc.addEventListener("DOMContentLoaded", startWhenReady, { once: true });
      const MutationObserverCtor = options.MutationObserver || pageRoot.MutationObserver;
      if (typeof MutationObserverCtor === "function") {
        try {
          observer = new MutationObserverCtor(startWhenReady);
          observer.observe(doc, { childList: true, subtree: true });
        } catch (_error) { observer = null; }
      }
    }
    return state;
  }

  async function bootstrap(options = {}) {
    const doc = options.document || root?.document || null;
    const manager = options.managerApi || null;
    const { session, setTakeover } = openSession({ document: doc, clock: options.clock, MutationObserver: options.MutationObserver, transportBridge: options.transportBridge });
    try {
      if (typeof manager?.getValue === "function" && await manager.getValue(PREFERENCE_KEY, false) === true) session.enable();
    } catch (_error) {
      // A broken local preference API leaves N9 disabled.
    }
    try {
      if (typeof manager?.getValue === "function" && await manager.getValue(TAKEOVER_PREFERENCE_KEY, false) === true) setTakeover(true);
    } catch (_error) {
      // and the takeover switch off.
    }

    const savePreference = async (enabled) => {
      try { if (typeof manager?.setValue === "function") await manager.setValue(PREFERENCE_KEY, enabled === true); }
      catch (_error) {}
    };
    const saveTakeover = async (enabled) => {
      try { if (typeof manager?.setValue === "function") await manager.setValue(TAKEOVER_PREFERENCE_KEY, enabled === true); }
      catch (_error) {}
    };
    const commands = [
      ["NOVA: Enable local N9 shadow telemetry", async () => { session.enable(); await savePreference(true); }],
      ["NOVA: Disable local N9 shadow telemetry", async () => { session.disable(); await savePreference(false); }],
      ["NOVA 接管（實驗）：開啟", async () => { setTakeover(true); await saveTakeover(true); }],
      ["NOVA 接管（實驗）：關閉", async () => { setTakeover(false); await saveTakeover(false); }],
      ["NOVA: Open local diagnostics", () => renderDashboard(doc, session)],
      ["NOVA: Export current local trace", () => downloadTrace(doc, session, options.Blob, options.URL)],
      ["NOVA: Clear current local trace", () => session.clear()]
    ];
    const register = options.registerMenuCommand || root?.GM_registerMenuCommand;
    if (typeof register === "function") {
      for (const [label, action] of commands) {
        try { register(label, () => { Promise.resolve().then(action).catch(() => {}); }); }
        catch (_error) {}
      }
    }
    return session;
  }

  return freeze({
    PREFERENCE_KEY,
    TAKEOVER_PREFERENCE_KEY,
    MODULE_STATUS,
    VIDEO_EVENTS,
    bufferAheadSeconds,
    attachVideoObserver,
    createSession,
    renderDashboard,
    downloadTrace,
    installPageBridge,
    bootstrap
  });
});

(function installNovaStartupPolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_STARTUP_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaStartupPolicyModule() {
  "use strict";

const STRATEGY_VERSION = "nova-n3-startup-shadow-0.3.1";
const MIN_TARGET_SECONDS = 2.5;
const MAX_TARGET_SECONDS = 12;
const N2_RISK_KINDS = new Set(["calibrated_stall_probability", "known_common_buffer_exceeds_horizon"]);

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function clampTarget(value) {
    return Math.max(MIN_TARGET_SECONDS, Math.min(MAX_TARGET_SECONDS, value));
  }

  function createStartupPolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 3000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = finite(proposalTtlMs, 100, 30000) ?? 3000;
    let generation = null;
    let active = enabled === true;
    let decisionSequence = 0;

    function beginSession(sessionGeneration) {
      const value = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (value === null || !Number.isInteger(value)) return false;
      if (generation !== value) decisionSequence = 0;
      generation = value;
      return true;
    }

    function fallback(context, baseTarget, reason) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER) ?? 0;
      const sessionGeneration = finite(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const forecastExpiry = finite(context?.forecast?.expiryMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: sessionGeneration !== null && Number.isInteger(sessionGeneration) ? sessionGeneration : null,
        decisionId: null,
        baselineTargetSeconds: baseTarget,
        startupTargetSeconds: baseTarget,
        finalTargetSeconds: baseTarget,
        reasonCodes: Object.freeze(["n3.shadow_only", "n3.baseline_fallback", reason]),
        expiryMonotonicMs: forecastExpiry === null ? at + ttl : Math.min(at + ttl, forecastExpiry),
        fallback: "BASELINE_STARTUP_TARGET",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const base = finite(context.baselineTargetSeconds, 0, 60);
      const baseline = base === null ? MIN_TARGET_SECONDS : clampTarget(base);
      if (!active) return fallback(context, baseline, "n3.flag_off");
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) {
        return fallback(context, baseline, "n3.stale_or_invalid_generation");
      }
      if (base === null || base < MIN_TARGET_SECONDS || base > MAX_TARGET_SECONDS) {
        return fallback(context, baseline, "n3.baseline_target_out_of_bounds");
      }
      if (context.audioReady !== true || context.videoReady !== true || context.playRequested !== true) {
        return fallback(context, baseline, "n3.common_readiness_or_play_intent_not_met");
      }
      if (context.hidden === true || context.paused === true || context.seeking === true || context.sourceSwitching === true) {
        return fallback(context, baseline, "n3.inactive_or_transitioning_context");
      }
      if (context.hidden !== false || context.paused !== false || context.seeking !== false || context.sourceSwitching !== false) {
        return fallback(context, baseline, "n3.activity_state_unknown");
      }

      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const forecast = context.forecast;
      const forecastGeneration = finite(forecast?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const forecastExpiry = finite(forecast?.expiryMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      const risk = finite(forecast?.pStallWithinH, 0, 1);
      const calibratedUncertainty = finite(forecast?.calibratedUncertainty, 0, 1);
      const commonBuffer = finite(forecast?.commonPlayableBufferSeconds, 0, 3600);
      const calibrationId = typeof forecast?.calibrationId === "string" && /^[a-z\d._:-]{1,80}$/i.test(forecast.calibrationId)
        ? forecast.calibrationId : null;
      const calibratedEvidence = forecast?.riskKind === "calibrated_stall_probability"
        && forecast.calibrationStatus === "calibrated" && calibrationId !== null && calibratedUncertainty !== null;
      const deterministicBound = forecast?.riskKind === "known_common_buffer_exceeds_horizon"
        && forecast.calibrationStatus === "deterministic_bound" && risk === 0;
      if (at === null || forecast?.strategyVersion !== "nova-n2-buffer-0.3.1" || forecast?.mode !== "shadow"
        || forecastGeneration !== sessionGeneration || forecastExpiry === null || forecastExpiry <= at
        || !N2_RISK_KINDS.has(forecast?.riskKind) || risk === null || commonBuffer === null
        || (!calibratedEvidence && !deterministicBound)) {
        return fallback(context, baseline, "n3.missing_or_invalid_forecast");
      }

      // Only an explicitly calibrated risk can raise the proposal. Uncalibrated data never
      // pushes startup below the existing baseline; the final target stays within 8.0 bounds.
      const canRaise = forecast.riskKind === "calibrated_stall_probability"
        && calibratedEvidence && forecast.confidence === "high" && calibratedUncertainty <= 0.2 && risk >= 0.5;
      const increase = canRaise ? Math.min(3, Math.max(0.5, risk * 4)) : 0;
      const finalTarget = clampTarget(baseline + increase);
      decisionSequence += 1;
      const reasons = ["n3.shadow_only", "n3.single_final_target"];
      if (canRaise) reasons.push("n3.high_confidence_stall_risk");
      else reasons.push("n3.keep_baseline_target");
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        decisionId: `n3-${sessionGeneration}-${decisionSequence}`,
        baselineTargetSeconds: baseline,
        startupTargetSeconds: finalTarget,
        finalTargetSeconds: finalTarget,
        calibrationId: calibratedEvidence ? calibrationId : null,
        reasonCodes: Object.freeze(reasons),
        expiryMonotonicMs: Math.min(at + ttl, forecastExpiry),
        fallback: "BASELINE_STARTUP_TARGET",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { decisionSequence = 0; },
      limits: Object.freeze({ minSeconds: MIN_TARGET_SECONDS, maxSeconds: MAX_TARGET_SECONDS })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MIN_TARGET_SECONDS, MAX_TARGET_SECONDS, createStartupPolicy });
});

(function installNovaRangePolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_RANGE_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaRangePolicyModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n4-range-shadow-0.4.1";
  const MIN_FRAGMENT_BYTES = 16 * 1024;
  const MAX_FRAGMENT_BYTES = 1024 * 1024;
  const HARD_BUFFER_BYTES = 8 * 1024 * 1024;
  const HIGH_WATERMARK_BYTES = 7 * 1024 * 1024;
  const AUDIO_CRITICAL_SECONDS = 2.5;

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function int(value, min, max) {
    const number = finite(value, min, max);
    return number === null || !Number.isSafeInteger(number) ? null : number;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function createRangePolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 2500, ageingMs = 2000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = int(proposalTtlMs, 100, 10000) ?? 2500;
    const ageing = int(ageingMs, 100, 30000) ?? 2000;
    let generation = null;
    let active = enabled === true;
    let decision = 0;

    function beginSession(value) {
      const next = int(value, 0, Number.MAX_SAFE_INTEGER);
      if (next === null) return false;
      if (generation !== next) decision = 0;
      generation = next;
      return true;
    }

    function fallback(context, reason, at = now()) {
      const contextGeneration = int(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const time = finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        decisionId: null,
        priorityClass: null,
        fragmentSizeBytes: null,
        deadlineMonotonicMs: null,
        yieldToAudio: false,
        activeRangeMutation: false,
        reasonCodes: Object.freeze(["n4.shadow_only", "n4.baseline_scheduler_fallback", reason]),
        expiryMonotonicMs: time + ttl,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const contextGeneration = int(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const baselineOrder = Array.isArray(context.baselineQueueOrder) ? context.baselineQueueOrder : [];
      const trackKind = typeof context.trackKind === "string" ? context.trackKind : "";
      const deadline = finite(context.deadlineMonotonicMs, 0, Number.MAX_SAFE_INTEGER);
      const goodput = finite(context.goodputBytesPerSecond, 1, 2 ** 31);
      const ageMs = finite(context.taskAgeMs, 0, 60 * 60 * 1000);
      const bufferBytes = int(context.bufferedBytes, 0, 64 * 1024 * 1024);
      const inFlightBytes = int(context.inFlightBytes, 0, 64 * 1024 * 1024);
      const audioAhead = finite(context.audioBufferAheadSeconds, 0, 3600);
      const commonAhead = finite(context.commonBufferAheadSeconds, 0, 3600);
      if (!active) return fallback(context, "n4.flag_off", at);
      if (at === null || contextGeneration === null || contextGeneration !== generation) return fallback(context, "n4.stale_generation", at);
      if (deadline === null || deadline <= at || goodput === null || ageMs === null || bufferBytes === null || inFlightBytes === null
        || audioAhead === null || commonAhead === null || !["audio", "video"].includes(trackKind)) {
        return fallback(context, "n4.missing_or_invalid_context", at);
      }

      const headroom = Math.max(0, HARD_BUFFER_BYTES - bufferBytes - inFlightBytes);
      if (bufferBytes >= HIGH_WATERMARK_BYTES || headroom < MIN_FRAGMENT_BYTES) {
        return fallback(context, "n4.buffer_budget_reached", at);
      }

      const slackMs = deadline - at;
      const expectedRemaining = finite(context.expectedRemainingBytes, 1, 2 ** 31);
      const predictedTransferMs = Math.max(1, (expectedRemaining ?? MIN_FRAGMENT_BYTES) / goodput * 1000);
      const agePromoted = ageMs >= ageing;
      const yieldToAudio = trackKind === "video" && audioAhead <= AUDIO_CRITICAL_SECONDS;
      let priorityClass = trackKind === "audio" && audioAhead <= AUDIO_CRITICAL_SECONDS
        ? "audio-critical"
        : context.startup === true ? "startup"
          : slackMs <= predictedTransferMs ? "deadline" : "normal";
      if (agePromoted && priorityClass === "normal") priorityClass = "deadline";
      if (yieldToAudio && priorityClass !== "audio-critical") priorityClass = "background";

      const targetTransferMs = Math.max(50, Math.min(300, slackMs / (priorityClass === "deadline" ? 1.5 : 3)));
      const desired = Math.max(MIN_FRAGMENT_BYTES, Math.min(MAX_FRAGMENT_BYTES, Math.floor(goodput * targetTransferMs / 1000)));
      const remaining = expectedRemaining;
      if (remaining === null) return fallback(context, "n4.invalid_remaining_bytes", at);
      const fragmentSizeBytes = Math.max(1, Math.min(desired, remaining, headroom));
      const baselineRank = baselineOrder.indexOf(context.baselineQueueClass);
      const reasonCodes = ["n4.shadow_only", "n4.in_flight_range_unchanged"];
      if (priorityClass === "audio-critical") reasonCodes.push("n4.audio_starvation_priority");
      if (priorityClass === "deadline") reasonCodes.push("n4.deadline_slack_priority");
      if (agePromoted) reasonCodes.push("n4.ageing_promotion");
      if (yieldToAudio) reasonCodes.push("n4.video_yields_to_audio");
      if (baselineRank >= 0) reasonCodes.push("n4.baseline_queue_class_present");
      decision += 1;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: contextGeneration,
        decisionId: `n4-${contextGeneration}-${decision}`,
        priorityClass,
        fragmentSizeBytes,
        deadlineMonotonicMs: deadline,
        yieldToAudio,
        activeRangeMutation: false,
        hardLimits: Object.freeze({ maxFragmentBytes: MAX_FRAGMENT_BYTES, maxBufferBytes: HARD_BUFFER_BYTES, highWatermarkBytes: HIGH_WATERMARK_BYTES }),
        reasonCodes: Object.freeze(reasonCodes),
        expiryMonotonicMs: Math.min(at + ttl, deadline),
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { decision = 0; },
      limits: Object.freeze({ minFragmentBytes: MIN_FRAGMENT_BYTES, maxFragmentBytes: MAX_FRAGMENT_BYTES, hardBufferBytes: HARD_BUFFER_BYTES, highWatermarkBytes: HIGH_WATERMARK_BYTES })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MIN_FRAGMENT_BYTES, MAX_FRAGMENT_BYTES, HARD_BUFFER_BYTES, HIGH_WATERMARK_BYTES, createRangePolicy });
});

(function installNovaHedgePolicy(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_HEDGE_POLICY__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaHedgePolicyModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n5-hedge-shadow-0.4.0";
  const MAX_EXTRA_BYTES = 2 * 1024 * 1024;
  const MAX_PER_SEGMENT = 1;
  const MAX_ACTIVE_HEDGES = 2;
  const MAX_HEDGE_BUFFER_SECONDS = 8;
  const NON_DEGRADATION_STATUS = new Set([403, 412, 429]);

  function finite(value, min, max) {
    const number = Number(value);
    return Number.isFinite(number) && number >= min && number <= max ? number : null;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function createHedgePolicy({ clock = defaultClock, enabled = false, proposalTtlMs = 1500 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    const ttl = Math.max(100, Math.min(10000, Number(proposalTtlMs) || 1500));
    let generation = null;
    let active = enabled === true;
    let sequence = 0;

    function beginSession(value) {
      const next = finite(value, 0, Number.MAX_SAFE_INTEGER);
      if (next === null || !Number.isInteger(next)) return false;
      if (generation !== next) sequence = 0;
      generation = next;
      return true;
    }

    function fallback(context, reason, at = now()) {
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: Number.isInteger(context?.sessionGeneration) ? context.sessionGeneration : null,
        decisionId: null,
        action: "none",
        maxExtraBytes: 0,
        reasonCodes: Object.freeze(["n5.shadow_only", "n5.baseline_hedge_fallback", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + ttl,
        fallback: "BASELINE_BUFFER_AWARE_HEDGE",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (!active) return fallback(context, "n5.flag_off", at);
      if (at === null || sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) {
        return fallback(context, "n5.stale_generation", at);
      }

      const status = finite(context.httpStatus, 0, 599) ?? 0;
      const failureClass = String(context.failureClass || "");
      const primaryState = String(context.primaryState || "pending");
      const segmentBytes = finite(context.segmentBytes, 1, 2 ** 31);
      const slackMs = finite(context.deadlineSlackMs, 0, 24 * 60 * 60 * 1000);
      const primaryRemainingMs = finite(context.primaryRemainingMs, 0, 24 * 60 * 60 * 1000);
      const alternateRemainingMs = finite(context.alternateRemainingMs, 0, 24 * 60 * 60 * 1000);
      const bufferAhead = finite(context.commonBufferAheadSeconds, 0, 3600);
      const usedBytes = finite(context.extraBytesUsed, 0, Number.MAX_SAFE_INTEGER);
      const configuredBudget = finite(context.extraBytesBudget, 0, Number.MAX_SAFE_INTEGER);
      const attempts = finite(context.attemptsForSegment, 0, 100);
      const activeHedges = finite(context.activeHedges, 0, 100);
      if (segmentBytes === null || slackMs === null || primaryRemainingMs === null || alternateRemainingMs === null
        || bufferAhead === null || usedBytes === null || configuredBudget === null || attempts === null || activeHedges === null
        || context.alternateApproved !== true || typeof context.alternateFailureDomain !== "string") {
        return fallback(context, "n5.missing_or_invalid_context", at);
      }
      if (status === 429 || context.outcome === "rate_limited") return fallback(context, "n5.rate_limit_is_not_route_degradation", at);
      if (NON_DEGRADATION_STATUS.has(status)) return fallback(context, "n5.http_refusal_is_not_route_degradation", at);
      if (context.aborted === true || failureClass === "abort") return fallback(context, "n5.user_or_session_cancel", at);
      if (context.alternateFailureDomain === String(context.primaryFailureDomain || "")) {
        return fallback(context, "n5.same_failure_domain", at);
      }
      if (attempts >= MAX_PER_SEGMENT) return fallback(context, "n5.per_segment_attempt_cap", at);
      if (activeHedges >= MAX_ACTIVE_HEDGES) return fallback(context, "n5.concurrent_hedge_cap", at);
      if (bufferAhead > MAX_HEDGE_BUFFER_SECONDS) return fallback(context, "n5.buffer_sufficient", at);

      const remainingBudget = Math.max(0, Math.min(MAX_EXTRA_BYTES - usedBytes, configuredBudget - usedBytes));
      const budgetCanCoverSegment = segmentBytes <= remainingBudget;
      const deadlineLikelyMissed = primaryRemainingMs > slackMs;
      if (primaryState === "failed") {
        if (!["timeout", "network", "http_5xx"].includes(failureClass) || context.alternateFailureDomain === "") {
          return fallback(context, "n5.primary_failure_not_eligible", at);
        }
        sequence += 1;
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration,
          decisionId: `n5-${sessionGeneration}-${sequence}`,
          action: "serial_failover",
          maxExtraBytes: 0,
          reasonCodes: Object.freeze(["n5.shadow_only", "n5.primary_failed", "n5.no_parallel_duplicate_bytes"]),
          expiryMonotonicMs: at + ttl,
          fallback: "BASELINE_BUFFER_AWARE_HEDGE",
          mode: "shadow"
        });
      }
      if (primaryState !== "pending" || !deadlineLikelyMissed || alternateRemainingMs >= primaryRemainingMs || !budgetCanCoverSegment) {
        return fallback(context, !budgetCanCoverSegment ? "n5.extra_bytes_budget_exhausted" : "n5.hedge_not_justified", at);
      }

      sequence += 1;
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        decisionId: `n5-${sessionGeneration}-${sequence}`,
        action: "hedge",
        maxExtraBytes: segmentBytes,
        hardCaps: Object.freeze({ maxExtraBytes: MAX_EXTRA_BYTES, maxPerSegment: MAX_PER_SEGMENT, maxActiveHedges: MAX_ACTIVE_HEDGES }),
        reasonCodes: Object.freeze(["n5.shadow_only", "n5.deadline_miss_predicted", "n5.alternate_faster", "n5.distinct_failure_domain", "n5.duplicate_bytes_budgeted"]),
        expiryMonotonicMs: at + ttl,
        fallback: "BASELINE_BUFFER_AWARE_HEDGE",
        mode: "shadow"
      });
    }

    return Object.freeze({
      beginSession,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() { sequence = 0; },
      limits: Object.freeze({ maxExtraBytes: MAX_EXTRA_BYTES, maxPerSegment: MAX_PER_SEGMENT, maxActiveHedges: MAX_ACTIVE_HEDGES })
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MAX_EXTRA_BYTES, MAX_PER_SEGMENT, MAX_ACTIVE_HEDGES, createHedgePolicy });
});

(function installNovaFlowPacer(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_FLOW_PACER__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaFlowPacerModule() {
  "use strict";

  const STRATEGY_VERSION = "nova-n7-flow-shadow-0.4.1";
  const ROUTE_ID = /^route_[1-9]\d{0,2}$/;
  const REQUEST_CLASSES = new Set(["audio", "video", "metadata"]);
  const MAX_INFLIGHT_BYTES = 8 * 1024 * 1024;
  const SOFT_INFLIGHT_BYTES = 4 * 1024 * 1024;
  const MAX_INFLIGHT_REQUESTS = 64;
  const MAX_DELAY_MS = 250;
  const AUDIO_CRITICAL_SECONDS = 2.5;

  function finite(value, min, max) {
    return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
  }

  function int(value, min, max) {
    const number = finite(value, min, max);
    return number === null || !Number.isSafeInteger(number) ? null : number;
  }

  function defaultClock() {
    try { return globalThis.performance.now(); }
    catch (_error) { return Date.now(); }
  }

  function createFlowPacer({ clock = defaultClock, enabled = false, measurementTtlMs, reservationTtlMs = 120000 } = {}) {
    const now = typeof clock === "function" ? clock : defaultClock;
    // Legacy reservationTtlMs is retained as a measurement-freshness setting only. It never
    // releases ownership of a real request or frees its hard-budget reservation.
    const measurementTtl = int(measurementTtlMs ?? reservationTtlMs, 1000, 30 * 60 * 1000) ?? 120000;
    const reservations = new Map();
    let generation = null;
    let active = enabled === true;
    let nextToken = 0;
    let approvedRoutes = new Set();

    function totalsForRoute(routeId) {
      let bytes = 0;
      let requests = 0;
      for (const reservation of reservations.values()) {
        if (reservation.routeId !== routeId) continue;
        bytes += reservation.bytes;
        requests += 1;
      }
      return { bytes, requests };
    }

    function totals() {
      let bytes = 0;
      for (const reservation of reservations.values()) bytes += reservation.bytes;
      return { bytes, requests: reservations.size };
    }

    function beginSession(sessionGeneration, approvedRouteIds) {
      const next = finite(sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      if (next === null || !Number.isInteger(next) || !Array.isArray(approvedRouteIds)) return false;
      const routes = new Set(approvedRouteIds.filter((id) => typeof id === "string" && ROUTE_ID.test(id)).slice(0, 16));
      if (routes.size === 0) return false;
      generation = next;
      approvedRoutes = routes;
      return true;
    }

    function registerRequest(request) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      if (!active || !request || request.provenance !== "actual_request" || generation === null
        || request.sessionGeneration !== generation) return null;
      const routeId = typeof request.routeId === "string" ? request.routeId : "";
      const requestClass = typeof request.requestClass === "string" ? request.requestClass : "";
      const bytes = int(request.expectedBytes, 1, MAX_INFLIGHT_BYTES);
      if (at === null || !ROUTE_ID.test(routeId) || !approvedRoutes.has(routeId) || !REQUEST_CLASSES.has(requestClass) || bytes === null) return null;
      if (reservations.size >= MAX_INFLIGHT_REQUESTS) return null;
      if (totals().bytes + bytes > MAX_INFLIGHT_BYTES) return null;
      nextToken += 1;
      const token = `n7-${generation}-${nextToken}`;
      reservations.set(token, { routeId, requestClass, bytes, startedAt: at });
      return token;
    }

    function completeRequest(token) {
      return typeof token === "string" && reservations.delete(token);
    }

    function confirmCancellation(token) {
      return typeof token === "string" && reservations.delete(token);
    }

    function fallback(context, reason, at = now()) {
      const sessionGeneration = finite(context?.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration: sessionGeneration !== null && Number.isInteger(sessionGeneration) ? sessionGeneration : null,
        routeId: null,
        pacingDelayMs: 0,
        yieldToBaseline: true,
        inFlightBytes: 0,
        reasonCodes: Object.freeze(["n7.shadow_only", "n7.baseline_scheduler_fallback", reason]),
        expiryMonotonicMs: (finite(at, 0, Number.MAX_SAFE_INTEGER) ?? 0) + 1000,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function propose(context = {}) {
      const at = finite(now(), 0, Number.MAX_SAFE_INTEGER);
      const sessionGeneration = finite(context.sessionGeneration, 0, Number.MAX_SAFE_INTEGER);
      const routeId = typeof context.routeId === "string" ? context.routeId : "";
      const requestClass = typeof context.requestClass === "string" ? context.requestClass : "";
      const nextBytes = int(context.nextRequestBytes, 1, MAX_INFLIGHT_BYTES);
      const deadlineSlackMs = finite(context.deadlineSlackMs, 0, 24 * 60 * 60 * 1000);
      const commonBuffer = finite(context.commonBufferAheadSeconds, 0, 3600);
      const audioAhead = finite(context.audioBufferAheadSeconds, 0, 3600);
      if (!active) return fallback(context, "n7.flag_off", at);
      if (at === null || sessionGeneration === null || !Number.isInteger(sessionGeneration) || sessionGeneration !== generation) return fallback(context, "n7.stale_generation", at);
      if (!ROUTE_ID.test(routeId) || !approvedRoutes.has(routeId) || !REQUEST_CLASSES.has(requestClass)
        || nextBytes === null || deadlineSlackMs === null || commonBuffer === null || audioAhead === null) {
        return fallback(context, "n7.missing_or_invalid_context", at);
      }

      const global = totals();
      const route = totalsForRoute(routeId);
      const urgent = context.audioStarvation === true || (requestClass === "audio" && audioAhead <= AUDIO_CRITICAL_SECONDS)
        || deadlineSlackMs <= 250 || commonBuffer <= AUDIO_CRITICAL_SECONDS;
      if (urgent) {
        return Object.freeze({
          strategyVersion: STRATEGY_VERSION,
          sessionGeneration,
          routeId,
          pacingDelayMs: 0,
          yieldToBaseline: true,
          inFlightBytes: route.bytes,
          reasonCodes: Object.freeze(["n7.shadow_only", "n7.no_starvation", "n7.urgent_audio_or_deadline_bypasses_pacing"]),
          expiryMonotonicMs: at + 1000,
          fallback: "BASELINE_SCHEDULER",
          mode: "shadow"
        });
      }

      const projectedBytes = global.bytes + nextBytes;
      const pressure = Math.max(0, projectedBytes - SOFT_INFLIGHT_BYTES);
      const delay = Math.min(MAX_DELAY_MS, Math.max(0, Math.ceil(pressure / SOFT_INFLIGHT_BYTES * 100)));
      return Object.freeze({
        strategyVersion: STRATEGY_VERSION,
        sessionGeneration,
        routeId,
        pacingDelayMs: delay,
        yieldToBaseline: false,
        inFlightBytes: route.bytes,
        globalInFlightBytes: global.bytes,
        inFlightRequests: global.requests,
        hardCaps: Object.freeze({ maxInFlightBytes: MAX_INFLIGHT_BYTES, maxInFlightRequests: MAX_INFLIGHT_REQUESTS, maxDelayMs: MAX_DELAY_MS }),
        reasonCodes: Object.freeze(delay > 0 ? ["n7.shadow_only", "n7.application_layer_pacing_suggestion"] : ["n7.shadow_only", "n7.no_pacing_pressure"]),
        expiryMonotonicMs: at + 1000,
        fallback: "BASELINE_SCHEDULER",
        mode: "shadow"
      });
    }

    function snapshot() {
      const measuredAt = finite(now(), 0, Number.MAX_SAFE_INTEGER) ?? 0;
      let staleMeasurementCount = 0;
      for (const reservation of reservations.values()) {
        if (measuredAt - reservation.startedAt >= measurementTtl) staleMeasurementCount += 1;
      }
      const byRoute = Object.create(null);
      for (const routeId of approvedRoutes) byRoute[routeId] = Object.freeze(totalsForRoute(routeId));
      for (const reservation of reservations.values()) {
        if (!Object.hasOwn(byRoute, reservation.routeId)) byRoute[reservation.routeId] = Object.freeze(totalsForRoute(reservation.routeId));
      }
      return Object.freeze({
        enabled: active,
        sessionGeneration: generation,
        total: Object.freeze(totals()),
        byRoute: Object.freeze(byRoute),
        measurementTtlMs: measurementTtl,
        staleMeasurementCount
      });
    }

    return Object.freeze({
      beginSession,
      registerRequest,
      completeRequest,
      confirmCancellation,
      propose,
      setEnabled(value) { active = value === true; return active; },
      clear() {
        if (reservations.size > 0) return false;
        generation = null;
        approvedRoutes = new Set();
        return true;
      },
      limits: Object.freeze({ maxInFlightBytes: MAX_INFLIGHT_BYTES, maxInFlightRequests: MAX_INFLIGHT_REQUESTS, maxDelayMs: MAX_DELAY_MS }),
      snapshot
    });
  }

  return Object.freeze({ STRATEGY_VERSION, MAX_INFLIGHT_BYTES, SOFT_INFLIGHT_BYTES, MAX_INFLIGHT_REQUESTS, MAX_DELAY_MS, createFlowPacer });
});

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


let __btrNovaTransportBridge = null;
;(() => {
  const api = globalThis.__BTR_NOVA_TRANSPORT_OBSERVER__;
  if (!api) return;
  try {
    const bridge = api.createTransportObserver({ root: globalThis });
    if (bridge?.install()) __btrNovaTransportBridge = bridge;
  } catch (_error) {}
})();


/* NOVA page-realm session and bounded manager bridge */
// What BTR's settings panel reads to show the takeover switch. In the bundle this is inside
// pageCode(), so it is local to the page code, not a property of the page's window.
var __btrNovaPanelView = null;
;(() => {
  const adapter = globalThis.__BTR_NOVA_LEGACY_ADAPTER__;
  if (!adapter || typeof adapter.installPageBridge !== "function") return;
  const injectedKey = "__BTR_NOVA_COMMAND_KEY__";
  const unreplaced = "__BTR_NOVA_" + "COMMAND_KEY__";
  const commandKey = injectedKey !== unreplaced ? injectedKey
    : typeof __btrNovaCommandKey === "string" ? __btrNovaCommandKey : unreplaced;
  const transportBridge = typeof __btrNovaTransportBridge !== "undefined" ? __btrNovaTransportBridge : null;
  const panelView = (view) => { __btrNovaPanelView = view; };
  try { adapter.installPageBridge({ root: globalThis, document: globalThis.document, transportBridge, commandKey, panelView }); }
  catch (_error) {}
})();

/* src/native-mse-player.js */
(function installNativeMsePlayer(root) {
  "use strict";

  const core = root.__BILI_RANGE_CORE__;
  const sidxTools = root.__BILI_SIDX__;
  const resolverFactory = root.__BILI_CDN_RESOLVER_FACTORY__;
  const downloaderFactory = root.__BILI_IDM_DOWNLOADER_FACTORY__;
  if (!core || !sidxTools || !resolverFactory || !downloaderFactory || !root.MediaSource) return;

  const STARTUP_BUFFER_MIN_SECONDS = 2.5;
  const STARTUP_BUFFER_MAX_SECONDS = 12;
  const STARTUP_RECOVERY_SECONDS = 6;
  const STARTUP_PROTECTION_MS = 20000;
  const SOFT_MEDIA_BUFFER_BUDGET_BYTES = 112 * 1024 * 1024;
  const TRACK_HEADER_CACHE_TTL_MS = 20 * 60 * 1000;
  const TRACK_HEADER_CACHE_MAX_ENTRIES = 32;
  const TRACK_HEADER_CACHE_MAX_BYTES = 24 * 1024 * 1024;
  const PRUNE_MIN_INTERVAL_MS = 5000;
  const NATIVE_HANDOFF_FRAME_WAIT_MS = 225;
  const NATIVE_HANDOFF_FRAME_TOLERANCE_SECONDS = 1.0;
  const NATIVE_HANDOFF_FRAME_TOLERANCE_MAX_SECONDS = 1.5;
  const NATIVE_HANDOFF_COMMIT_DRIFT_SECONDS = 0.35;
  const NATIVE_HANDOFF_COMMIT_DRIFT_MAX_SECONDS = 1.25;
  const NATIVE_HANDOFF_MAX_COMMIT_ATTEMPTS = 3;
  const NATIVE_HANDOFF_STABLE_FRAME_MIN_MS = 40;
  const HIGH_BITRATE_BYTES_PER_SECOND = 3 * 1024 * 1024;
  const EXTREME_BITRATE_BYTES_PER_SECOND = 8 * 1024 * 1024;
  const UNSTABLE_ROUTE_FAILURE_RATE = 0.15;
  // When the browser's buffer quota is hit: the forward buffer is never brought below the
  // floor, and a full buffer with less than this ahead is a failure, not something to wait out.
  const QUOTA_AHEAD_FLOOR_SECONDS = 8;
  const QUOTA_FATAL_AHEAD_SECONDS = 10;
  // A video whose buffer stays full through this many waits is given up after all.
  const QUOTA_MAX_WAITS = 8;

  function playbackDeadlineAt(segmentStart, currentTime, playbackRate, now = performance.now()) {
    const rate = Math.max(0.25, Math.abs(Number(playbackRate) || 1));
    return now + Math.max(0, (Number(segmentStart) - Number(currentTime)) * 1000 / rate);
  }

  // Bilibili's core keeps the position it saved when it last reloaded its own source (a
  // quality switch, or the retry it makes once BTR replaced the source) and seeks back to
  // it every time the element reports new metadata, until the video ends or the page
  // moves on. Every BTR session starts with new metadata, so after one such reload every
  // drag of the progress bar and every quality switch ended up back at that old position.
  // The moment of its last reload is known here, so its seek can be told from a viewer's
  // and undone. Kept across players: the retake after a fallback is a new player.
  let nativeRestore = { key: "", time: 0 };
  function rememberNativeRestore(key, time) {
    if (Number(time) >= 1) nativeRestore = { key, time: Number(time) };
  }
  const QUALITY_NAMES = Object.freeze({
    127: "8K", 126: "杜比视界", 125: "HDR", 120: "4K", 116: "1080P 60帧",
    112: "1080P 高码率", 80: "1080P", 74: "720P 60帧", 64: "720P",
    32: "480P", 16: "360P", 6: "240P"
  });

  function dashBody(playinfo) {
    return playinfo?.data?.dash ? playinfo.data : playinfo?.result?.dash ? playinfo.result : playinfo;
  }

  function dashData(playinfo) {
    return dashBody(playinfo)?.dash || null;
  }

  function mimeFor(representation, fallbackKind) {
    const mime = representation?.mimeType || representation?.mime_type || `${fallbackKind}/mp4`;
    const codecs = representation?.codecs || representation?.codec;
    return codecs ? `${mime}; codecs="${codecs}"` : mime;
  }

  function frameRate(representation) {
    const raw = String(representation?.frameRate || representation?.frame_rate || "0");
    if (!raw.includes("/")) return Number(raw) || 0;
    const [top, bottom] = raw.split("/").map(Number);
    return bottom ? top / bottom : 0;
  }

  function codecFamily(representation) {
    const codec = String(representation?.codecs || representation?.codec || "").toLowerCase();
    const codecId = Number(representation?.codecid || representation?.codec_id);
    if (codec.startsWith("av01") || codecId === 13) return "av1";
    if (codec.startsWith("hev1") || codec.startsWith("hvc1") || codecId === 12) return "hevc";
    if (codec.startsWith("avc1") || codecId === 7) return "avc";
    return "other";
  }

  function normalizeCodec(value) {
    return ["av1", "hevc", "avc"].includes(value) ? value : "";
  }

  // The audio picked in the player: 0 the ordinary track, 1 杜比全景声, 2 Hi-Res 无损
  // (Bilibili's own numbering, the newA of player.getQuality()).
  function normalizeAudio(value) {
    const audio = Math.trunc(Number(value)) || 0;
    return audio === 1 || audio === 2 ? audio : 0;
  }

  // "默认" in the player's 播放策略 menu keeps AV1 > HEVC > AVC. A codec picked there comes
  // first; a quality that does not have it falls back to that order.
  function codecPriority(representation, preferredCodec = "") {
    const family = codecFamily(representation);
    if (preferredCodec && family === preferredCodec) return 4;
    return { av1: 3, hevc: 2, avc: 1, other: 0 }[family] || 0;
  }

  function qualityLabel(representation) {
    const id = Number(representation?.id);
    const fps = frameRate(representation);
    if (QUALITY_NAMES[id]) {
      const label = QUALITY_NAMES[id];
      return fps >= 50 && !label.includes("60帧") && [120, 80, 64, 32, 16].includes(id)
        ? `${label} ${Math.round(fps)}帧`
        : label;
    }
    const height = Number(representation?.height) || 0;
    const label = height >= 2160 ? "4K" : height ? `${height}P` : `清晰度 ${id || "?"}`;
    return fps >= 50 ? `${label} ${Math.round(fps)}帧` : label;
  }

  function supported(representation, kind) {
    try { return MediaSource.isTypeSupported(mimeFor(representation, kind)); }
    catch (_error) { return false; }
  }

  // preferredQuality is the quality chosen in the native menu; 0 is "auto" and keeps the
  // quality the playinfo itself asks for. preferredCodec is the codec chosen there, "" for
  // "默认". preferredAudio is the audio chosen there (see normalizeAudio).
  function selectRepresentations(playinfo, preferredQuality = 0, preferredCodec = "", preferredAudio = 0) {
    const body = dashBody(playinfo);
    const dash = body?.dash;
    if (!dash) throw new Error("页面没有 DASH 播放清单");
    const codec = normalizeCodec(preferredCodec);
    const byQuality = new Map();
    for (const representation of (dash.video || []).filter((item) => supported(item, "video"))) {
      const key = Number(representation.id) || `${Number(representation.height) || 0}-${Math.round(frameRate(representation))}`;
      const existing = byQuality.get(key);
      if (!existing || codecPriority(representation, codec) > codecPriority(existing, codec) ||
          (codecPriority(representation, codec) === codecPriority(existing, codec) && (Number(representation.bandwidth) || 0) > (Number(existing.bandwidth) || 0))) {
        byQuality.set(key, representation);
      }
    }
    const videos = Array.from(byQuality.values()).sort((a, b) =>
      (Number(b.height) || 0) - (Number(a.height) || 0) || frameRate(b) - frameRate(a) ||
      (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0));
    // Dolby and Hi-Res sources keep their tracks in dash.dolby.audio / dash.flac.audio;
    // some of them have nothing in dash.audio at all, which used to fail the takeover.
    // The track picked in the player comes first when this browser can play it; otherwise
    // the ordinary track, like the native player's default.
    const audioOf = (list) => [].concat(list || []).filter((item) => supported(item, "audio"))
      .sort((a, b) => (Number(b.bandwidth) || 0) - (Number(a.bandwidth) || 0))[0];
    const picked = { 1: dash.dolby?.audio, 2: dash.flac?.audio }[normalizeAudio(preferredAudio)];
    const audio = audioOf(picked) || audioOf(dash.audio) || audioOf(dash.flac?.audio) || audioOf(dash.dolby?.audio);
    if (!videos.length || !audio) throw new Error("浏览器不支持清单中的视频或音频编码");
    const requestedQuality = Number(body?.quality || body?.qn) || 0;
    const preferred = [Number(preferredQuality) || 0, requestedQuality]
      .map((quality) => quality && videos.find((item) => Number(item.id) === quality))
      .find(Boolean)
      || videos.find((item) => (Number(item.height) || 0) <= 2160)
      || videos[0];
    return { audio, dash, preferred, videos };
  }

  function representationUrl(representation) {
    return String(representation?.baseUrl || representation?.base_url || "");
  }

  // The file without its node and signature: a refreshed playinfo names the same file again.
  function representationPath(representation) {
    try { return new URL(representationUrl(representation)).pathname; }
    catch (_error) { return representationUrl(representation); }
  }

  function sameRepresentation(left, right) {
    return Number(left?.id) === Number(right?.id)
      && codecFamily(left) === codecFamily(right)
      && representationPath(left) === representationPath(right);
  }

  function segmentBase(representation) {
    const base = representation?.segment_base || representation?.segmentBase || representation?.SegmentBase || {};
    const init = core.parseByteRange(base.initialization || base.Initialization || base.initialization_range);
    const index = core.parseByteRange(base.index_range || base.indexRange || base.IndexRange);
    if (!init || !index) throw new Error("播放清单缺少初始化或 SIDX 字节范围");
    return { init, index };
  }

  function waitEvent(target, successName, errorName = "error", signal = null) {
    return new Promise((resolve, reject) => {
      const abortReason = () => signal?.reason instanceof Error
        ? signal.reason
        : new DOMException("播放任务已取消", "AbortError");
      const success = () => { cleanup(); resolve(); };
      const failure = () => { cleanup(); reject(new Error(`${successName} 失败`)); };
      const aborted = () => { cleanup(); reject(abortReason()); };
      const cleanup = () => {
        target.removeEventListener(successName, success);
        target.removeEventListener(errorName, failure);
        signal?.removeEventListener("abort", aborted);
      };
      if (signal?.aborted) {
        reject(abortReason());
        return;
      }
      target.addEventListener(successName, success, { once: true });
      target.addEventListener(errorName, failure, { once: true });
      signal?.addEventListener("abort", aborted, { once: true });
    });
  }

  function isBufferedAt(sourceBuffer, time) {
    let ranges;
    try { ranges = sourceBuffer?.buffered; }
    catch (_error) { return false; }
    if (!ranges) return false;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= time + 0.25 && ranges.end(index) >= time - 0.25) return true;
    }
    return false;
  }

  function bufferedEndAt(sourceBuffer, time) {
    let ranges;
    try { ranges = sourceBuffer?.buffered; }
    catch (_error) { return time; }
    if (!ranges) return time;
    for (let index = 0; index < ranges.length; index += 1) {
      if (ranges.start(index) <= time + 0.25 && ranges.end(index) >= time - 0.25) return ranges.end(index);
    }
    return time;
  }

  function bufferedStart(sourceBuffer, fallback) {
    try { return sourceBuffer.buffered.length ? sourceBuffer.buffered.start(0) : fallback; }
    catch (_error) { return fallback; }
  }

  function mediaBytesPerSecond(track) {
    const segment = track?.sidx?.segments?.[track.startupIndex];
    if (segment?.durationSeconds > 0 && segment?.length > 0) return segment.length / segment.durationSeconds;
    return Math.max(0, Number(track?.representation?.bandwidth) || 0) / 8;
  }

  // While BTR plays the video, Bilibili's own core keeps timers that read its SourceBuffers,
  // which detached from their MediaSource when the takeover replaced the element's source.
  // HDR and 8K sources poll especially often, and every read throws InvalidStateError into
  // the page's error reporting. While a takeover is active, such a read answers with an
  // empty range instead; without one the browser behaves as before.
  let bufferedShimInstalled = false;
  const ownSourceBuffers = new WeakSet();
  function installBufferedShim() {
    if (bufferedShimInstalled || !root.SourceBuffer) return;
    const descriptor = Object.getOwnPropertyDescriptor(root.SourceBuffer.prototype, "buffered");
    if (!descriptor?.get || !descriptor.configurable) return;
    bufferedShimInstalled = true;
    const emptyRanges = Object.freeze({
      length: 0,
      start() { throw new DOMException("空的缓冲区间", "IndexSizeError"); },
      end() { throw new DOMException("空的缓冲区间", "IndexSizeError"); }
    });
    Object.defineProperty(root.SourceBuffer.prototype, "buffered", {
      ...descriptor,
      get() {
        try {
          return descriptor.get.call(this);
        } catch (error) {
          if (error?.name === "InvalidStateError" && !ownSourceBuffers.has(this) && document.querySelector('[data-btr-mse-active="true"]')) return emptyRanges;
          throw error;
        }
      }
    });
  }

  // Bilibili's core keeps its own element listeners while BTR plays, and they run against
  // state it never finished initializing: its seek handler reads DVRWindow off a
  // representation info it only fills once its own stream starts, and its buffer checks read
  // 'updating' off a SourceBuffer that left its MediaSource. Both throw into the page on every
  // drag, where its own error reporter picks them up. While a takeover is active these two are
  // swallowed and counted for the diagnostic report; every other error, and every error while
  // Bilibili itself plays, is left untouched.
  const nativeLeftovers = { suppressed: 0, last: "" };
  const NATIVE_LEFTOVER_RE = /DVRWindow|reading '?updating'?/;
  let leftoverGuardInstalled = false;
  function installNativeErrorGuard() {
    if (leftoverGuardInstalled || typeof root.addEventListener !== "function") return;
    leftoverGuardInstalled = true;
    root.addEventListener("error", (event) => {
      if (!NATIVE_LEFTOVER_RE.test(String(event.message || ""))) return;
      let source = null;
      try { source = new URL(String(event.filename || "")); } catch (_error) { return; }
      if (!/(^|\.)hdslb\.com$/i.test(source.hostname) || !/\/player\//i.test(source.pathname)) return;
      if (!document.querySelector('[data-btr-mse-active="true"]')) return;
      nativeLeftovers.suppressed += 1;
      nativeLeftovers.last = String(event.message || "").slice(0, 120);
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
  }

  // Bilibili's player attaches its own MediaSource to the element and creates its source
  // buffers a moment after it opens. A takeover that replaced the element's source in
  // between closed that MediaSource under it, so its addSourceBuffer threw, and Bilibili took
  // that for "this browser cannot play the codec" (#29): it stopped using HEVC in the whole
  // tab, so 杜比视界 and HDR vanished from the quality menu, it stopped offering Hi-Res and
  // Dolby audio on the page, and it restarted at a lower quality. The page's MediaSources
  // are remembered by their object URL, and a takeover waits while the element holds one
  // that is open without its buffers.
  const pageMediaSources = new Map();
  // A Full-to-Full restart detaches the accelerated URL without reloading native
  // playback. Retain the outgoing native URL only for that same element and item.
  const detachedNativeSources = new WeakMap();
  const ownMediaSources = new WeakSet();
  const NATIVE_SOURCE_WAIT_MS = 1000;
  let mediaSourceWatchInstalled = false;
  function installMediaSourceWatch() {
    if (mediaSourceWatchInstalled || typeof root.URL?.createObjectURL !== "function") return;
    mediaSourceWatchInstalled = true;
    const createObjectURL = root.URL.createObjectURL;
    root.URL.createObjectURL = function (object) {
      const url = createObjectURL.apply(this, arguments);
      if (object instanceof root.MediaSource) {
        pageMediaSources.set(url, object);
        if (pageMediaSources.size > 16) pageMediaSources.delete(pageMediaSources.keys().next().value);
      }
      return url;
    };
  }

  // Resolves once Bilibili's MediaSource on the element has its buffers, has closed, or after
  // a second at most. null when there is nothing to wait for.
  function nativeSourceSettled(video) {
    const source = (video.srcObject instanceof root.MediaSource ? video.srcObject : null)
      || pageMediaSources.get(video.src) || pageMediaSources.get(video.currentSrc);
    if (!source || ownMediaSources.has(source) || source.readyState !== "open" || source.sourceBuffers.length >= 2) return null;
    return new Promise((resolve) => {
      let grace = null;
      const done = () => {
        clearTimeout(limit);
        clearTimeout(grace);
        source.sourceBuffers.removeEventListener("addsourcebuffer", added);
        source.removeEventListener("sourceclose", done);
        source.removeEventListener("sourceended", done);
        resolve();
      };
      // Video and audio are added one right after the other; a source with a single track
      // only costs the short grace period.
      const added = () => {
        if (source.sourceBuffers.length >= 2) done();
        else if (!grace) grace = setTimeout(done, 150);
      };
      const limit = setTimeout(done, NATIVE_SOURCE_WAIT_MS);
      source.sourceBuffers.addEventListener("addsourcebuffer", added);
      source.addEventListener("sourceclose", done);
      source.addEventListener("sourceended", done);
    });
  }

  // Should Bilibili still record a codec failure while BTR plays, the failure is about BTR's
  // takeover and not about the browser, yet it would keep HEVC and the Hi-Res / Dolby tracks
  // off for the rest of the tab (sessionStorage) or, when its server asks for it, for days
  // (localStorage). While a takeover is active those records are not written.
  const CODEC_FAILURE_KEYS = new Set(["enableHEVCError", "enableAV1Error", "decodeHEVCError", "decodeAV1Error", "bilibili_decode_error_obj"]);
  const codecFailures = { blocked: 0, last: "" };
  let codecFailureGuardInstalled = false;
  function installCodecFailureGuard() {
    const storage = root.Storage?.prototype;
    if (codecFailureGuardInstalled || typeof storage?.setItem !== "function") return;
    codecFailureGuardInstalled = true;
    const setItem = storage.setItem;
    storage.setItem = function (key, value) {
      if (CODEC_FAILURE_KEYS.has(String(key)) && document.querySelector('[data-btr-mse-active="true"]')) {
        codecFailures.blocked += 1;
        codecFailures.last = String(key);
        return;
      }
      return setItem.apply(this, arguments);
    };
    // Versions up to 0.9.4.2 could leave such records behind; they are cleared once.
    try {
      if (root.localStorage.getItem("BTR.codecFailuresCleared") !== "1") {
        for (const key of CODEC_FAILURE_KEYS) {
          root.localStorage.removeItem(key);
          root.sessionStorage.removeItem(key);
        }
        setItem.call(root.localStorage, "BTR.codecFailuresCleared", "1");
      }
    } catch (_error) {}
  }

  function createNativePlayer(options) {
    const failureDomains = new WeakMap();
    const markFailureDomain = (error, domain) => {
      if (error && (typeof error === "object" || typeof error === "function")) failureDomains.set(error, domain);
      return error;
    };
    const getSettings = options.getSettings;
    const video = options.container.querySelector("video");
    if (!video) throw new Error("没有找到 B 站原生 video 元素");
    let currentPlayinfo = options.playinfo;
    let preferredQuality = Math.max(0, Math.trunc(Number(options.preferredQuality)) || 0);
    let preferredCodec = normalizeCodec(options.preferredCodec);
    const preferredAudio = normalizeAudio(options.preferredAudio);
    let selection = selectRepresentations(currentPlayinfo, preferredQuality, preferredCodec, preferredAudio);
    let selectedVideo = selection.preferred;
    // The two representation objects the running session downloads from. Its resolvers keep
    // reading them, so fresh addresses always go into these two and never into a newer
    // selection's copies.
    let selectedAudio = selection.audio;
    let sessionStarts = 0;
    let sessionRequests = 0;
    let pendingNativeHandoffCancel = null;
    // `session` is the committed media-element owner. Candidates stay separate until
    // the atomic source swap succeeds, so provisional work cannot evict the current owner.
    let session = null;
    let pendingSession = null;
    let internalPauseToken = null;
    let internalPlayToken = null;
    let playIntentEpoch = 0;
    // Explicit intent belongs to the player, including awaits before any candidate exists.
    // INITIAL_POLICY is deliberately separate from an observed user Play/Pause.
    const playbackIntent = { source: "INITIAL_POLICY", playing: null };
    // Whether the element played as of its last play or pause event. A new source from
    // Bilibili's core pauses the element without a pause event, and this still says.
    let elementPlaying = !video.paused;
    let sourceMutationDepth = 0;
    let pendingSourceOpenWaits = 0;
    let lastNativeHandoff = null;
    let destroyed = false;
    let generationSequence = 0;
    let sessionIdSequence = 0;
    let objectUrlsCreated = 0;
    let objectUrlsRevoked = 0;
    const createdObjectUrls = new Set();
    let pendingRvfcCallbacks = 0;
    let pendingHandoffWaits = 0;
    let pendingShieldReleases = 0;
    const revokedObjectUrls = new Set();
    const retiredObjectUrls = new Map();
    let seekTimer = null;
    let seekReloads = 0;
    let seekRequestedAt = 0;
    let nativeRestoresUndone = 0;
    let handoffShieldCount = 0;
    let handoffShieldCaptureFailures = 0;
    let handoffShieldNoFrameSkips = 0;
    let resumeFrameWaitCount = 0;
    let lastResumeFrameWaitMs = 0;
    let lastHandoffShieldMs = 0;
    let lastNativeSettleWaitMs = 0;
    let nativeSettleWaitCount = 0;
    const reportedSafari = /(?:^|\s)Safari\//.test(navigator.userAgent) && !/(?:Chrome|Chromium|Edg|OPR)\//.test(navigator.userAgent);
    const uaBrands = Array.isArray(navigator.userAgentData?.brands) ? navigator.userAgentData.brands.map((item) => String(item?.brand || "").toLowerCase()) : [];
    const runtimeChromium = uaBrands.some((brand) => brand.includes("chromium") || brand.includes("microsoft edge")) || Boolean(root.chrome?.runtime);
    const spoofedSafariOnChromium = reportedSafari && runtimeChromium;
    const restoreKey = options.identity?.key || representationPath(selection.preferred) || "";
    if (nativeRestore.key !== restoreKey) nativeRestore = { key: restoreKey, time: 0 };
    let seekStartedAt = 0;
    let seekSettledAt = 0;
    let lastSeekMs = 0;
    let stallsAfterSeek = 0;
    let endedAt = 0;
    const validMediaTime = (value) => value !== null && value !== undefined && value !== ""
      && Number.isFinite(Number(value)) && Number(value) >= 0;
    const chooseMediaTime = (primary, fallback = 0) => validMediaTime(primary)
      ? Number(primary)
      : validMediaTime(fallback) ? Number(fallback) : 0;
    const attachedSourceIs = (url) => Boolean(url)
      && (String(video.src || "") === String(url) || String(video.currentSrc || "") === String(url));
    // The committed owner carries position authority through its own source-load reset.
    // Zero remains valid media data; only provenance distinguishes reset from a seek.
    function ownerPosition() {
      const owner = session;
      const physical = Number(video.currentTime);
      if (owner?.handoffCommitted && !owner.disposed && attachedSourceIs(owner.objectUrl)) {
        if (owner.positionResetWindow && validMediaTime(owner.authoritativePosition)) {
          if (!validMediaTime(physical) || physical === owner.internalResetPosition) {
            return { time: owner.authoritativePosition, provenance: owner.positionProvenance };
          }
          owner.positionResetWindow = false;
        }
        if (validMediaTime(physical)) {
          owner.authoritativePosition = physical;
          owner.positionProvenance = "MEDIA_OBSERVATION";
        }
        return { time: chooseMediaTime(physical, owner.authoritativePosition), provenance: owner.positionProvenance };
      }
      return { time: validMediaTime(physical) ? physical : NaN, provenance: validMediaTime(physical) ? "NATIVE_MEDIA" : "INVALID" };
    }

    function rememberUserPosition(target) {
      if (!validMediaTime(target)) return;
      for (const candidate of new Set([session, pendingSession])) {
        if (!candidate || !sessionIsCurrent(candidate)) continue;
        candidate.authoritativePosition = Number(target);
        candidate.positionProvenance = "SEEK_EVENT";
        candidate.positionResetWindow = false;
        if (!candidate.playbackActivated) candidate.startupSeekTime = Number(target);
      }
    }

    // The initialization segment and the index of a representation never change, and a seek
    // outside the buffer starts a new session for the same one. Asking for them again cost
    // every such seek a round trip to the CDN before any media could be requested.
    const trackHeaders = new Map();
    let trackHeaderCacheBytes = 0;
    const timeline = [];
    function note(what, detail = "") {
      timeline.push({ at: Math.round(performance.now()), time: Math.round(chooseMediaTime(video.currentTime) * 10) / 10, what, detail: String(detail) });
      if (timeline.length > 120) timeline.shift();
    }

    function headerBytes(header) {
      return Math.max(0, Number(header?.initialization?.byteLength) || 0);
    }

    function getTrackHeader(key) {
      const header = trackHeaders.get(key);
      if (!header) return null;
      if (Date.now() - header.cachedAt > TRACK_HEADER_CACHE_TTL_MS) {
        trackHeaders.delete(key);
        trackHeaderCacheBytes = Math.max(0, trackHeaderCacheBytes - headerBytes(header));
        return null;
      }
      // Map insertion order is the LRU order. Replacing the entry on access moves it to the end.
      trackHeaders.delete(key);
      trackHeaders.set(key, header);
      return header;
    }

    function rememberTrackHeader(key, header) {
      const size = headerBytes(header);
      if (size > TRACK_HEADER_CACHE_MAX_BYTES) return;
      const previous = trackHeaders.get(key);
      if (previous) trackHeaderCacheBytes -= headerBytes(previous);
      const cached = { ...header, cachedAt: Date.now() };
      trackHeaders.delete(key);
      trackHeaders.set(key, cached);
      trackHeaderCacheBytes += size;
      while (trackHeaders.size > TRACK_HEADER_CACHE_MAX_ENTRIES || trackHeaderCacheBytes > TRACK_HEADER_CACHE_MAX_BYTES) {
        const oldestKey = trackHeaders.keys().next().value;
        const oldest = trackHeaders.get(oldestKey);
        trackHeaders.delete(oldestKey);
        trackHeaderCacheBytes = Math.max(0, trackHeaderCacheBytes - headerBytes(oldest));
      }
    }
    // Unscoped early snapshots remain advisory. A content-scoped request survives
    // source-load resets and provisional replacements until the first successful swap.
    const hasInitialTime = validMediaTime(options.initialTime);
    let initialPosition = hasInitialTime && (options.identity?.contentKey || options.identity?.key)
      ? { time: Number(options.initialTime), provenance: options.initialTimeSource || "EXPLICIT_INITIAL_TIME" }
      : null;
    const eventController = new AbortController();
    const sourceObserver = new MutationObserver(() => {
      if (destroyed) return;
      const pending = pendingSession;
      const committed = session;
      if (committed?.handoffCommitted && String(video.src || "") === String(committed.objectUrl)) return;
      if (pending && String(video.src || "") === String(pending.objectUrl)) return;
      if (!pending && !committed) return;
      const resume = resumeAtSourceChange();
      if (pending && !pending.disposed) {
        pending.externalSourceDetected = true;
        pending.controller.abort(new DOMException("B站原生播放器正在切换媒体源", "AbortError"));
        pendingNativeHandoffCancel?.("source_changed");
        abandonUncommittedSession(pending, "source_changed", false);
      }
      if (committed && !committed.disposed && String(video.src || "") !== String(committed.objectUrl)) {
        committed.externalSourceDetected = true;
        committed.controller.abort(new DOMException("B站原生播放器正在切换媒体源", "AbortError"));
        if (!attachedSourceIs(committed.objectUrl)) {
          disposeSession(committed, false);
          if (session === committed) session = null;
        }
      }
      rememberNativeRestore(restoreKey, chooseMediaTime(video.currentTime));
      sourceObserver.disconnect();
      options.onNativeSourceChange?.({ src: String(video.currentSrc || video.src || ""), resume });
    });
    const contentKey = options.identity?.videoPartKey || options.identity?.contentKey || options.identity?.key;
    const previousSource = detachedNativeSources.get(video);
    detachedNativeSources.delete(video);
    const stillDetached = () => !video.src && !video.srcObject
      && (!video.currentSrc || video.currentSrc === previousSource?.retiredUrl);
    const detached = previousSource && stillDetached();
    const inheritedSource = detached && previousSource.contentKey === contentKey ? previousSource : null;
    const original = {
      src: detached ? inheritedSource?.src || "" : video.currentSrc || video.src || "",
      srcAttribute: inheritedSource ? inheritedSource.srcAttribute : video.getAttribute("src"),
      volume: video.volume,
      muted: video.muted,
      playbackRate: video.playbackRate,
      currentTime: chooseMediaTime(video.currentTime),
      wasPaused: video.paused
    };
    const downloader = downloaderFactory.createDownloader({
      getSettings,
      nativeFetch: options.nativeFetch,
      onTransfer: (event) => {
        if (session && sessionIsCurrent(session)) {
          if (event.phase === "progress" && event.kind !== "meta" && event.receivedBytes > 0 && session.firstMediaByteAt === null) {
            session.firstMediaByteAt = performance.now();
            note("first media byte", event.kind);
          }
          if (event.phase === "error" && event.error?.name === "TimeoutError" && event.error?.name !== "AbortError") {
            session.transportTimeouts = (session.transportTimeouts || 0) + 1;
          }
        }
        return options.onTransfer?.(event);
      }
    });

    function sessionIsCurrent(candidate) {
      return !destroyed && (session === candidate || pendingSession === candidate)
        && !candidate.disposed && !candidate.externalSourceDetected;
    }

    function revokeObjectUrlWhenDetached(candidate) {
      const url = String(candidate?.objectUrl || "");
      if (!url || revokedObjectUrls.has(url)) return false;
      const detachEvents = ["emptied", "loadstart", "loadedmetadata", "error", "abort"];
      if (attachedSourceIs(url)) {
        if (!retiredObjectUrls.has(url)) {
          const retry = () => {
            if (attachedSourceIs(url)) return;
            for (const eventName of detachEvents) {
              video.removeEventListener(eventName, retry);
            }
            retiredObjectUrls.delete(url);
            try {
              URL.revokeObjectURL(url);
              objectUrlsRevoked += 1;
              revokedObjectUrls.add(url);
            } catch (_error) {}
          };
          retiredObjectUrls.set(url, retry);
          for (const eventName of detachEvents) {
            video.addEventListener(eventName, retry);
          }
        }
        return false;
      }
      const pendingRetry = retiredObjectUrls.get(url);
      if (pendingRetry) {
        for (const eventName of detachEvents) video.removeEventListener(eventName, pendingRetry);
        retiredObjectUrls.delete(url);
      }
      try {
        URL.revokeObjectURL(url);
        objectUrlsRevoked += 1;
        revokedObjectUrls.add(url);
      } catch (_error) {}
      return true;
    }

    function captureHandoffShield(candidate) {
      if (!candidate || video.readyState < 2 || !video.videoWidth || !video.videoHeight || !document.body) {
        handoffShieldNoFrameSkips += 1;
        note("handoff shield skipped", "native frame unavailable");
        return null;
      }
      const rect = video.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) return null;
      const canvas = document.createElement("canvas");
      const width = Math.max(2, Math.round(video.videoWidth));
      const height = Math.max(2, Math.round(video.videoHeight));
      canvas.width = width;
      canvas.height = height;
      canvas.dataset.btrHandoffShield = "true";
      Object.assign(canvas.style, {
        position: "fixed",
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        objectFit: "contain",
        pointerEvents: "none",
        zIndex: "2147482000",
        background: "black"
      });
      try {
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("2D canvas unavailable");
        context.drawImage(video, 0, 0, width, height);
        document.body.append(canvas);
        candidate.handoffShield = canvas;
        candidate.handoffShieldShownAt = performance.now();
        handoffShieldCount += 1;
        note("handoff shield shown", `${width}x${height}`);
        return canvas;
      } catch (error) {
        canvas.remove();
        handoffShieldCaptureFailures += 1;
        note("handoff shield skipped", String(error?.message || error).slice(0, 80));
        return null;
      }
    }

    function readNativeHandoffSnapshot() {
      const rawTime = ownerPosition().time;
      return {
        currentTime: validMediaTime(rawTime) ? rawTime : NaN,
        paused: Boolean(video.paused),
        seeking: Boolean(video.seeking),
        readyState: Math.max(0, Number(video.readyState) || 0),
        videoWidth: Math.max(0, Number(video.videoWidth) || 0),
        videoHeight: Math.max(0, Number(video.videoHeight) || 0),
        currentSrc: String(video.currentSrc || video.src || ""),
        src: String(video.src || "")
      };
    }

    function nativeHandoffSourceMatches(snapshot, expected) {
      return Boolean(snapshot && expected)
        && snapshot.currentSrc === expected.currentSrc
        && snapshot.src === expected.src;
    }

    function nativeHandoffCommitDrift() {
      const rate = Math.max(0.25, Math.abs(Number(video.playbackRate) || 1));
      return Math.max(NATIVE_HANDOFF_COMMIT_DRIFT_SECONDS,
        Math.min(NATIVE_HANDOFF_COMMIT_DRIFT_MAX_SECONDS, rate * NATIVE_HANDOFF_COMMIT_DRIFT_SECONDS));
    }

    function markNativeHandoffSourceChanged(candidate) {
      if (!candidate.externalSourceDetected) {
        const resume = resumeAtSourceChange();
        candidate.externalSourceDetected = true;
        rememberNativeRestore(restoreKey, video.currentTime);
        candidate.controller.abort(new DOMException("B站原生播放器正在切换媒体源", "AbortError"));
        options.onNativeSourceChange?.({ src: String(video.currentSrc || video.src || ""), resume });
      }
      if (candidate.nativeHandoff) candidate.nativeHandoff.abortedReason = "source_changed";
    }

    function adoptNativeHandoffTarget(candidate, targetState, liveTime) {
      if (!validMediaTime(liveTime)) return false;
      const nextTime = Number(liveTime);
      targetState.time = nextTime;
      targetState.fromLive = true;
      targetState.lastMaterialChangeAt = performance.now();
      // A reset to the beginning is a real position change. In particular, do not leave
      // an earlier resume target behind for the forceNoWait deadline fallback to resurrect.
      candidate.startTime = nextTime;
      candidate.forceStartTime = true;
      if (candidate.nativeHandoff) candidate.nativeHandoff.selectedTime = nextTime;
      return true;
    }

    function nativeHandoffTargetTolerance() {
      const rate = Math.max(0.25, Math.abs(Number(video.playbackRate) || 1));
      return Math.max(NATIVE_HANDOFF_FRAME_TOLERANCE_SECONDS,
        Math.min(NATIVE_HANDOFF_FRAME_TOLERANCE_MAX_SECONDS, rate * 0.75));
    }

    function nativeFrameMatchesTarget(mediaTime, targetTime) {
      const target = chooseMediaTime(targetTime);
      const observed = Number(mediaTime);
      const current = chooseMediaTime(video.currentTime);
      if (target < 1 || current < 1) return false;
      const tolerance = nativeHandoffTargetTolerance();
      return Math.abs(current - target) <= tolerance
        && (!Number.isFinite(observed) || Math.abs(observed - target) <= tolerance);
    }

    function waitForPresentedNativeFrame(candidate, request, snapshot, targetState, deadlineAt) {
      const started = performance.now();
      const hasRvfc = typeof video.requestVideoFrameCallback === "function";
      return new Promise((resolve) => {
        let settled = false;
        let frameCallbackId = null;
        let frameCallbackPending = false;
        let timeoutId = null;
        let requestSequence = 0;
        let rvfcFailed = false;

        const cleanup = () => {
          clearTimeout(timeoutId);
          if (frameCallbackId !== null && typeof video.cancelVideoFrameCallback === "function") {
            try { video.cancelVideoFrameCallback(frameCallbackId); } catch (_error) {}
          }
          if (frameCallbackPending) pendingRvfcCallbacks = Math.max(0, pendingRvfcCallbacks - 1);
          frameCallbackPending = false;
          frameCallbackId = null;
          for (const eventName of ["loadeddata", "canplay", "timeupdate", "seeking", "loadedmetadata", "loadstart", "emptied", "abort"]) {
            video.removeEventListener(eventName, onGuardEvent);
          }
          candidate.controller.signal.removeEventListener("abort", onAbort);
          if (pendingNativeHandoffCancel === cancel) pendingNativeHandoffCancel = null;
        };

        const finish = (result) => {
          if (settled) return;
          settled = true;
          cleanup();
          pendingHandoffWaits = Math.max(0, pendingHandoffWaits - 1);
          resolve({ ...result, waited: performance.now() - started > 5 });
        };

        const invalidateChangedSource = () => {
          if (candidate.externalSourceDetected) return;
          const resume = resumeAtSourceChange();
          candidate.externalSourceDetected = true;
          rememberNativeRestore(restoreKey, video.currentTime);
          candidate.controller.abort(new DOMException("B站原生播放器正在切换媒体源", "AbortError"));
          options.onNativeSourceChange?.({ src: String(video.currentSrc || video.src || ""), resume });
        };

        const guardReason = () => {
          if (destroyed) return "player_destroyed";
          if (candidate.disposed) return "candidate_disposed";
          if (candidate.externalSourceDetected) return "source_changed";
          if (candidate.controller.signal.aborted) return "candidate_aborted";
          if (!sessionIsCurrent(candidate)) return "session_replaced";
          if (request !== sessionRequests) return "request_superseded";
          if (String(video.currentSrc || video.src || "") !== snapshot.currentSrc
              || String(video.src || "") !== snapshot.src) {
            invalidateChangedSource();
            return "source_changed";
          }

          const position = ownerPosition();
      const rawLiveTime = position.time;
          if (validMediaTime(rawLiveTime) && Math.abs(rawLiveTime - targetState.time) > nativeHandoffCommitDrift()) {
            // Every finite nonnegative position, including zero and sub-second seeks, is
            // a real target. A late restore or reset supersedes the prepared target.
            adoptNativeHandoffTarget(candidate, targetState, rawLiveTime);
          }
          return "";
        };

        const fallbackReady = () => video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
          && !video.seeking && nativeFrameMatchesTarget(video.currentTime, targetState.time);

        const onGuardEvent = () => {
          if (settled) return;
          if (targetState.time < 1) {
            finish({ captureAllowed: false, presentedFrameConfirmed: false, targetChanged: true });
            return;
          }
          const reason = guardReason();
          if (reason) {
            finish({ aborted: true, abortedReason: reason });
            return;
          }
          if (targetState.time < 1) {
            finish({ captureAllowed: false, presentedFrameConfirmed: false, targetChanged: true });
            return;
          }
          if ((!hasRvfc || rvfcFailed) && fallbackReady()) {
            finish({ captureAllowed: true, presentedFrameConfirmed: false, fallbackReady: true });
          }
        };

        const onAbort = () => finish({
          aborted: true,
          abortedReason: candidate.externalSourceDetected ? "source_changed" : candidate.disposed ? "candidate_disposed" : destroyed ? "player_destroyed" : "candidate_aborted"
        });

        const cancel = (reason = "request_superseded") => finish({ aborted: true, abortedReason: reason });
        pendingHandoffWaits += 1;
        pendingNativeHandoffCancel = cancel;

        for (const eventName of ["loadeddata", "canplay", "timeupdate", "seeking", "loadedmetadata", "loadstart", "emptied", "abort"]) {
          video.addEventListener(eventName, onGuardEvent);
        }
        candidate.controller.signal.addEventListener("abort", onAbort, { once: true });

        const requestNextFrame = () => {
          if (settled) return;
          if (targetState.time < 1) {
            finish({ captureAllowed: false, presentedFrameConfirmed: false, targetChanged: true });
            return;
          }
          const reason = guardReason();
          if (reason) {
            finish({ aborted: true, abortedReason: reason });
            return;
          }
          if (targetState.time < 1) {
            finish({ captureAllowed: false, presentedFrameConfirmed: false, targetChanged: true });
            return;
          }
          if (!hasRvfc || rvfcFailed) {
            if (fallbackReady()) finish({ captureAllowed: true, presentedFrameConfirmed: false, fallbackReady: true });
            return;
          }
          const sequence = ++requestSequence;
          try {
            const callbackId = video.requestVideoFrameCallback((_now, metadata = {}) => {
              if (settled || sequence !== requestSequence) return;
              frameCallbackId = null;
              if (frameCallbackPending) pendingRvfcCallbacks = Math.max(0, pendingRvfcCallbacks - 1);
              frameCallbackPending = false;
              const stale = guardReason();
              if (stale) {
                finish({ aborted: true, abortedReason: stale });
                return;
              }
              if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
                  && nativeFrameMatchesTarget(metadata.mediaTime, targetState.time)) {
                finish({
                  captureAllowed: true,
                  presentedFrameConfirmed: true,
                  frameMediaTime: Number.isFinite(Number(metadata.mediaTime)) ? Number(metadata.mediaTime) : Number(video.currentTime)
                });
                return;
              }
              requestNextFrame();
            });
            frameCallbackId = callbackId;
            frameCallbackPending = true;
            pendingRvfcCallbacks += 1;
          } catch (_error) {
            rvfcFailed = true;
            if (fallbackReady()) finish({ captureAllowed: true, presentedFrameConfirmed: false, fallbackReady: true });
          }
        };

        timeoutId = setTimeout(() => {
          const reason = guardReason();
          if (reason) finish({ aborted: true, abortedReason: reason });
          else finish({ timedOut: true, captureAllowed: false, presentedFrameConfirmed: false });
        }, Math.max(0, deadlineAt - performance.now()));

        if (candidate.controller.signal.aborted) {
          onAbort();
          return;
        }
        requestNextFrame();
        onGuardEvent();
      });
    }

    async function prepareNativeHandoff(candidate, request, handoffPlan) {
      const { deadlineAt, expectedSource, targetState, startedAt } = handoffPlan;
      const telemetry = candidate.nativeHandoff;
      let snapshot = readNativeHandoffSnapshot();
      let gate = null;
      let waitCycles = 0;

      const invalidReason = () => {
        if (destroyed) return "player_destroyed";
        if (candidate.disposed) return "candidate_disposed";
        if (candidate.controller.signal.aborted) return "candidate_aborted";
        if (!sessionIsCurrent(candidate)) return "session_replaced";
        if (request !== sessionRequests) return "request_superseded";
        return "";
      };
      const sourceIsCurrent = (current) => {
        if (nativeHandoffSourceMatches(current, expectedSource)) return true;
        markNativeHandoffSourceChanged(candidate);
        return false;
      };
      const refreshTelemetry = (current) => {
        telemetry.liveTime = current.currentTime;
        telemetry.paused = current.paused;
        telemetry.seeking = current.seeking;
        telemetry.readyState = current.readyState;
        telemetry.videoWidth = current.videoWidth;
        telemetry.videoHeight = current.videoHeight;
        telemetry.selectedTime = targetState.time;
        telemetry.waitMs = Math.round(Math.max(0, performance.now() - startedAt) * 10) / 10;
      };

      while (true) {
        const reason = invalidReason();
        if (reason) {
          telemetry.abortedReason = reason;
          return { aborted: true, abortedReason: reason };
        }
        if (!sourceIsCurrent(snapshot)) return { aborted: true, abortedReason: "source_changed" };

        // The outgoing element may still show another item, or may just have been
        // unloaded for a Region restart. Its frame cannot confirm the requested target.
        if (initialPosition) break;
        if (validMediaTime(snapshot.currentTime) && Math.abs(snapshot.currentTime - targetState.time) > nativeHandoffCommitDrift()) {
          adoptNativeHandoffTarget(candidate, targetState, snapshot.currentTime);
        }
        refreshTelemetry(snapshot);

        if (targetState.time < 1 || performance.now() >= deadlineAt || waitCycles >= 3) break;

        const waitTarget = targetState.time;
        gate = await waitForPresentedNativeFrame(candidate, request, snapshot, targetState, deadlineAt);
        waitCycles += 1;
        if (gate.waited && !telemetry.waitedForPresentedFrame) resumeFrameWaitCount += 1;
        telemetry.waitedForPresentedFrame = telemetry.waitedForPresentedFrame || Boolean(gate.waited);
        telemetry.timeout = Boolean(gate.timedOut);
        lastResumeFrameWaitMs = Math.max(0, performance.now() - startedAt);

        if (gate.aborted) {
          telemetry.abortedReason = gate.abortedReason || "aborted";
          refreshTelemetry(readNativeHandoffSnapshot());
          return { aborted: true, abortedReason: telemetry.abortedReason };
        }

        snapshot = readNativeHandoffSnapshot();
        const afterWaitReason = invalidReason();
        if (afterWaitReason) {
          telemetry.abortedReason = afterWaitReason;
          return { aborted: true, abortedReason: afterWaitReason };
        }
        if (!sourceIsCurrent(snapshot)) return { aborted: true, abortedReason: "source_changed" };
        if (validMediaTime(snapshot.currentTime) && Math.abs(snapshot.currentTime - targetState.time) > nativeHandoffCommitDrift()) {
          adoptNativeHandoffTarget(candidate, targetState, snapshot.currentTime);
          refreshTelemetry(snapshot);
          if (performance.now() < deadlineAt && waitCycles < 3) {
            gate = null;
            continue;
          }
        }
        refreshTelemetry(snapshot);

        const frameConfirmed = Boolean(gate.presentedFrameConfirmed)
          && nativeFrameMatchesTarget(gate.frameMediaTime, targetState.time);
        const readyFallback = Boolean(gate.fallbackReady) && !snapshot.seeking
          && snapshot.readyState >= 2 && snapshot.videoWidth > 0 && snapshot.videoHeight > 0
          && nativeFrameMatchesTarget(snapshot.currentTime, targetState.time);
        if (frameConfirmed || readyFallback || gate.timedOut || performance.now() >= deadlineAt) break;
        if (targetState.time !== waitTarget && performance.now() < deadlineAt && waitCycles < 3) {
          gate = null;
          continue;
        }
        break;
      }

      snapshot = readNativeHandoffSnapshot();
      const reason = invalidReason();
      if (reason) {
        telemetry.abortedReason = reason;
        return { aborted: true, abortedReason: reason };
      }
      if (!sourceIsCurrent(snapshot)) return { aborted: true, abortedReason: "source_changed" };
      if (validMediaTime(snapshot.currentTime) && Math.abs(snapshot.currentTime - targetState.time) > nativeHandoffCommitDrift()) {
        // If the position changed after the final preparation read, leave it for the
        // synchronous commit check to reject and retry; do not bless an unseen target here.
        refreshTelemetry(snapshot);
        return {
          aborted: false,
          snapshot,
          handoffTime: targetState.time,
          fromLive: targetState.fromLive,
          lastMaterialChangeAt: targetState.lastMaterialChangeAt,
          expectedSource,
          gate,
          deadlineAt,
          preparedAt: performance.now()
        };
      }
      refreshTelemetry(snapshot);
      telemetry.presentedFrameConfirmed = Boolean(gate?.presentedFrameConfirmed)
        && nativeFrameMatchesTarget(gate.frameMediaTime, targetState.time);
      return {
        aborted: false,
        snapshot,
        handoffTime: targetState.time,
        fromLive: targetState.fromLive,
        lastMaterialChangeAt: targetState.lastMaterialChangeAt,
        expectedSource,
        gate,
        deadlineAt,
        preparedAt: performance.now()
      };
    }

    function commitNativeHandoffSync(candidate, request, objectUrl, prepared, forceNoWait = false) {
      const telemetry = candidate.nativeHandoff;
      telemetry.commitAttempts += 1;

      // These final reads and all checks below are synchronous. No callback can interleave
      // between selecting the live target and assigning the BTR object URL.
      const position = ownerPosition();
      const rawLiveTime = position.time;
      const liveTimeValid = validMediaTime(rawLiveTime);
      const liveTime = liveTimeValid ? rawLiveTime : NaN;
      const liveSource = String(video.currentSrc || video.src || "");
      const liveSrcAttribute = String(video.src || "");
      const liveSnapshot = {
        currentTime: liveTime,
        paused: Boolean(video.paused),
        volume: Number(video.volume),
        muted: Boolean(video.muted),
        playbackRate: Number(video.playbackRate),
        seeking: Boolean(video.seeking),
        readyState: Math.max(0, Number(video.readyState) || 0),
        videoWidth: Math.max(0, Number(video.videoWidth) || 0),
        videoHeight: Math.max(0, Number(video.videoHeight) || 0),
        currentSrc: liveSource,
        src: liveSrcAttribute
      };

      if (destroyed || candidate.disposed || candidate.controller.signal.aborted || !sessionIsCurrent(candidate)) {
        telemetry.abortedReason = destroyed ? "player_destroyed" : candidate.disposed ? "candidate_disposed" : "candidate_aborted";
        telemetry.commitStatus = "ABORTED";
        return { status: "ABORTED", reason: telemetry.abortedReason };
      }
      if (request !== sessionRequests) {
        telemetry.abortedReason = "request_superseded";
        telemetry.commitStatus = "ABORTED";
        return { status: "ABORTED", reason: "request_superseded" };
      }
      if (!nativeHandoffSourceMatches(liveSnapshot, prepared.expectedSource)) {
        markNativeHandoffSourceChanged(candidate);
        telemetry.commitStatus = "ABORTED";
        return { status: "ABORTED", reason: "source_changed" };
      }

      const preparedTime = chooseMediaTime(prepared?.handoffTime, candidate.startTime);
      const drift = nativeHandoffCommitDrift();
      telemetry.commitDriftToleranceSeconds = drift;
      telemetry.frameTargetToleranceSeconds = nativeHandoffTargetTolerance();
      const positionChanged = !initialPosition && liveTimeValid && Math.abs(liveTime - preparedTime) > drift;
      if (positionChanged && !forceNoWait) {
        telemetry.liveTime = liveTime;
        telemetry.commitStatus = "RETRY_REQUIRED";
        return {
          status: "RETRY_REQUIRED",
          liveTime,
          liveSource: { currentSrc: liveSource, src: liveSrcAttribute }
        };
      }

      // Ordinary handoffs follow the latest native position, including real zero seeks.
      const handoffTime = initialPosition?.time ?? (liveTimeValid ? liveTime : preparedTime);
      const provenance = initialPosition?.provenance ?? position.provenance;
      candidate.startTime = handoffTime;
      candidate.forceStartTime = true;
      candidate.resumeWanted = playbackIntent.playing !== null ? playbackIntent.playing
        : initialPosition && options.initialResume !== undefined ? Boolean(options.initialResume)
        : session?.handoffCommitted && !session.playbackActivated
        ? wantsToPlay()
        : !liveSnapshot.paused || (!session?.handoffCommitted && handoffTime < 1
          && candidate.resumeWanted && !candidate.explicitPlaybackIntent);
      candidate.volume = Number.isFinite(liveSnapshot.volume) ? liveSnapshot.volume : candidate.volume;
      candidate.muted = liveSnapshot.muted;
      candidate.playbackRate = Number.isFinite(liveSnapshot.playbackRate) && liveSnapshot.playbackRate > 0
        ? liveSnapshot.playbackRate : candidate.playbackRate;
      candidate.authoritativePosition = handoffTime;
      candidate.positionProvenance = provenance;
      candidate.positionResetWindow = true;
      candidate.internalResetPosition = 0;
      telemetry.positionProvenance = provenance;
      telemetry.physicalTime = Number(video.currentTime);
      telemetry.liveTime = liveTime;
      telemetry.selectedTime = handoffTime;
      telemetry.positionResetToStart = !initialPosition && liveTimeValid && liveTime < 1 && preparedTime >= 1;
      telemetry.resumeWanted = candidate.resumeWanted;
      telemetry.finalPaused = liveSnapshot.paused;
      telemetry.finalVolume = candidate.volume;
      telemetry.finalMuted = candidate.muted;
      telemetry.finalPlaybackRate = candidate.playbackRate;

      const gate = prepared.gate;
      const gateTargetStillCurrent = Math.abs(handoffTime - preparedTime) <= drift;
      const confirmedFrame = Boolean(gate?.presentedFrameConfirmed)
        && gateTargetStillCurrent
        && nativeFrameMatchesTarget(gate.frameMediaTime, handoffTime);
      const nonRvfcFallback = Boolean(gate?.fallbackReady)
        && gateTargetStillCurrent
        && typeof video.requestVideoFrameCallback !== "function"
        && !liveSnapshot.seeking && liveSnapshot.readyState >= 2
        && liveSnapshot.videoWidth > 0 && liveSnapshot.videoHeight > 0
        && nativeFrameMatchesTarget(liveSnapshot.currentTime, handoffTime);
      const failedRvfcFallback = Boolean(gate?.fallbackReady)
        && gateTargetStillCurrent
        && !gate.presentedFrameConfirmed && !liveSnapshot.seeking
        && liveSnapshot.readyState >= 2 && liveSnapshot.videoWidth > 0 && liveSnapshot.videoHeight > 0
        && nativeFrameMatchesTarget(liveSnapshot.currentTime, handoffTime);
      const nearDeadline = performance.now() >= prepared.deadlineAt - 20;
      const stableTimeoutFallback = Boolean(gate?.timedOut) && nearDeadline && !liveSnapshot.seeking
        && liveSnapshot.readyState >= 2 && liveSnapshot.videoWidth > 0 && liveSnapshot.videoHeight > 0
        && Math.abs(liveSnapshot.currentTime - chooseMediaTime(prepared.snapshot?.currentTime)) <= drift
        && Math.abs(liveSnapshot.currentTime - handoffTime) <= nativeHandoffTargetTolerance()
        && performance.now() - Number(prepared.lastMaterialChangeAt || prepared.preparedAt) >= NATIVE_HANDOFF_STABLE_FRAME_MIN_MS;
      const coldFrameAvailable = handoffTime < 1 && !liveSnapshot.seeking
        && liveSnapshot.readyState >= 2 && liveSnapshot.videoWidth > 0 && liveSnapshot.videoHeight > 0;
      const shouldCaptureShield = confirmedFrame || nonRvfcFallback || failedRvfcFallback
        || stableTimeoutFallback || coldFrameAvailable;

      if (!initialPosition && shouldCaptureShield) {
        telemetry.shieldCaptured = Boolean(captureHandoffShield(candidate));
        telemetry.stableFrameFallback = stableTimeoutFallback && telemetry.shieldCaptured;
      } else {
        handoffShieldNoFrameSkips += 1;
        note("handoff shield skipped", gate?.timedOut ? "native frame not confirmed stable before timeout" : "native frame unconfirmed");
      }

      telemetry.presentedFrameConfirmed = confirmedFrame;
      telemetry.timeout = Boolean(gate?.timedOut);
      telemetry.commitStatus = "COMMITTING";
      const previousOwner = session;
      try {
        sourceMutationDepth += 1;
        pauseForInternalReason(candidate, true);
        video.src = objectUrl;
        video.load();
        // User state is frozen and restored within the same commit turn. Later user
        // changes are never overwritten by a later async continuation.
        video.volume = candidate.volume;
        video.muted = candidate.muted;
        video.playbackRate = candidate.playbackRate;
      } catch (error) {
        if (!attachedSourceIs(objectUrl)) {
          telemetry.commitStatus = "ABORTED";
          telemetry.abortedReason = "source_commit_failed";
          sourceMutationDepth = Math.max(0, sourceMutationDepth - 1);
          return { status: "ABORTED", reason: "source_commit_failed", error };
        }
      }
      sourceMutationDepth = Math.max(0, sourceMutationDepth - 1);
      candidate.handoffCommitted = true;
      initialPosition = null;
      session = candidate;
      if (pendingSession === candidate) pendingSession = null;
      if (previousOwner && previousOwner !== candidate) disposeSession(previousOwner, false);
      telemetry.commitStatus = "COMMITTED";
      return { status: "COMMITTED", handoffTime };
    }

    async function prepareAndCommitNativeHandoff(candidate, playbackState, request, objectUrl) {
      const startedAt = performance.now();
      const deadlineAt = startedAt + NATIVE_HANDOFF_FRAME_WAIT_MS;
      const initialSnapshot = readNativeHandoffSnapshot();
      const earlyTime = chooseMediaTime(playbackState?.time);
      const initialLiveValid = validMediaTime(initialSnapshot.currentTime);
      const targetState = {
        time: initialPosition?.time ?? (initialLiveValid && initialSnapshot.currentTime >= 1 ? initialSnapshot.currentTime : earlyTime),
        fromLive: !initialPosition && initialLiveValid && initialSnapshot.currentTime >= 1,
        lastMaterialChangeAt: startedAt
      };
      const expectedSource = { currentSrc: initialSnapshot.currentSrc, src: initialSnapshot.src };
      candidate.nativeHandoff = {
        earlyTime,
        liveTime: initialLiveValid ? initialSnapshot.currentTime : null,
        selectedTime: targetState.time,
        paused: initialSnapshot.paused,
        seeking: initialSnapshot.seeking,
        readyState: initialSnapshot.readyState,
        videoWidth: initialSnapshot.videoWidth,
        videoHeight: initialSnapshot.videoHeight,
        waitedForPresentedFrame: false,
        presentedFrameConfirmed: false,
        shieldCaptured: false,
        stableFrameFallback: false,
        waitMs: 0,
        timeout: false,
        commitAttempts: 0,
        commitRetries: 0,
        commitDriftToleranceSeconds: nativeHandoffCommitDrift(),
        frameTargetToleranceSeconds: nativeHandoffTargetTolerance(),
        commitStatus: "PREPARING",
        abortedReason: ""
      };
      candidate.startTime = targetState.time;
      candidate.forceStartTime = true;

      let lastPrepared = null;
      for (let attempt = 0; attempt < NATIVE_HANDOFF_MAX_COMMIT_ATTEMPTS; attempt += 1) {
        lastPrepared = await prepareNativeHandoff(candidate, request, {
          startedAt,
          deadlineAt,
          expectedSource,
          targetState
        });
        if (lastPrepared.aborted) {
          candidate.nativeHandoff.abortedReason = lastPrepared.abortedReason || "handoff_aborted";
          candidate.nativeHandoff.commitStatus = "ABORTED";
          return { committed: false, aborted: true, reason: candidate.nativeHandoff.abortedReason };
        }

        const result = commitNativeHandoffSync(candidate, request, objectUrl, lastPrepared);
        if (result.status === "COMMITTED") return { committed: true, handoffTime: result.handoffTime };
        if (result.status === "ABORTED") {
          candidate.nativeHandoff.abortedReason = result.reason || "handoff_aborted";
          return { committed: false, aborted: true, reason: candidate.nativeHandoff.abortedReason };
        }

        candidate.nativeHandoff.commitRetries += 1;
        adoptNativeHandoffTarget(candidate, targetState, result.liveTime);
        if (performance.now() >= deadlineAt || attempt + 1 >= NATIVE_HANDOFF_MAX_COMMIT_ATTEMPTS) break;
      }

      if (!lastPrepared || !sessionIsCurrent(candidate) || request !== sessionRequests) {
        candidate.nativeHandoff.commitStatus = "ABORTED";
        return { committed: false, aborted: true };
      }
      const fallback = commitNativeHandoffSync(candidate, request, objectUrl, lastPrepared, true);
      return {
        committed: fallback.status === "COMMITTED",
        aborted: fallback.status === "ABORTED",
        reason: fallback.reason || "",
        handoffTime: fallback.handoffTime
      };
    }

    function releaseHandoffShield(candidate, reason = "released") {
      const shield = candidate?.handoffShield;
      if (!shield) return;
      const shownAt = Number(candidate.handoffShieldShownAt) || performance.now();
      if (candidate.shieldRelease) {
        if (reason !== "dispose") return;
        candidate.shieldRelease.disposeNow = true;
        candidate.shieldRelease.finish();
        return;
      }
      const state = { done: false, timer: null, callbackId: null, pendingRvfc: false, frameIds: [], finish: null };
      candidate.shieldRelease = state;
      pendingShieldReleases += 1;
      const release = (disposeNow = false) => {
        if (state.done) return;
        state.done = true;
        clearTimeout(state.timer);
        if (state.callbackId !== null && typeof video.cancelVideoFrameCallback === "function") {
          try { video.cancelVideoFrameCallback(state.callbackId); } catch (_error) {}
        }
        if (state.pendingRvfc) pendingRvfcCallbacks = Math.max(0, pendingRvfcCallbacks - 1);
        for (const frameId of state.frameIds) {
          try { cancelAnimationFrame(frameId); } catch (_error) {}
        }
        pendingShieldReleases = Math.max(0, pendingShieldReleases - 1);
        if (candidate.shieldRelease === state) candidate.shieldRelease = null;
        if (candidate.handoffShield !== shield) return;
        if (!disposeNow && (!sessionIsCurrent(candidate) || session !== candidate)) return;
        candidate.handoffShield = null;
        if (shield.isConnected) shield.remove();
        lastHandoffShieldMs = Math.max(0, performance.now() - shownAt);
        note("handoff shield hidden", `${reason} ${Math.round(lastHandoffShieldMs)} ms`);
      };
      state.finish = () => release(Boolean(state.disposeNow));
      if (reason === "dispose") {
        state.disposeNow = true;
        state.finish();
        return;
      }
      // Keep the frozen native frame until Chromium has actually presented one frame from
      // the accelerated source. requestVideoFrameCallback is capability-based and remains
      // correct even when the page deliberately reports a Safari UA to unlock Dolby audio.
      if (reason === "playing" && typeof video.requestVideoFrameCallback === "function") {
        try {
          state.callbackId = video.requestVideoFrameCallback(() => state.finish());
          state.pendingRvfc = true;
          pendingRvfcCallbacks += 1;
          state.timer = setTimeout(() => state.finish(), 250);
        } catch (_error) {
          state.timer = setTimeout(() => state.finish(), 250);
          state.frameIds.push(requestAnimationFrame(() => {
            if (!state.done) state.frameIds.push(requestAnimationFrame(() => state.finish()));
          }));
        }
        return;
      }
      state.timer = setTimeout(() => state.finish(), 250);
      state.frameIds.push(requestAnimationFrame(() => {
        if (!state.done) state.frameIds.push(requestAnimationFrame(() => state.finish()));
      }));
    }

    function ownsSelectedMedia(candidate) {
      return candidate?.handoffCommitted && sessionIsCurrent(candidate) && !sourceMutationDepth
        && String(video.src || "") === candidate.objectUrl
        && (!video.currentSrc || String(video.currentSrc) === candidate.objectUrl);
    }

    function mediaState() {
      if (session?.fatal || (ownsSelectedMedia(session) && video.error)) return "error";
      if (!ownsSelectedMedia(session)) return "loading";
      if (video.ended) return "ended";
      if (!session.playbackActivated) return "loading";
      return session.recovering || session.mediaWaiting || video.seeking || video.readyState < 3 ? "buffering" : "ready";
    }

    function reportOwnedMediaError() {
      const candidate = session;
      if (!video.error || candidate?.fatal || !ownsSelectedMedia(candidate)) return false;
      const code = Number(video.error.code);
      const description = ({ 1: "aborted", 2: "network", 3: "decode", 4: "source not supported" })[code] || "unknown";
      const error = new Error(`MediaError ${code} (${description})`);
      fatal(candidate, error, code === 2 ? "transport" : code === 1 ? "media-abort" : "mse");
      return true;
    }

    function publishState(extra = {}) {
      if (reportOwnedMediaError()) return;
      const resolvers = session ? [session.videoResolver, session.audioResolver] : [];
      const health = resolvers.flatMap((resolver) => resolver.status());
      const current = chooseMediaTime(video.currentTime);
      options.onState?.({
        mode: core.normalizeSettings(getSettings()).mode,
        playerState: mediaState(),
        quality: qualityLabel(selectedVideo),
        codec: codecFamily(selectedVideo),
        bufferedAhead: session?.tracks?.length
          ? Math.max(0, Math.min(...session.tracks.map((track) => bufferedEndAt(track.sourceBuffer, current))) - current)
          : 0,
        startupTargetSeconds: session?.startupTargetSeconds || 0,
        startupThroughputBps: session?.startupThroughputBps || 0,
        mediaBytesPerSecond: session?.mediaBytesPerSecond || 0,
        startupWaitingEvents: session?.startupWaitingEvents || 0,
        cdnHosts: health,
        ...extra
      });
    }

    async function queuedSourceOperation(candidate, track, operation) {
      const next = track.operation.catch(() => {}).then(async () => {
        if (!sessionIsCurrent(candidate)) return;
        if (track.sourceBuffer.updating) await waitEvent(track.sourceBuffer, "updateend", "error", candidate.controller.signal);
        if (!sessionIsCurrent(candidate)) return;
        return operation();
      });
      track.operation = next;
      return next;
    }

    function append(candidate, track, bytes, generation, initialization = false) {
      return queuedSourceOperation(candidate, track, async () => {
        if (!sessionIsCurrent(candidate) || generation !== candidate.generation) return;
        try {
          track.sourceBuffer.appendBuffer(bytes);
        } catch (error) {
          // The browser caps how much a SourceBuffer holds (about 150 MB of video in
          // Chromium), which a 4K video reaches within the 45 second window. Freeing
          // played data and asking for less ahead keeps the video playing; failing the
          // append here would hand the whole video back to Bilibili.
          if (error?.name !== "QuotaExceededError") throw error;
          const current = chooseMediaTime(video.currentTime);
          const ahead = Math.max(0, bufferedEndAt(track.sourceBuffer, current) - current);
          candidate.bufferAheadLimit = Math.max(QUOTA_AHEAD_FLOOR_SECONDS, Math.min(candidate.bufferAheadLimit || Infinity, ahead * 0.75));
          note("buffer quota hit", `${track.kind} keeps ${candidate.bufferAheadLimit.toFixed(0)}s ahead`);
          options.onLog?.("浏览器缓冲区满了", `已释放播放过的数据，这个视频接下来最多提前缓冲 ${candidate.bufferAheadLimit.toFixed(0)} 秒。`, "info", "buffer");
          const behindEnd = Math.max(0, current - 5);
          if (behindEnd > 0 && bufferedStart(track.sourceBuffer, behindEnd) < behindEnd) {
            track.sourceBuffer.remove(0, behindEnd);
            await waitEvent(track.sourceBuffer, "updateend", "error", candidate.controller.signal);
          }
          if (!sessionIsCurrent(candidate) || generation !== candidate.generation) return;
          try {
            track.sourceBuffer.appendBuffer(bytes);
          } catch (again) {
            if (again?.name !== "QuotaExceededError") throw again;
            // Nothing played is left to free: what is buffered ahead fills the quota by
            // itself. This write ends here so the buffer's queue stays free; the caller
            // keeps the bytes and writes them once playback has used up some of the buffer.
            throw Object.assign(again, { bufferFull: true, aheadSeconds: ahead });
          }
        }
        await waitEvent(track.sourceBuffer, "updateend", "error", candidate.controller.signal);
        if (!initialization && candidate.firstStartupAppendAt === null) {
          candidate.firstStartupAppendAt = performance.now();
          note("first startup append", track.kind);
        }
      });
    }

    function removeRange(candidate, track, start, end) {
      if (end <= start || candidate.mediaSource.readyState !== "open") return Promise.resolve();
      return queuedSourceOperation(candidate, track, async () => {
        if (!sessionIsCurrent(candidate) || candidate.mediaSource.readyState !== "open") return;
        track.sourceBuffer.remove(start, end);
        await waitEvent(track.sourceBuffer, "updateend", "error", candidate.controller.signal);
      });
    }

    async function loadTrackMetadata(candidate, kind, representation, resolver, sourceBuffer) {
      const headerKey = `${kind}:${Number(representation?.id) || 0}:${codecFamily(representation)}:${representationPath(representation)}`;
      let header = getTrackHeader(headerKey);
      note(header ? "headers kept" : "headers requested", kind);
      if (!header) {
        let ranges;
        try { ranges = segmentBase(representation); }
        catch (error) { throw markFailureDomain(error, "transport"); }
        const [initialization, indexBytes] = await Promise.all([
          downloader.downloadRange(ranges.init, resolver, { signal: candidate.controller.signal, parallel: false, kind: "meta" }),
          downloader.downloadRange(ranges.index, resolver, { signal: candidate.controller.signal, parallel: false, kind: "meta" })
        ]).catch(error => { throw markFailureDomain(error, "transport"); });
        if (!sessionIsCurrent(candidate)) throw new DOMException("播放任务已取消", "AbortError");
        const parsed = sidxTools.parseSidx(indexBytes.bytes, ranges.index.start);
        if (!parsed?.segments?.length) throw markFailureDomain(new Error(`${kind === "video" ? "视频" : "音频"} SIDX 解析失败`), "transport");
        options.onLog?.("已经确认数据的下载位置", `找到了 ${parsed.segments.length} 段${kind === "audio" ? "声音" : "画面"}数据。`, "success", "download");
        header = { initialization: initialization.bytes, sidx: parsed };
        rememberTrackHeader(headerKey, header);
      }
      const { sidx } = header;
      const track = {
        kind, representation, resolver, sourceBuffer, sidx,
        initialization: header.initialization,
        timelineStart: Number(sidx.segments[0]?.startTime),
        timelineEnd: Number(sidx.segments.at(-1)?.endTime),
        nextIndex: 0,
        startupIndex: 0,
        complete: false,
        // The generation whose fill loop holds this track, 0 when no loop runs.
        filling: 0,
        started: false,
        startupComplete: false,
        startupScheduled: false,
        followupScheduled: false,
        prefetches: new Map(),
        operation: Promise.resolve()
      };
      return track;
    }

    async function prepareTrackStartup(candidate, track, startupPosition) {
      if (!sessionIsCurrent(candidate)) throw new DOMException("播放任务已取消", "AbortError");
      track.startupPosition = startupPosition;
      track.startupIndex = track.nextIndex = sidxTools.segmentIndexAt(track.sidx.segments, startupPosition);
      await append(candidate, track, track.initialization, candidate.generation, true);
      track.initialization = null;
      return track;
    }

    // Each generation of a session downloads under its own signal, chained to the session's:
    // a seek inside the session cancels the segments of the position left behind without
    // ending the session itself.
    function openGeneration(candidate) {
      candidate.generation = ++generationSequence;
      candidate.generationController = new AbortController();
      const reason = () => candidate.controller.signal.reason || new DOMException("播放任务已取消", "AbortError");
      if (candidate.controller.signal.aborted) candidate.generationController.abort(reason());
      else if (!candidate.generationLinked) {
        // One listener for the session, cancelling whichever generation is current: a session
        // with many seeks must not pile up listeners on its own signal.
        candidate.generationLinked = true;
        candidate.controller.signal.addEventListener("abort", () => candidate.generationController?.abort(reason()), { once: true });
      }
      return candidate.generationController;
    }

    function generationSignal(candidate) {
      return (candidate.generationController || candidate.controller).signal;
    }

    function segmentDownload(candidate, track, segment, index, downloadOptions = {}) {
      candidate.mediaTransferStartedAt ??= performance.now();
      // Read again at every check of the downloader: a new playback rate, or the playhead
      // standing still during a stall, moves the deadline of pieces already on their way.
      const deadlineAt = Number.isFinite(Number(downloadOptions.deadlineAt))
        ? Number(downloadOptions.deadlineAt)
        : () => playbackDeadlineAt(segment.startTime, chooseMediaTime(video.currentTime, candidate.startTime), video.playbackRate);
      return downloader.downloadRange(segment, track.resolver, {
        signal: generationSignal(candidate),
        parallel: true,
        kind: track.kind,
        priority: downloadOptions.priority,
        hurry: downloadOptions.hurry === true,
        deadlineAt,
        bufferAhead: () => {
          const current = chooseMediaTime(video.currentTime, candidate.startTime);
          return candidate.tracks.length
            ? Math.max(0, Math.min(...candidate.tracks.map((item) => bufferedEndAt(item.sourceBuffer, current))) - current)
            : candidate.currentBufferAhead || 0;
        },
        startup: downloadOptions.startup === true,
        onStartupScheduled: downloadOptions.onStartupScheduled,
        onOrderedChunk: downloadOptions.onOrderedChunk || null
      }).then(
        (result) => ({ index, result }),
        (error) => ({ error: markFailureDomain(error, "transport"), index })
      );
    }

    // Measured once, when the first segments are in. It used to be measured again on every
    // check with the same bytes over a longer time, so the longer the player waited for its
    // target, the slower the network looked and the further the target moved away.
    function updateStartupProfile(candidate) {
      if (candidate.startupProfiled) return candidate.startupTargetSeconds;
      candidate.startupProfiled = candidate.tracks.length > 0 && candidate.tracks.every((track) => track.startupComplete);
      const now = performance.now();
      const elapsedSeconds = Math.max(0.25, (now - (candidate.mediaTransferStartedAt ?? now)) / 1000);
      const throughput = candidate.startupCompletedBytes / elapsedSeconds;
      const required = candidate.tracks.reduce((sum, track) => sum + mediaBytesPerSecond(track), 0);
      const ratio = required > 0 ? throughput / required : 0;
      const transport = downloader.getDiagnostics?.() || {};
      const baseline = candidate.startupDownloaderBaseline || {};
      const failuresDuringStartup = Math.max(0, (transport.startupMetaFailures || 0) - (baseline.startupMetaFailures || 0));
      const rescueCount = Math.max(0, (transport.hedgeWon || 0) - (baseline.hedgeWon || 0))
        + Math.max(0, (transport.holGapRescues || 0) - (baseline.holGapRescues || 0))
        + Math.max(0, (transport.lastChanceOriginalFailures || 0) - (baseline.lastChanceOriginalFailures || 0));
      const routes = [...candidate.videoResolver.status(), ...candidate.audioResolver.status()];
      const unstableRoute = routes.some((route) => Math.max(route.zeroByteFailureRate || 0, route.midTransferStallRate || 0) >= UNSTABLE_ROUTE_FAILURE_RATE);
      let target = ratio >= 3 ? STARTUP_BUFFER_MIN_SECONDS : ratio >= 1.8 ? 4 : ratio >= 1.25 ? 6 : ratio > 0 ? 8 : 6;
      if ((Number(selectedVideo?.height) || 0) >= 2160 && ratio < 1.8) target = Math.max(target, 8);
      if (ratio > 0 && ratio < 1) target = Math.max(target, 10);
      if ((Number(selectedVideo?.height) || 0) >= 4320 && ratio < 2) target = Math.max(target, 10);
      if (candidate.transportTimeouts > 0 || failuresDuringStartup > 0 || rescueCount > 0 || unstableRoute || candidate.startupWaitingEvents > 0) {
        target = Math.max(target, 8);
      }
      if ((Number(selectedVideo?.height) || 0) >= 4320 && (ratio < 1.2 || failuresDuringStartup >= 2 || rescueCount >= 2)) {
        target = STARTUP_BUFFER_MAX_SECONDS;
      } else if (required >= EXTREME_BITRATE_BYTES_PER_SECOND && ratio < 1.2 && (unstableRoute || rescueCount > 0)) {
        target = Math.max(target, 10);
      }
      candidate.startupThroughputBps = throughput;
      candidate.mediaBytesPerSecond = required;
      candidate.startupTargetSeconds = Math.max(STARTUP_BUFFER_MIN_SECONDS, Math.min(STARTUP_BUFFER_MAX_SECONDS, target));
      return candidate.startupTargetSeconds;
    }

    function canonicalMediaTime(value, duration) {
      const time = chooseMediaTime(value);
      const end = Number(duration);
      if (!Number.isFinite(end) || end <= 0) return time;
      const span = Math.max(0, end);
      const tailMargin = Math.min(0.1, span / 2);
      return Math.min(time, Math.max(0, end - tailMargin));
    }

    function canonicalizeStartupPosition(candidate, duration, minimumTime = 0) {
      const minimum = validMediaTime(minimumTime) ? Number(minimumTime) : 0;
      const proposed = Math.max(minimum, chooseMediaTime(candidate.startTime));
      const bounded = candidate.liveLike ? proposed : canonicalMediaTime(proposed, duration);
      const next = Math.max(minimum, bounded);
      candidate.canonicalStartTime = next;
      candidate.startTime = next;
      if (candidate.nativeHandoff) {
        candidate.nativeHandoff.selectedTime = next;
        candidate.nativeHandoff.canonicalDuration = Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : null;
      }
      return next;
    }

    function finalizeTrackTimeline(candidate, tracks) {
      const starts = tracks.map((track) => track.timelineStart).filter(validMediaTime);
      const ends = tracks.map((track) => track.timelineEnd).filter((end) => Number.isFinite(end) && end >= 0);
      if (starts.length !== tracks.length || ends.length !== tracks.length) {
        throw markFailureDomain(new Error("Required track timeline is invalid"), "transport");
      }
      candidate.videoTrackEnd = tracks.find((track) => track.kind === "video")?.timelineEnd ?? null;
      candidate.audioTrackEnd = tracks.find((track) => track.kind === "audio")?.timelineEnd ?? null;
      candidate.commonPlayableStart = Math.max(...starts);
      candidate.commonPlayableEnd = Math.min(...ends);
      if (candidate.commonPlayableEnd < candidate.commonPlayableStart) {
        throw markFailureDomain(new Error("Required track timelines do not overlap"), "transport");
      }
      candidate.timelineReady = true;
      const requested = validMediaTime(candidate.startupSeekTime) ? candidate.startupSeekTime : candidate.startTime;
      candidate.startTime = chooseMediaTime(requested);
      if (!candidate.liveLike) {
        candidate.startTime = canonicalizeStartupPosition(candidate, candidate.commonPlayableEnd, candidate.commonPlayableStart);
      } else {
        if (candidate.startTime < candidate.commonPlayableStart || candidate.startTime > candidate.commonPlayableEnd) {
          throw markFailureDomain(new Error("Live startup target is outside the available required-track indexes"), "transport");
        }
        candidate.startTime = canonicalizeStartupPosition(candidate, NaN, candidate.commonPlayableStart);
      }
      candidate.activationRequiredEnd = Object.fromEntries(tracks.map((track) => [track.kind, null]));
      if (candidate.nativeHandoff) {
        candidate.nativeHandoff.videoTrackEnd = candidate.videoTrackEnd;
        candidate.nativeHandoff.audioTrackEnd = candidate.audioTrackEnd;
        candidate.nativeHandoff.commonPlayableEnd = candidate.commonPlayableEnd;
        candidate.nativeHandoff.canonicalStartTime = candidate.startTime;
      }
      return candidate.startTime;
    }

    function maybeStartStartupPrefetch(candidate) {
      if (candidate.startupPrefetchLaunched || !sessionIsCurrent(candidate) || !candidate.tracks.length) return;
      if (!candidate.tracks.every((track) => track.startupScheduled)) return;
      candidate.startupPrefetchLaunched = true;
      for (const track of candidate.tracks) {
        const index = track.startupIndex + 1;
        track.followupScheduled = true;
        const segment = track.sidx.segments[index];
        if (segment) track.prefetches.set(index, segmentDownload(candidate, track, segment, index, {
          priority: 70,
          hurry: true
        }));
      }
      ensureBuffer(candidate);
    }

    // How far ahead this session may buffer: the setting, brought down each time the
    // browser's own buffer quota was hit.
    function aheadTarget(candidate) {
      const configured = core.normalizeSettings(getSettings()).bufferAheadSeconds;
      const measuredBytesPerSecond = Math.max(0, Number(candidate.mediaBytesPerSecond) || 0);
      const estimatedBytesPerSecond = measuredBytesPerSecond || (candidate.tracks || []).reduce((sum, track) => sum + mediaBytesPerSecond(track), 0);
      const memoryBound = estimatedBytesPerSecond > 0
        ? Math.max(STARTUP_BUFFER_MIN_SECONDS, SOFT_MEDIA_BUFFER_BUDGET_BYTES / estimatedBytesPerSecond)
        : Infinity;
      return Math.max(STARTUP_BUFFER_MIN_SECONDS, Math.min(configured, candidate.bufferAheadLimit || Infinity, memoryBound));
    }

    function recoveryBufferTarget(candidate) {
      const instability = [...(candidate.videoResolver?.status?.() || []), ...(candidate.audioResolver?.status?.() || [])]
        .reduce((worst, route) => Math.max(worst, route.zeroByteFailureRate || 0, route.midTransferStallRate || 0), 0);
      const repeated = candidate.startupWaitingEvents >= 2;
      const highRate = candidate.mediaBytesPerSecond >= HIGH_BITRATE_BYTES_PER_SECOND || (Number(selectedVideo?.height) || 0) >= 2160;
      let target = Math.min(6, Math.max(4, candidate.startupTargetSeconds || STARTUP_RECOVERY_SECONDS));
      if (repeated) target = Math.min(STARTUP_BUFFER_MAX_SECONDS, Math.max(8, (candidate.startupTargetSeconds || 6) + 2));
      if (highRate && instability >= UNSTABLE_ROUTE_FAILURE_RATE) target = Math.min(STARTUP_BUFFER_MAX_SECONDS, Math.max(8, target));
      return Math.min(aheadTarget(candidate), target);
    }

    // The buffer a start or a recovery waits for must be one the tracks can still reach: with
    // the limit brought down to eight seconds, waiting for ten would never end.
    function reachableSeconds(candidate, seconds) {
      return Math.min(seconds, Math.max(0.5, aheadTarget(candidate) - 2));
    }

    async function fillTrack(candidate, track) {
      // The lock carries its generation: a loop cancelled by a seek must not unlock the loop
      // that replaced it, which would leave two loops downloading the same segments.
      if (track.filling === candidate.generation || track.complete || !sessionIsCurrent(candidate) || candidate.fatal) return;
      const generation = candidate.generation;
      track.filling = generation;
      const signal = generationSignal(candidate);
      try {
        while (sessionIsCurrent(candidate) && generation === candidate.generation && !signal.aborted) {
          const current = chooseMediaTime(video.currentTime, candidate.startTime);
          if (track.nextIndex >= track.sidx.segments.length) {
            track.complete = true;
            break;
          }
          if (bufferedEndAt(track.sourceBuffer, current) - current >= aheadTarget(candidate)) break;
          // A sliding window: the next segment starts as soon as one has been appended. Waiting
          // for a whole batch left the connections idle until its slowest segment arrived.
          const windowSize = track.started ? (track.kind === "video" ? 3 : 4) : 1;
          let projectedEnd = bufferedEndAt(track.sourceBuffer, current);
          for (let offset = 0; offset < windowSize; offset += 1) {
            const index = track.nextIndex + offset;
            const segment = track.sidx.segments[index];
            if (!segment || projectedEnd - current >= aheadTarget(candidate)) break;
            projectedEnd = segment.endTime;
            if (track.prefetches.has(index) || track.held?.index === index) continue;
            const startup = !track.startupComplete && index === track.startupIndex;
            const ownAhead = Math.max(0, bufferedEndAt(track.sourceBuffer, current) - current);
            const peer = candidate.tracks.find((item) => item !== track);
            const peerAhead = peer ? Math.max(0, bufferedEndAt(peer.sourceBuffer, current) - current) : ownAhead;
            const trackUrgency = ownAhead + 1.5 < peerAhead ? 18 : 0;
            track.prefetches.set(index, segmentDownload(candidate, track, segment, index, {
              priority: startup ? 120 : Math.min(100, Math.max(30, 55 - offset * 5) + trackUrgency),
              // With under ten seconds buffered a late segment is a stall, so the downloader
              // spreads its pieces and copies a slow one sooner.
              hurry: segment.startTime - current < 10,
              startup,
              onStartupScheduled: startup ? () => {
                track.startupScheduled = true;
                maybeStartStartupPrefetch(candidate);
              } : null,
              // The first segment is written piece by piece as it arrives. A full buffer here,
              // with next to nothing buffered yet, ends the download and the takeover as it
              // always did; only whole segments further on are kept and written later.
              onOrderedChunk: startup ? async (bytes) => {
                if (!sessionIsCurrent(candidate) || generation !== candidate.generation || signal.aborted) return;
                candidate.progressiveAppends += 1;
                await append(candidate, track, bytes, generation);
                ensureBuffer(candidate);
              } : null
            }));
          }
          // A segment the buffer had no room for comes first. The check at the top of this
          // loop let it through, so playback has used up a quarter of what was buffered since.
          const pending = track.held ? null : track.prefetches.get(track.nextIndex);
          if (!track.held && !pending) break;
          const settled = track.held || await pending;
          if (!track.held) track.prefetches.delete(settled.index);
          if (settled.error) throw settled.error;
          if (!sessionIsCurrent(candidate) || generation !== candidate.generation || signal.aborted) break;
          if (!settled.result.streamed) {
            try {
              await append(candidate, track, settled.result.bytes, generation);
              if (!sessionIsCurrent(candidate) || generation !== candidate.generation || signal.aborted) break;
              track.held = null;
            } catch (error) {
              // With this little buffered there is nothing left to give up, and waiting
              // would only stall the video: that stays a failure, as it always was.
              if (!sessionIsCurrent(candidate) || generation !== candidate.generation || signal.aborted) break;
              if (!error?.bufferFull || error.aheadSeconds < QUOTA_FATAL_AHEAD_SECONDS) throw error;
              candidate.quotaWaits += 1;
              if (candidate.quotaWaits > QUOTA_MAX_WAITS) throw error;
              track.held = settled;
              break;
            }
          }
          if (!sessionIsCurrent(candidate) || generation !== candidate.generation || signal.aborted) break;
          if (!track.startupComplete && settled.index === track.startupIndex) {
            note("first segment in", `${track.kind} ${Math.round(settled.result.byteLength / 1024)} KiB in ${settled.result.pieceCount} pieces`);
            track.startupComplete = true;
            candidate.startupCompletedBytes += settled.result.byteLength;
            updateStartupProfile(candidate);
          }
          track.nextIndex = settled.index + 1;
          track.started = true;
          options.onSegment?.({ kind: track.kind, bytes: settled.result.byteLength, pieces: settled.result.pieceCount, hosts: settled.result.hosts });
          ensureBuffer(candidate);
        }
      } catch (error) {
        if (!signal.aborted && sessionIsCurrent(candidate)) fatal(candidate, error, failureDomains.get(error) || "mse");
      } finally {
        if (track.filling === generation) track.filling = 0;
        maybeEndStream(candidate);
      }
    }

    function maybeEndStream(candidate = session) {
      if (!candidate || !sessionIsCurrent(candidate) || candidate.fatal || candidate.streamEnded || candidate.ending) return;
      if (!candidate.tracks.length || !candidate.tracks.every((track) => track.complete)) return;
      candidate.ending = true;
      const generation = candidate.generation;
      // A seek inside the session opens a new generation whose tracks are not complete: an
      // end prepared by the old one is dropped.
      const stillWanted = () => generation === candidate.generation && candidate.tracks.every((track) => track.complete);
      Promise.all(candidate.tracks.map((track) => track.operation.catch(() => {}))).then(() => {
        if (!stillWanted()) return;
        if (!sessionIsCurrent(candidate) || candidate.fatal || candidate.streamEnded || candidate.mediaSource.readyState !== "open") return;
        if (candidate.tracks.some((track) => track.sourceBuffer.updating)) {
          candidate.ending = false;
          candidate.endRetryTimer = setTimeout(() => maybeEndStream(candidate), 50);
          return;
        }
        // endOfStream() itself trims the duration to the end of the buffered media. Setting a
        // shorter duration from the SIDX first is refused once coded frames run past it (HEVC
        // frames often end a few milliseconds after the SIDX total), which kept the stream open
        // and left the player buffering at the end forever.
        candidate.mediaSource.endOfStream();
        candidate.streamEnded = true;
        // The last append ran ensureBuffer before its track was marked complete; a wait for
        // more buffer ends here.
        ensureBuffer(candidate);
      }).catch((error) => {
        if (!stillWanted()) return;
        candidate.ending = false;
        if (sessionIsCurrent(candidate) && error?.name !== "InvalidStateError") fatal(candidate, error);
        else if (sessionIsCurrent(candidate)) {
          // A buffer that just started updating is retried. Say so if it keeps failing.
          candidate.endAttempts = (candidate.endAttempts || 0) + 1;
          if (candidate.endAttempts === 40) options.onLog?.("视频结尾没能正常收尾", `结束媒体流一直失败，播放器可能停在结尾。\n原因：${String(error?.message || error).slice(0, 160)}`, "error", "playback");
          candidate.endRetryTimer = setTimeout(() => maybeEndStream(candidate), 50);
        }
      });
    }

    function setCurrentTimeInternal(candidate, target) {
      candidate.internalSeekTarget = Number(target) || 0;
      try {
        video.currentTime = target;
        candidate.authoritativePosition = target;
        candidate.positionResetWindow = false;
      }
      catch (_error) { candidate.internalSeekTarget = null; }
      setTimeout(() => {
        if (sessionIsCurrent(candidate) && candidate.internalSeekTarget === (Number(target) || 0)) candidate.internalSeekTarget = null;
      }, 300);
    }

    // Bilibili's own player core downloads nothing while BTR plays, so it may report errors
    // about that. The stylesheet hides its error panels only while BTR is active; what they
    // said goes to the Debug log instead of being lost.
    let reportedNativeError = "";
    function clearNativeErrorOverlay() {
      for (const node of options.container.querySelectorAll(".bpx-player-error-wrap,.bpx-player-error-panel")) {
        const text = String(node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 160);
        if (!text || text === reportedNativeError) continue;
        reportedNativeError = text;
        options.onLog?.("B 站原生播放器报错", `线程撕裂者接管时，B 站自己的播放内核不再下载视频，这类报错通常可以忽略。\n原文：${text}`, "info", "playback");
      }
    }

    function attemptAutoplay(candidate) {
      if (candidate.playAttempted || !candidate.resumeWanted || !sessionIsCurrent(candidate)) return;
      candidate.playAttempted = true;
      const token = { ownerId: candidate.id, epoch: playIntentEpoch };
      internalPlayToken = token;
      video.play().then(clearNativeErrorOverlay).catch(() => {
        if (internalPlayToken === token) internalPlayToken = null;
      });
    }

    function pauseForInternalReason(candidate, force = false) {
      const transitioning = !video.paused;
      if (transitioning || force) {
        // A pause transition belongs to the pre-play epoch, not the next user action.
        // load may discard its queued event; a real Play always invalidates this token.
        if (transitioning) internalPauseToken = { ownerId: candidate.id, epoch: playIntentEpoch };
        video.pause();
      }
    }

    function activateWhenReady(candidate) {
      if (candidate.playbackActivated || !sessionIsCurrent(candidate) || !candidate.tracks.length) return;
      if (!candidate.tracks.every((track) => track.startupComplete && track.followupScheduled)) return;
      // Bilibili may call video.play() as soon as the first appended ranges are
      // decodable, before our larger startup buffer is complete. Treat that
      // visible progress as the new handoff point: activation may seek forward
      // to the captured start time, but must never rewind frames already shown.
      const liveTime = chooseMediaTime(video.currentTime, candidate.startTime);
      const requestedTarget = !candidate.playbackActivated && validMediaTime(candidate.startupSeekTime)
        ? Number(candidate.startupSeekTime)
        : Math.max(candidate.startTime, liveTime);
      candidate.startTime = requestedTarget;
      const target = candidate.liveLike
        ? Math.max(candidate.commonPlayableStart || 0, requestedTarget)
        : canonicalizeStartupPosition(candidate, candidate.commonPlayableEnd ?? candidate.mediaSource.duration, candidate.commonPlayableStart || 0);
      candidate.startTime = target;
      if (!candidate.tracks.every((track) => isBufferedAt(track.sourceBuffer, target))) return;
      const required = reachableSeconds(candidate, updateStartupProfile(candidate));
      const coverage = candidate.tracks.map((track) => {
        const bufferedEnd = bufferedEndAt(track.sourceBuffer, target);
        const trackEnd = track.timelineEnd;
        const requiredEnd = Math.min(target + required, trackEnd);
        candidate.activationRequiredEnd[track.kind] = requiredEnd;
        return bufferedEnd + 0.001 >= requiredEnd;
      });
      if (!coverage.every(Boolean)) return;
      candidate.playbackActivated = true;
      candidate.startupTargetReachedAt = performance.now();
      note("ready to play", `needed ${required.toFixed(1)} s buffered`);
      if (seekStartedAt) {
        lastSeekMs = performance.now() - seekStartedAt;
        seekStartedAt = 0;
        seekSettledAt = performance.now();
        stallsAfterSeek = 0;
        options.onLog?.("跳转后的数据准备好了", `从点击进度条到可以继续播放用了 ${Math.round(lastSeekMs)} 毫秒。`, "success", "buffer");
      }
      options.onLog?.("开播需要的缓冲已经够了", `从 ${target.toFixed(2)} 秒开始播放，这次需要先缓冲 ${required.toFixed(1)} 秒。`, "success", "buffer");
      candidate.playbackActivatedAt = performance.now();
      if (candidate.positionResetWindow || Math.abs(target - chooseMediaTime(video.currentTime)) > 0.05) setCurrentTimeInternal(candidate, target);
      clearNativeErrorOverlay();
      attemptAutoplay(candidate);
    }

    function ensureBuffer(candidate = session) {
      if (!candidate || !sessionIsCurrent(candidate) || candidate.fatal || !candidate.tracks.length) return;
      for (const track of candidate.tracks) fillTrack(candidate, track);
      activateWhenReady(candidate);
      const current = chooseMediaTime(video.currentTime, candidate.startTime);
      const ready = candidate.tracks.every((track) => isBufferedAt(track.sourceBuffer, current));
      const ahead = ready ? Math.max(0, Math.min(...candidate.tracks.map((track) => bufferedEndAt(track.sourceBuffer, current))) - current) : 0;
      candidate.currentBufferAhead = ahead;
      if (candidate.playbackActivated) candidate.minimumBufferAhead = Math.min(candidate.minimumBufferAhead, ahead);
      // Every track holds all it ever will. Near the end the shorter track never buffers as far
      // as the duration, which follows the longer one, so waiting for that left a seek into the
      // last seconds paused there for good.
      const allIn = candidate.tracks.every((track) => track.complete);
      if (candidate.recovering && (ready || allIn)) {
        const remaining = Math.max(0.5, (Number(candidate.mediaSource.duration) || current + candidate.recoveryTargetSeconds) - current);
        if (allIn || ahead >= Math.min(reachableSeconds(candidate, candidate.recoveryTargetSeconds), remaining)) {
          candidate.recovering = false;
          // A seek inside the session waits here instead of in activateWhenReady, so this is
          // where the panel's "how long did the jump take" is measured.
          if (candidate.seekPending) {
            candidate.seekPending = false;
            if (seekStartedAt) {
              lastSeekMs = performance.now() - seekStartedAt;
              seekStartedAt = 0;
              seekSettledAt = performance.now();
              stallsAfterSeek = 0;
              options.onLog?.("跳转后的数据准备好了", `从点击进度条到可以继续播放用了 ${Math.round(lastSeekMs)} 毫秒。`, "success", "buffer");
            }
          }
          options.onLog?.("缓冲补好了，可以继续播放", `已经备好接下来 ${ahead.toFixed(1)} 秒的数据。`, "success", "buffer");
          candidate.playAttempted = false;
          attemptAutoplay(candidate);
        }
      }
      publishState();
    }

    function prune(candidate = session) {
      if (!candidate || !sessionIsCurrent(candidate) || candidate.fatal || video.currentTime < 75) return;
      const now = performance.now();
      if (now - candidate.lastPruneAt < PRUNE_MIN_INTERVAL_MS) return;
      const end = video.currentTime - 30;
      let requested = false;
      for (const track of candidate.tracks) {
        // A removal waits in the same queue as the appends. Asking for one on every tick put a
        // buffer operation there every 750 ms, so it waits until ten seconds can go at once.
        if (track.prunePending || end - bufferedStart(track.sourceBuffer, end) < 10) continue;
        requested = true;
        track.prunePending = true;
        removeRange(candidate, track, 0, end).catch(() => {}).finally(() => { track.prunePending = false; });
      }
      if (requested) candidate.lastPruneAt = now;
    }

    function disposeSession(candidate, detach = true) {
      if (!candidate) return;
      if (candidate.disposed) {
        revokeObjectUrlWhenDetached(candidate);
        return;
      }
      candidate.disposed = true;
      candidate.generation = ++generationSequence;
      candidate.controller.abort(new DOMException("播放任务已取消", "AbortError"));
      candidate.cancelSourceOpen?.("destroyed");
      clearTimeout(candidate.sourceOpenRecoveryTimer);
      clearInterval(candidate.timer);
      clearTimeout(candidate.endRetryTimer);
      releaseHandoffShield(candidate, "dispose");
      if (detach && String(video.src || "") === String(candidate.objectUrl)) {
        pauseForInternalReason(candidate);
        // Arm detachment listeners before load() dispatches its synchronous state events.
        revokeObjectUrlWhenDetached(candidate);
        video.removeAttribute("src");
        video.load();
      }
      revokeObjectUrlWhenDetached(candidate);
    }

    function abandonUncommittedSession(candidate, reason, notifyOwner = false) {
      if (!candidate || candidate.handoffCommitted) return false;
      const wasPending = pendingSession === candidate;
      if (wasPending) {
        pendingNativeHandoffCancel?.(reason || "handoff_aborted");
        pendingSession = null;
      }
      candidate.nativeHandoff ||= {};
      candidate.nativeHandoff.abortedReason = String(reason || "handoff_aborted");
      candidate.nativeHandoff.commitStatus = "ABORTED";
      candidate.resumeWanted = wantsToPlay();
      if (!candidate.disposed) disposeSession(candidate, false);
      candidate.mediaSource = null;
      candidate.tracks.length = 0;
      candidate.videoResolver = null;
      candidate.audioResolver = null;
      if (wasPending) lastNativeHandoff = { ...candidate.nativeHandoff };
      if (notifyOwner && wasPending) {
        options.onHandoffAbort?.({
          reason: candidate.nativeHandoff.abortedReason,
          previousCommittedOwner: Boolean(session?.handoffCommitted && !session.disposed),
          committedOwnerPresent: Boolean(session?.handoffCommitted && !session.disposed),
          resumeWanted: Boolean(candidate.resumeWanted),
          committed: false
        });
      }
      return true;
    }

    function fatal(candidate, error, domain = failureDomains.get(error) || "mse") {
      if (!sessionIsCurrent(candidate) || candidate.fatal || error?.name === "AbortError") return;
      candidate.fatal = true;
      const precommit = pendingSession === candidate && !candidate.handoffCommitted;
      // A provisional replacement that fails before its commit leaves the committed session
      // attached and playing. The owner is told, so it does not treat this as the end of the
      // player: that session's next state still counts.
      const committedOwnerKept = precommit && Boolean(session && session !== candidate
        && session.handoffCommitted && !session.disposed && !session.fatal);
      candidate.controller.abort(new DOMException("播放内核发生错误", "AbortError"));
      const message = String(error?.message || error).slice(0, 160);
      publishState({ playerState: "error", lastError: message });
      if (precommit) abandonUncommittedSession(candidate, "precommit_failure", true);
      options.onFatal?.(error, domain, { committedOwnerKept });
    }

    function waitForOwnedSourceOpen(candidate, request) {
      const deadlineAt = performance.now() + STARTUP_PROTECTION_MS;
      candidate.sourceOpenDeadlineAt = deadlineAt;
      if (candidate.mediaSource.readyState === "open") {
        candidate.sourceOpenStatus = "OPEN";
        return Promise.resolve();
      }
      candidate.sourceOpenStatus = "WAITING";
      pendingSourceOpenWaits += 1;
      return new Promise((resolve, reject) => {
        let done = false;
        const mediaSource = candidate.mediaSource;
        const signal = candidate.controller.signal;
        const cleanup = () => {
          clearTimeout(timer);
          mediaSource.removeEventListener("sourceopen", onOpen);
          mediaSource.removeEventListener("error", onError);
          signal.removeEventListener("abort", onAbort);
          candidate.cancelSourceOpen = null;
          pendingSourceOpenWaits -= 1;
        };
        const finish = (error, status) => {
          if (done) return;
          done = true;
          candidate.sourceOpenStatus = status;
          cleanup();
          error ? reject(error) : resolve();
        };
        const timeoutError = () => new DOMException("MediaSource sourceopen deadline exceeded (20000 ms)", "TimeoutError");
        const onOpen = () => {
          if (!sessionIsCurrent(candidate) || session !== candidate || request !== sessionRequests || !attachedSourceIs(candidate.objectUrl)) {
            finish(new DOMException("MediaSource ownership changed", "AbortError"), "OWNERSHIP_CHANGED");
          } else if (mediaSource.readyState === "open") finish(null, "OPEN");
        };
        const onError = () => finish(new Error("MediaSource failed before sourceopen"), "ERROR");
        const onAbort = () => finish(signal.reason || new DOMException("MediaSource startup cancelled", "AbortError"), "ABORTED");
        const timer = setTimeout(() => finish(timeoutError(), "TIMEOUT"), STARTUP_PROTECTION_MS);
        candidate.cancelSourceOpen = (reason) => {
          finish(new DOMException(reason, "AbortError"), reason.toUpperCase());
          if (reason === "request_superseded" && !candidate.disposed) {
            // A provisional replacement does not evict the old physical owner. If it
            // aborts, the old unactivated owner still has its original bounded deadline.
            candidate.sourceOpenRecoveryTimer = setTimeout(() => {
              if (session === candidate && sessionIsCurrent(candidate) && !candidate.playbackActivated) {
                candidate.sourceOpenStatus = "TIMEOUT";
                fatal(candidate, timeoutError());
              }
            }, Math.max(0, deadlineAt - performance.now()));
          }
        };
        mediaSource.addEventListener("sourceopen", onOpen);
        mediaSource.addEventListener("error", onError);
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) onAbort();
        else onOpen();
      });
    }

    async function startSession(representation, playbackState) {

      downloaderFactory.autoConcurrency?.newSession();
      if (destroyed) return;
      const sessionStartedAt = performance.now();
      const request = ++sessionRequests;
      session?.cancelSourceOpen?.("request_superseded");
      pendingNativeHandoffCancel?.("request_superseded");
      if (pendingSession && !pendingSession.handoffCommitted) {
        abandonUncommittedSession(pendingSession, "request_superseded", false);
      }
      const settling = nativeSourceSettled(video);
      if (settling) {
        const waitedFrom = performance.now();
        await settling;
        lastNativeSettleWaitMs = Math.max(0, performance.now() - waitedFrom);
        nativeSettleWaitCount += 1;
        note("waited for Bilibili's source buffers", `${Math.round(lastNativeSettleWaitMs)} ms`);
        // A later start replaced this one meanwhile.
        if (destroyed || request !== sessionRequests) return;
      } else {
        lastNativeSettleWaitMs = 0;
      }
      const requestedTime = chooseMediaTime(playbackState?.time);
      options.onLog?.("正在准备播放器", `使用 ${qualityLabel(representation)} 清晰度，从 ${requestedTime.toFixed(2)} 秒开始。`, "info", "takeover");
      // Read once: selection can be replaced by a new playinfo while this session starts.
      const audio = selection.audio;
      sessionStarts += 1;
      note("session", `${qualityLabel(representation)} ${codecFamily(representation)} from ${requestedTime.toFixed(1)}`);
      const mediaSource = new MediaSource();
      ownMediaSources.add(mediaSource);
      const objectUrl = URL.createObjectURL(mediaSource);
      objectUrlsCreated += 1;
      createdObjectUrls.add(String(objectUrl));
      const candidate = {
        id: ++sessionIdSequence,
        disposed: false, fatal: false, externalSourceDetected: false, handoffCommitted: false,
        previousCommittedOwner: Boolean(session?.handoffCommitted && !session.disposed), generation: 0,
        generationController: null, generationLinked: false, seekPending: false,
        controller: new AbortController(), mediaSource, objectUrl,
        videoRepresentation: representation, audioRepresentation: audio,
        timer: null, endRetryTimer: null, tracks: [], ending: false, streamEnded: false,
        playAttempted: false, playbackActivated: false, playbackActivatedAt: 0,
        recovering: false, recoveryTargetSeconds: STARTUP_RECOVERY_SECONDS, bufferAheadLimit: 0, quotaWaits: 0,
        startupCompletedBytes: 0, startupPrefetchLaunched: false, sessionStartedAt, mediaTransferStartedAt: null,
        progressiveAppends: 0,
        startupDownloaderBaseline: downloader.getDiagnostics?.() || {},
        minimumBufferAhead: Infinity, currentBufferAhead: 0, lastPruneAt: -Infinity,
        transportTimeouts: 0, rebufferCount: 0, totalRebufferMs: 0, longestRebufferMs: 0,
        waitingStartedAt: 0, firstMediaByteAt: null, firstStartupAppendAt: null,
        mediaSourceOpenedAt: null, trackHeadersReadyAt: null, startupTargetReachedAt: null, firstPlayingAt: null, lastPlayingAt: null, mediaWaiting: false,
        startupTargetSeconds: 6, startupThroughputBps: 0, mediaBytesPerSecond: 0,
        startupWaitingEvents: 0, resumeWanted: playbackIntent.playing ?? playbackState.resume,
        explicitPlaybackIntent: playbackIntent.playing !== null,
        volume: playbackState.volume, muted: playbackState.muted, playbackRate: playbackState.playbackRate,
        startTime: requestedTime, authoritativePosition: requestedTime, positionProvenance: "STARTUP_TARGET",
        positionResetWindow: false, internalResetPosition: 0, sourceOpenStatus: "NOT_STARTED", sourceOpenRecoveryTimer: null,
        declaredDuration: Number.isFinite(Number(selection.dash?.duration)) && Number(selection.dash?.duration) > 0
          ? Number(selection.dash.duration) : null,
        liveLike: video.duration === Infinity || selection.dash?.duration === Infinity,
        startupSeekTime: null,
        timelineReady: false,
        commonPlayableStart: 0,
        commonPlayableEnd: null,
        videoTrackEnd: null,
        audioTrackEnd: null,
        activationRequiredEnd: {},
        forceStartTime: Boolean(playbackState.forceTime),
        internalSeekTarget: null, metadataAt: 0, restoreUndoneAt: 0,
        // One ban list per video, shared by every quality and by the audio track.
        videoResolver: resolverFactory.createResolver(representation, () => core.normalizeSettings(getSettings()).mode, options.cdnBans, () => core.normalizeSettings(getSettings()).customHosts),
        audioResolver: resolverFactory.createResolver(audio, () => core.normalizeSettings(getSettings()).mode, options.cdnBans, () => core.normalizeSettings(getSettings()).customHosts)
      };
      openGeneration(candidate);
      pendingSession = candidate;
      // Async presentation preparation feeds one synchronous final validation + source-swap
      // commit. The native target cannot change between that last read and video.load().
      const handoff = await prepareAndCommitNativeHandoff(candidate, playbackState, request, objectUrl);
      if (!handoff.committed || handoff.aborted || !sessionIsCurrent(candidate) || request !== sessionRequests) {
        const reason = handoff.reason || candidate.nativeHandoff?.abortedReason
          || (request !== sessionRequests ? "request_superseded" : "handoff_aborted");
        const notifyOwner = !destroyed && request === sessionRequests && pendingSession === candidate;
        abandonUncommittedSession(candidate, reason, notifyOwner);
        return;
      }
      selectedVideo = representation;
      selectedAudio = audio;
      video.dataset.btrMediaEngine = "progressive-mse-0.8-core";
      options.container.dataset.btrMseActive = "true";
      publishState({ playerState: "loading", quality: qualityLabel(selectedVideo), lastError: "" });
      try {
        await waitForOwnedSourceOpen(candidate, request);
        if (!sessionIsCurrent(candidate) || session !== candidate || request !== sessionRequests || !attachedSourceIs(objectUrl)) return;
        candidate.mediaSourceOpenedAt = performance.now();
        note("MediaSource open");
        if (!sessionIsCurrent(candidate)) return;
        const videoBuffer = mediaSource.addSourceBuffer(mimeFor(representation, "video"));
        const audioBuffer = mediaSource.addSourceBuffer(mimeFor(audio, "audio"));
        ownSourceBuffers.add(videoBuffer);
        ownSourceBuffers.add(audioBuffer);
        const [videoTrack, audioTrack] = await Promise.all([
          loadTrackMetadata(candidate, "video", representation, candidate.videoResolver, videoBuffer),
          loadTrackMetadata(candidate, "audio", audio, candidate.audioResolver, audioBuffer)
        ]);
        candidate.trackHeadersReadyAt = performance.now();
        note("track headers ready");
        if (!sessionIsCurrent(candidate)) return;
        candidate.tracks = [videoTrack, audioTrack];
        // Do not choose either startup segment until both required indexes have been
        // parsed. The actual shared track timeline supersedes provisional duration hints.
        const actualEnd = Math.max(videoTrack.timelineEnd, audioTrack.timelineEnd);
        const overallDuration = Math.max(Number(candidate.declaredDuration) || 0, actualEnd);
        if (!candidate.liveLike && Number.isFinite(overallDuration) && overallDuration > 0) mediaSource.duration = overallDuration;
        finalizeTrackTimeline(candidate, candidate.tracks);
        const startupPosition = candidate.startTime;
        for (const track of candidate.tracks) {
          track.startupPosition = startupPosition;
          track.startupIndex = track.nextIndex = sidxTools.segmentIndexAt(track.sidx.segments, startupPosition);
        }
        await Promise.all(candidate.tracks.map((track) => prepareTrackStartup(candidate, track, startupPosition)));
        if (!sessionIsCurrent(candidate)) return;
        if (Number.isFinite(mediaSource.duration) && (candidate.positionResetWindow || Math.abs(chooseMediaTime(video.currentTime) - candidate.startTime) > 0.05)) {
          setCurrentTimeInternal(candidate, candidate.startTime);
        }
        candidate.forceStartTime = false;
        candidate.timer = setInterval(() => { ensureBuffer(candidate); prune(candidate); }, 750);
        ensureBuffer(candidate);
      } catch (error) {
        if (sessionIsCurrent(candidate)) fatal(candidate, error);
      }
    }

    // Seeking inside the running session: the tracks move to the target's segment and the
    // element keeps its MediaSource. Rebuilding the session for every seek reset the element
    // to zero first (video.src + load()) and only then restored the position, so anything
    // else watching the same element — Bilibili's own core, another user script — could catch
    // it at zero and put its own position back. Nothing writes currentTime here at all.
    async function seekWithinSession(candidate, requestedTarget) {
      const target = candidate.timelineReady && !candidate.liveLike
        ? canonicalMediaTime(Math.max(candidate.commonPlayableStart || 0, chooseMediaTime(requestedTarget)), candidate.commonPlayableEnd)
        : chooseMediaTime(requestedTarget);
      const previousGeneration = candidate.generationController;
      openGeneration(candidate);
      // 自动线程数 judges the buffer ahead of the playhead: the new position starts that watch afresh.
      downloaderFactory.autoConcurrency?.newSession();
      // The segments of the position left behind are no longer wanted.
      previousGeneration?.abort(new DOMException("已经跳到新的位置", "AbortError"));
      candidate.startTime = target;
      candidate.streamEnded = false;
      candidate.ending = false;
      clearTimeout(candidate.endRetryTimer);
      candidate.quotaWaits = 0;
      for (const track of candidate.tracks) {
        // Queued, so it runs after whatever write is in progress and before the new
        // position's first one: the parser forgets any half-written segment.
        queuedSourceOperation(candidate, track, async () => {
          if (candidate.mediaSource.readyState === "open") track.sourceBuffer.abort();
        }).catch(() => {});
        track.prefetches.clear();
        track.held = null;
        track.complete = false;
        track.started = false;
        track.nextIndex = track.startupIndex = sidxTools.segmentIndexAt(track.sidx.segments, target);
      }
      // Media buffered far from the target only takes room the new position needs.
      const duration = Number(candidate.mediaSource.duration);
      if (Number.isFinite(duration)) {
        for (const track of candidate.tracks) {
          removeRange(candidate, track, 0, Math.max(0, target - 5)).catch(() => {});
          removeRange(candidate, track, target + aheadTarget(candidate) + 30, duration).catch(() => {});
        }
      }
      candidate.resumeWanted = wantsToPlay();
      // Once playing, the wait for the new position is the same wait as a rebuffer.
      if (candidate.playbackActivated) {
        candidate.recovering = true;
        candidate.recoveryTargetSeconds = recoveryBufferTarget(candidate);
        candidate.playAttempted = false;
        candidate.seekPending = true;
        pauseForInternalReason(candidate);
      }
      ensureBuffer(candidate);
      publishState();
    }

    async function seek() {
      const candidate = session;
      if (!candidate || !sessionIsCurrent(candidate) || !candidate.tracks.length) return;
      const target = chooseMediaTime(video.currentTime);
      if (candidate.internalSeekTarget !== null && Math.abs(target - candidate.internalSeekTarget) < 0.000001) {
        candidate.internalSeekTarget = null;
        return;
      }
      if (candidate.tracks.every((track) => isBufferedAt(track.sourceBuffer, target))) {
        options.onLog?.("你跳到的位置已经有缓冲", `可以直接从 ${target.toFixed(2)} 秒继续播放。`, "success", "buffer");
        ensureBuffer(candidate);
        return;
      }
      seekReloads += 1;
      seekStartedAt = seekRequestedAt || performance.now();
      note("seek outside the buffer", target.toFixed(1));
      options.onLog?.("你跳到的位置还需要加载", `正在为 ${target.toFixed(2)} 秒的位置重新准备数据。`, "info", "buffer");
      // A video sent back to its start right after it ended is the player's 单集循环 or its
      // replay button, which mean to play it again. The video is paused at that moment, so
      // without this the next round would stop at the first frame (issue #17); that case keeps
      // the full restart, which owns the intent to play again.
      const restarting = target < 1 && (video.ended || performance.now() - endedAt < 2000);
      if (!restarting && candidate.mediaSource.readyState !== "closed") {
        await seekWithinSession(candidate, target);
        return;
      }
      // The browser pauses the element when it reaches the end, and that pause was recorded as
      // the viewer's; it then outranked the restart's intent to play. Going back to the start
      // of an ended video is the request to play it again.
      if (restarting) setExplicitPlaybackIntent(true);
      await startSession(selectedVideo, {
        time: target,
        resume: wantsToPlay() || restarting,
        volume: video.volume,
        muted: video.muted,
        playbackRate: video.playbackRate
      });
    }

    function scheduleSeek() {
      if (sourceMutationDepth || !validMediaTime(video.currentTime)) return;
      const candidate = session;
      const target = chooseMediaTime(video.currentTime);
      if (!candidate && initialPosition) {
        // A seek on the outgoing collection item has no authority on the new item.
        // A new same-content seek supersedes the saved position, including zero.
        if (initialPosition.provenance !== "NEW_CONTENT" && video.seeking) {
          initialPosition = { time: target, provenance: "SEEK_EVENT" };
        }
        return;
      }
      if (candidate && candidate.internalSeekTarget !== null && Math.abs(target - candidate.internalSeekTarget) < 0.000001) {
        candidate.internalSeekTarget = null;
        return;
      }
      if (candidate && sessionIsCurrent(candidate) && !candidate.playbackActivated && candidate.metadataAt
        && performance.now() - candidate.metadataAt < 250 && candidate.restoreUndoneAt !== candidate.metadataAt
        && validMediaTime(nativeRestore.time) && nativeRestore.time > 0
        && Math.abs(target - nativeRestore.time) < 1 && Math.abs(target - candidate.startTime) >= 0.5) {
        // The core restores once per metadata; a second seek to that position is the viewer's.
        candidate.restoreUndoneAt = candidate.metadataAt;
        nativeRestoresUndone += 1;
        note("native restore undone", `${target.toFixed(1)} -> ${candidate.startTime.toFixed(1)}`);
        options.onLog?.("挡住了 B 站播放器的回跳", `B 站的播放内核想跳回 ${target.toFixed(1)} 秒，保持在你选的 ${candidate.startTime.toFixed(1)} 秒。`, "info", "buffer");
        setCurrentTimeInternal(candidate, candidate.startTime);
        // Its restore also plays or pauses as things were back then; the viewer's intent wins.
        if (!candidate.resumeWanted) pauseForInternalReason(candidate);
        return;
      }
      rememberUserPosition(target);
      seekRequestedAt = performance.now();
      clearTimeout(seekTimer);
      seekTimer = setTimeout(() => {
        seekTimer = null;
        seek().catch((error) => { if (session && sessionIsCurrent(session)) fatal(session, error); });
      }, 140);
    }

    function setExplicitPlaybackIntent(playing) {
      playIntentEpoch += 1;
      internalPauseToken = null;
      internalPlayToken = null;
      playbackIntent.playing = Boolean(playing);
      playbackIntent.source = playing ? "EXPLICIT_PLAY" : "EXPLICIT_PAUSE";
      for (const candidate of new Set([session, pendingSession])) {
        if (!candidate || !sessionIsCurrent(candidate)) continue;
        candidate.explicitPlaybackIntent = true;
        candidate.resumeWanted = Boolean(playing);
        if (!playing) candidate.playAttempted = false;
      }
    }
    // While BTR intentionally pauses for startup, pause() is a no-op in the media
    // element. The native play control still represents a real toggle of intent.
    options.container.addEventListener?.("click", (event) => {
      if (event.target === video || event.target?.closest?.(".bpx-player-ctrl-play")) {
        setExplicitPlaybackIntent(!wantsToPlay());
      }
    }, { capture: true, signal: eventController.signal });
    options.container.addEventListener?.("keydown", (event) => {
      if (!event.repeat && (event.code === "Space" || event.key?.toLowerCase?.() === "k")
        && !event.target?.closest?.("input,textarea,[contenteditable=true]")) setExplicitPlaybackIntent(!wantsToPlay());
    }, { capture: true, signal: eventController.signal });

    video.addEventListener("loadedmetadata", () => { if (session) session.metadataAt = performance.now(); }, { signal: eventController.signal });
    video.addEventListener("error", reportOwnedMediaError, { signal: eventController.signal });
    video.addEventListener("canplay", () => {
      if (!ownsSelectedMedia(session)) return;
      session.mediaWaiting = false;
      publishState();
    }, { signal: eventController.signal });
    video.addEventListener("seeking", scheduleSeek, { signal: eventController.signal });
    for (const name of ["play", "playing"]) video.addEventListener(name, () => { elementPlaying = true; }, { signal: eventController.signal });
    video.addEventListener("pause", () => { elementPlaying = false; }, { signal: eventController.signal });
    video.addEventListener("timeupdate", () => {
      ensureBuffer();
      // 自动线程数 watches the buffer ahead of the playhead while playing.
      const candidate = session;
      if (candidate && sessionIsCurrent(candidate) && candidate.playbackActivated && candidate.tracks.length && core.normalizeSettings(getSettings()).autoConcurrency) {
        const current = chooseMediaTime(video.currentTime);
        const ahead = Math.max(0, Math.min(...candidate.tracks.map((track) => bufferedEndAt(track.sourceBuffer, current))) - current);
        downloaderFactory.autoConcurrency?.buffer(ahead, !video.paused && !video.seeking, undefined, candidate.mediaBytesPerSecond);
      }
    }, { signal: eventController.signal });
    video.addEventListener("play", () => {
      if (sourceMutationDepth || video.paused) return;
      if (internalPlayToken && internalPlayToken.epoch === playIntentEpoch) {
        internalPlayToken = null;
        internalPauseToken = null;
        return;
      }
      setExplicitPlaybackIntent(true);
    }, { signal: eventController.signal });
    video.addEventListener("pause", () => {
      if (sourceMutationDepth || !video.paused) return;
      if (internalPauseToken && internalPauseToken.epoch === playIntentEpoch) {
        internalPauseToken = null;
        return;
      }
      setExplicitPlaybackIntent(false);
    }, { signal: eventController.signal });
    video.addEventListener("waiting", () => {
      const candidate = session;
      note("waiting", candidate?.playbackActivated ? "after start" : "before start");
      if (ownsSelectedMedia(candidate) && candidate.playbackActivated && !candidate.fatal) {
        candidate.mediaWaiting = true;
        // A seek waits for the new position by design, from the moment it is asked for until
        // its buffer is back, and says nothing about the network. Counted as stalls, two seeks
        // made every later seek wait for 10 seconds of buffer instead of 6: at 4K one or two
        // seconds more.
        if (!video.seeking && !seekTimer && !candidate.seekPending) candidate.startupWaitingEvents += 1;
        if (!video.seeking && !candidate.waitingStartedAt) {
          candidate.waitingStartedAt = performance.now();
          candidate.rebufferCount += 1;
        }
        if (!video.seeking && !video.paused && core.normalizeSettings(getSettings()).autoConcurrency) downloaderFactory.autoConcurrency?.stall("播放卡了一下");
        if (seekSettledAt && performance.now() - seekSettledAt < 15000 && !video.seeking) stallsAfterSeek += 1;
        if (performance.now() - candidate.playbackActivatedAt <= STARTUP_PROTECTION_MS && !candidate.recovering && !video.seeking) {
          candidate.recovering = true;
          candidate.resumeWanted = true;
          candidate.playAttempted = false;
          candidate.recoveryTargetSeconds = recoveryBufferTarget(candidate);
          pauseForInternalReason(candidate);
        }
        ensureBuffer(candidate);
      }
    }, { signal: eventController.signal });
    video.addEventListener("playing", clearNativeErrorOverlay, { signal: eventController.signal });
    video.addEventListener("playing", () => {
      const candidate = session;
      const now = performance.now();
      if (ownsSelectedMedia(candidate) && !candidate.fatal && !video.error) {
        candidate.firstPlayingAt ??= now;
        candidate.lastPlayingAt = now;
        candidate.mediaWaiting = false;
        releaseHandoffShield(candidate, "playing");
        if (candidate.waitingStartedAt) {
          const elapsed = Math.max(0, now - candidate.waitingStartedAt);
          candidate.totalRebufferMs += elapsed;
          candidate.longestRebufferMs = Math.max(candidate.longestRebufferMs, elapsed);
          candidate.waitingStartedAt = 0;
        }
      }
      note("playing");
      publishState();
    }, { signal: eventController.signal });
    video.addEventListener("ended", () => {
      endedAt = performance.now();
      publishState({ bufferedAhead: 0 });
    }, { signal: eventController.signal });

    // Whether the viewer means the video to play. While a session is still loading, or while
    // we paused it ourselves to rebuffer, the element is paused whatever the viewer wants and
    // the session remembers the intent. Reading video.paused then made a second drag of the
    // progress bar, or a quality change during loading, leave the video paused for good.
    // What the viewer wanted just before Bilibili's core installed another source: by then
    // the element reads paused whatever it was doing, so it cannot be asked.
    function resumeAtSourceChange() {
      if (playbackIntent.playing !== null) return playbackIntent.playing;
      const candidate = session || pendingSession;
      if (candidate && !candidate.disposed && (!candidate.playbackActivated || candidate.recovering)) return Boolean(candidate.resumeWanted);
      return elementPlaying;
    }

    function wantsToPlay() {
      if (playbackIntent.playing !== null) return playbackIntent.playing;
      const candidate = session || pendingSession;
      if (candidate && sessionIsCurrent(candidate) && (!candidate.playbackActivated || candidate.recovering)) return Boolean(candidate.resumeWanted);
      return !video.paused;
    }

    function getPlaybackPosition() {
      return initialPosition?.time ?? chooseMediaTime(ownerPosition().time);
    }

    function playbackState() {
      return {
        time: getPlaybackPosition(),
        resume: wantsToPlay(),
        volume: video.volume,
        muted: video.muted,
        playbackRate: Number.isFinite(Number(video.playbackRate)) && Number(video.playbackRate) > 0 ? Number(video.playbackRate) : 1
      };
    }

    // A refreshed playinfo names the same files with fresh signatures. The resolvers of a
    // running session keep reading their representation objects, so those objects receive
    // the new addresses; nothing else about the session changes.
    function deadlineOf(representation) {
      try { return Number(new URL(representationUrl(representation)).searchParams.get("deadline")) || 0; }
      catch (_error) { return 0; }
    }

    // Whether a playinfo names, for any file already known, an address that expires sooner.
    function namesOlderAddresses(playinfo) {
      const listed = (item) => {
        const dash = dashBody(item)?.dash;
        return [...(dash?.video || []), ...(dash?.audio || []), ...[].concat(dash?.dolby?.audio || [], dash?.flac?.audio || [])];
      };
      const known = [...listed(currentPlayinfo), selectedVideo, selectedAudio].filter(Boolean);
      return listed(playinfo).some((item) => {
        const deadline = deadlineOf(item);
        return deadline > 0 && known.some((other) => sameRepresentation(other, item) && deadline < deadlineOf(other));
      });
    }

    function refreshRepresentationUrls(target, source) {
      if (!target || !source || target === source) return;
      // Bilibili's page and the timed refresh both bring addresses, and the answer that
      // arrives last is not always the newer one.
      if (deadlineOf(source) < deadlineOf(target)) return;
      for (const key of ["baseUrl", "base_url", "backupUrl", "backup_url", "backup_url_list"]) {
        if (source[key] !== undefined) target[key] = source[key];
      }
    }

    // When the earliest signed address of the playing tracks expires, in seconds since the
    // epoch. 0 when no address carries a deadline.
    function urlDeadlineSeconds() {
      let earliest = 0;
      for (const representation of [selectedVideo, selectedAudio]) {
        const deadline = deadlineOf(representation);
        if (deadline > 0 && (!earliest || deadline < earliest)) earliest = deadline;
      }
      return earliest;
    }

    async function updatePlayinfo(playinfo) {
      if (destroyed) return;
      const next = selectRepresentations(playinfo, preferredQuality, preferredCodec, preferredAudio);
      // Bilibili's page and the timed refresh both bring playinfos, and the one that arrives
      // last is not always the newer one. An older one is dropped whole: kept as the current
      // playinfo it would hand its addresses to the next session, after a seek or a quality
      // change, although the running session was protected from them. Every file the two
      // name in common counts, not only the quality that is playing.
      if (playinfo !== currentPlayinfo && namesOlderAddresses(playinfo)) return;
      currentPlayinfo = playinfo;
      const nextVideo = next.preferred;
      const audioChanged = !sameRepresentation(selectedAudio, next.audio);
      selection = next;
      if (!audioChanged && sameRepresentation(selectedVideo, nextVideo)) {
        refreshRepresentationUrls(selectedVideo, nextVideo);
        refreshRepresentationUrls(selectedAudio, next.audio);
        return;
      }
      await startSession(nextVideo, playbackState());
    }

    // The native quality menu switches between qualities already in the playinfo without
    // asking for a new one, so the page tells us what was chosen. Choosing the quality that
    // is already playing does not restart anything.
    async function setQuality(quality) {
      const wanted = Math.max(0, Math.trunc(Number(quality)) || 0);
      if (destroyed || wanted === preferredQuality) return;
      preferredQuality = wanted;
      await updatePlayinfo(currentPlayinfo);
    }

    // The same for the codec picked in the 播放策略 menu.
    async function setCodec(codec) {
      const wanted = normalizeCodec(codec);
      if (destroyed || wanted === preferredCodec) return;
      preferredCodec = wanted;
      await updatePlayinfo(currentPlayinfo);
    }

    function destroy({ resumeNative = true, resumeIntent = null } = {}) {
      if (destroyed) return;
      // A provisional or externally displaced owner must leave the native source alone.
      const ownsSource = session?.handoffCommitted && !session.externalSourceDetected && String(video.src || "") === session.objectUrl;
      const needsHandback = ownsSource || (inheritedSource && stillDetached());
      const returnSource = resumeNative && needsHandback;
      if (!resumeNative && needsHandback && contentKey && original.src) {
        detachedNativeSources.set(video, {
          contentKey, src: original.src, srcAttribute: original.srcAttribute,
          retiredUrl: session?.objectUrl || inheritedSource.retiredUrl
        });
      }
      const state = playbackState();
      if (resumeIntent !== null) state.resume = Boolean(resumeIntent);
      state.time = chooseMediaTime(state.time, original.currentTime);
      destroyed = true;
      clearTimeout(seekTimer);
      internalPauseToken = null;
      internalPlayToken = null;
      eventController.abort();
      sourceObserver.disconnect();
      pendingNativeHandoffCancel?.("player_destroyed");
      if (pendingSession && !pendingSession.handoffCommitted) {
        abandonUncommittedSession(pendingSession, "player_destroyed", false);
      }
      if (session) {
        const active = session;
        session = null;
        disposeSession(active, true);
      }
      delete video.dataset.btrMediaEngine;
      delete options.container.dataset.btrMseActive;
      if (returnSource && original.src) {
        // Bilibili's core reloads from here and remembers this position (see nativeRestore).
        rememberNativeRestore(restoreKey, state.time);
        video.src = original.src;
        video.volume = state.volume;
        video.muted = state.muted;
        video.playbackRate = state.playbackRate;
        video.load();
        try { video.currentTime = state.time; } catch (_error) {}
        if (state.resume) video.play().catch(() => {});
      } else if (returnSource && original.srcAttribute !== null) {
        video.setAttribute("src", original.srcAttribute);
        video.load();
      }
    }

    if (!document.getElementById("__btr_native_mse_style__")) {
      const style = document.createElement("style");
      style.id = "__btr_native_mse_style__";
      style.textContent = `
        [data-btr-mse-active="true"] .bpx-player-error-wrap,
        [data-btr-mse-active="true"] .bpx-player-error-panel{display:none!important}
      `;
      (document.head || document.documentElement).append(style);
    }
    sourceObserver.observe(video, { attributes: true, attributeFilter: ["src"] });
    const initialTime = hasInitialTime
      ? Math.max(0, Number(options.initialTime))
      : original.currentTime;
    // A video that has not started yet only starts by itself when the player's "自动开播" is on
    // (issue #13); the page passes that setting as options.autoplay.
    const initialResume = options.initialResume !== undefined
      ? Boolean(options.initialResume)
      : !original.wasPaused || (original.currentTime < 1 && options.autoplay !== false);
    startSession(selectedVideo, {
      // The native player may already have rendered its first frames before the
      // accelerated MediaSource is ready. Preserve that exact position: forcing
      // every handoff below two seconds back to zero produces a visible replay.
      time: initialTime,
      forceTime: hasInitialTime,
      resume: initialResume,
      volume: original.volume,
      muted: original.muted,
      playbackRate: original.playbackRate || 1
    }).catch((error) => {
      const candidate = pendingSession || session;
      if (candidate) fatal(candidate, error);
      else options.onFatal?.(error, "mse");
    });

    return Object.freeze({
      applySettings() { ensureBuffer(); },
      wantsToPlay,
      getPlaybackPosition,
      isPlaybackReady: () => mediaState() === "ready",
      destroy,
      setCodec,
      setQuality,
      updatePlayinfo,
      urlDeadlineSeconds,
      video,
      getDebug: () => {
        const handoffCandidate = pendingSession || session;
        const attachedBtrUrls = [...new Set([String(video.src || ""), String(video.currentSrc || "")])]
          .filter((url) => createdObjectUrls.has(url));
        const sourceOwnerMatches = attachedBtrUrls.length > 0 && attachedBtrUrls.every((url) => session?.handoffCommitted
          && !session.disposed && session.objectUrl === url);
        return ({
        version: "0.7.3-experimental",
        architecture: "bilibili-native-ui-progressive-mse-0.8-core",
        quality: qualityLabel(selectedVideo),
        qualityId: Number(selectedVideo?.id) || 0,
        preferredQuality,
        preferredCodec,
        preferredAudio,
        codecFailuresBlocked: codecFailures.blocked,
        sessionStarts,
        codec: codecFamily(selectedVideo),
        width: Number(selectedVideo?.width) || 0,
        height: Number(selectedVideo?.height) || 0,
        frameRate: frameRate(selectedVideo),
        videoType: mimeFor(selectedVideo, "video"),
        audioType: mimeFor(selection.audio, "audio"),
        videoBandwidth: Number(selectedVideo?.bandwidth) || 0,
        audioBandwidth: Number(selection.audio?.bandwidth) || 0,
        currentTime: chooseMediaTime(video.currentTime),
        playbackIntent: { ...playbackIntent, epoch: playIntentEpoch, wanted: wantsToPlay() },
        positionAuthority: session ? { time: session.authoritativePosition, provenance: session.positionProvenance, resetWindow: session.positionResetWindow, ownerId: session.id, generation: session.generation } : null,
        sourceOpen: { status: session?.sourceOpenStatus || "NONE", deadlineAt: session?.sourceOpenDeadlineAt || null, pendingWaits: pendingSourceOpenWaits },
        mediaSourceState: session?.mediaSource?.readyState || "closed",
        playbackActivated: Boolean(session?.playbackActivated),
        resumeWanted: Boolean(session?.resumeWanted),
        sessionStartTime: Number.isFinite(session?.startTime) ? session.startTime : 0,
        startupBufferSeconds: session?.startupTargetSeconds || 0,
        startupTotalMs: session?.firstPlayingAt != null ? Math.round(session.firstPlayingAt - session.sessionStartedAt) : null,
        minimumBufferAhead: Number.isFinite(session?.minimumBufferAhead) ? session.minimumBufferAhead : null,
        currentBufferAhead: session?.currentBufferAhead || 0,
        totalRebufferMs: Math.round(session?.totalRebufferMs || 0),
        currentRebufferMs: session?.waitingStartedAt ? Math.round(performance.now() - session.waitingStartedAt) : 0,
        longestRebufferMs: Math.round(session?.longestRebufferMs || 0),
        rebufferCount: session?.rebufferCount || 0,
        transportTimeouts: session?.transportTimeouts || 0,
        trackHeaderCache: { entries: trackHeaders.size, bytes: trackHeaderCacheBytes },
        pieceBufferMemory: core.pieceBufferMemory?.() || "unavailable",
        memory: {
          ...(downloader.getDiagnostics?.().memory || {}),
          heldSegmentBytes: (session?.tracks || []).reduce((sum, track) => sum + (track.held?.result?.bytes?.byteLength || 0), 0)
        },
        routeMetrics: session ? {
          video: session.videoResolver.status(),
          audio: session.audioResolver.status(),
          page: resolverFactory.routeCacheDiagnostics?.() || []
        } : { video: [], audio: [], page: resolverFactory.routeCacheDiagnostics?.() || [] },
        downloader: downloader.getDiagnostics?.() || null,
        startupWaitingEvents: session?.startupWaitingEvents || 0,
        bufferAheadLimit: session?.bufferAheadLimit || 0,
        urlDeadline: urlDeadlineSeconds(),
        // Errors from Bilibili's idle core that were kept out of the page's console.
        nativeLeftoversSuppressed: nativeLeftovers.suppressed,
        lastNativeLeftover: nativeLeftovers.last,
        progressiveAppends: session?.progressiveAppends || 0,
        seekReloads,
        nativeRestoresUndone,
        startupHandoffExperiment: {
          reportedSafari,
          runtimeChromium,
          spoofedSafariOnChromium,
          shieldCount: handoffShieldCount,
          shieldCaptureFailures: handoffShieldCaptureFailures,
          shieldNoFrameSkips: handoffShieldNoFrameSkips,
          resumeFrameWaitCount,
          lastResumeFrameWaitMs: Math.round(lastResumeFrameWaitMs),
          lastShieldVisibleMs: Math.round(lastHandoffShieldMs),
          nativeSettleWaitCount,
          lastNativeSettleWaitMs: Math.round(lastNativeSettleWaitMs)
        },
        nativeHandoff: handoffCandidate?.nativeHandoff ? { ...handoffCandidate.nativeHandoff } : lastNativeHandoff ? { ...lastNativeHandoff } : null,
        handoffOwnership: {
          activeCommittedSessionId: session?.handoffCommitted && !session.disposed ? session.id : null,
          pendingSessionId: pendingSession && !pendingSession.disposed ? pendingSession.id : null,
          committedOwnerPresent: Boolean(session?.handoffCommitted && !session.disposed),
          commitStatus: handoffCandidate?.nativeHandoff?.commitStatus || (session?.handoffCommitted ? "COMMITTED" : "NONE"),
          abortReason: lastNativeHandoff?.abortedReason || "",
          selectedTime: chooseMediaTime(handoffCandidate?.startTime, session?.startTime),
          finalPaused: handoffCandidate?.nativeHandoff?.finalPaused ?? Boolean(video.paused),
          finalVolume: Number.isFinite(Number(handoffCandidate?.nativeHandoff?.finalVolume))
            ? Number(handoffCandidate.nativeHandoff.finalVolume) : Number(video.volume),
          finalPlaybackRate: Number.isFinite(Number(handoffCandidate?.nativeHandoff?.finalPlaybackRate))
            ? Number(handoffCandidate.nativeHandoff.finalPlaybackRate) : Number(video.playbackRate),
          finalMuted: handoffCandidate?.nativeHandoff?.finalMuted ?? Boolean(video.muted),
          sourceOwnershipState: sourceOwnerMatches
            ? pendingSession ? "COMMITTED_WITH_PENDING" : "BTR_COMMITTED"
            : attachedBtrUrls.length ? "INVARIANT_VIOLATION" : "NATIVE_OR_UNASSIGNED",
          attachedBtrUrls,
          objectUrlsCreated,
          objectUrlsRevoked,
          activeObjectUrls: Math.max(0, objectUrlsCreated - objectUrlsRevoked),
          pendingRvfcCallbacks,
          pendingHandoffWaits,
          pendingShieldReleases,
          shieldActive: Boolean(session?.handoffShield || pendingSession?.handoffShield)
        },
        startupTimeline: {
          canonicalStartTime: Number.isFinite(session?.canonicalStartTime) ? session.canonicalStartTime : null,
          declaredDuration: Number.isFinite(session?.declaredDuration) ? session.declaredDuration : null,
          videoTrackEnd: Number.isFinite(session?.videoTrackEnd) ? session.videoTrackEnd : null,
          audioTrackEnd: Number.isFinite(session?.audioTrackEnd) ? session.audioTrackEnd : null,
          commonPlayableEnd: Number.isFinite(session?.commonPlayableEnd) ? session.commonPlayableEnd : null,
          activationRequiredEnd: { ...(session?.activationRequiredEnd || {}) }
        },
        lastSeekMs: Math.round(lastSeekMs),
        stallsAfterSeek,
        timeline: timeline.slice(),
        startupPhases: session ? {
          mediaSourceOpenMs: session.mediaSourceOpenedAt != null ? Math.round(session.mediaSourceOpenedAt - session.sessionStartedAt) : null,
          trackHeadersMs: session.trackHeadersReadyAt != null ? Math.round(session.trackHeadersReadyAt - session.sessionStartedAt) : null,
          firstMediaByteMs: session.firstMediaByteAt != null ? Math.round(session.firstMediaByteAt - session.sessionStartedAt) : null,
          firstAppendMs: session.firstStartupAppendAt != null ? Math.round(session.firstStartupAppendAt - session.sessionStartedAt) : null,
          bufferTargetMs: session.startupTargetReachedAt != null ? Math.round(session.startupTargetReachedAt - session.sessionStartedAt) : null,
          mediaTransferStartMs: session.mediaTransferStartedAt != null ? Math.round(session.mediaTransferStartedAt - session.sessionStartedAt) : null,
          playingMs: session.firstPlayingAt != null ? Math.round(session.firstPlayingAt - session.sessionStartedAt) : null,
          lastPlayingMs: session.lastPlayingAt != null ? Math.round(session.lastPlayingAt - session.sessionStartedAt) : null
        } : null,
        tracks: (session?.tracks || []).map((track) => ({ kind: track.kind, nextIndex: track.nextIndex, segments: track.sidx.segments.length, timelineStart: track.timelineStart, timelineEnd: track.timelineEnd, startupPosition: track.startupPosition }))
      });
      }
    });
  }

  installBufferedShim();
  installNativeErrorGuard();
  installMediaSourceWatch();
  installCodecFailureGuard();
  root.__BILI_NATIVE_MSE_PLAYER_FACTORY__ = Object.freeze({ createNativePlayer, playbackDeadlineAt, qualityLabel, selectRepresentations });
})(globalThis);

/* src/native-range-transport.js */
(function installNativeRangeTransport(root) {
  "use strict";

  const core = root.__BILI_RANGE_CORE__;
  if (root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__) return;
  const resolvers = root.__BILI_CDN_RESOLVER_FACTORY__;
  const downloaders = root.__BILI_IDM_DOWNLOADER_FACTORY__;
  if (!core || !resolvers || !downloaders || !root.fetch || !root.XMLHttpRequest) return;
  const nativeFetch = root.fetch.bind(root);
  // The compatibility mode ("兼容模式" in the settings): Bilibili's own player keeps the
  // decoder, the buffer and the quality switching, and only its media requests are
  // downloaded here. Safari needs it, because replacing the MediaSource breaks its quality
  // switching. Nothing is intercepted until a player of this mode is created.
  const COMPAT_ROUTE_IDLE_MS = 90000;
  let active = null;
  let passthroughFetch = nativeFetch;

  function nativeCore(video) {
    const wrapper = root.player?.__core?.(), dash = wrapper?.getCorePlayer?.();
    if (!dash || dash.getVideoElement?.() !== video) return null;
    if (![video.requestVideoFrameCallback, wrapper.fire, wrapper.getQualityChangedData,
      dash.on, dash.off, dash.getQualityFor].every(method => typeof method === "function")) {
      throw new Error("原生播放器接口不兼容");
    }
    return dash;
  }

  function nativeSwitchPending() {
    try {
      const quality = root.player?.getQuality?.();
      const current = Number(quality?.nowQ), target = Number(quality?.newQ);
      return Number.isFinite(current) && Number.isFinite(target) && current > 0 && target > 0 && current !== target;
    } catch (_error) { return false; }
  }

  // A completed VOD scheduler stays stopped when Bilibili changes quality.
  // Reopen scheduling during that request; native rules still choose every
  // fragment. Never restart a running scheduler: start() clears its append lock.
  function attachQualityGuard(dash, video, note, unavailable) {
    const records = new Map();
    let disposed = false;
    const fail = error => {
      release();
      note("native quality guard unavailable", String(error?.message || error));
      unavailable(error);
    };
    const protect = fn => (...args) => {
      if (disposed) return;
      try { return fn(...args); }
      catch (error) { fail(error); }
    };
    const clear = record => {
      record.pending = null;
      clearTimeout(record.timer);
      if (record.frame) video.cancelVideoFrameCallback?.(record.frame);
      record.frame = 0;
    };
    const restore = record => {
      clear(record);
      if (record.buffer.getIsBufferingCompleted === record.wrapped) record.buffer.getIsBufferingCompleted = record.original;
    };
    function oldFuture(record) {
      const model = record.processor.getFragmentModel?.(), target = dash.getQualityFor(record.processor.getType());
      const history = model?.getRequests?.({ state: "executed", type: "MediaSegment" }) || [];
      return history.some(request => request && request.quality !== target && request.startTime > video.currentTime
        && model.getRequests({ state: "executed", time: request.startTime + request.duration / 2, threshold: 0 })?.[0] === request);
    }
    function finishSource() {
      const source = [...records.values()][0]?.buffer.getMediaSource?.();
      if (disposed || source?.readyState !== "open" || source.sourceBuffers.length !== records.size) return;
      if ([...records.values()].every(record => record.buffer.getMediaSource?.() === source
        && record.buffer.getIsBufferingCompleted() && !record.processor.getFragmentModel?.()?.getLoadingRequests?.().length)
        && [...source.sourceBuffers].every(buffer => !buffer.updating)) source.endOfStream();
    }
    function resumeFuture(record) {
      if (disposed || dash.getFastSwitchEnabled?.() === false) return;
      const processor = record.processor, scheduler = processor.getScheduleController();
      if (scheduler.isStarted()) return;
      const target = dash.getQualityFor(processor.getType());
      const duration = processor.getRepresentationInfoForQuality?.(target)?.fragmentDuration || 5;
      const offsets = dash.getFastSwitchQnV2Enabled?.() ? [1, 1.5] : [1.5];
      const due = offsets.some(offset => {
        const request = processor.getFragmentModel?.()?.getRequests?.({ state: "executed", time: video.currentTime + duration * offset, threshold: 0 })?.[0];
        return request?.type === "MediaSegment" && request.quality !== target;
      });
      if (due) { scheduler.start(); note("native future replacement resumed", processor.getType()); }
    }
    function observe(event) {
      const buffer = event.sender, processor = buffer?.getStreamProcessor?.(), type = processor?.getType?.();
      if (type !== "video" && type !== "audio") return;
      if (typeof buffer.getIsBufferingCompleted !== "function" || typeof processor.getScheduleController !== "function") {
        throw new Error("原生缓冲接口不兼容");
      }
      const scheduler = processor.getScheduleController();
      if (typeof scheduler?.isStarted !== "function" || typeof scheduler.start !== "function") throw new Error("原生调度接口不兼容");
      const previous = records.get(type);
      if (previous?.processor === processor) {
        queueMicrotask(protect(() => { if (records.get(type) === previous) { resumeFuture(previous); finishSource(); } }));
        return;
      }
      if (previous) restore(previous);
      const record = { buffer, processor, original: buffer.getIsBufferingCompleted, pending: null, frame: 0 };
      // A successful switch only confirms the current segment. Keep native
      // replacement scheduling alive while later buffered segments are old.
      record.wrapped = function () {
        const completed = record.original.call(this);
        if (!completed) return false;
        try { return !record.pending && !oldFuture(record); }
        catch (error) { fail(error); return completed; }
      };
      buffer.getIsBufferingCompleted = record.wrapped;
      records.set(type, record);
    }
    function requested(event) {
      const record = records.get(event.mediaType);
      if (!record || !Number.isInteger(event.newQuality)) return;
      clear(record);
      record.pending = event;
      // Only a cleanup bound: Bilibili keeps its original switch timeout.
      record.timer = setTimeout(() => clear(record), 21000);
      const processor = record.processor;
      queueMicrotask(protect(() => {
        if (record.pending !== event) return;
        const scheduler = processor.getScheduleController();
        if (!scheduler.isStarted()) { scheduler.start(); note("native stopped scheduler resumed", event.mediaType); }
      }));

      // After seeking back into an old rendition, the requested quality can
      // already be displayed. Native rendering notifications require a change
      // from the previous frame and otherwise never resolve this request.
      const wrapper = root.player?.__core?.();
      if (event.mediaType !== "video" || !video.requestVideoFrameCallback || typeof wrapper?.fire !== "function"
        || typeof wrapper.getQualityChangedData !== "function") return;
      const at = time => processor.getFragmentModel?.()?.getRequests?.({ state: "executed", time, threshold: 0 })
        ?.find(request => request?.type === "MediaSegment");
      const target = processor.getMediaInfo?.()?.bitrateList?.[event.newQuality];
      if (!target) return;
      let frames = 0, switching = null;
      const confirm = (_now, metadata) => {
        record.frame = 0;
        if (disposed || record.pending !== event || wrapper.getCorePlayer() !== dash) return;
        const current = wrapper.qnSwitchingInfo?.video, request = at(metadata.mediaTime);
        if (!current?.switching || current.qn !== event.newQuality || typeof current.listener !== "function"
          || (switching && switching !== current)) return;
        switching = current;
        // Native history may be absent immediately after a seek. Observe until
        // matching frames arrive; an index/init response alone is never success.
        frames = request?.quality === event.newQuality && video.videoWidth === target.width
          && video.videoHeight === target.height ? frames + 1 : 0;
        if (frames < 2) { record.frame = video.requestVideoFrameCallback(protect(confirm)); return; }
        const rendered = { type: "qualityChangeRendered", mediaType: "video", oldQuality: event.oldQuality, newQuality: event.newQuality,
          index: request.index, requestType: request.type, isMediaSegment: true };
        wrapper.fire("qualityChangeRendered", wrapper.getQualityChangedData(rendered));
        current.listener(rendered);
        clear(record);
        note("native already-rendered quality confirmed", `${target.width}x${target.height} / 2 decoded frames`);
      };
      record.frame = video.requestVideoFrameCallback(protect(confirm));
    }
    function rendered(event) {
      const record = records.get(event.mediaType);
      if (record?.pending?.newQuality === event.newQuality) clear(record);
    }
    const handlers = { bufferLevelUpdated: protect(observe), qualityChangeRequested: protect(requested), qualityChangeRendered: protect(rendered) };
    try {
      for (const [name, handler] of Object.entries(handlers)) dash.on(name, handler);
    } catch (error) {
      release();
      throw error;
    }
    function release() {
      if (disposed) return;
      disposed = true;
      for (const [name, handler] of Object.entries(handlers)) {
        try { dash.off(name, handler); } catch (_error) { /* Still restore buffers if the native core changed. */ }
      }
      for (const record of records.values()) {
        try { restore(record); } catch (_error) { /* Continue cleaning other processors. */ }
      }
      records.clear();
    }
    return release;
  }

  // Only bounded, ordinary media GETs are replaced. Authentication, conditional
  // requests, open-ended ranges, sync XHR and unknown files retain native behavior.
  function planRequest(url, method, headers, credentials) {
    const owner = active;
    if (!owner || owner.disposed || !owner.settings().enabled || method !== "GET"
      || credentials === "include" || !core.isBilibiliMediaUrl(url)) return null;
    if ([...headers.keys()].some(name => !["range", "accept"].includes(name))) return null;
    const range = core.parseRangeHeader(headers.get("range"));
    if (!range || !Number.isSafeInteger(range.length)) return null;
    const track = owner.track(url);
    if (!track || !owner.sampleQuality()) return null;
    if (nativeSwitchPending()) owner.nativeSwitchRequest();
    return { owner, url, range, track };
  }

  function isMetadataRange(rep, range) {
    const base = rep.segment_base || rep.segmentBase || rep.SegmentBase || {};
    const init = core.parseByteRange(base.initialization || base.Initialization || base.initialization_range);
    const index = core.parseByteRange(base.index_range || base.indexRange || base.IndexRange);
    if ([init, index].some(part => part && range.start >= part.start && range.end <= part.end)) return true;
    return !!(init && index && init.end + 1 === index.start && range.start >= init.start && range.end <= index.end);
  }

  // Both loaders use one downloader, with the existing CDN policy, retries,
  // thread budget and transfer statistics. FetchLoader can swallow reader errors:
  // finish and validate the range before resolving fetch, so failure rejects the
  // request instead of becoming an invisible error in a partially delivered body.
  async function download(plan, signal, progress = () => {}) {
    const { owner, range, track } = plan;
    if (signal?.aborted) throw signal.reason;
    if (owner.disposed) throw new DOMException("加速任务已停止", "AbortError");
    const controller = new AbortController();
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener("abort", cancel, { once: true });
    owner.jobs.add(controller);
    let received = 0, total = null;
    const assembly = new core.PieceBuffer(range.length);
    const metadata = isMetadataRange(track.representation, range);
    const session = metadata ? null : owner.mediaSession(plan.url, track);
    const startup = !!session && !session.probing &&
      (session.lastDelivered == null || performance.now() - session.lastDelivered >= COMPAT_ROUTE_IDLE_MS);
    if (startup) session.probing = true;
    try {
      const accept = (bytes, piece, fileTotal) => {
        if (controller.signal.aborted) throw controller.signal.reason;
        if (piece.start !== range.start + received || bytes.byteLength !== piece.length
          || !Number.isSafeInteger(fileTotal) || fileTotal <= range.end
          || (total !== null && total !== fileTotal)) throw new Error("媒体 Range 校验失败");
        total = fileTotal;
        assembly.write(bytes, received);
        received += bytes.byteLength;
        progress(received, total);
      };
      const result = await owner.downloader.downloadRange(range, owner.resolver(plan.url, track), {
        signal: controller.signal, parallel: true, startup, kind: metadata ? "meta" : track.kind,
        bufferAhead: owner.bufferedAhead, deadlineMs: owner.deadlineMs, onOrderedChunk: accept
      });
      if (metadata) accept(result.bytes, range, result.total);
      if (controller.signal.aborted) throw controller.signal.reason;
      if (received !== range.length || result.total !== total) throw new Error("媒体 Range 长度不符");
      const bytes = assembly.finish();
      if (session) session.lastDelivered = performance.now();
      owner.delivered(track, { ...result, byteLength: received });
      return { bytes, headers: new Headers({
        "Content-Type": track.representation.mimeType || track.representation.mime_type || `${track.kind}/mp4`,
        "Content-Length": String(range.length), "Content-Range": `bytes ${range.start}-${range.end}/${total}`,
        "Accept-Ranges": "bytes"
      }) };
    } catch (error) {
      if (!controller.signal.aborted && !owner.disposed) owner.failed(error);
      assembly.release();
      throw controller.signal.aborted ? controller.signal.reason : error;
    } finally {
      if (startup) session.probing = false;
      controller.abort();
      signal?.removeEventListener("abort", cancel);
      owner.jobs.delete(controller);
    }
  }

  function responseURL(response, url) {
    const clone = response.clone.bind(response);
    Object.defineProperties(response, {
      url: { value: url },
      clone: { value: () => responseURL(clone(), url) }
    });
    return response;
  }

  function interceptedFetch(input, init) {
    const url = input instanceof Request ? input.url : String(input);
    const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (!active || method !== "GET" || !core.isBilibiliMediaUrl(url)) return passthroughFetch(input, init);
    let request;
    try { request = new Request(input instanceof Request ? input : new URL(String(input), root.location.href), init); }
    catch (_error) { return passthroughFetch(input, init); }
    const plan = request.mode === "no-cors" || request.integrity ? null
      : planRequest(request.url, request.method, request.headers, request.credentials);
    if (!plan) return passthroughFetch(input, init);
    return download(plan, request.signal).then(({ bytes, headers }) => {
      if (request.signal.aborted) throw request.signal.reason;
      return responseURL(new Response(bytes, { status: 206, statusText: "Partial Content", headers }), request.url);
    });
  }

  // Preserve the actual XMLHttpRequest object, event handlers and prototype. Only
  // eligible arraybuffer requests receive a synthetic response. Calling open()
  // again restores all native response accessors before the object is reused.
  const proto = root.XMLHttpRequest.prototype;
  // Taken when the interception is installed, so anything already wrapping fetch or
  // XMLHttpRequest (the playurl reader of page-hook.js) stays in the chain.
  let nativeOpen, nativeSend, nativeAbort, nativeSetHeader, nativeGetHeader, nativeGetHeaders;
  const requests = new WeakMap();
  const fields = ["readyState", "status", "statusText", "response", "responseText", "responseURL"];
  function emit(xhr, type, progress) {
    xhr.dispatchEvent(progress ? new ProgressEvent(type, progress) : new Event(type));
  }
  function restore(xhr, entry) {
    if (!entry?.synthetic) return;
    for (const key of fields) {
      const descriptor = entry.descriptors[key];
      if (descriptor) Object.defineProperty(xhr, key, descriptor);
      else delete xhr[key];
    }
    entry.synthetic = false;
  }
  function isCurrent(xhr, entry) { return requests.get(xhr) === entry && entry.sending; }
  function finish(xhr, entry, type) {
    if (!isCurrent(xhr, entry)) return;
    clearTimeout(entry.timer);
    entry.sending = false;
    entry.state = 4;
    emit(xhr, "readystatechange");
    if (requests.get(xhr) !== entry || entry.state !== 4) return;
    const progress = { lengthComputable: type === "load", loaded: entry.body?.byteLength || 0, total: entry.body?.byteLength || 0 };
    emit(xhr, type, progress);
    if (requests.get(xhr) === entry) emit(xhr, "loadend", progress);
  }
  const patchedOpen = function (method, url, async = true, ...rest) {
    const previous = requests.get(this);
    requests.delete(this);
    if (previous) {
      previous.sending = false;
      clearTimeout(previous.timer);
      previous.controller?.abort();
      restore(this, previous);
    }
    const result = nativeOpen.call(this, method, url, async, ...rest);
    requests.set(this, { method: String(method).toUpperCase(), url: new URL(String(url), root.location.href).href,
      async: async !== false, headers: new Headers(), authenticated: rest.some(value => value != null), sending: false, synthetic: false });
    return result;
  };
  const patchedSetRequestHeader = function (name, value) {
    const entry = requests.get(this);
    if (entry?.synthetic) throw new DOMException("Call open() before sending again", "InvalidStateError");
    const result = nativeSetHeader.call(this, name, value);
    entry?.headers.append(name, value);
    return result;
  };
  const patchedGetResponseHeader = function (name) {
    const entry = requests.get(this);
    return entry?.synthetic ? (entry.state >= 2 ? entry.responseHeaders.get(name) : null) : nativeGetHeader.call(this, name);
  };
  const patchedGetAllResponseHeaders = function () {
    const entry = requests.get(this);
    return entry?.synthetic ? (entry.state >= 2 ? [...entry.responseHeaders].map(([key, value]) => `${key}: ${value}\r\n`).join("") : "") : nativeGetHeaders.call(this);
  };
  const patchedAbort = function () {
    const entry = requests.get(this);
    if (!entry?.synthetic) return nativeAbort.call(this);
    entry.status = 0; entry.statusText = ""; entry.responseUrl = ""; entry.body = null; entry.responseHeaders = new Headers();
    if (entry.sending) {
      entry.controller.abort();
      finish(this, entry, "abort");
    }
    if (requests.get(this) === entry && !entry.sending) entry.state = 0;
  };
  const patchedSend = function (body) {
    const entry = requests.get(this);
    if (entry?.synthetic) throw new DOMException("Call open() before sending again", "InvalidStateError");
    if (this.readyState !== 1) return nativeSend.call(this, body);
    const plan = entry?.async && !entry.authenticated && body == null && this.responseType === "arraybuffer"
      ? planRequest(entry.url, entry.method, entry.headers, this.withCredentials ? "include" : "same-origin") : null;
    if (!plan) return nativeSend.call(this, body);
    entry.sending = true; entry.synthetic = true; entry.state = 1;
    entry.status = 0; entry.statusText = ""; entry.body = null; entry.responseUrl = "";
    entry.responseHeaders = new Headers(); entry.controller = new AbortController();
    entry.descriptors = Object.fromEntries(fields.map(key => [key, Object.getOwnPropertyDescriptor(this, key)]));
    Object.defineProperties(this, {
      readyState: { configurable: true, get: () => entry.state },
      status: { configurable: true, get: () => entry.status },
      statusText: { configurable: true, get: () => entry.statusText },
      response: { configurable: true, get: () => entry.state === 4 ? entry.body : null },
      responseText: { configurable: true, get() { throw new DOMException("arraybuffer response", "InvalidStateError"); } },
      responseURL: { configurable: true, get: () => entry.responseUrl }
    });
    if (this.timeout > 0) entry.timer = setTimeout(() => {
      if (!isCurrent(this, entry)) return;
      entry.controller.abort();
      entry.status = 0; entry.statusText = ""; entry.responseUrl = ""; entry.responseHeaders = new Headers();
      finish(this, entry, "timeout");
    }, this.timeout);
    emit(this, "loadstart", { lengthComputable: false, loaded: 0, total: 0 });
    if (!isCurrent(this, entry)) return;
    entry.loaded = 0;
    const reportProgress = (received, total) => {
      if (!isCurrent(this, entry)) return;
      if (entry.state === 1) {
        entry.status = 206; entry.statusText = "Partial Content"; entry.responseUrl = entry.url;
        entry.responseHeaders = new Headers({ "content-range": `bytes ${plan.range.start}-${plan.range.end}/${total}`, "content-length": String(plan.range.length), "content-type": plan.track.representation.mimeType || plan.track.representation.mime_type || `${plan.track.kind}/mp4` });
        entry.state = 2; emit(this, "readystatechange");
      }
      if (!isCurrent(this, entry) || received <= entry.loaded) return;
      entry.loaded = received;
      entry.state = 3; emit(this, "readystatechange");
      if (isCurrent(this, entry)) emit(this, "progress", { lengthComputable: true, loaded: received, total: plan.range.length });
    };
    download(plan, entry.controller.signal, reportProgress).then(result => {
      if (!isCurrent(this, entry)) return;
      entry.responseHeaders = result.headers; entry.responseUrl = entry.url;
      entry.body = result.bytes.buffer;
      finish(this, entry, "load");
    }).catch(() => {
      if (!isCurrent(this, entry)) return;
      entry.status = 0; entry.statusText = ""; entry.responseUrl = ""; entry.body = null; entry.responseHeaders = new Headers();
      finish(this, entry, "error");
    });
  };

  // Only a player of this mode installs the interception, and what is in place then keeps
  // working under it. The other mode never sees any of this.
  let intercepting = false;
  function installInterception() {
    if (intercepting) return;
    intercepting = true;
    passthroughFetch = root.fetch.bind(root);
    nativeOpen = proto.open;
    nativeSend = proto.send;
    nativeAbort = proto.abort;
    nativeSetHeader = proto.setRequestHeader;
    nativeGetHeader = proto.getResponseHeader;
    nativeGetHeaders = proto.getAllResponseHeaders;
    root.fetch = interceptedFetch;
    proto.open = patchedOpen;
    proto.setRequestHeader = patchedSetRequestHeader;
    proto.getResponseHeader = patchedGetResponseHeader;
    proto.getAllResponseHeaders = patchedGetAllResponseHeaders;
    proto.abort = patchedAbort;
    proto.send = patchedSend;
  }

  function createNativePlayer(options) {
    const video = options.container.querySelector("video");
    if (!video) throw new Error("没有找到 B 站原生 video 元素");
    installInterception();
    if (active) active.destroy();
    let tracks = [], lastVideo = null, lastAudio = null;
    let delivered = 0, failures = 0, nativeSwitchRequests = 0;
    let qualityState = "", guardedDash = null, releaseGuard = null;
    let coreWaitStarted = null, coreWaitTimer = null;
    const mediaSessions = new Map();
    const cache = new Map(), jobs = new Set(), timeline = [];
    let lastError = "";
    const settings = () => core.normalizeSettings(options.getSettings());
    const note = (what, detail = "") => {
      timeline.push({ at: Math.round(performance.now()), time: Number(video.currentTime) || 0, what, detail });
      if (timeline.length > 120) timeline.shift();
    };
    const update = playinfo => {
      const dash = playinfo?.data?.dash || playinfo?.result?.dash || playinfo?.dash;
      if (!dash) return;
      const audio = [...(dash.audio || []), ...[].concat(dash.dolby?.audio || [], dash.flac?.audio || [])];
      tracks = (dash.video || []).map(representation => ({ kind: "video", representation }))
        .concat(audio.map(representation => ({ kind: "audio", representation })));
      // Retain healthy-node history across same-video playurl updates.
    };
    update(options.playinfo);
    const urls = representation => [representation.baseUrl || representation.base_url, ...[].concat(representation.backupUrl || representation.backup_url || [])].filter(Boolean);
    const pathOf = url => { try { return new URL(url).pathname; } catch (_error) { return ""; } };
    function unavailable(error) {
      if (owner.disposed) return;
      owner.destroy();
      lastError = `原生播放器接口发生变化，已停止加速：${error?.message || error}`;
      note("native quality guard unavailable", lastError);
      options.onLog?.("已交回 B 站原生播放", lastError, "error", "playback");
      options.onState?.({ playerState: "native-fallback", lastError });
    }
    function sampleQuality() {
      if (owner.disposed || !settings().enabled) return false;
      try {
        const dash = nativeCore(video);
        if (dash !== guardedDash) {
          mediaSessions.clear();
          releaseGuard?.(); releaseGuard = null; guardedDash = null;
        }
        if (!dash) {
          // Codec/source changes can briefly remove the native core. Suspend
          // interception during that gap; never accelerate without the guard.
          if (coreWaitStarted === null) {
            coreWaitStarted = performance.now();
            for (const controller of jobs) controller.abort();
            note("native core transition: acceleration suspended");
          }
          if (performance.now() - coreWaitStarted >= 3000) throw new Error("原生内核未恢复");
          coreWaitTimer ??= setTimeout(() => { coreWaitTimer = null; sampleQuality(); }, 100);
          return false;
        }
        clearTimeout(coreWaitTimer); coreWaitTimer = null; coreWaitStarted = null;
        if (!releaseGuard) {
          releaseGuard = attachQualityGuard(dash, video, note, unavailable);
          guardedDash = dash;
        }
        const quality = root.player?.getQuality?.();
        const value = `${quality?.nowQ}/${quality?.newQ}/${quality?.realQ}`;
        if (value !== qualityState) { qualityState = value; note("native quality now/target/rendered", value); }
        return true;
      } catch (error) { unavailable(error); return false; }
    }
    const publish = () => {
      if (owner.disposed) return;
      sampleQuality();
      if (owner.disposed) return;
      const rendered = tracks.find(track => track.kind === "video" && Number(track.representation.id) === Number(qualityState.split("/")[0]))?.representation;
      options.onState?.({ playerState: video.error ? "error" : video.ended ? "ended" : video.readyState >= 3 ? "ready" : "buffering",
        lastError: video.error ? video.error.message || `媒体错误 ${video.error.code}` : lastError,
        mode: settings().mode, quality: rendered ? root.__BILI_NATIVE_MSE_PLAYER_FACTORY__?.qualityLabel?.(rendered) || String(rendered.id) : "原生画质",
        bufferedAhead: bufferedAhead(), cdnHosts: [...cache.values()].flatMap(resolver => resolver.status()) });
    };
    function bufferedAhead() {
      const time = Number(video.currentTime) || 0;
      for (let i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= time && video.buffered.end(i) > time) return video.buffered.end(i) - time;
      return 0;
    }
    function routeDiagnostics() {
      const byHost = new Map();
      for (const resolver of cache.values()) {
        const urls = resolver.urls();
        for (const route of resolver.status()) {
          const url = urls.find(candidate => {
            try { return new URL(candidate).hostname === route.host; } catch (_error) { return false; }
          });
          const candidate = {
            ...route,
            expectedCompletionMs: url ? Math.round(resolver.expectedCompletionMs(url, 1024 * 1024, "media")) : null
          };
          const previous = byHost.get(route.host);
          if (!previous || (candidate.confidence || 0) > (previous.confidence || 0)) byHost.set(route.host, candidate);
        }
      }
      return [...byHost.values()].slice(0, 32);
    }
    const owner = {
      disposed: false, jobs, settings, sampleQuality, bufferedAhead,
      deadlineMs: () => video.paused || !(video.playbackRate > 0) ? Infinity : bufferedAhead() * 1000 / video.playbackRate,
      mediaSession(url, track) {
        const rep = track.representation;
        const key = JSON.stringify([pathOf(url), rep.id, rep.codecs || rep.codec]);
        let session = mediaSessions.get(track.kind);
        if (!session || session.key !== key) {
          session = { key, probing: false, lastDelivered: null };
          mediaSessions.set(track.kind, session);
        }
        return session;
      },
      track: url => tracks.find(track => urls(track.representation).some(candidate => pathOf(candidate) === pathOf(url))) || null,
      resolver(url, track) {
        const parsed = new URL(url), key = parsed.pathname + parsed.search;
        if (!cache.has(key)) {
          if (cache.size >= 64) cache.delete(cache.keys().next().value);
          cache.set(key, resolvers.createResolver({ ...track.representation, baseUrl: url, base_url: url }, () => settings().mode, options.cdnBans, () => settings().customHosts));
        }
        return cache.get(key);
      },
      delivered(track, result) {
        if (owner.disposed) return;
        if (track.kind === "video") lastVideo = track.representation;
        else lastAudio = track.representation;
        lastError = "";
        delivered++;
        note("native range delivered", `${track.kind} ${result.byteLength} bytes / ${result.pieceCount} pieces`);
        options.onSegment?.({ kind: track.kind, bytes: result.byteLength, pieces: result.pieceCount, hosts: result.hosts });
        publish();
      },
      nativeSwitchRequest() {
        nativeSwitchRequests++;
        note("quality switch: accelerated request");
      },
      failed(error) {
        failures++;
        lastError = String(error?.message || error);
        note("native range failed", lastError);
        options.onLog?.("媒体分段下载失败", lastError, "error", "download");
        publish();
        // Reject the original loader request; Bilibili owns playback recovery.
      },
      destroy() {
        if (owner.disposed) return;
        owner.disposed = true;
        clearTimeout(coreWaitTimer); coreWaitTimer = null;
        releaseGuard?.(); releaseGuard = null; guardedDash = null;
        for (const controller of jobs) controller.abort();
        events.abort();
        if (active === owner) active = null;
        // The native media source, buffers, playback position and pause state are untouched.
      }
    };
    owner.downloader = downloaders.createDownloader({ getSettings: settings, nativeFetch, onTransfer: options.onTransfer });
    const events = new AbortController();
    for (const name of ["playing", "waiting", "stalled", "seeking", "seeked", "ended", "loadedmetadata", "error", "progress", "timeupdate"]) video.addEventListener(name, () => {
      if (name !== "timeupdate" && name !== "progress") note(`media ${name}`, `buffer ${bufferedAhead().toFixed(2)}s`);
      if (name === "seeking") mediaSessions.clear();
      if (name === "error") options.onLog?.("B 站播放器出错了", video.error?.message || `媒体错误 ${video.error?.code}`, "error", "playback");
      if (name === "playing") lastError = "";
      if (name === "timeupdate") sampleQuality();
      else publish();
    }, { signal: events.signal });
    active = owner;
    note("native transport attached");
    queueMicrotask(publish);
    return Object.freeze({
      nativeTransport: true, video,
      get transportActive() { return !owner.disposed && settings().enabled && !!releaseGuard && coreWaitStarted === null; },
      applySettings() {
        if (owner.disposed) return;
        if (!settings().enabled) { owner.destroy(); return; }
        owner.downloader.applySettings(); sampleQuality();
      },
      async updatePlayinfo(playinfo) { update(playinfo); },
      destroy: owner.destroy,
      getDebug: () => ({ architecture: "native-player-range-transport", transportRevision: 6, qualityGuardRevision: 11, nativeQualityGuard: !!guardedDash,
        regionMode: options.identity?.regionMode || "off",
        qualityId: Number(qualityState.split("/")[0]) || 0, downloadedQualityId: Number(lastVideo?.id) || 0,
        width: video.videoWidth, height: video.videoHeight, currentTime: Number(video.currentTime) || 0,
        videoType: lastVideo?.mimeType || lastVideo?.mime_type || "", audioType: lastAudio?.mimeType || lastAudio?.mime_type || "",
        videoBandwidth: Number(lastVideo?.bandwidth) || 0, audioBandwidth: Number(lastAudio?.bandwidth) || 0,
        codec: lastVideo?.codecs || "", frameRate: (() => {
          const [n, d = 1] = String(lastVideo?.frameRate || lastVideo?.frame_rate || 0).split("/").map(Number);
          return d ? n / d : 0;
        })(),
        acceleratedRanges: delivered, failedRanges: failures, nativeSwitchRequests,
        nativeQuality: qualityState, nativeSwitchPending: nativeSwitchPending(), activeRequests: jobs.size,
        activeSubrequests: owner.downloader.getDiagnostics?.().active ?? "unavailable",
        queuedSubrequests: owner.downloader.getDiagnostics?.().queued ?? "unavailable",
        concurrency: owner.downloader.getDiagnostics?.().concurrency ?? "unavailable",
        autoConcurrency: owner.downloader.getDiagnostics?.().autoConcurrency ?? "unavailable",
        routeMetrics: routeDiagnostics(),
        downloader: owner.downloader.getDiagnostics?.() || null,
        memory: { ...(owner.downloader.getDiagnostics?.().memory || {}), heldSegmentBytes: "unavailable" },
        heldSegmentBytes: "unavailable",
        pieceBufferMemory: core.pieceBufferMemory?.() || "unavailable",
        nativeBufferedAhead: Number(bufferedAhead().toFixed(3)),
        mediaSourceReplacements: "unavailable", sourceBufferMetrics: "unavailable", mseAhead: "unavailable",
        timeline: timeline.slice() })
    });
  }
  root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__ = Object.freeze({
    createNativePlayer,
    supports(container) {
      try {
        const video = container?.querySelector("video");
        return !!video && !!nativeCore(video);
      } catch (_error) { return false; }
    }
  });
})(globalThis);

/* src/fallback-policy.js */
(function installFallbackPolicy(root) {
  "use strict";

  const ARCHITECTURE_FAILURE_DOMAINS = new Set(["integration", "mse"]);

  function shouldDowngradeToCompat({ transportMode, failureDomain, compatAvailable, alreadyUsed }) {
    return transportMode === "full"
      && ARCHITECTURE_FAILURE_DOMAINS.has(failureDomain)
      && compatAvailable === true
      && alreadyUsed !== true;
  }

  root.__BTR_FALLBACK_POLICY__ = Object.freeze({ shouldDowngradeToCompat });
})(globalThis);

/* src/takeover-breaker.js */
(function installTakeoverBreaker(root) {
  "use strict";

  const DEFAULT_COOLDOWNS_MS = Object.freeze([30000, 60000, 120000, 300000]);
  const PROBE_STABLE_MS = 5000;
  const PROBE_LEASE_MS = 45000;
  const FATAL_DOMAINS = new Set(["transport", "integration", "mse"]);
  const NON_FAILURE_NAMES = new Set(["AbortError", "CanceledError", "CancelledError"]);

  function createTakeoverBreakerRegistry({
    now = () => Date.now(),
    threshold = 2,
    cooldowns = DEFAULT_COOLDOWNS_MS,
    probeStableMs = PROBE_STABLE_MS,
    probeLeaseMs = PROBE_LEASE_MS,
    maxEntries = 32
  } = {}) {
    const states = new Map();
    let probeSequence = 1;

    function touch(identity) {
      let state = states.get(identity);
      if (!state) state = { state: "CLOSED", failures: 0, cooldownIndex: 0, openUntil: 0, lastDomain: "", probe: null };
      states.delete(identity);
      states.set(identity, state);
      while (states.size > Math.max(1, maxEntries)) states.delete(states.keys().next().value);
      return state;
    }

    function updateState(state) {
      if (state.state === "OPEN" && now() >= state.openUntil) {
        state.state = "HALF_OPEN";
        state.probe = null;
      }
      if (state.state === "HALF_OPEN" && state.probe && now() - state.probe.startedAt > probeLeaseMs) state.probe = null;
      return state;
    }

    function snapshot(identity) {
      const state = states.get(identity);
      if (!state) return { state: "CLOSED", failures: 0, cooldownIndex: 0, retryAfterMs: 0, probeInFlight: false };
      states.delete(identity);
      states.set(identity, state);
      updateState(state);
      return {
        state: state.state,
        failures: state.failures,
        cooldownIndex: state.cooldownIndex,
        retryAfterMs: state.state === "OPEN" ? Math.max(0, state.openUntil - now()) : 0,
        probeInFlight: Boolean(state.probe),
        lastDomain: state.lastDomain
      };
    }

    function open(state, escalate) {
      if (escalate) state.cooldownIndex = Math.min(state.cooldownIndex + 1, cooldowns.length - 1);
      state.state = "OPEN";
      state.openUntil = now() + cooldowns[Math.max(0, Math.min(state.cooldownIndex, cooldowns.length - 1))];
      state.probe = null;
    }

    function recordFailure(identity, { domain = "", errorName = "", cancelled = false, probeId = "" } = {}) {
      if (!FATAL_DOMAINS.has(domain) || cancelled || NON_FAILURE_NAMES.has(errorName)) {
        return { counted: false, ...snapshot(identity) };
      }
      const state = updateState(touch(identity));
      if (state.state === "HALF_OPEN") {
        if (!probeId || !state.probe || state.probe.id !== probeId) return { counted: false, ...snapshot(identity) };
        open(state, true);
        return { counted: true, reopened: true, ...snapshot(identity) };
      }
      if (state.state === "OPEN") return { counted: false, ...snapshot(identity) };
      state.failures += 1;
      state.lastDomain = domain;
      if (state.failures >= Math.max(1, threshold)) open(state, false);
      return { counted: true, reopened: false, ...snapshot(identity) };
    }

    function acquireProbe(identity) {
      const state = updateState(touch(identity));
      if (state.state === "OPEN") return { allowed: false, probeId: null, ...snapshot(identity) };
      if (state.state === "CLOSED") return { allowed: true, probeId: null, ...snapshot(identity) };
      if (state.probe) return { allowed: false, probeId: null, ...snapshot(identity) };
      const probeId = `p${probeSequence++}`;
      state.probe = { id: probeId, startedAt: now(), created: false, mediaRange: false, ready: false };
      return { allowed: true, probeId, ...snapshot(identity) };
    }

    function markProbe(identity, probeId, phase) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      if (phase === "created") state.probe.created = true;
      else if (phase === "media-range") state.probe.mediaRange = true;
      else if (phase === "ready") state.probe.ready = true;
      else return false;
      return true;
    }

    function probeSuccess(identity, probeId, stableMs) {
      const state = states.get(identity);
      const probe = state?.probe;
      if (!state || state.state !== "HALF_OPEN" || probe?.id !== probeId
        || !probe.created || !probe.mediaRange || !probe.ready || stableMs < probeStableMs) return false;
      state.state = "CLOSED";
      state.failures = 0;
      state.cooldownIndex = 0;
      state.openUntil = 0;
      state.probe = null;
      return true;
    }

    function probeFailure(identity, probeId) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      open(state, true);
      return true;
    }

    function cancelProbe(identity, probeId) {
      const state = states.get(identity);
      if (!state || state.state !== "HALF_OPEN" || state.probe?.id !== probeId) return false;
      state.probe = null;
      return true;
    }

    return Object.freeze({ snapshot, recordFailure, acquireProbe, markProbe, probeSuccess, probeFailure, cancelProbe,
      get size() { return states.size; }, probeStableMs });
  }

  root.__BTR_TAKEOVER_BREAKER__ = Object.freeze({ createTakeoverBreakerRegistry, DEFAULT_COOLDOWNS_MS, PROBE_STABLE_MS });
})(globalThis);

/* src/region-resolver.js */
(function installRegionResolver(root) {
  "use strict";

  if (root.__BTR_REGION_RESOLVER__) return;

  // Region bootstrap stays in the control plane: this module resolves identity and verified
  // UGC PlayURL data only, then lets page-hook hand that result to the existing player factory.
  // PGC identities are recognized for honest UI/lifecycle handling, but no unverified API is guessed.
  const MODES = new Set(["off", "hkmt", "mainland"]);
  const FAILURE_STATES = new Set([
    "GEO_BLOCKED", "REMOVED_OR_UNAVAILABLE", "LOGIN_REQUIRED", "ENTITLEMENT_REQUIRED",
    "PROXY_UNAVAILABLE", "CONTROL_CONFLICT", "NETWORK_ERROR", "API_ERROR",
    "INVALID_IDENTITY", "PLAYINFO_EMPTY", "BOOTSTRAP_FAILED"
  ]);

  function parseContentIdentity(locationLike, pageState = null) {
    let url;
    try { url = new URL(String(locationLike?.href || locationLike || ""), "https://www.bilibili.com/"); }
    catch (_error) { return null; }
    const path = url.pathname;
    const video = /\/video\/(BV[0-9A-Za-z]+|av\d+)/i.exec(path);
    if (video) {
      const rawId = video[1];
      const bvid = /^BV/i.test(rawId) ? rawId : "";
      const aid = /^av/i.test(rawId) ? Number(rawId.slice(2)) || 0 : 0;
      const part = Math.max(1, Number(url.searchParams.get("p")) || 1);
      const queryCid = Number(url.searchParams.get("cid")) || 0;
      const videoData = pageState?.videoData || pageState?.videoInfo || {};
      const sameVideo = bvid
        ? String(videoData.bvid || "").toLowerCase() === bvid.toLowerCase()
        : Number(videoData.aid || videoData.id) === aid;
      const pages = Array.isArray(videoData.pages) ? videoData.pages : [];
      const pageCid = sameVideo
        ? Number(pages[part - 1]?.cid || (part === 1 ? videoData.cid : 0)) || 0
        : 0;
      return Object.freeze({
        family: "ugc", bvid, aid, part, cid: queryCid || pageCid,
        contentKey: `${bvid ? bvid.toLowerCase() : `av${aid}`}:p${part}:c${queryCid || pageCid}`
      });
    }

    const bangumi = /\/bangumi\/play\/(ep|ss)(\d+)/i.exec(path);
    if (bangumi) {
      const kind = bangumi[1].toLowerCase();
      const id = Number(bangumi[2]) || 0;
      if (!id) return null;
      const epId = kind === "ep" ? id : 0;
      const seasonId = kind === "ss" ? id : 0;
      return Object.freeze({
        family: "pgc", epId, seasonId,
        contentKey: epId ? `pgc:ep${epId}` : `pgc:ss${seasonId}`
      });
    }
    return null;
  }


  function semanticContentKey(identity) {
    if (identity?.family === "ugc") {
      const videoKey = identity.bvid ? String(identity.bvid).toLowerCase() : Number(identity.aid) > 0 ? `av${Number(identity.aid)}` : "";
      const part = Math.max(1, Number(identity.part) || 1);
      return videoKey ? `${videoKey}:p${part}` : "";
    }
    if (identity?.family === "pgc") return String(identity.contentKey || "");
    return "";
  }

  function classifyContentIdentityTransition(previous, next) {
    if (!previous && !next) return "SAME";
    if (!previous || !next) return "CONTENT_CHANGE";
    const previousSemantic = semanticContentKey(previous);
    const nextSemantic = semanticContentKey(next);
    if (!previousSemantic || previousSemantic !== nextSemantic) return "CONTENT_CHANGE";
    if (previous.family !== "ugc" || next.family !== "ugc") return "SAME";
    const previousCid = Number(previous.cid) || 0;
    const nextCid = Number(next.cid) || 0;
    if (previousCid === nextCid) return "SAME";
    if (!previousCid && nextCid > 0) return "METADATA_ENRICHMENT";
    return "CONTENT_CONFLICT";
  }

  function isUgcIdentity(identity) {
    return identity?.family === "ugc"
      && (Boolean(/^BV[0-9A-Za-z]+$/i.test(String(identity.bvid || ""))) || Number(identity.aid) > 0)
      && Number.isInteger(Number(identity.part)) && Number(identity.part) > 0;
  }

  function errorWithClass(message, regionClass, cause = null) {
    const error = new Error(String(message || regionClass));
    error.regionClass = regionClass;
    if (cause) error.cause = cause;
    return error;
  }

  function classifyMessage(message) {
    const text = String(message || "").toLowerCase();
    if (/地区限制|所在地区|地域限制|根据版权方要求|仅限.{0,8}地区|该地区.{0,8}(?:观看|播放)|geo.?blocked|region.?restricted|not available in your region/.test(text)) return "GEO_BLOCKED";
    if (/已删除|已下架|稿件不存在|稿件不可见|视频不存在|视频不可见|視頻不存在|内容不存在|内容不可用|资源不存在|无法查看|视频不见了|已失效|removed|deleted|not found/.test(text)) return "REMOVED_OR_UNAVAILABLE";
    if (/请先登录|需要登录|账号未登录|未登录|login required|please log in/.test(text)) return "LOGIN_REQUIRED";
    if (/大会员|会员专享|需要.{0,4}会员|vip|entitlement/.test(text)) return "ENTITLEMENT_REQUIRED";
    if (/没有.{0,6}dash|无.{0,6}播放清单|playinfo.{0,16}(?:empty|missing|unavailable|no playable)|empty playinfo/.test(text)) return "PLAYINFO_EMPTY";
    return "API_ERROR";
  }

  function classifyFailure(error) {
    if (error?.name === "AbortError") return "STALE";
    if (FAILURE_STATES.has(error?.regionClass)) return error.regionClass;
    if (error?.name === "TimeoutError" || error instanceof TypeError) return "NETWORK_ERROR";
    return classifyMessage(error?.message || error);
  }

  function dashPlayinfo(playinfo) {
    const data = playinfo?.data || playinfo;
    const video = data?.dash?.video;
    return Boolean(data?.dash && Array.isArray(video) && video.length
      && video.some((item) => typeof (item?.baseUrl || item?.base_url) === "string" && (item.baseUrl || item.base_url)));
  }

  async function resolveUgcPlayinfo(identity, options = {}) {
    const fetcher = options.fetch;
    const signal = options.signal;
    const onStage = typeof options.onStage === "function" ? options.onStage : () => {};
    const onResponse = typeof options.onResponse === "function" ? options.onResponse : () => {};
    const onCid = typeof options.onCid === "function" ? options.onCid : () => {};
    if (!isUgcIdentity(identity) || typeof fetcher !== "function") {
      throw errorWithClass("无法确认 UGC 视频身份", "INVALID_IDENTITY");
    }
    const checkAbort = () => {
      if (signal?.aborted) throw signal.reason || errorWithClass("Region request aborted", "NETWORK_ERROR");
    };
    let cid = Number(options.cachedCid || identity.cid) || 0;
    let canonicalBvid = String(identity.bvid || "");
    let canonicalAid = Number(identity.aid) || 0;
    if (!cid) {
      onStage("RESOLVING_METADATA");
      const query = identity.bvid
        ? `bvid=${encodeURIComponent(identity.bvid)}`
        : `aid=${encodeURIComponent(identity.aid)}`;
      let response;
      try {
        response = await fetcher(`https://api.bilibili.com/x/web-interface/view?${query}`, { credentials: "include", signal });
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        throw errorWithClass(error?.message || "metadata network error", "NETWORK_ERROR", error);
      }
      onResponse(response);
      if (!response?.ok) throw errorWithClass(`读取视频信息失败（HTTP ${Number(response?.status) || 0}）`, "API_ERROR");
      let viewPayload;
      try { viewPayload = await response.json(); }
      catch (error) { throw errorWithClass("视频信息响应无法解析", "API_ERROR", error); }
      if (Number(viewPayload?.code) !== 0) {
        throw errorWithClass(viewPayload?.message || "读取视频信息失败", classifyMessage(viewPayload?.message));
      }
      if (!viewPayload?.data) throw errorWithClass("视频信息中不存在可用内容", "REMOVED_OR_UNAVAILABLE");
      const pages = Array.isArray(viewPayload.data.pages) ? viewPayload.data.pages : [];
      const page = pages[Number(identity.part) - 1] || pages[0];
      cid = Number(identity.cid || page?.cid || viewPayload.data.cid) || 0;
      if (!cid) throw errorWithClass("新视频缺少 CID", "INVALID_IDENTITY");
      checkAbort();
      canonicalBvid = String(viewPayload.data.bvid || identity.bvid || "");
      canonicalAid = Number(viewPayload.data.aid || identity.aid) || 0;
    }

    checkAbort();
    onCid(cid, canonicalBvid, canonicalAid);
    onStage("FETCHING_PLAYINFO");
    const playQuery = canonicalBvid
      ? `bvid=${encodeURIComponent(canonicalBvid)}`
      : `avid=${encodeURIComponent(canonicalAid)}`;
    let playResponse;
    try {
      playResponse = await fetcher(`https://api.bilibili.com/x/player/playurl?${playQuery}&cid=${cid}&qn=127&fnval=4048&fnver=0&fourk=1`, {
        credentials: "include", signal
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw errorWithClass(error?.message || "playinfo network error", "NETWORK_ERROR", error);
    }
    onResponse(playResponse);
    if (!playResponse?.ok) throw errorWithClass(`读取播放清单失败（HTTP ${Number(playResponse?.status) || 0}）`, "API_ERROR");
    let playinfo;
    try { playinfo = await playResponse.json(); }
    catch (error) { throw errorWithClass("播放清单响应无法解析", "API_ERROR", error); }
    if (Number(playinfo?.code) !== 0) {
      throw errorWithClass(playinfo?.message || "读取播放清单失败", classifyMessage(playinfo?.message));
    }
    checkAbort();
    onStage("VALIDATING");
    if (!dashPlayinfo(playinfo)) throw errorWithClass(playinfo?.message || "新视频没有 DASH 播放清单", "PLAYINFO_EMPTY");
    return Object.freeze({ playinfo, cid, canonicalBvid, canonicalAid, resolverType: "ugc-view-playurl" });
  }

  async function runMissingPlayerBootstrap(options = {}) {
    const identity = options.identity;
    const mode = MODES.has(options.regionMode) ? options.regionMode : "off";
    const setState = typeof options.onState === "function" ? options.onState : () => {};
    if (mode === "off") { setState("OFF"); return { state: "OFF" }; }
    if (options.playerAvailable) { setState("UNVERIFIED"); return { state: "NATIVE_FLOW" }; }
    if (identity?.family === "pgc") { setState("UNSUPPORTED_PGC"); return { state: "UNSUPPORTED_PGC" }; }
    if (!isUgcIdentity(identity)) { setState("INVALID_IDENTITY"); return { state: "INVALID_IDENTITY" }; }

    setState("DISCOVERING");
    const current = () => options.signal?.aborted !== true && (typeof options.isCurrent !== "function" || options.isCurrent());
    if (!current()) return { state: "STALE" };
    try {
      const result = await options.resolvePlayinfo(identity, {
        signal: options.signal,
        onStage(stage) {
          if (stage === "RESOLVING_METADATA" || stage === "FETCHING_PLAYINFO" || stage === "VALIDATING") setState(stage);
        }
      });
      if (!current()) return { state: "STALE" };
      setState("VALIDATING");
      if (!dashPlayinfo(result?.playinfo)) {
        const error = errorWithClass("PlayURL 沒有可播放 DASH representation", "PLAYINFO_EMPTY");
        setState("PLAYINFO_EMPTY", error);
        return { state: "PLAYINFO_EMPTY", errorClass: "PLAYINFO_EMPTY", error };
      }
      if (typeof options.onUnlocked === "function") await options.onUnlocked(result);
      if (!current()) return { state: "STALE" };
      setState("UNLOCKED");
      return { state: "UNLOCKED", result };
    } catch (error) {
      if (!current() || error?.name === "AbortError") return { state: "STALE" };
      const errorClass = classifyFailure(error);
      const state = FAILURE_STATES.has(errorClass) ? errorClass : "BOOTSTRAP_FAILED";
      setState(state, error);
      return { state, errorClass, error };
    }
  }

  root.__BTR_REGION_RESOLVER__ = Object.freeze({
    parseContentIdentity, semanticContentKey, classifyContentIdentityTransition,
    isUgcIdentity, classifyFailure, resolveUgcPlayinfo,
    runMissingPlayerBootstrap, isPlayablePlayinfo: dashPlayinfo
  });
})(globalThis);

/* src/runtime-notices.js */
(function installRuntimeNotices(root) {
  "use strict";

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const EVENT_NAMES = ["playing", "pause", "waiting", "stalled", "seeking", "seeked", "ended", "error", "emptied", "loadedmetadata", "canplay", "ratechange"];
  const EVENT_LABELS = { playing: "视频开始播放了", pause: "视频已暂停", waiting: "正在缓冲，请稍等", stalled: "暂时没收到视频数据，还在等待", seeking: "正在跳到你选择的位置", seeked: "已经跳到你选择的位置", ended: "视频播放完了", error: "视频播放出错了", emptied: "旧视频已清空，准备加载新视频", loadedmetadata: "已经读到视频信息", canplay: "视频已经可以播放了", ratechange: "播放速度已改变" };
  let settings = {};
  let attachment = null;
  let controller = null;
  let heartbeat = null;
  let flushTimer = null;
  let sequence = 0;
  let lastTime = 0;
  let lastProgress = -Infinity;
  let lastReportedPlaying = null;
  const pending = new Map();

  function post(type, payload) {
    root.postMessage({ channel: CHANNEL, type, payload }, "*");
  }

  // Signed media URLs and tokens are not useful in an on-screen log.
  function clean(value) {
    return String(value ?? "").replace(/https?:\/\/[^\s]+/gi, (url) => {
      try { return new URL(url).hostname; } catch (_error) { return "[URL]"; }
    }).replace(/[\u00b7\u2022\u2027\u2219\u22c5]+/g, "，").slice(0, 320);
  }

  function flush() {
    flushTimer = null;
    const entries = Array.from(pending.values()).filter(entry => allowed(entry.level, entry.category));
    if (entries.length) post("debug-notices", entries);
    pending.clear();
  }

  function allowed(level, category = "other") {
    return settings.enabled && (level === "error" ? settings.errorNotices : settings.debugNotices && settings.debugCategories?.[category] !== false);
  }

  function log(title, detail = "", level = "info", group = "", route = attachment?.route || "", category = "other") {
    category = ["takeover", "playback", "download", "buffer", "settings", "other"].includes(category) ? category : "other";
    if (!allowed(level, category)) return;
    // Coalesce high-frequency events before publishing a snapshot. The view
    // always creates a new bubble and never edits an already visible message.
    const key = group ? `${route}:${category}:${group}` : `event-${++sequence}`;
    const previous = pending.get(key);
    const entry = { key, title: clean(title), detail: clean(detail), route: clean(route), category, level: ["success", "error"].includes(level) ? level : "info", at: Date.now(), count: (previous?.count || 0) + 1 };
    pending.delete(key);
    pending.set(key, entry);
    if (pending.size > 48) {
      const ordinary = [...pending].find(([, item]) => item.level !== "error");
      pending.delete(ordinary ? ordinary[0] : pending.keys().next().value);
    }
    if (!flushTimer) flushTimer = setTimeout(flush, 180);
  }

  function current() {
    return attachment && attachment.video?.isConnected && attachment.isCurrent();
  }

  function sample(force = false) {
    if (!allowed("info", "playback")) return;
    const video = attachment?.video;
    const valid = Boolean(current());
    const now = performance.now();
    const time = Number(video?.currentTime) || 0;
    if (valid && !video.paused && !video.seeking && !video.ended && time > lastTime + 0.001) lastProgress = now;
    lastTime = time;
    const playing = valid && !video.paused && !video.ended && !video.seeking && !video.error && video.readyState >= 2 && now - lastProgress < 1800;
    if (force || playing !== lastReportedPlaying) {
      if (valid && playing !== lastReportedPlaying) log(playing ? "画面正在正常播放" : "加速已接管，正在等视频播放", `当前播放到 ${time.toFixed(2)} 秒。`, playing ? "success" : "info", "", attachment?.route || "", "playback");
      lastReportedPlaying = playing;
    }
    // Heartbeats let the isolated UI expire status if the page hook disappears.
    post("playback-notice", { attached: valid, playing, route: valid ? attachment.route : "", session: attachment?.session || 0 });
  }

  function stopWatch() {
    controller?.abort();
    controller = null;
    clearInterval(heartbeat);
    heartbeat = null;
    lastReportedPlaying = null;
    lastProgress = -Infinity;
  }

  function watch() {
    stopWatch();
    if (!settings.enabled || !(settings.debugNotices || settings.errorNotices) || !attachment) return;
    const captured = attachment;
    const video = captured.video;
    controller = new AbortController();
    lastTime = Number(video.currentTime) || 0;
    for (const name of EVENT_NAMES) {
      const category = ["waiting", "stalled", "seeking", "seeked"].includes(name) ? "buffer" : "playback";
      if (!allowed(name === "error" ? "error" : "info", category)) continue;
      video.addEventListener(name, () => {
        if (attachment !== captured || !current()) return;
        if (name === "playing") lastProgress = performance.now();
        else if (["pause", "waiting", "stalled", "seeking", "ended", "error", "emptied"].includes(name)) {
          lastProgress = -Infinity;
          lastTime = Number(video.currentTime) || 0;
        }
        const errorReason = { 1: "视频加载被中断了", 2: "视频数据没能下载下来", 3: "浏览器没能解码这个视频", 4: "浏览器不支持这个视频格式" }[video.error?.code] || "播放器没有给出具体原因";
        const detail = `当前播放到 ${Number(video.currentTime).toFixed(2)} 秒。${name === "error" ? `\n${errorReason}。\n${video.error?.message || ""}` : ""}`;
        const level = name === "error" ? "error" : ["playing", "seeked", "ended", "loadedmetadata", "canplay"].includes(name) ? "success" : "info";
        log(EVENT_LABELS[name], detail, level, "", captured.route, category);
        sample(true);
      }, { signal: controller.signal });
    }
    if (allowed("info", "playback")) {
      video.addEventListener("timeupdate", () => sample(), { signal: controller.signal });
      heartbeat = setInterval(sample, 500);
      sample(true);
    }
  }

  root.__BTR_RUNTIME_NOTICES__ = Object.freeze({
    log,
    configure(next) {
      const changed = settings.enabled !== next.enabled || settings.debugNotices !== next.debugNotices || settings.errorNotices !== (next.errorNotices === true)
        || ["playback", "buffer"].some(category => (settings.debugCategories?.[category] !== false) !== (next.debugCategories?.[category] !== false));
      const wasDebug = settings.enabled && settings.debugNotices;
      settings = { enabled: next.enabled !== false, debugNotices: next.debugNotices === true, errorNotices: next.errorNotices === true, debugCategories: { ...next.debugCategories } };
      for (const [key, entry] of pending) if (!allowed(entry.level, entry.category)) pending.delete(key);
      if (!pending.size) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }
      if (!wasDebug && settings.enabled && settings.debugNotices) log("调试提示已打开", "接下来会显示你勾选的运行消息。", "success", "", "", "settings");
      if (changed) watch();
    },
    attach(video, route, session, isCurrent) {
      attachment = { video, route, session, isCurrent };
      log("视频已接管", "继续使用 B 站播放器，由多线程下载加速。", "success", "", route, "takeover");
      watch();
    },
    detach(reason = "已停止接管这个视频") {
      if (attachment) log(reason, "", "info", "", attachment.route, "takeover");
      stopWatch();
      attachment = null;
      if (settings.debugNotices) post("playback-notice", { attached: false, playing: false, route: "", session: 0 });
    }
  });
})(globalThis);

/* src/settings-panel.js */
// The settings panel. It runs in the bilibili page and opens from the button in the page's
// corner, the userscript manager's menu, or "自定义" in the player's gear menu. Settings are
// read and saved through bridge.js; storage-shim.js keeps them in the script manager's
// storage.
(function installSettingsPanel(root) {
  "use strict";

  if (root.__BTR_SETTINGS_PANEL__) return;
  const core = root.__BILI_RANGE_CORE__;
  const cdn = root.__BILI_CDN_RESOLVER_FACTORY__;
  if (!core || !cdn) return;

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const HOST_ID = "__bilibili_thread_ripper_settings__";
  const DIALOG_ID = "__bilibili_thread_ripper_settings_dialog__";
  const LAUNCHER_ID = "__bilibili_thread_ripper_launcher__";
  const THREAD_OPTIONS = [4, 8, 16, 32, 64, 128];
  const REGION_MODES = ["off", "hkmt", "mainland"];
  const MAX_CUSTOM_HOSTS = 32;
  const HOST_GROUPS = [["大陆节点", cdn.MAINLAND_HOSTS], ["海外节点", cdn.OVERSEAS_HOSTS]];
  const PROJECT_URL = "https://github.com/MrTangLuyao/Bilibili-thread-ripper";
  // GitHub's mark.
  const GITHUB_ICON = `<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"></path></svg>`;
  const KNOWN_HOSTS = HOST_GROUPS.flatMap(([, hosts]) => hosts);

  const PANEL_HTML = `
    <main>
      <header>
        <div class="logo" aria-hidden="true">B</div>
        <div class="title">
          <h1>线程撕裂者</h1>
          <a id="github-link" class="github-link" href="${PROJECT_URL}" target="_blank" rel="noopener noreferrer" title="在 GitHub 上查看项目" aria-label="在 GitHub 上查看项目">${GITHUB_ICON}</a>
        </div>
        <label class="switch" title="启用或停用">
          <input id="enabled" type="checkbox">
          <span></span>
        </label>
      </header>

      <section class="mode-select" aria-label="CDN 模式">
        <label><input type="radio" name="mode" value="smart"><span>自动推荐</span></label>
        <label><input type="radio" name="mode" value="mainland"><span>大陆</span></label>
        <label><input type="radio" name="mode" value="overseas"><span>海外</span></label>
        <label><input type="radio" name="mode" value="custom"><span>自定义</span></label>
      </section>

      <section id="custom-hosts" class="custom-hosts" aria-label="自定义服务器" hidden>
        <div class="custom-head"><span>自定义服务器</span><b id="custom-count">0</b></div>
        <p id="custom-empty" class="custom-note">还没选服务器，暂时按大陆 CDN 下载。</p>
        <div id="known-hosts"></div>
        <fieldset class="host-group">
          <legend>手动添加</legend>
          <div id="manual-hosts" class="manual-hosts"></div>
          <form id="host-form" class="host-form">
            <input id="host-input" type="text" placeholder="例如 upos-sz-mirrorali.bilivideo.com" spellcheck="false" autocomplete="off" aria-label="服务器地址">
            <button type="submit">添加</button>
          </form>
          <p id="host-error" class="host-error" role="alert"></p>
        </fieldset>
        <p class="custom-note">只能填 B 站的视频服务器（bilivideo.com、akamaized.net 等），视频的下载地址不会发给别的网站。</p>
      </section>

      <section class="region-unlock" aria-label="地區解鎖">
        <h2>地區解鎖</h2>
        <div class="region-select">
          <label><input type="radio" name="region-mode" value="off"><span>關閉</span></label>
          <label><input type="radio" name="region-mode" value="hkmt"><span>港澳台番劇</span></label>
          <label><input type="radio" name="region-mode" value="mainland"><span>大陸番劇</span></label>
        </div>
        <p class="region-scope-note">Region proxy scope：www.bilibili.com、api.bilibili.com。Chrome PAC 看不到 HTTPS 路徑；啟用後，這兩個整個 HTTPS host 都會經所選外部 Region proxy，包含 www 頁面資源及同一 host 上其他 API，不是 path-level routing。HTTPS CONNECT 會承載加密的 Cookie／請求內容；一般 TLS 下外部服務可見目標主機和連線資訊，無法讀取密文。其他 Bilibili 主機與媒體 CDN 仍直連。</p>
        <p id="region-status" class="region-status" role="status" aria-live="polite">尚未連接 Region Companion。</p>
      </section>

      <section class="takeover-select" aria-label="接管方式">
        <label><input type="radio" name="takeover" value="full"><span>全接管</span></label>
        <label><input type="radio" name="takeover" value="compat"><span>兼容模式</span></label>
      </section>
      <p class="takeover-note">Safari 用户建议使用兼容模式。<br>全接管：视频由插件自己来放，下载和缓冲都由插件安排，速度最快。<br>兼容模式：当遇到播放问题或设置不生效时，尝试使用兼容模式。</p>

      <section class="controls">
        <div class="control-title">
          <label for="concurrency">线程加载数</label>
          <output id="thread-value" for="concurrency">8</output>
        </div>
        <div class="auto-row">
          <label for="auto-concurrency">自动线程数<small>BTR将智能选择需要的线程数。</small></label>
          <label class="switch"><input id="auto-concurrency" type="checkbox" aria-label="自动线程数"><span></span></label>
        </div>
        <div class="slider">
          <div id="slider-fill" class="slider-fill" aria-hidden="true"></div>
          <input id="concurrency" type="range" min="0" max="5" step="1" value="1" aria-label="线程加载数" aria-valuetext="8">
        </div>
        <div class="scale" aria-hidden="true">
          <span>4</span><span>8</span><span>16</span><span>32</span><span>64</span><span>128</span>
        </div>
      </section>

      <section class="notice-controls" aria-label="提示设置">
        <div class="notice-row"><label for="live-enabled">直播加速（实验性）</label><label class="switch"><input id="live-enabled" type="checkbox" aria-label="直播加速（实验性）"><span></span></label></div>
        <div class="notice-row" id="nova-takeover-row"><span>NOVA 接管（實驗）</span><span class="switch"><input id="nova-takeover" type="checkbox" aria-label="NOVA 接管（實驗）"><span></span></span></div>
        <div id="nova-takeover-status" style="margin-top:6px;color:#8b93a5;font-size:11px;line-height:1.5"></div>
        <div class="notice-row"><label for="error-notices">显示错误</label><label class="switch"><input id="error-notices" type="checkbox" aria-label="显示错误"><span></span></label></div>
        <div class="notice-row"><label for="debug-notices">Debug 模式</label><label class="switch"><input id="debug-notices" type="checkbox" aria-label="Debug 模式"><span></span></label></div>
        <div class="notice-row"><label for="floating-button">悬浮按钮</label><label class="switch"><input id="floating-button" type="checkbox" aria-label="悬浮按钮"><span></span></label></div>
        <fieldset id="debug-filters" class="debug-filters" hidden>
          <legend>显示哪些 Debug 消息</legend>
          <div class="debug-filter-actions"><button id="debug-select-all" type="button">全选</button><button id="debug-select-none" type="button">全不选</button></div>
          <div class="debug-filter-options">
            <label><input type="checkbox" data-debug-category="takeover">接管与切换</label>
            <label><input type="checkbox" data-debug-category="playback">播放与暂停</label>
            <label><input type="checkbox" data-debug-category="download">下载线程</label>
            <label><input type="checkbox" data-debug-category="buffer">缓冲与跳转</label>
            <label><input type="checkbox" data-debug-category="settings">设置变化</label>
            <label><input type="checkbox" data-debug-category="other">其他日志</label>
          </div>
          <div class="debug-copy">
            <button id="debug-copy" type="button">复制诊断 JSON</button>
            <span id="debug-copy-status" class="debug-copy-status" role="status"></span>
          </div>
          <p class="debug-copy-note">反馈问题时复制这份 JSON。媒体 URL、签名、Cookie 和 token 会被移除。</p>
          <textarea id="debug-copy-text" class="debug-copy-text" readonly hidden aria-label="诊断信息"></textarea>
        </fieldset>
      </section>

      <section class="current-threads" aria-live="polite">
        <span>目前总线程</span>
        <b id="active-count">0</b>
      </section>
    </main>`;

  const PANEL_CSS = `
    * { box-sizing: border-box; }
    .btr-backdrop { position: fixed; inset: 0; background: rgba(0, 0, 0, .35); }
    .btr-popup { position: fixed; top: 72px; right: 24px; width: 320px; max-width: calc(100vw - 32px); max-height: calc(100vh - 96px); overflow: auto; border: 1px solid #30343d; border-radius: 12px; box-shadow: 0 12px 40px rgba(0, 0, 0, .45); color-scheme: dark; font-family: Inter, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; background: #17191f; color: #f5f7fb; font-size: 14px; line-height: normal; text-align: left; }
    main { padding: 18px 16px; }
    header { display: grid; grid-template-columns: 42px 1fr auto; align-items: center; gap: 11px; margin-bottom: 22px; }
    .logo { display: grid; place-items: center; width: 42px; height: 42px; border-radius: 8px; color: #fff; font-size: 23px; font-weight: 800; background: #fb7299; }
    h1 { margin: 0; font-size: 17px; letter-spacing: .2px; }
    .title { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .github-link { display: grid; flex: none; place-items: center; width: 26px; height: 26px; border-radius: 6px; color: #949baa; transition: color 160ms ease, background 160ms ease; }
    .github-link:hover { color: #fff; background: #292d35; }
    .github-link:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .github-link svg { width: 18px; height: 18px; }
    .switch { position: relative; width: 42px; height: 24px; }
    .switch input { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
    .switch span { position: absolute; inset: 0; border-radius: 999px; background: #313a4c; cursor: pointer; transition: 160ms ease; }
    .switch span::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: 160ms ease; }
    .switch input:checked + span { background: #fb7299; }
    .switch input:checked + span::after { transform: translateX(18px); }
    .switch input:focus-visible + span { outline: 2px solid #fff; outline-offset: 3px; }
    .mode-select { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1px; margin-bottom: 12px; overflow: hidden; border: 1px solid #30343d; border-radius: 8px; background: #30343d; }
    .mode-select label { position: relative; }
    .mode-select input { position: absolute; opacity: 0; }
    .mode-select span { display: block; padding: 10px 6px; color: #949baa; background: #20232a; font-size: 12px; text-align: center; cursor: pointer; }
    .mode-select input:checked + span { color: #fff; background: #fb7299; }
    .mode-select input:focus-visible + span { outline: 2px solid #fff; outline-offset: -3px; }
    .region-unlock { margin: 0 0 12px; padding: 12px; border: 1px solid #30343d; border-radius: 8px; background: #20232a; }
    .region-unlock h2 { margin: 0 0 8px; color: #c9ced9; font-size: 13px; font-weight: 600; }
    .region-select { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1px; overflow: hidden; border: 1px solid #30343d; border-radius: 7px; background: #30343d; }
    .region-select label { position: relative; }
    .region-select input { position: absolute; opacity: 0; }
    .region-select span { display: block; padding: 9px 4px; color: #949baa; background: #17191f; font-size: 11px; text-align: center; cursor: pointer; }
    .region-select input:checked + span { color: #fff; background: #fb7299; }
    .region-select input:focus-visible + span { outline: 2px solid #fff; outline-offset: -3px; }
    .region-scope-note { margin: 8px 1px 0; color: #e3b370; font-size: 11px; line-height: 1.5; }
    .region-status { min-height: 30px; margin: 8px 1px 0; color: #929aaa; font-size: 11px; line-height: 1.5; white-space: pre-line; }
    .takeover-select { display: grid; grid-template-columns: repeat(2, 1fr); gap: 1px; margin-bottom: 8px; overflow: hidden; border: 1px solid #30343d; border-radius: 8px; background: #30343d; }
    .takeover-select label { position: relative; }
    .takeover-select input { position: absolute; opacity: 0; }
    .takeover-select span { display: block; padding: 10px 6px; color: #949baa; background: #20232a; font-size: 12px; text-align: center; cursor: pointer; }
    .takeover-select input:checked + span { color: #fff; background: #fb7299; }
    .takeover-select input:focus-visible + span { outline: 2px solid #fff; outline-offset: -3px; }
    .takeover-note { margin: 0 0 12px; padding: 0 2px; color: #7f8797; font-size: 11px; line-height: 1.6; }
    .custom-hosts { margin-bottom: 12px; padding: 14px 16px; border: 1px solid #30343d; border-radius: 8px; background: #20232a; }
    .custom-hosts[hidden] { display: none; }
    .custom-head { display: flex; align-items: center; justify-content: space-between; color: #c9ced9; font-size: 13px; }
    .custom-head b { min-width: 28px; padding: 2px 8px; border-radius: 5px; background: #fb7299; color: #fff; font-size: 12px; text-align: center; }
    .custom-note { margin: 8px 0 0; color: #7f8797; font-size: 11px; line-height: 1.6; }
    .custom-note[hidden] { display: none; }
    .host-group { min-width: 0; margin: 12px 0 0; padding: 10px 0 0; border: 0; border-top: 1px solid #343943; }
    .host-group legend { padding: 0 0 4px; color: #c9ced9; font-size: 12px; }
    .host-option { display: flex; align-items: center; gap: 7px; margin-top: 7px; color: #c9ced9; font-size: 11px; overflow-wrap: anywhere; cursor: pointer; }
    .host-option input { flex: none; width: 14px; height: 14px; margin: 0; accent-color: #fb7299; cursor: pointer; }
    .manual-host { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 7px; color: #c9ced9; font-size: 11px; overflow-wrap: anywhere; }
    .manual-host button { flex: none; width: 22px; height: 22px; padding: 0; border: 1px solid #444b57; border-radius: 4px; background: #292d35; color: #d9dee8; font: inherit; line-height: 20px; cursor: pointer; }
    .host-form { display: flex; gap: 6px; margin-top: 10px; }
    .host-form input { flex: 1; min-width: 0; padding: 6px 8px; border: 1px solid #444b57; border-radius: 5px; background: #17191f; color: #f5f7fb; font: inherit; font-size: 12px; }
    .host-form button { flex: none; padding: 6px 10px; border: 0; border-radius: 5px; background: #fb7299; color: #fff; font: inherit; font-size: 12px; cursor: pointer; }
    .host-error { min-height: 0; margin: 6px 0 0; color: #f28b85; font-size: 11px; }
    .host-error:empty { display: none; }
    .host-form input:focus-visible, .host-form button:focus-visible, .manual-host button:focus-visible, .host-option input:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .controls { padding: 16px; border: 1px solid #30343d; border-radius: 8px; background: #20232a; }
    .control-title { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
    .control-title label { color: #c9ced9; font-size: 13px; }
    .auto-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
    .auto-row > label:first-child { display: flex; flex-direction: column; gap: 2px; color: #c9ced9; font-size: 13px; }
    .auto-row small { color: #8a93a6; font-size: 11px; }
    .controls.auto .slider, .controls.auto .scale { opacity: 0.4; pointer-events: none; }
    output { min-width: 42px; padding: 4px 8px; border-radius: 5px; color: #fff; background: #fb7299; font-size: 13px; font-weight: 700; text-align: center; }
    .slider { position: relative; width: 100%; height: 18px; border-radius: 9px; background: #3a3e47; }
    .slider-fill { position: absolute; top: 0; bottom: 0; left: 0; width: 60%; border-radius: 9px; background: #fb7299; pointer-events: none; }
    input[type="range"] { position: absolute; inset: 0; width: 100%; height: 18px; margin: 0; appearance: none; -webkit-appearance: none; border: 0; outline: 0; background: transparent; cursor: pointer; }
    input[type="range"]::-webkit-slider-runnable-track { height: 18px; background: transparent; }
    input[type="range"]::-webkit-slider-thumb { width: 24px; height: 24px; margin-top: -3px; appearance: none; -webkit-appearance: none; border: 2px solid #fff; border-radius: 50%; background: #fff; }
    input[type="range"]:focus-visible::-webkit-slider-thumb { border-color: #fb7299; }
    .scale { display: flex; justify-content: space-between; margin-top: 5px; color: #7f8797; font-size: 10px; }
    .scale span { width: 24px; text-align: center; }
    .scale span:first-child { text-align: left; }
    .scale span:last-child { text-align: right; }
    .notice-controls { margin-top: 12px; padding: 14px 16px; border: 1px solid #30343d; border-radius: 8px; background: #20232a; }
    .notice-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: #c9ced9; font-size: 13px; }
    .notice-row .switch { flex: none; }
    .notice-row + .notice-row { margin-top: 14px; }
    .debug-filters { min-width: 0; margin: 16px 0 0; padding: 12px 0 0; border: 0; border-top: 1px solid #343943; }
    .debug-filters[hidden] { display: none; }
    .debug-filters legend { padding: 0 0 4px; color: #c9ced9; font-size: 12px; }
    .debug-filter-actions { display: flex; gap: 8px; margin-bottom: 12px; }
    .debug-filter-actions button { padding: 4px 8px; border: 1px solid #444b57; border-radius: 4px; background: #292d35; color: #d9dee8; font: inherit; font-size: 11px; cursor: pointer; }
    .debug-filter-actions button:hover, .manual-host button:hover { border-color: #fb7299; }
    .debug-filter-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 8px; }
    .debug-filter-options label { display: flex; align-items: center; gap: 7px; color: #c9ced9; font-size: 12px; cursor: pointer; }
    .debug-filter-options input { flex: none; width: 15px; height: 15px; margin: 0; accent-color: #fb7299; cursor: pointer; }
    .debug-filter-actions button:focus-visible, .debug-filter-options input:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
    .debug-copy { display: flex; align-items: center; gap: 10px; margin-top: 16px; }
    .debug-copy button { padding: 6px 12px; border: 1px solid #fb7299; border-radius: 6px; background: #292d35; color: #fff; font: inherit; font-size: 12px; cursor: pointer; }
    .debug-copy button:hover { background: #fb7299; }
    .debug-copy button:focus-visible { outline: 2px solid #fff; outline-offset: 3px; }
    .debug-copy-status { color: #9fd9a8; font-size: 12px; }
    .debug-copy-status.failed { color: #f28b85; }
    .debug-copy-note { margin: 8px 0 0; color: #949baa; font-size: 11px; line-height: 1.5; }
    .debug-copy-text { width: 100%; height: 120px; margin-top: 8px; padding: 6px; border: 1px solid #444b57; border-radius: 6px; background: #20232a; color: #d9dee8; font: 11px/1.4 Consolas, monospace; resize: vertical; }
    .debug-copy-text[hidden] { display: none; }
    .current-threads { display: flex; align-items: center; justify-content: space-between; margin-top: 12px; padding: 16px; border: 1px solid #30343d; border-radius: 8px; background: #20232a; color: #c9ced9; font-size: 13px; }
    .current-threads b { color: #fff; font-size: 20px; font-variant-numeric: tabular-nums; }
    .btr-close { position: sticky; bottom: 12px; display: block; width: calc(100% - 32px); margin: 0 16px 16px; padding: 8px; border: 1px solid #444b57; border-radius: 6px; background: #292d35; color: #d9dee8; font: inherit; font-size: 13px; cursor: pointer; box-shadow: 0 -6px 12px #17191f; }
    .btr-close:hover { border-color: #fb7299; }
    .btr-close:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
  `;

  const LAUNCHER_CSS = `
    .btr-launcher { position: fixed; right: 76px; bottom: 116px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 50%; background: #fb7299; color: #fff; font: 700 13px/1 Inter, "PingFang SC", "Microsoft YaHei", system-ui, sans-serif; letter-spacing: .3px; cursor: grab; opacity: .6; touch-action: none; box-shadow: 0 4px 14px rgba(0, 0, 0, .25); transition: opacity 160ms ease, transform 160ms ease, left 180ms ease, right 180ms ease; }
    .btr-launcher:hover, .btr-launcher:focus-visible { opacity: 1; transform: scale(1.06); }
    .btr-launcher:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
    .btr-launcher.dragging { cursor: grabbing; opacity: 1; transform: scale(1.1); transition: opacity 160ms ease, transform 160ms ease; }
    @media (max-width: 700px) { .btr-launcher { width: 40px; height: 40px; font-size: 12px; } }
  `;

  let current = null;
  // bridge.js sends the stored settings when they load or change, and the page its stats.
  let latestSettings = null;
  let latestRegionStatus = { regionMode: "off", availability: false, health: "unavailable", controlOwnership: "unknown" };
  let pendingRegionMode = "";
  // The debug notices shown on this page, newest last, for the diagnostic copy.
  const noticeHistory = [];

  // Everything needed to look into a report, as text to paste into an issue. The page's own
  // reports already leave out download addresses and account data; any address that is left
  // is cut down to its host and path, so no signature or token goes along.
  function diagnostics() {
    const safely = (read) => { try { return read(); } catch (error) { return `读取失败：${String(error?.message || error)}`; } };
    const parse = (text) => { try { return JSON.parse(text); } catch (_error) { return text; } };
    const redact = (value) => {
      if (Array.isArray(value)) return value.map(redact);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item)]));
      if (typeof value !== "string") return value;
      return value
        .replace(/https?:\/\/[^\s"'<>]+/gi, "[media URL redacted]")
        .replace(/\b(cookie|token|authorization|signature|sign|auth|deadline|access[_-]?key)(\s*[=:]\s*)[^\s&,}"']+/gi, "$1$2[redacted]");
    };
    const result = {
      schema: "btr-diagnostics-v1",
      environment: {
        BTR: "0.7.3-experimental",
        scriptManager: document.documentElement?.getAttribute("data-btr-userscript-manager") || "unknown",
        browser: navigator.userAgent,
        page: `${location.origin}${location.pathname}`,
        at: new Date().toISOString(),
        language: navigator.language,
        viewport: `${root.innerWidth}x${root.innerHeight}`
      },
      settings: latestSettings || "settings not loaded"
    };
    const video = root.__biliThreadRipperDebug;
    if (typeof video?.report === "function") result.video = safely(() => parse(video.report()));
    const auto = root.__BILI_IDM_DOWNLOADER_FACTORY__?.autoConcurrency;
    if (typeof auto?.status === "function") result.autoConcurrency = safely(() => auto.status());
    // The live player often sits in a live.bilibili.com iframe, where its module runs.
    const liveModules = [root, ...[...document.querySelectorAll("iframe")].map((frame) => safely(() => frame.contentWindow))]
      .map((view) => safely(() => view?.__biliThreadRipperLiveDebug)).filter((api) => api && typeof api.getStats === "function");
    result.live = liveModules.map((api) => safely(() => ({ stats: api.getStats(), context: api.getContext?.() })));
    result.recentDebug = noticeHistory.length
      ? noticeHistory.map((item) => `${new Date(item.at).toISOString().slice(11, 19)} [${item.level}/${item.category}] ${item.title}${item.count > 1 ? ` ×${item.count}` : ""}${item.detail ? ` — ${item.detail}` : ""}`).join("\n")
      : "(no debug notices captured)";
    // Keep the export machine-readable and scrub complete URLs and common secret fields at
    // the boundary, including strings supplied by player errors or page debug messages.
    return JSON.stringify(redact(result), null, 2);
  }
  let latestStats = null;
  const post = (type, payload) => root.postMessage({ channel: CHANNEL, type, payload }, "*");

  function open() {
    if (current) return;
    // A modal <dialog> sits in the browser's top layer and is the only interactive part of
    // the page while it is open. A plain fixed layer can end up under the page's own
    // top-layer elements, or inside a part of the page made inert, and then clicks on it
    // land on whatever is beneath (issue #8).
    const dialog = document.createElement("dialog");
    dialog.id = DIALOG_ID;
    dialog.style.cssText = "all:initial!important;display:block!important;position:fixed!important;inset:0!important;width:100%!important;height:100%!important;max-width:none!important;max-height:none!important;margin:0!important;padding:0!important;border:0!important;background:transparent!important;overflow:visible!important;z-index:2147483646!important;";
    const dialogStyle = document.createElement("style");
    dialogStyle.textContent = `#${DIALOG_ID}::backdrop{background:transparent}`;
    const host = document.createElement("div");
    host.id = HOST_ID;
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;";
    dialog.append(dialogStyle, host);
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = PANEL_CSS;
    const backdrop = document.createElement("div");
    backdrop.className = "btr-backdrop";
    const panel = document.createElement("div");
    panel.className = "btr-popup";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", "线程撕裂者设置");
    panel.tabIndex = -1;
    panel.innerHTML = PANEL_HTML;
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "btr-close";
    closeButton.textContent = "关闭";
    panel.append(closeButton);
    shadow.append(style, backdrop, panel);

    const $ = (id) => shadow.getElementById(id);
    const enabled = $("enabled");
    const concurrency = $("concurrency");
    const autoConcurrency = $("auto-concurrency");
    const threadValue = $("thread-value");
    const sliderFill = $("slider-fill");
    const errorNotices = $("error-notices");
    const debugNotices = $("debug-notices");
    const liveEnabled = $("live-enabled");
    const floatingButton = $("floating-button");
    // NOVA 0.7.3: show the takeover switch's state; the manager handles the click itself.
    {
      const novaSwitch = $("nova-takeover");
      const novaStatus = $("nova-takeover-status");
      const novaView = typeof __btrNovaPanelView !== "undefined" ? __btrNovaPanelView : null;
      if (novaSwitch && novaStatus) {
        if (!novaView) {
          $("nova-takeover-row").style.display = "none";
          novaStatus.style.display = "none";
        } else {
          const showNova = () => {
            try {
              novaSwitch.checked = novaView.isOn();
              novaStatus.textContent = novaView.describe();
            } catch (_error) {}
          };
          showNova();
          novaSwitch.addEventListener("click", () => setTimeout(showNova, 0));
          const novaTimer = setInterval(() => {
            if (!novaSwitch.isConnected) clearInterval(novaTimer);
            else showNova();
          }, 1000);
        }
      }
    }
    const debugFilters = $("debug-filters");
    const debugCategoryInputs = [...shadow.querySelectorAll("[data-debug-category]")];
    const customSection = $("custom-hosts");
    const hostInput = $("host-input");
    const hostError = $("host-error");
    const activeCount = $("active-count");
    const regionStatus = $("region-status");
    let customHosts = [];

    const save = (update) => post("settings-update", update);

    function setSlider(threads) {
      const index = THREAD_OPTIONS.indexOf(Number(threads));
      const safe = index < 0 ? 1 : index;
      concurrency.value = String(safe);
      threadValue.value = String(THREAD_OPTIONS[safe]);
      concurrency.setAttribute("aria-valuetext", String(THREAD_OPTIONS[safe]));
      sliderFill.style.width = `${safe / (THREAD_OPTIONS.length - 1) * 100}%`;
    }

    function setMode(mode) {
      for (const radio of shadow.querySelectorAll('input[name="mode"]')) radio.checked = radio.value === mode;
      customSection.hidden = mode !== "custom";
    }

    function renderHosts() {
      $("custom-count").textContent = String(customHosts.length);
      $("custom-empty").hidden = customHosts.length > 0;
      const known = $("known-hosts");
      known.replaceChildren(...HOST_GROUPS.map(([title, hosts]) => {
        const group = document.createElement("fieldset");
        group.className = "host-group";
        const legend = document.createElement("legend");
        legend.textContent = title;
        group.append(legend, ...hosts.map((value) => {
          const label = document.createElement("label");
          label.className = "host-option";
          const input = document.createElement("input");
          input.type = "checkbox";
          input.value = value;
          input.checked = customHosts.includes(value);
          const text = document.createElement("span");
          text.textContent = value;
          label.append(input, text);
          return label;
        }));
        return group;
      }));
      $("manual-hosts").replaceChildren(...customHosts.filter((value) => !KNOWN_HOSTS.includes(value)).map((value) => {
        const row = document.createElement("div");
        row.className = "manual-host";
        const text = document.createElement("span");
        text.textContent = value;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.remove = value;
        remove.textContent = "×";
        remove.setAttribute("aria-label", `删除 ${value}`);
        row.append(text, remove);
        return row;
      }));
    }

    function setCustomHosts(next) {
      customHosts = next;
      renderHosts();
      save({ customHosts });
    }

    function render(settings) {
      enabled.checked = settings.enabled;
      for (const radio of shadow.querySelectorAll('input[name="takeover"]')) radio.checked = radio.value === settings.takeover;
      setSlider(settings.concurrency);
      autoConcurrency.checked = settings.autoConcurrency === true;
      concurrency.disabled = autoConcurrency.checked;
      concurrency.closest(".controls").classList.toggle("auto", autoConcurrency.checked);
      setMode(settings.mode);
      customHosts = settings.customHosts;
      renderHosts();
      liveEnabled.checked = settings.liveEnabled !== false;
      floatingButton.checked = settings.floatingButton !== false;
      errorNotices.checked = settings.errorNotices;
      debugNotices.checked = settings.debugNotices;
      debugFilters.hidden = !settings.debugNotices;
      for (const input of debugCategoryInputs) input.checked = settings.debugCategories[input.dataset.debugCategory] !== false;
    }

    function renderRegion(status = latestRegionStatus) {
      const displayMode = REGION_MODES.includes(pendingRegionMode) ? pendingRegionMode : status.regionMode;
      for (const radio of shadow.querySelectorAll('input[name="region-mode"]')) radio.checked = radio.value === displayMode;
      const modeName = { off: "已關閉", hkmt: "港澳台番劇", mainland: "大陸番劇" }[displayMode] || "已關閉";
      const proxyControlName = { owned: "已接管", released: "未接管", conflict: "Conflict", lost: "控制權已失", unknown: "未知" }[status.controlOwnership] || "未知";
      const routeName = status.regionMode === "off" ? "Off"
        : { unverified: "Unverified", healthy: "Healthy", degraded: "Degraded", unavailable: "Unavailable" }[status.health] || "Unavailable";
      const companionName = status.availability ? "正常" : "不可用";
      const contentState = latestStats?.regionContent?.state || (displayMode === "off" ? "OFF" : "UNVERIFIED");
      const contentNames = {
        OFF: "已關閉", UNVERIFIED: "尚未驗證", DISCOVERING: "正在辨識內容", RESOLVING_METADATA: "正在讀取影片資訊",
        FETCHING_PLAYINFO: "正在取得播放資訊", VALIDATING: "正在驗證播放資訊", UNLOCKED: "已取得可播放資訊",
        GEO_BLOCKED: "目前內容仍受地區限制", REMOVED_OR_UNAVAILABLE: "原始內容不可用，無法確認為地域限制",
        LOGIN_REQUIRED: "需要登入", ENTITLEMENT_REQUIRED: "需要會員權限", PROXY_UNAVAILABLE: "Region proxy 不可用",
        CONTROL_CONFLICT: "Proxy 控制權衝突", NETWORK_ERROR: "Region 網路請求失敗", API_ERROR: "Bilibili API 回應錯誤",
        INVALID_IDENTITY: "無法辨識目前內容", PLAYINFO_EMPTY: "沒有可播放的播放資訊", BOOTSTRAP_FAILED: "Region 播放器啟動失敗",
        UNSUPPORTED_PGC: "此 Bangumi 路徑目前未支援獨立 bootstrap"
      };
      const contentName = contentNames[contentState] || "尚未驗證";
      regionStatus.textContent = pendingRegionMode
        ? `正在套用 ${modeName}…`
        : `${modeName}\nCompanion：${companionName} · Proxy 控制：${proxyControlName}\nRegion 路由：${routeName} · 目前影片：${contentName}`;
    }

    const saveDebugCategories = () => save({ debugCategories: Object.fromEntries(debugCategoryInputs.map((input) => [input.dataset.debugCategory, input.checked])) });
    enabled.addEventListener("change", () => save({ enabled: enabled.checked }));
    liveEnabled.addEventListener("change", () => save({ liveEnabled: liveEnabled.checked }));
    floatingButton.addEventListener("change", () => save({ floatingButton: floatingButton.checked }));
    concurrency.addEventListener("input", () => {
      const threads = THREAD_OPTIONS[Number(concurrency.value)];
      setSlider(threads);
      save({ concurrency: threads });
    });
    autoConcurrency.addEventListener("change", () => save({ autoConcurrency: autoConcurrency.checked }));
    for (const radio of shadow.querySelectorAll('input[name="mode"]')) {
      radio.addEventListener("change", () => {
        if (!radio.checked) return;
        setMode(radio.value);
        save({ mode: radio.value });
      });
    }
    for (const radio of shadow.querySelectorAll('input[name="takeover"]')) {
      radio.addEventListener("change", () => { if (radio.checked) save({ takeover: radio.value }); });
    }
    for (const radio of shadow.querySelectorAll('input[name="region-mode"]')) {
      radio.addEventListener("change", () => {
        if (radio.checked && REGION_MODES.includes(radio.value)) post("region-set", { regionMode: radio.value });
      });
    }
    $("known-hosts").addEventListener("change", (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !KNOWN_HOSTS.includes(input.value)) return;
      if (input.checked && customHosts.length >= MAX_CUSTOM_HOSTS) {
        input.checked = false;
        hostError.textContent = `最多选 ${MAX_CUSTOM_HOSTS} 个服务器。`;
        return;
      }
      hostError.textContent = "";
      setCustomHosts(input.checked ? [...customHosts.filter((value) => value !== input.value), input.value] : customHosts.filter((value) => value !== input.value));
    });
    $("manual-hosts").addEventListener("click", (event) => {
      const value = event.target instanceof HTMLElement ? event.target.dataset.remove : "";
      if (value) setCustomHosts(customHosts.filter((item) => item !== value));
    });
    $("host-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = core.normalizeCdnHost(hostInput.value);
      if (!value) hostError.textContent = "这不是 B 站的视频服务器地址。";
      else if (customHosts.includes(value)) hostError.textContent = "这个服务器已经在列表里了。";
      else if (customHosts.length >= MAX_CUSTOM_HOSTS) hostError.textContent = `最多选 ${MAX_CUSTOM_HOSTS} 个服务器。`;
      else {
        hostError.textContent = "";
        hostInput.value = "";
        setCustomHosts([...customHosts, value]);
      }
    });
    errorNotices.addEventListener("change", () => save({ errorNotices: errorNotices.checked }));
    debugNotices.addEventListener("change", () => {
      debugFilters.hidden = !debugNotices.checked;
      save({ debugNotices: debugNotices.checked });
    });
    for (const input of debugCategoryInputs) input.addEventListener("change", saveDebugCategories);
    $("debug-select-all").addEventListener("click", () => { for (const input of debugCategoryInputs) input.checked = true; saveDebugCategories(); });
    $("debug-select-none").addEventListener("click", () => { for (const input of debugCategoryInputs) input.checked = false; saveDebugCategories(); });
    const copyStatus = $("debug-copy-status");
    const copyText = $("debug-copy-text");
    let copyStatusTimer = null;
    $("debug-copy").addEventListener("click", async () => {
      const text = diagnostics();
      let copied = false;
      try { await navigator.clipboard.writeText(text); copied = true; } catch (_error) {}
      if (!copied) {
        // Without the clipboard API (or its permission): select the text for the viewer.
        copyText.hidden = false;
        copyText.value = text;
        copyText.focus();
        copyText.select();
        try { copied = document.execCommand("copy"); } catch (_error) {}
      }
      copyStatus.classList.toggle("failed", !copied);
      copyStatus.textContent = copied ? "已复制" : "没能自动复制，请手动复制下面的内容";
      clearTimeout(copyStatusTimer);
      if (copied) copyStatusTimer = setTimeout(() => { copyStatus.textContent = ""; }, 2500);
    });

    // Keys typed into the panel belong to it. The shadow root hides the input from the page,
    // so the player's shortcuts (space, F, arrows) would otherwise react to them.
    const keepKeys = (event) => { if (event.key !== "Escape") event.stopPropagation(); };
    for (const type of ["keydown", "keyup", "keypress"]) panel.addEventListener(type, keepKeys);

    // The live thread count: asking for stats makes the page send fresh ones.
    const refresh = () => {
      activeCount.textContent = String(Math.max(0, Math.trunc(Number(latestStats?.activeThreads) || 0)));
      post("get-stats");
    };
    const timer = setInterval(refresh, 400);
    const onKey = (event) => { if (event.key === "Escape") close(); };
    const close = () => {
      if (current?.host !== host) return;
      current = null;
      clearInterval(timer);
      launcher?.apply();
      document.removeEventListener("keydown", onKey, true);
      dialog.remove();
    };
    // Changes made elsewhere (the gear menu, another tab) arrive as new settings.
    current = { host, close, render, renderRegion };
    launcher?.apply();
    backdrop.addEventListener("click", close);
    closeButton.addEventListener("click", close);
    document.addEventListener("keydown", onKey, true);
    // Esc on a modal dialog closes it natively; clean up the same way as the button.
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); close(); });
    (document.body || document.documentElement).append(dialog);
    try { dialog.showModal(); }
    catch (_error) { dialog.setAttribute("open", ""); }
    render(latestSettings || core.normalizeSettings({}));
    renderRegion();
    post("get-settings");
    post("region-get");
    refresh();
    panel.focus();
  }

  const toggle = () => (current ? current.close() : open());

  // The button in the corner of every bilibili page. The userscript manager's menu is not
  // obvious (and on the home page people do not find it at all), so the panel needs a way in
  // that is always visible.
  // It hides while the video is fullscreen and while the panel itself is open.
  const launcher = (() => {
    if (root.top !== root) return null;
    const MARGIN = 12;
    // How far a press has to travel before it counts as dragging rather than a click.
    const DRAG_SLOP = 4;
    // Let go this close to the left or right edge and it snaps flush to it; let go anywhere
    // else and it simply stays where it was put.
    const SNAP_MS = 72;
    let host = null;
    let button = null;
    let wanted = true;
    // Where the viewer left it, as shares of the window: 0 means stuck to the left edge, 1 to
    // the right edge, anything between is a free spot. null: never moved.
    let leftRatio = null;
    let topRatio = null;
    let dragging = null;

    // Bilibili fills the screen in two ways: the browser fullscreen API, and its own 网页全屏,
    // which only resizes the player inside the page. Rather than follow Bilibili class names,
    // this asks the picture itself: a video that covers the window is a video being watched
    // full screen, whichever way it got there.
    const fullscreen = () => {
      if (document.fullscreenElement || document.webkitFullscreenElement || document.webkitIsFullScreen) return true;
      const width = root.innerWidth, height = root.innerHeight;
      if (!width || !height) return false;
      for (const video of document.querySelectorAll("video")) {
        const box = video.getBoundingClientRect();
        if (box.width >= width * 0.92 && box.height >= height * 0.92) return true;
      }
      return false;
    };

    const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

    // Puts it back where it was left. Without a saved spot it sits where it always did: to the
    // left of Bilibili's own column of round buttons, near the bottom.
    function place() {
      if (!button) return;
      const size = button.offsetHeight || 44;
      const width = root.innerWidth || 0, height = root.innerHeight || 0;
      if (leftRatio === null || topRatio === null) {
        button.style.top = `${Math.round(Math.max(MARGIN, height - size - 116))}px`;
        button.style.right = "76px";
        button.style.left = "auto";
        button.style.bottom = "auto";
        return;
      }
      button.style.top = `${Math.round(clamp(topRatio * height, MARGIN, Math.max(MARGIN, height - size - MARGIN)))}px`;
      button.style.bottom = "auto";
      if (leftRatio >= 1) {
        button.style.right = `${MARGIN}px`;
        button.style.left = "auto";
        return;
      }
      button.style.left = `${Math.round(clamp(leftRatio * width, MARGIN, Math.max(MARGIN, width - size - MARGIN)))}px`;
      button.style.right = "auto";
    }

    function startDrag(event) {
      if (event.button !== undefined && event.button !== 0) return;
      const box = button.getBoundingClientRect();
      dragging = {
        pointerId: event.pointerId,
        grabX: event.clientX - box.left,
        grabY: event.clientY - box.top,
        fromX: event.clientX,
        fromY: event.clientY,
        moved: false
      };
      try { button.setPointerCapture(event.pointerId); } catch (_error) {}
    }

    function moveDrag(event) {
      if (!dragging || event.pointerId !== dragging.pointerId) return;
      if (!dragging.moved && Math.hypot(event.clientX - dragging.fromX, event.clientY - dragging.fromY) < DRAG_SLOP) return;
      dragging.moved = true;
      button.classList.add("dragging");
      const size = button.offsetHeight || 44;
      const width = root.innerWidth, height = root.innerHeight;
      // Kept as numbers: where it lands is decided from these, not from a fresh layout
      // read, which the browser is free to postpone until the pointer is already up.
      dragging.left = Math.round(clamp(event.clientX - dragging.grabX, MARGIN, width - size - MARGIN));
      dragging.top = Math.round(clamp(event.clientY - dragging.grabY, MARGIN, height - size - MARGIN));
      dragging.size = size;
      button.style.left = `${dragging.left}px`;
      button.style.top = `${dragging.top}px`;
      button.style.right = "auto";
      event.preventDefault();
    }

    function endDrag(event) {
      if (!dragging || event.pointerId !== dragging.pointerId) return;
      const { moved, left = 0, top = 0, size = 44 } = dragging;
      try { button.releasePointerCapture(dragging.pointerId); } catch (_error) {}
      dragging = null;
      button.classList.remove("dragging");
      if (!moved) return;
      // Dropped within reach of the left or right edge: snap flush to it, and remember the
      // edge rather than the pixel, so it stays there whatever the window size. Dropped
      // anywhere else: it stays exactly where it was put.
      const width = root.innerWidth || 1;
      if (left <= SNAP_MS) leftRatio = 0;
      else if (left + size >= width - SNAP_MS) leftRatio = 1;
      else leftRatio = clamp(left / width, 0, 1);
      topRatio = clamp(top / (root.innerHeight || 1), 0, 1);
      place();
      post("settings-update", { floatingButtonLeft: leftRatio, floatingButtonTop: topRatio });
    }

    function mount() {
      if (host?.isConnected) return;
      host = document.createElement("div");
      host.id = LAUNCHER_ID;
      host.style.cssText = "all:initial!important;position:fixed!important;right:0!important;bottom:0!important;width:0!important;height:0!important;z-index:2147483645!important;";
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = LAUNCHER_CSS;
      button = document.createElement("button");
      button.type = "button";
      button.className = "btr-launcher";
      button.title = "线程撕裂者设置（可以拖动）";
      button.setAttribute("aria-label", "线程撕裂者设置");
      button.textContent = "BTR";
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        // A drag that ended on the button itself must not also open the panel.
        if (button.dataset.dragged === "true") {
          button.dataset.dragged = "";
          return;
        }
        toggle();
      });
      button.addEventListener("pointerdown", startDrag);
      button.addEventListener("pointermove", moveDrag);
      for (const type of ["pointerup", "pointercancel"]) {
        button.addEventListener(type, (event) => {
          const moved = Boolean(dragging?.moved);
          endDrag(event);
          if (moved) button.dataset.dragged = "true";
        });
      }
      shadow.append(style, button);
      (document.body || document.documentElement).append(host);
      place();
    }

    function apply() {
      const show = wanted && !fullscreen() && !current;
      if (!show) {
        host?.remove();
        return;
      }
      mount();
      // Bilibili replaces large parts of the page when you navigate; put it back if it went.
      if (!host.isConnected) (document.body || document.documentElement).append(host);
      if (!dragging) place();
    }

    const update = (settings) => {
      wanted = settings?.floatingButton !== false;
      // null (never dragged) must stay null: Number(null) is 0, which would pin it to a corner.
      const ratio = (value) => (value != null && Number(value) >= 0 && Number(value) <= 1 ? Number(value) : null);
      leftRatio = ratio(settings?.floatingButtonLeft);
      topRatio = ratio(settings?.floatingButtonTop);
      apply();
    };
    for (const type of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(type, apply, true);
    root.addEventListener("resize", apply);
    // A page that swaps its body (the SPA navigations) drops the button with it.
    setInterval(apply, 2000);
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", apply, { once: true });
    // The button is on by default, so it is there before the stored settings arrive.
    apply();
    return { update, apply };
  })();

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.data?.channel !== CHANNEL) return;
    if (event.data.type === "settings") {
      latestSettings = core.normalizeSettings(event.data.payload);
      launcher?.update(latestSettings);
      current?.render(latestSettings);
    } else if (event.data.type === "region-state") {
      const input = event.data.payload || {};
      pendingRegionMode = "";
      latestRegionStatus = {
        regionMode: REGION_MODES.includes(input.regionMode) ? input.regionMode : "off",
        availability: input.availability === true,
        health: ["off", "unverified", "healthy", "degraded", "unavailable"].includes(input.health) ? input.health : "unavailable",
        controlOwnership: ["owned", "released", "conflict", "lost", "unknown"].includes(input.controlOwnership) ? input.controlOwnership : "unknown"
      };
      current?.renderRegion(latestRegionStatus);
    } else if (event.data.type === "region-pending") {
      const mode = event.data.payload?.regionMode;
      pendingRegionMode = REGION_MODES.includes(mode) ? mode : "";
      current?.renderRegion(latestRegionStatus);
    } else if (event.data.type === "stats") {
      latestStats = event.data.payload;
      current?.renderRegion(latestRegionStatus);
    } else if (event.data.type === "debug-notices") {
      for (const item of [].concat(event.data.payload || [])) {
        noticeHistory.push({ at: Number(item?.at) || Date.now(), level: String(item?.level || "info"), category: String(item?.category || "other"), title: String(item?.title || ""), detail: String(item?.detail || ""), count: Number(item?.count) || 1 });
        if (noticeHistory.length > 100) noticeHistory.shift();
      }
    } else if (event.data.type === "open-settings" && root.top === root) {
      // "自定义" in the gear menu.
      open();
    }
  });
  // The userscript manager's menu entry.
  document.addEventListener("btr-userscript-open-settings", () => { if (root.top === root) toggle(); });

  root.__BTR_SETTINGS_PANEL__ = Object.freeze({ open, close: () => current?.close(), toggle, isOpen: () => Boolean(current) });
})(globalThis);

/* src/page-hook.js */
(function installPageHook(root) {
  "use strict";

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const INSTALL_FLAG = "__biliThreadRipper0901Installed";
  const THREAD_OPTIONS = Object.freeze([4, 8, 16, 32, 64, 128]);
  const REGION_MODES = new Set(["off", "hkmt", "mainland"]);
  const STATE_LABELS = Object.freeze({ waiting: "正在等视频信息", loading: "正在准备播放", ready: "视频已经准备好了", buffering: "正在补充缓冲", ended: "视频播放完了", error: "播放器出错了", "native-fallback": "已经改回 B 站原来的连接", disabled: "加速已关闭" });
  const KIND_LABELS = Object.freeze({ video: "画面", audio: "声音", meta: "视频信息" });
  const SETTINGS_ID = "__bilibili_thread_ripper_native_settings__";
  const SETTINGS_STYLE_ID = "__bilibili_thread_ripper_native_settings_style__";
  if (root[INSTALL_FLAG]) return;
  // The userscript runs on every bilibili.com page. The video takeover belongs to the video
  // pages only: the live site has its
  // own module (live-hook.js), and elsewhere only the settings panel is wanted.
  const pageHost = root.location?.hostname || "";
  if (/(^|\.)bilibili\.com$/i.test(pageHost) && !/^(www|m)\.bilibili\.com$/i.test(pageHost)) return;

  const core = root.__BILI_RANGE_CORE__;
  const sessionTools = root.__BTR_REGION_SESSION__;
  const regionResolver = root.__BTR_REGION_RESOLVER__;
  const playerFactory = root.__BILI_NATIVE_MSE_PLAYER_FACTORY__;
  const fallbackPolicy = root.__BTR_FALLBACK_POLICY__;
  const breakerTools = root.__BTR_TAKEOVER_BREAKER__;
  const takeoverBreakers = breakerTools?.createTakeoverBreakerRegistry?.() || null;
  const notices = root.__BTR_RUNTIME_NOTICES__;
  if (!core || !playerFactory || typeof root.fetch !== "function") return;
  Object.defineProperty(root, INSTALL_FLAG, { value: true });

  const nativeFetch = root.fetch.bind(root);
  let settings = core.normalizeSettings({});
  let settingsLoaded = false;
  let regionState = { regionMode: "off", availability: false, health: "unavailable", controlOwnership: "unknown" };
  let regionPlaybackHint = null;
  let regionBootstrap = null;
  let regionBootstrapMount = null;
  let regionContent = {
    state: "OFF", resolverType: "", identity: null, generation: 0,
    lastErrorClass: "", bootstrapUsed: false, bootstrapReason: ""
  };
  let regionContentKey = "";
  let player = null;
  let playerRoute = "";
  // A CDN node that twice sends nothing is skipped until the page moves to another video.
  // Restarting the takeover for the same video keeps the list.
  let cdnBanRoute = "";
  const cdnBans = root.__BILI_CDN_RESOLVER_FACTORY__?.createBanList({
    onBan(host, _count, _error, kind) {
      if (kind === "address") notices?.log("已停用一个下载地址", "B 站给的一个下载地址一直被服务器拒绝，这个视频接下来改用其他地址。", "info", "", cdnBanRoute, "download");
      else notices?.log("已停用这个 CDN 节点", `${host} 两次没有返回任何数据，这个视频接下来不再使用它。`, "error", "", cdnBanRoute, "download");
    }
  }) || null;
  let playerContainer = null;
  let playerLifecycle = 0;
  let qualityPlayer = null;
  let syncedQuality = 0;
  let codecPlayer = null;
  let syncedCodec = "";
  let infoPanel = null;
  let infoPanelObserver = null;
  const lastHostByKind = { video: "", audio: "" };
  const recentBytes = [];
  let failedRoute = "";
  let regionBlockedRoute = "";
  let startingRoute = "";
  const generationScope = sessionTools?.createGenerationScope?.() || null;
  let routeGeneration = generationScope?.current || 0;
  let routeRequestController = null;
  let restartTimer = null;
  let nativeCoreWait = null;
  let publishTimer = null;
  let menuSyncTimer = null;
  let pendingPodSwitch = null;
  let trustedPodVideoKey = "";
  let takeoverFailureRoute = "";
  let takeoverFailureCount = 0;
  let takeoverFailureStartedAt = 0;
  let compatFallbackKey = "";
  const fallbackTransitions = [];
  let activeProbe = null;
  let breakerProbeTimer = null;
  let takeoverErrorSequence = 1;
  let autoRetakeTimer = null;
  let autoRetakeRoute = "";
  let autoRetakeCount = 0;
  let autoRetakeAt = 0;
  let transferSequence = 1;
  const transfers = new Map();

  function advanceRouteGeneration(reason = new DOMException("Playback generation replaced", "AbortError")) {
    cancelActiveProbe();
    regionBootstrap = null;
    routeGeneration = generationScope ? generationScope.advance(reason) : routeGeneration + 1;
    return routeGeneration;
  }

  function trackGenerationController(controller, generation = routeGeneration) {
    return generationScope?.track(controller, generation) || (() => {});
  }

  function generationIsCurrent(generation) {
    return generationScope ? generationScope.isCurrent(generation) : generation === routeGeneration;
  }
  // 自动线程数 lives in the downloader; its steps are reported here.
  const autoThreads = root.__BILI_IDM_DOWNLOADER_FACTORY__?.autoConcurrency || null;
  autoThreads?.subscribe(({ threads, previous, reason }) => {
    if (!settings.autoConcurrency) return;
    stats.autoThreads = threads;
    notices?.log(threads > previous ? "线程数加到 " + threads : "线程数退回 " + threads, `${previous} → ${threads}：${reason}。`, "info", "", undefined, "download");
    schedulePublish();
  });

  const stats = {
    version: "0.7.3-experimental",
    architecture: "bilibili-native-ui-progressive-mse-0.8-core",
    mode: settings.mode,
    regionMode: regionState.regionMode,
    regionAvailability: regionState.availability,
    regionHealth: regionState.health,
    regionControlOwnership: regionState.controlOwnership,
    contentRegionState: regionContent.state,
    regionContent: { ...regionContent },
    playerState: "waiting",
    quality: "",
    bufferedAhead: 0,
    acceleratedRequests: 0,
    acceleratedBytes: 0,
    parallelSubrequests: 0,
    activeThreads: 0,
    autoThreads: 0,
    totalSpeedBps: 0,
    threadSpeeds: [],
    discoveredCdns: 0,
    healthyCdns: 0,
    blockedCdns: 0,
    cdnHosts: [],
    lastHost: "",
    lastError: "",
    takeoverError: null
  };

  function safeRegionIdentity(identity) {
    if (!identity) return null;
    return {
      family: identity.family === "pgc" ? "pgc" : "ugc",
      bvid: String(identity.bvid || "").slice(0, 16),
      aid: Math.max(0, Number(identity.aid) || 0),
      cid: Math.max(0, Number(identity.cid) || 0),
      epId: Math.max(0, Number(identity.epId) || 0),
      seasonId: Math.max(0, Number(identity.seasonId) || 0),
      part: Math.max(0, Number(identity.part) || 0)
    };
  }

  function setRegionContent(state, identity, error = null, details = {}) {
    const errorClass = error ? regionResolver?.classifyFailure?.(error) || "API_ERROR" : "";
    regionContent = {
      state: String(state || "UNVERIFIED"),
      resolverType: String(details.resolverType === undefined ? regionContent.resolverType : details.resolverType || "").slice(0, 40),
      identity: safeRegionIdentity(identity === undefined ? regionContent.identity : identity),
      generation: routeGeneration,
      lastErrorClass: errorClass || (["GEO_BLOCKED", "REMOVED_OR_UNAVAILABLE", "LOGIN_REQUIRED", "ENTITLEMENT_REQUIRED", "PROXY_UNAVAILABLE", "CONTROL_CONFLICT", "NETWORK_ERROR", "API_ERROR", "INVALID_IDENTITY", "PLAYINFO_EMPTY", "BOOTSTRAP_FAILED"].includes(state) ? state
        : ["OFF", "UNVERIFIED", "DISCOVERING", "RESOLVING_METADATA", "FETCHING_PLAYINFO", "VALIDATING", "UNLOCKED"].includes(state) ? ""
          : regionContent.lastErrorClass || ""),
      bootstrapUsed: details.bootstrapUsed === undefined ? regionContent.bootstrapUsed : Boolean(details.bootstrapUsed),
      bootstrapReason: String(details.bootstrapReason === undefined ? regionContent.bootstrapReason : details.bootstrapReason || "").slice(0, 80)
    };
    if (identity !== undefined) regionContentKey = identity?.contentKey || "";
    stats.contentRegionState = regionContent.state;
    stats.regionContent = { ...regionContent, identity: regionContent.identity ? { ...regionContent.identity } : null };
    schedulePublish();
  }

  // What happened to the takeover on this page: each player keeps its own timeline, which is
  // gone once it is replaced, and that is exactly when a report is needed (a video that went
  // black and came back at another position). Positions and states only.
  const pageEvents = [];
  function remember(what, detail = "") {
    const video = player?.video || document.querySelector("#bilibili-player video, .bpx-player-container video");
    pageEvents.push({ at: Math.round(performance.now()), time: Math.round((Number(video?.currentTime) || 0) * 10) / 10, what, detail: String(detail).slice(0, 120) });
    if (pageEvents.length > 60) pageEvents.shift();
  }

  function clearTakeoverFailure() {
    takeoverFailureRoute = "";
    takeoverFailureCount = 0;
    takeoverFailureStartedAt = 0;
    stats.takeoverError = null;
  }

  function cancelActiveProbe(identityKey = "") {
    const probe = activeProbe;
    if (!probe || (identityKey && probe.identityKey !== identityKey)) return false;
    clearTimeout(probe.stabilityTimer);
    takeoverBreakers?.cancelProbe(probe.identityKey, probe.probeId);
    activeProbe = null;
    return true;
  }

  // Disabling, seeking, navigation, quality changes, and explicit retries release any
  // in-flight probe without turning its cancellation into a breaker failure.
  function clearTakeoverCircuit() {
    cancelActiveProbe();
  }

  function takeoverCircuitState(route) {
    return takeoverBreakers?.snapshot(route) || { state: "CLOSED", failures: 0, cooldownIndex: 0, retryAfterMs: 0, probeInFlight: false, lastDomain: "" };
  }

  function takeoverCircuitOpen(route) {
    return takeoverCircuitState(route).state === "OPEN";
  }

  function scheduleBreakerProbe(route) {
    const state = takeoverCircuitState(route);
    if (state.state !== "OPEN") return;
    clearTimeout(breakerProbeTimer);
    breakerProbeTimer = setTimeout(() => {
      breakerProbeTimer = null;
      if (routeIdentity()?.key === route && settings.enabled) restartPlayer(true);
    }, Math.max(50, state.retryAfterMs + 25));
  }

  function recordBreakerFailure(route, error, domain) {
    if (!takeoverBreakers) return takeoverCircuitState(route);
    const matchingProbe = activeProbe?.identityKey === route ? activeProbe : null;
    const result = takeoverBreakers.recordFailure(route, {
      domain,
      errorName: error?.name || "",
      probeId: matchingProbe?.probeId || ""
    });
    if (matchingProbe) {
      clearTimeout(matchingProbe.stabilityTimer);
      if (!result.counted) takeoverBreakers.cancelProbe(route, matchingProbe.probeId);
      activeProbe = null;
    }
    if (result.state === "OPEN") {
      clearTimeout(autoRetakeTimer);
      autoRetakeTimer = null;
      scheduleBreakerProbe(route);
      remember("takeover breaker open", `${domain} / ${result.retryAfterMs} ms`);
    }
    return result;
  }

  function acquireProbe(identity) {
    if (!takeoverBreakers) return { allowed: true, probeId: null, state: "CLOSED" };
    const ticket = takeoverBreakers.acquireProbe(identity.key);
    if (!ticket.allowed) return ticket;
    if (ticket.probeId) {
      if (activeProbe && activeProbe.identityKey !== identity.key) cancelActiveProbe();
      activeProbe = {
        identityKey: identity.key, probeId: ticket.probeId, created: false, mediaRange: false,
        ready: false, stableSince: 0, stabilityTimer: null
      };
    }
    return ticket;
  }

  function markProbeProgress(identityKey, phase) {
    const probe = activeProbe;
    if (!probe || probe.identityKey !== identityKey) return;
    if (!takeoverBreakers?.markProbe(identityKey, probe.probeId, phase)) return;
    probe[phase === "media-range" ? "mediaRange" : phase] = true;
    if (!probe.created || !probe.mediaRange || !probe.ready || probe.stabilityTimer) return;
    probe.stableSince = Date.now();
    probe.stabilityTimer = setTimeout(() => {
      if (activeProbe !== probe) return;
      const current = routeIdentity();
      const stableMs = Date.now() - probe.stableSince;
      if (current?.key === identityKey && playerRoute === identityKey && stats.playerState === "ready"
        && player?.isPlaybackReady?.() !== false
        && takeoverBreakers.probeSuccess(identityKey, probe.probeId, stableMs)) {
        activeProbe = null;
        remember("takeover breaker closed", "half-open probe stable");
        schedulePublish();
      } else {
        probe.stabilityTimer = null;
      }
    }, breakerTools?.PROBE_STABLE_MS || 5000);
  }

  function resetProbeStability(identityKey) {
    if (!activeProbe || activeProbe.identityKey !== identityKey) return;
    clearTimeout(activeProbe.stabilityTimer);
    activeProbe.stabilityTimer = null;
    activeProbe.ready = false;
  }

  function handleOpenBreaker(identity, route, container) {
    const state = takeoverCircuitState(route);
    if (state.state !== "OPEN") return false;
    failedRoute = route;
    const compatibilityKey = `${identity.videoPartKey}|${identity.regionMode}`;
    const compat = root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__;
    let compatible = false;
    try { compatible = state.lastDomain !== "transport" && identity.transportMode === "full" && Boolean(container && compat?.supports(container)); }
    catch (_error) {}
    if (compatible && compatFallbackKey !== compatibilityKey) {
      compatFallbackKey = compatibilityKey;
      const nextIdentity = routeIdentity();
      const cachedPlayinfo = routePlayinfo.get(route);
      if (cachedPlayinfo && nextIdentity) cachePlayinfo(nextIdentity, cachedPlayinfo, routeCids.get(route) || 0);
      fallbackTransitions.push({ at: Date.now(), video: identity.videoKey, part: identity.part, regionMode: identity.regionMode, from: "full", to: "compat", reason: "full-breaker-open" });
      if (fallbackTransitions.length > 16) fallbackTransitions.shift();
      remember("full to compat", "full-breaker-open");
      if (player) stopPlayer(true);
      failedRoute = "";
      clearTimeout(restartTimer);
      restartTimer = setTimeout(startPlayer, 50);
    } else {
      if (player) stopPlayer(true);
      stats.playerState = "native-fallback";
      stats.lastError = "此傳輸模式暫停自動接管，稍後將進行單一探測。";
      schedulePublish();
    }
    scheduleBreakerProbe(route);
    return true;
  }

  function tryFullToCompat(route, error, failureDomain, identity, container) {
    if (!identity || identity.transportMode !== "full") return false;
    const compatibilityKey = `${identity.videoPartKey}|${identity.regionMode}`;
    const compat = root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__;
    let compatAvailable = false;
    try { compatAvailable = Boolean(container && compat?.supports(container)); } catch (_error) {}
    if (!fallbackPolicy?.shouldDowngradeToCompat({
      transportMode: identity.transportMode,
      failureDomain,
      compatAvailable,
      alreadyUsed: compatFallbackKey === compatibilityKey
    })) return false;

    compatFallbackKey = compatibilityKey;
    const nextIdentity = routeIdentity();
    const cachedPlayinfo = routePlayinfo.get(route);
    if (cachedPlayinfo && nextIdentity) cachePlayinfo(nextIdentity, cachedPlayinfo, routeCids.get(route) || 0);
    const reasonCode = failureDomain === "integration" ? "integration-failure" : "mse-failure";
    fallbackTransitions.push({ at: Date.now(), video: identity.videoKey, part: identity.part, regionMode: identity.regionMode, from: "full", to: "compat", reason: reasonCode });
    if (fallbackTransitions.length > 16) fallbackTransitions.shift();
    remember("full to compat", reasonCode);
    notices?.log("全接管已切換為兼容模式", "MSE / SourceBuffer 整合發生錯誤，已讓 B 站原生播放器接回解碼與緩衝；下載加速仍使用共用線路與排程。", "info", "", route, "playback");
    clearTimeout(autoRetakeTimer);
    autoRetakeTimer = null;
    setTimeout(() => {
      const currentIdentity = routeIdentity();
      if (!settings.enabled || !currentIdentity || `${currentIdentity.videoPartKey}|${currentIdentity.regionMode}` !== compatibilityKey
        || compatFallbackKey !== compatibilityKey) return;
      advanceRouteGeneration(new DOMException("MSE handed off to compatibility transport", "AbortError"));
      if (player) stopPlayer(true);
      failedRoute = "";
      stats.playerState = "waiting";
      stats.lastError = "";
      publish();
      clearTimeout(restartTimer);
      restartTimer = setTimeout(startPlayer, 250);
    }, 0);
    return true;
  }

  function recordTakeoverFailure(route, stage, error, fatal = false) {
    const message = String(error?.message || error || "未知接管错误").slice(0, 180);
    const stageLabel = { playinfo: "读取视频信息", mse: "播放视频", transport: "加速下载", create: "启动播放器", "playinfo-update": "更新播放信息", quality: "切换清晰度" }[stage] || "接管视频";
    notices?.log("没能接管这个视频", `${stageLabel}时出了问题。\n${message}`, "error", "", route, "takeover");
    const now = Date.now();
    if (takeoverFailureRoute !== route) {
      takeoverFailureRoute = route;
      takeoverFailureCount = 0;
      takeoverFailureStartedAt = now;
      stats.takeoverError = null;
    }
    takeoverFailureCount += 1;
    stats.lastError = message;
    const statusMatch = /HTTP\s+(\d{3})/i.exec(message);
    const status = Number(statusMatch?.[1]) || 0;
    const permanentClientError = status >= 400 && status < 500 && ![408, 425, 429].includes(status);
    const shouldExpose = fatal || permanentClientError || takeoverFailureCount >= 2 || now - takeoverFailureStartedAt >= 8000;
    if (shouldExpose || stats.takeoverError?.route === route) {
      const previous = stats.takeoverError;
      stats.playerState = "error";
      stats.takeoverError = {
        id: previous?.route === route && previous?.stage === stage && previous?.message === message
          ? previous.id
          : takeoverErrorSequence++,
        at: now,
        route,
        stage: String(stage || "unknown").slice(0, 32),
        message,
        retryCount: takeoverFailureCount
      };
    }
    publish();
  }

  // A failed download used to leave the video on Bilibili's own connection until the page
  // changed. Most such failures are one slow CDN reply, so the takeover is tried again a few
  // times with a growing pause.
  function scheduleAutoRetake(route) {
    if (takeoverCircuitOpen(route)) {
      scheduleBreakerProbe(route);
      return;
    }
    const now = Date.now();
    if (autoRetakeRoute !== route || now - autoRetakeAt > 120000) {
      autoRetakeRoute = route;
      autoRetakeCount = 0;
    }
    if (autoRetakeCount >= 3) return;
    autoRetakeCount += 1;
    autoRetakeAt = now;
    const attempt = autoRetakeCount;
    clearTimeout(autoRetakeTimer);
    autoRetakeTimer = setTimeout(() => {
      autoRetakeTimer = null;
      if (!settings.enabled || player || failedRoute !== route || routeIdentity()?.key !== route) return;
      notices?.log("正在自动重新接管", `刚才的下载出了问题，现在重新接管这个视频（第 ${attempt} 次）。`, "info", "", route, "takeover");
      failedRoute = "";
      restartPlayer(true);
    }, 4000 * (2 ** (attempt - 1)));
  }

  function transferSpeed(item, now) {
    if (item.state !== "active" || !item.lastByteAt || now - item.lastByteAt > 1800) return 0;
    return item.bps || 0;
  }

  function updateTransferStats() {
    const now = Date.now();
    for (const [id, item] of transfers) {
      if (item.state !== "active" && item.expiresAt <= now) transfers.delete(id);
    }
    const all = Array.from(transfers.values());
    const active = all.filter((item) => item.state === "active");
    const recent = all.filter((item) => item.state !== "active").sort((a, b) => b.id - a.id).slice(0, 24);
    stats.activeThreads = active.length;
    stats.totalSpeedBps = Math.round(active.reduce((sum, item) => sum + transferSpeed(item, now), 0));
    stats.threadSpeeds = active.concat(recent).sort((a, b) => a.id - b.id).slice(-512).map((item) => ({
      id: item.id,
      label: `${item.kind === "video" ? "V" : item.kind === "audio" ? "A" : "M"}${String(item.id).padStart(2, "0")}`,
      kind: item.kind,
      loaded: item.loaded,
      totalBytes: item.totalBytes,
      bps: Math.round(transferSpeed(item, now) || item.finalBps || 0),
      state: item.state,
      host: item.host
    }));
  }

  function publish() {
    clearTimeout(publishTimer);
    publishTimer = null;
    updateTransferStats();
    root.postMessage({ channel: CHANNEL, type: "stats", payload: { ...stats } }, "*");
  }

  function schedulePublish() {
    if (publishTimer) return;
    publishTimer = setTimeout(publish, 120);
  }

  function onTransfer(event) {
    if (event?.phase === "start") {
      const id = transferSequence++;
      const now = Date.now();
      let host = "";
      try { host = new URL(event.url).hostname; } catch (_error) {}
      if (settings.debugNotices && settings.debugCategories?.download !== false) notices?.log("开始下载一小段数据", `第 ${id} 条线程正在下载${KIND_LABELS[event.kind] || "画面"}。\n下载节点：${host}`, "info", `range-start-${event.kind}`, undefined, "download");
      const kind = ["video", "audio", "meta"].includes(event.kind) ? event.kind : "video";
      transfers.set(id, {
        id,
        kind,
        host,
        loaded: 0,
        totalBytes: Math.max(0, Number(event.totalBytes) || 0),
        startedAt: now,
        sampleAt: now,
        sampleBytes: 0,
        lastByteAt: 0,
        bps: 0,
        finalBps: 0,
        state: "active",
        expiresAt: Infinity
      });
      stats.lastHost = host;
      if (host) lastHostByKind[event.kind === "audio" ? "audio" : "video"] = host;
      trackBusy(kind, now);
      // One segment starts and ends dozens of transfers within the same moment. Publishing
      // each of them at once posted the whole thread list every time.
      schedulePublish();
      return id;
    }
    const item = transfers.get(Number(event?.id));
    if (!item || item.state !== "active") return event?.id;
    const now = Date.now();
    if ((settings.debugNotices && settings.debugCategories?.download !== false) || (settings.errorNotices === true && event.phase === "error")) {
      const transferLabel = { progress: "正在接收视频数据", done: "这一小段下载好了", cancel: "这次下载已取消", error: "这一小段没能下载下来" }[event.phase] || "下载状态发生变化";
      const detail = `第 ${item.id} 条线程已收到 ${Math.round((item.loaded + (Number(event.bytes) || 0)) / 1024)} KiB ${KIND_LABELS[item.kind] || "视频"}数据。\n下载节点：${item.host}${event.error ? `\n原因：${event.error.message || event.error}` : ""}`;
      notices?.log(transferLabel, detail, event.phase === "error" ? "error" : event.phase === "done" ? "success" : "info", `range-${event.phase}-${item.kind}`, undefined, "download");
    }
    if (event.phase === "progress") {
      const bytes = Math.max(0, Number(event.bytes) || 0);
      recentBytes.push({ at: now, bytes });
      while (recentBytes.length && now - recentBytes[0].at > 1000) recentBytes.shift();
      speedMeters[item.kind]?.samples.push({ at: now, bytes });
      item.loaded += bytes;
      item.sampleBytes += bytes;
      item.lastByteAt = now;
      const elapsed = Math.max(1, now - item.sampleAt);
      if (elapsed >= 200) {
        item.bps = item.sampleBytes * 1000 / elapsed;
        item.sampleAt = now;
        item.sampleBytes = 0;
      } else {
        item.bps = item.loaded * 1000 / Math.max(1, now - item.startedAt);
      }
      schedulePublish();
    } else {
      if (event.phase === "cancel") {
        transfers.delete(item.id);
        trackBusy(item.kind, now);
        schedulePublish();
        return event.id;
      }
      item.state = event.phase === "done" ? "done" : "error";
      item.finalBps = event.phase === "done" ? item.loaded * 1000 / Math.max(1, now - item.startedAt) : 0;
      item.expiresAt = now + 3500;
      trackBusy(item.kind, now);
      schedulePublish();
    }
    return event.id;
  }

  function extractJsonObject(text, marker) {
    const markerIndex = text.indexOf(marker);
    if (markerIndex < 0) return null;
    const start = text.indexOf("{", markerIndex + marker.length);
    if (start < 0) return null;
    let depth = 0;
    let quoted = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (quoted) {
        if (escaped) escaped = false;
        else if (char === "\\") escaped = true;
        else if (char === '"') quoted = false;
        continue;
      }
      if (char === '"') quoted = true;
      else if (char === "{") depth += 1;
      else if (char === "}" && --depth === 0) {
        try { return JSON.parse(text.slice(start, index + 1)); }
        catch (_error) { return null; }
      }
    }
    return null;
  }

  function activePodBvid() {
    const activeItems = Array.from(document.querySelectorAll(".video-pod__item[data-key]")).filter((candidate) =>
      candidate.matches(".active") || Boolean(candidate.querySelector(".simple-base-item.active"))
    );
    const visibleItems = activeItems.filter((candidate) =>
      !(candidate instanceof HTMLElement) || candidate.offsetParent !== null || candidate.getClientRects().length > 0
    );
    const candidates = visibleItems.length ? visibleItems : activeItems;
    const preferredVideoKey = pendingPodSwitch?.targetVideoKey || trustedPodVideoKey;
    const preferred = preferredVideoKey
      ? candidates.find((candidate) => String(candidate.getAttribute("data-key") || "").toLowerCase() === preferredVideoKey)
      : null;
    const item = preferred || candidates.at(-1);
    const value = String(item?.getAttribute("data-key") || "").trim();
    return /^BV[0-9A-Za-z]+$/i.test(value) ? value : "";
  }

  function urlPathId() {
    const parsed = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__);
    if (parsed?.family === "ugc") return parsed.bvid || (parsed.aid ? `av${parsed.aid}` : "");
    const match = /\/video\/(BV[0-9A-Za-z]+|av\d+)/i.exec(location.pathname);
    if (match) return match[1];

    if (/^\/list\//i.test(location.pathname)) {
      const bvid = new URLSearchParams(location.search).get("bvid") || "";
      if (/^BV[0-9A-Za-z]+$/i.test(bvid)) return bvid;
    }

    return "";
  }

  function routeIdentity() {
    const parsed = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__);
    const regionMode = REGION_MODES.has(regionState.regionMode) ? regionState.regionMode : "off";
    if (parsed?.family === "pgc") {
      const videoPartKey = parsed.contentKey;
      const compatibilityKey = `${videoPartKey}|${regionMode}`;
      const transportMode = settings.takeover === "compat" || compatFallbackKey === compatibilityKey ? "compat" : "full";
      const session = sessionTools?.createSessionIdentity?.(videoPartKey, transportMode, regionMode)
        || { videoPartKey, transportMode, regionMode, key: `${videoPartKey}|${transportMode}|${regionMode}` };
      return { family: "pgc", epId: parsed.epId, seasonId: parsed.seasonId, contentKey: parsed.contentKey, ...session };
    }
    const pathId = urlPathId();
    if (!pathId) return null;
    const podBvid = activePodBvid();
    const pathVideoKey = /^BV/i.test(pathId) ? pathId.toLowerCase() : `av${Number(pathId.slice(2)) || 0}`;
    const podVideoKey = podBvid ? podBvid.toLowerCase() : "";
    // During an ordinary SPA navigation the previous collection DOM may stay
    // mounted for a moment. Only let a collection item override the URL when
    // it is the item captured from the current click transaction.
    const usePodBvid = Boolean(podBvid && (
      podVideoKey === pathVideoKey
      || (pendingPodSwitch?.targetVideoKey && podVideoKey === pendingPodSwitch.targetVideoKey)
      || (trustedPodVideoKey && podVideoKey === trustedPodVideoKey)
    ));
    const rawId = usePodBvid ? podBvid : pathId;
    const bvid = /^BV/i.test(rawId) ? rawId : "";
    const aid = /^av/i.test(rawId) ? Number(rawId.slice(2)) || 0 : 0;
    const part = usePodBvid && podVideoKey !== pathVideoKey
      ? 1
      : Math.max(1, Number(new URLSearchParams(location.search).get("p")) || 1);
    const videoKey = bvid ? bvid.toLowerCase() : `av${aid}`;
    const videoPartKey = `${videoKey}:p${part}`;
    const compatibilityKey = `${videoPartKey}|${regionMode}`;
    // Region bootstrap has no native core to hand the decoder to; keep its failure identity
    // and eventual mount in Full even when the user's normal transport preference is Compat.
    const missingNativeRegionPlayer = regionMode !== "off" && !findContainer();
    const transportMode = missingNativeRegionPlayer ? "full"
      : settings.takeover === "compat" || compatFallbackKey === compatibilityKey ? "compat" : "full";
    // Cache and failure identity must separate transport ownership and region control routes;
    // changing either mode therefore cannot reuse a stale failure or playinfo entry.
    const session = sessionTools?.createSessionIdentity?.(videoPartKey, transportMode, regionMode)
      || { videoPartKey, transportMode, regionMode, key: `${videoPartKey}|${transportMode}|${regionMode}` };
    return {
      family: "ugc", aid, bvid, part, videoKey,
      cid: regionMode !== "off" && parsed?.family === "ugc" && parsed.contentKey?.startsWith(`${videoKey}:p${part}:`) ? parsed.cid : 0,
      contentKey: parsed?.family === "ugc" && parsed.contentKey?.startsWith(`${videoKey}:p${part}:`) ? parsed.contentKey : `${videoKey}:p${part}:c0`,
      ...session
    };
  }

  function stateIdentity(state) {
    const videoData = state?.videoData || state?.videoInfo || {};
    const bvid = String(videoData.bvid || "");
    const aid = Number(videoData.aid || videoData.id) || 0;
    if (!bvid && !aid) return null;
    return { aid, bvid, videoKey: bvid ? bvid.toLowerCase() : `av${aid}` };
  }

  function isDashPlayinfo(playinfo) {
    return Boolean((playinfo?.data || playinfo)?.dash);
  }

  const routePlayinfo = new Map();
  const routeCids = new Map();
  const bootRouteKey = routeIdentity()?.key || "";
  let observedPageIdentity = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__) || null;

  // Every file a playinfo names, with the time its signed address expires (seconds since the
  // epoch, 0 if unknown).
  function playinfoAddresses(playinfo) {
    const dash = (playinfo?.data || playinfo)?.dash;
    return [...(dash?.video || []), ...(dash?.audio || []), ...[].concat(dash?.dolby?.audio || [], dash?.flac?.audio || [])].map((item) => {
      try {
        const url = new URL(item.baseUrl || item.base_url);
        return { key: `${item.id}|${item.codecid ?? item.codecs ?? ""}|${url.pathname}`, deadline: Number(url.searchParams.get("deadline")) || 0 };
      } catch (_error) { return null; }
    }).filter(Boolean);
  }

  // Whether a playinfo names, for any file the cached one knows, an address that expires sooner.
  function namesOlderAddresses(playinfo, cached) {
    const known = new Map(playinfoAddresses(cached).map((item) => [item.key, item.deadline]));
    return playinfoAddresses(playinfo).some((item) => item.deadline > 0 && item.deadline < (known.get(item.key) || 0));
  }

  function cachePlayinfo(identity, playinfo, cid = 0) {
    if (!identity || !isDashPlayinfo(playinfo)) return false;
    // A late answer must not replace addresses that are good for longer: the cached playinfo
    // is what the next takeover of this video starts from.
    const cached = routePlayinfo.get(identity.key);
    if (cached && cached !== playinfo && namesOlderAddresses(playinfo, cached)) return true;
    routePlayinfo.delete(identity.key);
    routePlayinfo.set(identity.key, playinfo);
    if (Number(cid) > 0) routeCids.set(identity.key, Number(cid));
    while (routePlayinfo.size > 8) {
      const oldest = routePlayinfo.keys().next().value;
      routePlayinfo.delete(oldest);
      routeCids.delete(oldest);
    }
    return true;
  }

  function currentPlayinfo(identity) {
    const cached = routePlayinfo.get(identity?.key);
    if (isDashPlayinfo(cached)) return cached;
    try {
      const initialIdentity = stateIdentity(root.__INITIAL_STATE__);
      if (identity?.key === bootRouteKey && initialIdentity?.videoKey === identity?.videoKey && isDashPlayinfo(root.__playinfo__)) {
        const initialCid = Number(root.__INITIAL_STATE__?.videoData?.pages?.[identity.part - 1]?.cid
          || root.__INITIAL_STATE__?.videoData?.cid) || 0;
        cachePlayinfo(identity, root.__playinfo__, initialCid);
        return root.__playinfo__;
      }
    } catch (_error) {}
    const scripts = Array.from(document.scripts || []).reverse();
    if (identity?.key !== bootRouteKey) return null;
    for (const script of scripts) {
      const text = script.textContent || "";
      if (!text.includes("__playinfo__") || !text.includes("__INITIAL_STATE__")) continue;
      const embeddedIdentity = stateIdentity(extractJsonObject(text, "__INITIAL_STATE__"));
      if (embeddedIdentity?.videoKey !== identity?.videoKey) continue;
      const parsed = extractJsonObject(text, "__playinfo__");
      if (cachePlayinfo(identity, parsed)) return parsed;
    }
    return null;
  }

  function requestedVideoKey(url) {
    try {
      const parsed = new URL(String(url), location.href);
      const bvid = String(parsed.searchParams.get("bvid") || "");
      const aid = Number(parsed.searchParams.get("avid") || parsed.searchParams.get("aid")) || 0;
      return bvid ? bvid.toLowerCase() : aid ? `av${aid}` : "";
    } catch (_error) {
      return "";
    }
  }

  function requestedCid(url) {
    try { return Number(new URL(String(url), location.href).searchParams.get("cid")) || 0; }
    catch (_error) { return 0; }
  }

  function capturePlayinfoRequest(url) {
    if (!/\/x\/player\/(?:wbi\/)?playurl/i.test(String(url))) return null;
    const identity = routeIdentity();
    const videoKey = requestedVideoKey(url);
    const cid = requestedCid(url);
    if (!identity || !videoKey || videoKey !== identity.videoKey || !cid) return null;
    return {
      routeKey: identity.key,
      videoKey,
      cid,
      generation: routeGeneration,
      contentKey: identity.contentKey || "",
      transportMode: identity.transportMode,
      regionMode: identity.regionMode
    };
  }

  function observePlayinfo(url, payload, requestContext = null) {
    if (!/\/x\/player\/(?:wbi\/)?playurl/i.test(String(url)) || !isDashPlayinfo(payload)) return;
    // Never recapture context when a late response arrives: after a region/mode change that
    // would incorrectly relabel an old request as belonging to the new generation.
    const context = requestContext;
    const identity = routeIdentity();
    if (!context || !identity || !generationIsCurrent(context.generation)
      || context.routeKey !== identity.key || context.videoKey !== identity.videoKey
      || context.contentKey !== (identity.contentKey || "")
      || context.transportMode !== identity.transportMode || context.regionMode !== identity.regionMode) return;
    const cid = Number(context.cid) || 0;
    const expectedCid = routeCids.get(identity.key) || 0;
    // The same BVID can contain many parts. A late response from the previous
    // part must never be cached under, or hot-swapped into, the current part.
    // The first response for a new route is allowed to establish its CID only
    // because its route identity was captured when the request was started.
    if (!cid || (expectedCid && cid !== expectedCid)) return;
    if (!expectedCid) routeCids.set(identity.key, cid);
    reportRegionHealth("healthy", identity.regionMode);
    if (identity.regionMode !== "off") setRegionContent("UNLOCKED", identity, null, {
      resolverType: "page-observed-playurl", bootstrapUsed: false, bootstrapReason: "native-playinfo-observed"
    });
    if (regionBlockedRoute === identity.key) regionBlockedRoute = "";
    cachePlayinfo(identity, payload, cid);
    if (player && playerRoute === identity.key) {
      const observedLifecycle = playerLifecycle;
      player.updatePlayinfo?.(payload).catch((error) => {
        if (observedLifecycle === playerLifecycle && playerRoute === identity.key && routeIdentity()?.key === identity.key) {
          recordTakeoverFailure(identity.key, "playinfo-update", error, true);
        }
      });
    } else {
      // Bilibili's own request answered first, so ours for the same video is no longer needed.
      // Waiting for it delayed the takeover by two more round trips to the API.
      if (startingRoute === identity.key) {
        routeRequestController?.abort();
        routeRequestController = null;
        startingRoute = "";
      }
      clearTimeout(restartTimer);
      restartTimer = setTimeout(startPlayer, 0);
    }
  }

  function observeFetchResponse(url, response, requestContext) {
    if (!/\/x\/player\/(?:wbi\/)?playurl/i.test(String(url))) return;
    response.clone().json().then((payload) => observePlayinfo(url, payload, requestContext)).catch(() => {});
  }

  root.fetch = function (...args) {
    const url = typeof args[0] === "string" || args[0] instanceof URL ? String(args[0]) : String(args[0]?.url || "");
    const requestContext = capturePlayinfoRequest(url);
    const pending = nativeFetch(...args);
    pending.then((response) => observeFetchResponse(response.url || url, response, requestContext)).catch(() => {});
    return pending;
  };

  const xhrPrototype = root.XMLHttpRequest?.prototype;
  if (xhrPrototype) {
    const nativeXhrOpen = xhrPrototype.open;
    const nativeXhrSend = xhrPrototype.send;
    const xhrUrls = new WeakMap();
    const xhrContexts = new WeakMap();
    xhrPrototype.open = function (method, url, ...args) {
      const value = String(url || "");
      xhrUrls.set(this, value);
      xhrContexts.set(this, capturePlayinfoRequest(value));
      return nativeXhrOpen.call(this, method, url, ...args);
    };
    xhrPrototype.send = function (...args) {
      const url = xhrUrls.get(this) || "";
      if (/\/x\/player\/(?:wbi\/)?playurl/i.test(url)) {
        this.addEventListener("load", () => {
          try {
            const payload = this.responseType === "json" ? this.response : JSON.parse(this.responseText);
            observePlayinfo(this.responseURL || url, payload, xhrContexts.get(this));
          } catch (_error) {}
        }, { once: true });
      }
      return nativeXhrSend.apply(this, args);
    };
  }

  // Bilibili's signed download addresses expire (their deadline parameter). A long pause
  // used to run into that: every node answers 403 at once, a ban round starts and the video
  // stalls. New addresses are requested shortly before the old ones expire instead.
  // One request at a time, given up after fifteen seconds and dropped when the video changes.
  // A failed attempt, or an answer whose addresses expire no later, waits longer each time.
  let deadlineRefresh = { route: "", at: 0, failures: 0, controller: null };
  function cancelDeadlineRefresh() {
    deadlineRefresh.controller?.abort(new DOMException("视频已经换了", "AbortError"));
    deadlineRefresh = { route: "", at: 0, failures: 0, controller: null };
  }
  async function refreshExpiringPlayinfo() {
    if (!player || !playerRoute || typeof player.urlDeadlineSeconds !== "function") return;
    const identity = routeIdentity();
    if (!identity || identity.key !== playerRoute) return;
    if (deadlineRefresh.route !== playerRoute) {
      cancelDeadlineRefresh();
      deadlineRefresh.route = playerRoute;
    }
    if (deadlineRefresh.controller) return;
    const deadline = player.urlDeadlineSeconds() || 0;
    if (!deadline || Date.now() / 1000 < deadline - 120) return;
    const now = Date.now();
    if (now - deadlineRefresh.at < Math.min(300000, 45000 * (2 ** Math.min(deadlineRefresh.failures, 3)))) return;
    const state = deadlineRefresh;
    const route = playerRoute;
    const lifecycle = playerLifecycle;
    const current = player;
    const generation = routeGeneration;
    const controller = new AbortController();
    const releaseGeneration = trackGenerationController(controller, generation);
    const timer = setTimeout(() => controller.abort(new DOMException("B 站 15 秒内没有回应", "TimeoutError")), 15000);
    state.at = now;
    state.controller = controller;
    const stale = () => !generationIsCurrent(generation) || state !== deadlineRefresh || lifecycle !== playerLifecycle || player !== current || playerRoute !== route || routeIdentity()?.key !== route || routeIdentity()?.contentKey !== identity.contentKey;
    notices?.log("下载地址快要过期了", "正在向 B 站请求新的下载地址，播放不受影响。", "info", "", route, "download");
    try {
      const playinfo = await fetchRoutePlayinfo(identity, controller.signal, true);
      if (stale()) return;
      await current.updatePlayinfo?.(playinfo);
      if (stale()) return;
      // The same deadline again would otherwise be asked for every 45 seconds.
      state.failures = (current.urlDeadlineSeconds() || 0) > deadline ? 0 : state.failures + 1;
    } catch (error) {
      if (stale()) return;
      state.failures += 1;
      if (identity.regionMode !== "off" && regionResolver.classifyFailure(error) === "NETWORK_ERROR") reportRegionHealth("degraded", identity.regionMode);
      notices?.log("没能提前换新下载地址", `${String(error?.message || error).slice(0, 120)}\n播放继续使用现在的地址，稍后再试。`, "info", "", route, "download");
    } finally {
      clearTimeout(timer);
      releaseGeneration();
      if (state.controller === controller) state.controller = null;
    }
  }

  // refresh: new addresses for the video that is already playing. Its CID is known by then,
  // so the video information is not asked for again, and the takeover notices stay quiet.
  async function fetchRoutePlayinfo(identity, signal, refresh = false, onStage = null) {
    const cachedCid = refresh ? Number(routeCids.get(identity.key)) || 0 : 0;
    const result = await regionResolver.resolveUgcPlayinfo(identity, {
      fetch: nativeFetch,
      signal,
      cachedCid,
      onStage,
      onCid(cid) { routeCids.set(identity.key, Number(cid) || 0); },
      // Any HTTP response proves the API route answered; whether its content is playable is
      // reported separately by the Region content state machine below.
      onResponse(response) {
        if (identity.regionMode === "off") return;
        reportRegionHealth(Number(response?.status) >= 500 ? "degraded" : "healthy", identity.regionMode);
      }
    });
    const currentIdentity = identity.regionMode === "off" ? null : routeIdentity();
    if (signal?.aborted || (identity.regionMode !== "off"
      && (currentIdentity?.key !== identity.key || currentIdentity?.contentKey !== identity.contentKey
        || currentIdentity?.regionMode !== identity.regionMode))) {
      throw signal?.reason || new DOMException("Region response belongs to a stale content generation", "AbortError");
    }
    const { playinfo, cid } = result;
    routeCids.set(identity.key, cid);
    if (regionBlockedRoute === identity.key) regionBlockedRoute = "";
    cachePlayinfo(identity, playinfo, cid);
    if (!refresh) notices?.log("已经拿到视频下载地址", "接下来开始准备多线程下载。", "success", "", identity.key, "takeover");
    return playinfo;
  }

  function findContainer() {
    const candidates = [
      document.querySelector("#bilibili-player .bpx-player-container"),
      document.querySelector(".bpx-player-container"),
      document.querySelector("#bilibili-player"),
      document.querySelector(".bilibili-player")
    ].filter(Boolean);
    return candidates.find((node) => node.querySelector("video") && node.clientWidth > 200) || null;
  }

  function removeRegionBootstrapMount() {
    const mount = regionBootstrapMount;
    regionBootstrapMount = null;
    mount?.element?.remove?.();
  }

  function createRegionBootstrapMount(identity) {
    const blockedPlayerRoot = document.querySelector("#bilibili-player, .bpx-player-container, .bilibili-player");
    const parent = blockedPlayerRoot?.parentElement || document.querySelector("#app") || document.querySelector("main") || document.body;
    if (!parent) throw Object.assign(new Error("找不到可显示 Region 播放器的页面区域"), { regionClass: "BOOTSTRAP_FAILED" });
    const element = document.createElement("section");
    element.className = "btr-region-bootstrap-mount";
    element.setAttribute("data-btr-region-bootstrap", "");
    element.setAttribute("aria-label", "Bilibili Region playback");
    element.style.cssText = "position:relative;width:min(100%,1280px);margin:16px auto;background:#000;aspect-ratio:16/9;z-index:1";
    const video = document.createElement("video");
    video.controls = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.style.cssText = "display:block;width:100%;height:100%;background:#000;object-fit:contain";
    const poster = String(root.__INITIAL_STATE__?.videoData?.pic || "");
    if (/^https:\/\//i.test(poster)) video.poster = poster;
    element.appendChild(video);
    if (blockedPlayerRoot?.parentElement === parent) parent.insertBefore(element, blockedPlayerRoot.nextSibling);
    else parent.appendChild(element);

    // The blocked shell may still expose a video element or player controls. Preserve the
    // user-visible intent where it can be read; otherwise follow Bilibili's autoplay setting.
    const sourceVideo = Array.from(document.querySelectorAll("video")).find((candidate) => candidate !== video) || null;
    const intent = sourceVideo ? {
      time: Math.max(0, Number(sourceVideo.currentTime) || 0),
      playing: !sourceVideo.paused,
      volume: Math.max(0, Math.min(1, Number(sourceVideo.volume) || 0)),
      muted: Boolean(sourceVideo.muted),
      playbackRate: Math.max(0.25, Number(sourceVideo.playbackRate) || 1)
    } : { time: 0, playing: nativeAutoplay(), volume: 1, muted: false, playbackRate: 1 };
    video.volume = intent.volume;
    video.muted = intent.muted;
    video.playbackRate = intent.playbackRate;
    regionPlaybackHint = { videoPartKey: identity.videoPartKey, ...intent };
    return { element, video, contentKey: identity.contentKey, identityKey: identity.key, intent };
  }

  function beginRegionBootstrap(identity, route, generation) {
    if (!regionResolver || regionBootstrap?.route === route) return;
    if (regionState.controlOwnership === "conflict" || regionState.controlOwnership === "lost") {
      setRegionContent("CONTROL_CONFLICT", identity, null, { bootstrapUsed: false, bootstrapReason: "proxy-ownership" });
      regionBlockedRoute = route;
      return;
    }
    if (!regionState.availability || regionState.controlOwnership === "released") {
      setRegionContent("PROXY_UNAVAILABLE", identity, null, { bootstrapUsed: false, bootstrapReason: "companion-unavailable" });
      regionBlockedRoute = route;
      return;
    }
    const controller = new AbortController();
    const releaseGeneration = trackGenerationController(controller, generation);
    const token = { route, generation, contentKey: identity.contentKey, regionMode: identity.regionMode, controller };
    regionBootstrap = token;
    routeRequestController?.abort(new DOMException("Region bootstrap superseded", "AbortError"));
    routeRequestController = controller;
    startingRoute = route;
    stats.playerState = "waiting";
    setRegionContent("DISCOVERING", identity, null, { resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "native-player-missing" });
    publish();

    const isCurrent = () => {
      const activeIdentity = routeIdentity();
      return regionBootstrap === token && generationIsCurrent(generation) && !controller.signal.aborted
        && regionState.regionMode === token.regionMode
        && activeIdentity?.key === token.route
        && activeIdentity?.contentKey === token.contentKey
        && !findContainer();
    };

    const task = regionResolver.runMissingPlayerBootstrap({
      identity,
      regionMode: identity.regionMode,
      playerAvailable: Boolean(findContainer()),
      signal: controller.signal,
      isCurrent,
      async resolvePlayinfo(content, request) {
        const playinfo = await fetchRoutePlayinfo(content, request.signal, false, request.onStage);
        return { playinfo, cid: Number(routeCids.get(content.key) || content.cid) || 0, resolverType: "ugc-view-playurl" };
      },
      onState(state, error) {
        if (!isCurrent() && state !== "STALE") return;
        if (state === "OFF") setRegionContent("OFF", identity);
        else if (state === "DISCOVERING" || state === "RESOLVING_METADATA" || state === "FETCHING_PLAYINFO" || state === "VALIDATING") {
          setRegionContent(state, identity, null, { resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "native-player-missing" });
        } else if (state !== "UNLOCKED" && state !== "NATIVE_FLOW" && state !== "STALE") {
          setRegionContent(state, identity, error || Object.assign(new Error(state), { regionClass: state }), {
            resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "native-player-missing"
          });
        }
      },
      onUnlocked(result) {
        if (!isCurrent()) throw new DOMException("Region content changed", "AbortError");
        try { playerFactory.selectRepresentations?.(result.playinfo, nativeQuality(), nativeCodec(), nativeAudio()); }
        catch (error) {
          error.regionClass = "BOOTSTRAP_FAILED";
          throw error;
        }
        routeCids.set(identity.key, Number(result.cid) || Number(identity.cid) || 0);
        cachePlayinfo(identity, result.playinfo, result.cid);
        if (findContainer()) {
          const nativeIdentity = routeIdentity();
          if (nativeIdentity) cachePlayinfo(nativeIdentity, result.playinfo, result.cid);
          return;
        }
        try { regionBootstrapMount = createRegionBootstrapMount(identity); }
        catch (error) {
          error.regionClass = "BOOTSTRAP_FAILED";
          throw error;
        }
      }
    });

    task.then((result) => {
      if (regionBootstrap !== token || !generationIsCurrent(generation)) return;
      if (result.state === "STALE") return;
      regionBootstrap = null;
      releaseGeneration();
      if (routeRequestController === controller) routeRequestController = null;
      if (startingRoute === route) startingRoute = "";
      if (result.state === "UNLOCKED") {
        regionBlockedRoute = "";
        setRegionContent("UNLOCKED", identity, null, { resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "native-player-missing" });
        if (findContainer()) {
          removeRegionBootstrapMount();
          restartPlayer(true);
          return;
        }
        restartTimer = setTimeout(startPlayer, 0);
        return;
      }
      if (result.state === "NATIVE_FLOW") {
        regionBlockedRoute = "";
        setRegionContent("UNVERIFIED", identity, null, { bootstrapUsed: false, bootstrapReason: "native-player-appeared" });
        restartPlayer(true);
        return;
      }
      regionBlockedRoute = route;
      stats.playerState = result.state === "CONTROL_CONFLICT" || result.state === "PROXY_UNAVAILABLE" ? "native-fallback" : "error";
      stats.lastError = String(result.error?.message || result.state).slice(0, 180);
      if (result.state === "NETWORK_ERROR") reportRegionHealth("degraded", identity.regionMode);
      notices?.log("地區播放資訊無法取得", `${result.state}：${stats.lastError}。這不會影響 CDN 或播放器健康度。`, "info", "", route, "settings");
      publish();
    }).catch((error) => {
      if (regionBootstrap !== token || !generationIsCurrent(generation) || error?.name === "AbortError") return;
      regionBootstrap = null;
      releaseGeneration();
      if (routeRequestController === controller) routeRequestController = null;
      if (startingRoute === route) startingRoute = "";
      regionBlockedRoute = route;
      stats.playerState = "error";
      stats.lastError = String(error?.message || error).slice(0, 180);
      setRegionContent("BOOTSTRAP_FAILED", identity, Object.assign(error, { regionClass: "BOOTSTRAP_FAILED" }), {
        resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "full-mount-failed"
      });
      publish();
    });
  }

  // The first request to a node otherwise pays for its TLS handshake, which takes over a second
  // on the distant ones. The downloads are sent without cookies and the browser only reuses a
  // connection opened the same way, hence crossOrigin. Asked again for every video, because
  // idle connections are closed after a while.
  let preconnectKey = "";
  function preconnectCdnNodes(route) {
    const factory = root.__BILI_CDN_RESOLVER_FACTORY__;
    const custom = settings.mode === "custom" ? settings.customHosts : [];
    // Smart mode does not preconnect speculative routes until a measured browser run proves
    // that idle TLS sockets reduce startup time more than they cost in concurrent sockets.
    const hosts = custom.length ? custom : settings.mode === "smart" ? []
      : settings.mode === "overseas" ? factory?.OVERSEAS_HOSTS : factory?.MAINLAND_HOSTS;
    const key = `${settings.mode}:${custom.join(",")}:${route}`;
    if (preconnectKey === key) return;
    const parent = document.head || document.documentElement;
    if (!Array.isArray(hosts) || !parent) return;
    preconnectKey = key;
    for (const link of document.querySelectorAll("link[data-btr-preconnect]")) link.remove();
    for (const host of hosts) {
      const link = document.createElement("link");
      link.rel = "preconnect";
      link.href = `https://${host}`;
      link.crossOrigin = "anonymous";
      link.dataset.btrPreconnect = "";
      parent.append(link);
    }
  }

  function settingGroup(title, name, values, selected) {
    const group = document.createElement("div");
    group.className = "btr-native-setting-group";
    const heading = document.createElement("div");
    heading.className = "btr-native-setting-title";
    heading.textContent = title;
    const content = document.createElement("div");
    content.className = "btr-native-setting-content bui bui-radio bui-dark";
    const area = document.createElement("div");
    area.className = "bui-area";
    const wrap = document.createElement("div");
    wrap.className = "bui-radio-wrap bui-radio-button";
    const radioGroup = document.createElement("div");
    radioGroup.className = "bui-radio-group";
    for (const option of values) {
      const label = document.createElement("label");
      label.className = "bui-radio-item";
      const input = document.createElement("input");
      input.type = "radio";
      input.className = "bui-radio-input";
      input.name = name;
      input.value = String(option.value);
      input.checked = String(option.value) === String(selected);
      const labelBody = document.createElement("span");
      labelBody.className = "bui-radio-label";
      const text = document.createElement("span");
      text.className = "bui-radio-text";
      text.textContent = option.label;
      labelBody.append(text);
      label.append(input, labelBody);
      radioGroup.append(label);
    }
    wrap.append(radioGroup);
    area.append(wrap);
    content.append(area);
    group.append(heading, content);
    return group;
  }

  function installSettingsStyle() {
    if (document.getElementById(SETTINGS_STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = SETTINGS_STYLE_ID;
    style.textContent = `
      #${SETTINGS_ID}{margin:0 0 20px;color:#fff;font-size:12px}
      #${SETTINGS_ID} .btr-native-setting-group{margin:0 0 16px}
      #${SETTINGS_ID} .btr-native-setting-title{margin:0 0 8px;color:#fff}
      #${SETTINGS_ID} .bui-radio-group{display:flex!important;flex-wrap:wrap!important;gap:8px!important;margin:0!important}
      #${SETTINGS_ID} .bui-radio-item{margin:0!important}
    `;
    (document.head || document.documentElement).append(style);
  }

  function syncSettingsMenu() {
    const mount = document.querySelector(".bpx-player-ctrl-setting-menu-right");
    if (!mount || !settings.enabled) {
      document.getElementById(SETTINGS_ID)?.remove();
      return;
    }
    installSettingsStyle();
    let panel = document.getElementById(SETTINGS_ID);
    if (!panel || panel.parentElement !== mount) {
      panel?.remove();
      panel = document.createElement("div");
      panel.id = SETTINGS_ID;
      panel.dataset.btrStrategy = "native-ui-progressive-mse-0.8-core";
      panel.append(
        settingGroup("线程撕裂者 CDN", "btr-native-mode", [
          { label: "自动推荐", value: "smart" },
          { label: "大陆 CDN", value: "mainland" },
          { label: "海外 CDN", value: "overseas" },
          { label: "自定义", value: "custom" }
        ], settings.mode),
        settingGroup("并发线程", "btr-native-concurrency", [{ label: "自动", value: "auto" }, ...THREAD_OPTIONS.map((value) => ({ label: String(value), value }))], settings.autoConcurrency ? "auto" : settings.concurrency)
      );
      panel.addEventListener("change", (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) || !input.checked) return;
        if (input.name === "btr-native-mode" && ["smart", "mainland", "overseas", "custom"].includes(input.value)) {
          root.postMessage({ channel: CHANNEL, type: "settings-update", payload: { mode: input.value } }, "*");
        } else if (input.name === "btr-native-concurrency") {
          if (input.value === "auto") {
            root.postMessage({ channel: CHANNEL, type: "settings-update", payload: { autoConcurrency: true } }, "*");
          } else {
            const concurrency = Number(input.value);
            if (THREAD_OPTIONS.includes(concurrency)) root.postMessage({ channel: CHANNEL, type: "settings-update", payload: { autoConcurrency: false, concurrency } }, "*");
          }
        }
      });
      // The servers of the custom mode are picked in the settings panel, so "自定义" opens it,
      // also when it is already chosen.
      panel.addEventListener("click", (event) => {
        const input = event.target;
        if (input instanceof HTMLInputElement && input.name === "btr-native-mode" && input.value === "custom") {
          root.postMessage({ channel: CHANNEL, type: "open-settings" }, "*");
        }
      });
      const before = mount.querySelector(".bpx-player-ctrl-setting-others");
      mount.insertBefore(panel, before || mount.firstChild);
    }
    for (const input of panel.querySelectorAll('input[name="btr-native-mode"]')) input.checked = input.value === settings.mode;
    for (const input of panel.querySelectorAll('input[name="btr-native-concurrency"]')) {
      input.checked = settings.autoConcurrency ? input.value === "auto" : Number(input.value) === settings.concurrency;
    }
  }

  function scheduleSettingsMenuSync() {
    if (menuSyncTimer) return;
    menuSyncTimer = setTimeout(() => {
      menuSyncTimer = null;
      syncSettingsMenu();
    }, 120);
  }

  // Stopping our player pauses the video. When the next takeover follows (another video in
  // the page, a retake), it goes on playing only if it was playing here (issue #13). After a
  // failed download the video goes back to Bilibili, which may leave it paused on its own
  // error; the automatic retake that follows, up to 16 seconds later, then goes on playing too.
  let resumeHint = null;
  function takeResumeHint(afterFailure) {
    const hint = resumeHint;
    resumeHint = null;
    if (!hint?.playing) return false;
    return hint.handedBack ? afterFailure && Date.now() - hint.at < 45000 : Date.now() - hint.at < 15000;
  }

  // The player's own "自动开播" switch. Unknown counts as on, as before.
  function nativeAutoplay() {
    try { return JSON.parse(root.localStorage.getItem("bpx_player_profile") || "{}")?.media?.autoplay !== false; }
    catch (_error) { return true; }
  }

  function stopPlayer(resumeNative = true) {
    nativeCoreWait = null;
    const current = player;
    if (current) remember(resumeNative ? "handed back to Bilibili" : "player stopped", stats.playerState);
    // While a session loads or has failed the element is paused whatever the viewer wants;
    // the player knows the intent.
    if (current) resumeHint = { playing: Boolean(current.wantsToPlay ? current.wantsToPlay() : current.video && !current.video.paused), at: Date.now(), handedBack: resumeNative };
    notices?.detach(resumeNative ? "已停止加速，交回 B 站原来的连接" : "已停止接管上一个视频");
    playerLifecycle += 1;
    cancelDeadlineRefresh();
    player = null;
    playerRoute = "";
    playerContainer = null;
    current?.destroy({ resumeNative });
    // The suppressed native schedulers must run again once Bilibili owns playback.
    if (resumeNative && current && !current.nativeTransport) resumeNativeSchedulers();
    if (settings.enabled) stats.playerState = "waiting";
    else stats.playerState = "disabled";
    publish();
  }

  function applyRegionState(input) {
    const next = {
      regionMode: REGION_MODES.has(input?.regionMode) ? input.regionMode : "off",
      availability: input?.availability === true,
      health: ["off", "unverified", "healthy", "degraded", "unavailable"].includes(input?.health) ? input.health : "unavailable",
      controlOwnership: ["owned", "released", "conflict", "lost", "unknown"].includes(input?.controlOwnership) ? input.controlOwnership : "unknown"
    };
    const previous = regionState;
    const modeChanged = previous.regionMode !== next.regionMode;
    regionState = next;
    stats.regionMode = next.regionMode;
    stats.regionAvailability = next.availability;
    stats.regionHealth = next.health;
    stats.regionControlOwnership = next.controlOwnership;
    if (!modeChanged) {
      schedulePublish();
      return;
    }

    const identity = routeIdentity();
    const video = player?.video || playerContainer?.querySelector("video") || findContainer()?.querySelector("video");
    if (player && !player.nativeTransport && video && identity) {
      // Full MSE owns the playhead while active. Preserve its user-visible intent through
      // destruction/recreation; Compat leaves the native playhead running on the same element.
      regionPlaybackHint = {
        videoPartKey: identity.videoPartKey,
        time: player.getPlaybackPosition?.() ?? Math.max(0, Number(video.currentTime) || 0),
        playing: Boolean(player.wantsToPlay?.() ?? !video.paused),
        volume: Math.max(0, Math.min(1, Number(video.volume) || 0)),
        muted: Boolean(video.muted),
        playbackRate: Math.max(0.25, Number(video.playbackRate) || 1)
      };
    } else {
      regionPlaybackHint = null;
    }

    remember("region mode changed", `${previous.regionMode} → ${next.regionMode}`);
    const reason = new DOMException("Region mode changed", "AbortError");
    advanceRouteGeneration(reason);
    routeRequestController?.abort(reason);
    routeRequestController = null;
    startingRoute = "";
    cancelDeadlineRefresh();
    clearTimeout(restartTimer);
    restartTimer = null;
    clearTimeout(autoRetakeTimer);
    autoRetakeTimer = null;
    autoRetakeCount = 0;
    autoRetakeRoute = "";
    failedRoute = "";
    clearTakeoverFailure();
    regionBlockedRoute = "";
    stats.lastError = "";
    if (player) stopPlayer(false);
    removeRegionBootstrapMount();
    const contentIdentity = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__);
    setRegionContent(next.regionMode === "off" ? "OFF" : contentIdentity ? "UNVERIFIED" : "INVALID_IDENTITY", contentIdentity, null, {
      resolverType: "", bootstrapUsed: false, bootstrapReason: ""
    });
    notices?.log("地區模式已切換", "已取消舊播放資訊與下載工作，正在以新模式重新取得播放清單。", "info", "", routeIdentity()?.key, "settings");
    if (settingsLoaded && settings.enabled) restartTimer = setTimeout(startPlayer, 50);
    else publish();
  }

  function reportRegionHealth(health, regionMode = regionState.regionMode) {
    if (!REGION_MODES.has(regionMode) || regionMode === "off" || !["healthy", "degraded"].includes(health)) return;
    root.postMessage({ channel: CHANNEL, type: "region-health", payload: { regionMode, health } }, root.location.origin);
  }

  function preparePodSwitch(event) {
    if (!settings.enabled || !(event.target instanceof Element)) return;
    const item = event.target.closest(".video-pod__item[data-key]");
    if (!item || item.matches(".active") || item.querySelector(".active")) return;
    const itemKey = String(item.getAttribute("data-key") || "").trim();
    const targetVideoKey = /^BV[0-9A-Za-z]+$/i.test(itemKey) ? itemKey.toLowerCase() : "";
    const identity = routeIdentity();
    const nativeVideo = player?.video || findContainer()?.querySelector("video");
    const resume = player
      ? !player.video.paused
      : pendingPodSwitch?.resume ?? (nativeVideo ? !nativeVideo.paused : true);
    pendingPodSwitch = {
      fromRoute: identity?.key || playerRoute || pendingPodSwitch?.fromRoute || "",
      itemKey,
      targetVideoKey,
      resume,
      readyAt: Date.now() + 650,
      expiresAt: Date.now() + 4000
    };
    clearTakeoverFailure();
    stats.lastError = "";
    advanceRouteGeneration(new DOMException("SPA part navigation", "AbortError"));
    routeRequestController?.abort();
    routeRequestController = null;
    startingRoute = "";
    failedRoute = "";
    clearTimeout(restartTimer);
    // Capture phase runs before Bilibili's click handler. Tear down only our
    // MediaSource; the click handler owns installing the next native source.
    if (player) stopPlayer(false);
    restartTimer = setTimeout(startPlayer, 650);
  }

  function handleNativeSourceChange(route, lifecycle, resume) {
    setTimeout(() => {
      if (lifecycle !== playerLifecycle || !player || playerRoute !== route) return;
      remember("Bilibili replaced the video source");
      advanceRouteGeneration(new DOMException("Native source changed", "AbortError"));
      routeRequestController?.abort();
      routeRequestController = null;
      startingRoute = "";
      failedRoute = "";
      clearTimeout(restartTimer);
      // The native player already installed its next source. Do not restore or
      // overwrite it; wait briefly for the transition to settle, then retake it.
      stopPlayer(false);
      // The new source's load has already paused the element, so the stopped player reads as
      // paused; the player said whether it played before that, and the retake follows it.
      if (typeof resume === "boolean" && resumeHint) resumeHint.playing = resume;
      restartTimer = setTimeout(startPlayer, 650);
    }, 0);
  }

  // Bilibili's quality menu can switch between qualities already in the playinfo without a
  // new playurl request, so read what was chosen from the native player. 0 means "auto".
  function nativeQuality() {
    try { return Math.max(0, Math.trunc(Number(root.player?.getQuality?.()?.newQ)) || 0); }
    catch (_error) { return 0; }
  }

  function syncNativeQuality() {
    // In the compatibility mode Bilibili's own player owns quality and codec.
    if (player?.nativeTransport) return;
    const wanted = nativeQuality();
    if (!player?.setQuality || (qualityPlayer === player && syncedQuality === wanted)) return;
    const current = player, route = playerRoute, lifecycle = playerLifecycle;
    qualityPlayer = current;
    syncedQuality = wanted;
    notices?.log("跟随播放器切换清晰度", wanted ? `正在换成播放器选的清晰度（${wanted}）。` : "播放器改回了自动，使用这个视频默认的清晰度。", "info", "", route, "playback");
    current.setQuality(wanted).then(() => {
      if (lifecycle === playerLifecycle && player === current) resolveNativeQualitySwitch();
    }).catch((error) => {
      if (lifecycle === playerLifecycle && player === current) recordTakeoverFailure(route, "quality", error, true);
    });
  }

  // While BTR plays the video, Bilibili's core never receives its "new quality rendered"
  // confirmation, and after about twenty seconds it shows 切换失败 and rolls the menu back,
  // although the stream switched long ago. Once the takeover really plays the requested
  // quality, the pending switch is resolved for it (its qnSwitchingInfo carries the
  // resolver; verified against the live player, where resolve() settles the switch
  // without disturbing getQuality()).
  //
  // The confirmation must also come quickly: while the switch is pending, the core's own
  // leftover pipeline keeps running against its long-detached MediaSource, and can crash
  // on a null SourceBuffer (reading 'updating'), which it reports as an immediate 切换失败.
  // A pending switch therefore arms a short fast loop instead of waiting for the next
  // one-second tick.
  let resolvedSwitchToken = null;
  let fastResolveToken = null;
  let fastResolveTimer = null;
  let fastResolveUntil = 0;
  function resolveNativeQualitySwitch() {
    if (!player || player.nativeTransport) return;
    try {
      const pending = root.player?.__core?.()?.qnSwitchingInfo?.video;
      if (!pending?.switching || typeof pending.resolve !== "function" || resolvedSwitchToken === pending) return;
      armFastResolve(pending);
      if (stats.playerState !== "ready") return;
      const target = nativeQuality();
      const playingId = Number(player.getDebug?.()?.qualityId) || 0;
      if (target && playingId !== target) return;
      resolvedSwitchToken = pending;
      pending.resolve({ type: "qualityChangeRendered", mediaType: "video", oldQuality: pending.oQn, newQuality: target || playingId, isMediaSegment: true, requestType: "MediaSegment" });
      notices?.log("清晰度切换完成", "新清晰度已经在播放，已通知 B 站播放器。", "success", "", playerRoute, "playback");
    } catch (_error) {}
  }

  function armFastResolve(pending) {
    if (fastResolveToken !== pending) {
      fastResolveToken = pending;
      fastResolveUntil = Date.now() + 15000;
    }
    if (fastResolveTimer || Date.now() > fastResolveUntil) return;
    fastResolveTimer = setInterval(() => {
      resolveNativeQualitySwitch();
      suppressNativeSchedulers();
      let pending = null;
      try { pending = root.player?.__core?.()?.qnSwitchingInfo?.video; } catch (_error) {}
      if (Date.now() > fastResolveUntil || !pending?.switching || resolvedSwitchToken === pending) {
        clearInterval(fastResolveTimer);
        fastResolveTimer = null;
      }
    }, 150);
  }

  // While BTR plays the video, Bilibili's dash core keeps its schedule controllers running:
  // seeking and quality switches wake them, they download the same segments in parallel with
  // ours (an 8K stream doubles the bandwidth bill), and their appends then crash forever on
  // the long-detached SourceBuffers — the endless "reading 'updating' of null" TypeErrors.
  // While the takeover is active the controllers are stopped, and stopped again on every
  // native wake-up; handing the video back to Bilibili starts them again.
  function nativeStreamProcessors() {
    try { return root.player?.__core?.()?.getCorePlayer?.()?.getActiveStream?.()?.getProcessors?.() || []; }
    catch (_error) { return []; }
  }

  const stoppedSchedulers = new WeakSet();
  function suppressNativeSchedulers() {
    if (!player || player.nativeTransport || playerContainer?.dataset.btrMseActive !== "true") return;
    for (const processor of nativeStreamProcessors()) {
      try {
        const scheduler = processor?.getScheduleController?.();
        if (scheduler?.isStarted?.() && typeof scheduler.stop === "function") {
          scheduler.stop();
          stoppedSchedulers.add(scheduler);
          remember("native scheduler stopped", String(processor.getType?.() || ""));
        }
      } catch (_error) {}
    }
  }

  function resumeNativeSchedulers() {
    for (const processor of nativeStreamProcessors()) {
      try {
        const scheduler = processor?.getScheduleController?.();
        if (scheduler && stoppedSchedulers.has(scheduler) && scheduler.isStarted?.() === false && typeof scheduler.start === "function") {
          scheduler.start();
          stoppedSchedulers.delete(scheduler);
        }
      } catch (_error) {}
    }
  }

  // The codec picked in the player's 播放策略 menu. Bilibili stores it as
  // bilibili_player_codec_prefer_type: "1" HEVC, "2" AVC, "3" AV1, "0" for "默认".
  function nativeCodec() {
    try { return { 1: "hevc", 2: "avc", 3: "av1" }[root.localStorage.getItem("bilibili_player_codec_prefer_type")] || ""; }
    catch (_error) { return ""; }
  }

  // The audio picked with the player's Hi-Res / 杜比全景声 buttons: 0 the ordinary track,
  // 1 杜比全景声, 2 Hi-Res (newA of getQuality()). Bilibili reloads its source when it
  // changes, and the takeover that follows reads it again.
  function nativeAudio() {
    try {
      const audio = Math.trunc(Number(root.player?.getQuality?.()?.newA)) || 0;
      return audio === 1 || audio === 2 ? audio : 0;
    } catch (_error) { return 0; }
  }

  function syncNativeCodec() {
    if (player?.nativeTransport) return;
    const wanted = nativeCodec();
    if (!player?.setCodec || (codecPlayer === player && syncedCodec === wanted)) return;
    const current = player, route = playerRoute, lifecycle = playerLifecycle;
    codecPlayer = current;
    syncedCodec = wanted;
    notices?.log("跟随播放器切换编码", wanted ? `正在换成播放策略里选的 ${wanted.toUpperCase()}。` : "播放策略改回了默认，按 AV1、HEVC、AVC 的顺序选。", "info", "", route, "playback");
    current.setCodec(wanted).catch((error) => {
      if (lifecycle === playerLifecycle && player === current) recordTakeoverFailure(route, "quality", error, true);
    });
  }

  function watchQualityMenu(event) {
    if (!(event.target instanceof Element)) return;
    const sync = event.target.closest(".bpx-player-ctrl-quality-menu-item") ? syncNativeQuality
      : event.target.closest(".bpx-player-ctrl-setting-codec") ? syncNativeCodec : null;
    if (!sync) return;
    // Capture phase runs before Bilibili's own handler; read the choice once it has run.
    // The click also starts the core's pending switch, so the fast confirmation loop arms
    // right away instead of waiting for the next one-second tick.
    setTimeout(sync, 0);
    setTimeout(resolveNativeQualitySwitch, 50);
    setTimeout(sync, 300);
  }

  // Video Speed and Audio Speed in the native panel are how fast the latest data came in
  // while it was being downloaded, and they keep that value between segments. Here it is
  // all threads of a kind together over the last few seconds; the pauses between segments
  // do not count, and the value stays until new data arrives.
  const SPEED_WINDOW_MS = 3000;
  const speedMeters = { video: { busySince: 0, spans: [], samples: [], shown: 0 }, audio: { busySince: 0, spans: [], samples: [], shown: 0 } };

  // Measured while data comes in and once more when the downloads stop; the value then stays
  // as it was instead of fading while the window slides past the last data.
  function updateSpeed(meter, now) {
    const from = now - SPEED_WINDOW_MS;
    meter.spans = meter.spans.filter(([, end]) => end > from);
    meter.samples = meter.samples.filter((sample) => sample.at > from);
    const busyMs = meter.spans.reduce((sum, [start, end]) => sum + end - Math.max(start, from), 0)
      + (meter.busySince ? now - Math.max(meter.busySince, from) : 0);
    const bytes = meter.samples.reduce((sum, sample) => sum + sample.bytes, 0);
    // Bytes per millisecond times 8 is kilobits per second.
    if (bytes > 0 && busyMs >= 250) meter.shown = Math.round(bytes * 8 / busyMs);
  }

  function trackBusy(kind, now) {
    const meter = speedMeters[kind];
    if (!meter) return;
    const busy = [...transfers.values()].some((item) => item.kind === kind && item.state === "active");
    if (busy && !meter.busySince) meter.busySince = now;
    else if (!busy && meter.busySince) {
      meter.spans.push([meter.busySince, now]);
      meter.busySince = 0;
      updateSpeed(meter, now);
    }
  }

  function measuredSpeed(kind, now) {
    const meter = speedMeters[kind];
    if (meter.busySince) updateSpeed(meter, now);
    return meter.shown;
  }

  // Bilibili's "视频统计信息" panel reads its own player core, which downloads nothing while
  // BTR plays the video, so its hosts, speeds and segment counts would be stale. The same
  // rows show what BTR plays and downloads instead.
  function nativeInfoValues() {
    const info = player?.getDebug?.();
    // In the compatibility mode the native core knows the codec, resolution and segments;
    // only the download rows belong to BTR.
    if (player?.nativeTransport) {
      if (!player.transportActive) return null;
      const now = Date.now();
      while (recentBytes.length && now - recentBytes[0].at > 1000) recentBytes.shift();
      return {
        "Player Type": "BTR Native (兼容模式)",
        "Video Host": lastHostByKind.video || undefined,
        "Audio Host": lastHostByKind.audio || undefined,
        "Video Speed": `${measuredSpeed("video", now)} Kbps`,
        "Audio Speed": `${measuredSpeed("audio", now)} Kbps`,
        "Network Activity": `${Math.round(recentBytes.reduce((sum, item) => sum + item.bytes, 0) / 1024)} KB`
      };
    }
    if (!info?.videoType || playerContainer?.dataset.btrMseActive !== "true") return null;
    const now = Date.now();
    while (recentBytes.length && now - recentBytes[0].at > 1000) recentBytes.shift();
    const track = info.tracks?.find((item) => item.kind === "video");
    const frames = player.video?.getVideoPlaybackQuality?.();
    return {
      "Mime Type": `${info.videoType}, ${info.audioType}`,
      "Player Type": "BTR Native",
      "Resolution": info.width && info.height ? `${info.width} x ${info.height}@${Number((Number(info.frameRate) || 0).toFixed(3))}` : undefined,
      "Video DataRate": `${Math.round(info.videoBandwidth / 1000)} Kbps [${String(info.codec).toUpperCase()}]`,
      "Audio DataRate": `${Math.round(info.audioBandwidth / 1000)} Kbps`,
      "Segments": track ? `${track.nextIndex} / ${track.segments}${info.lastSeekMs ? `，跳转恢复 ${(info.lastSeekMs / 1000).toFixed(1)} 秒，之后卡顿 ${info.stallsAfterSeek} 次` : ""}` : undefined,
      "Dropped Frames": frames ? `${frames.droppedVideoFrames} / ${frames.totalVideoFrames}` : undefined,
      "Video Host": lastHostByKind.video || undefined,
      "Audio Host": lastHostByKind.audio || undefined,
      "Video Speed": `${measuredSpeed("video", now)} Kbps`,
      "Audio Speed": `${measuredSpeed("audio", now)} Kbps`,
      "Network Activity": `${Math.round(recentBytes.reduce((sum, item) => sum + item.bytes, 0) / 1024)} KB`
    };
  }

  function updateNativeInfoPanel() {
    const panel = playerContainer?.querySelector(".bpx-player-info-panel") || null;
    if (panel !== infoPanel) {
      infoPanelObserver?.disconnect();
      infoPanel = panel;
      infoPanelObserver = panel ? new MutationObserver(updateNativeInfoPanel) : null;
      infoPanelObserver?.observe(panel, { childList: true, subtree: true, characterData: true });
    }
    const values = panel && nativeInfoValues();
    if (!values) return;
    for (const line of panel.querySelectorAll(".info-line")) {
      const title = String(line.querySelector(".info-title")?.textContent || "").replace(/:\s*$/, "").trim();
      const data = line.querySelector(".info-data");
      if (data && values[title] !== undefined && data.textContent !== values[title]) data.textContent = values[title];
    }
    // Our own writes are not new native updates.
    infoPanelObserver?.takeRecords();
  }

  async function startPlayer() {
    clearTimeout(restartTimer);
    restartTimer = null;
    if (!settingsLoaded) {
      restartTimer = setTimeout(startPlayer, 100);
      return;
    }
    const identity = routeIdentity();
    if (!identity || (regionPlaybackHint && regionPlaybackHint.videoPartKey !== identity.videoPartKey)) regionPlaybackHint = null;
    if (!settings.enabled || !identity) {
      pendingPodSwitch = null;
      clearTakeoverFailure();
      stats.lastError = "";
      if (regionBootstrap) {
        advanceRouteGeneration(new DOMException("Region bootstrap disabled", "AbortError"));
        routeRequestController?.abort();
        routeRequestController = null;
        startingRoute = "";
      }
      if (player) stopPlayer(true);
      removeRegionBootstrapMount();
      if (regionState.regionMode === "off") setRegionContent("OFF", null);
      else if (settings.enabled && !identity && regionContent.state !== "INVALID_IDENTITY") {
        setRegionContent("INVALID_IDENTITY", null, null, { bootstrapUsed: false, bootstrapReason: "" });
      }
      return;
    }
    if (pendingPodSwitch) {
      if (Date.now() >= pendingPodSwitch.expiresAt) pendingPodSwitch = null;
      else if ((pendingPodSwitch.fromRoute && identity.key === pendingPodSwitch.fromRoute) || Date.now() < pendingPodSwitch.readyAt) {
        stats.playerState = "waiting";
        schedulePublish();
        restartTimer = setTimeout(startPlayer, 100);
        return;
      }
    }
    const route = identity.key;
    if (identity.family === "pgc") {
      if (regionBlockedRoute === route) return;
      if (player) stopPlayer(true);
      removeRegionBootstrapMount();
      regionBlockedRoute = route;
      stats.playerState = "waiting";
      const hasNativePlayer = Boolean(findContainer());
      setRegionContent(identity.regionMode === "off" ? "OFF" : hasNativePlayer ? "UNVERIFIED" : "UNSUPPORTED_PGC", identity, null, {
        resolverType: hasNativePlayer ? "native-pgc" : "", bootstrapUsed: false,
        bootstrapReason: identity.regionMode === "off" ? "" : hasNativePlayer ? "native-player-present" : "no-verified-pgc-resolver"
      });
      return;
    }
    if (regionBootstrap && (regionBootstrap.route !== route || regionBootstrap.contentKey !== identity.contentKey || regionBootstrap.regionMode !== identity.regionMode)) {
      regionBootstrap.controller.abort(new DOMException("Region content identity changed", "AbortError"));
      regionBootstrap = null;
      advanceRouteGeneration(new DOMException("Region content identity changed", "AbortError"));
      routeRequestController = null;
      startingRoute = "";
      removeRegionBootstrapMount();
      routePlayinfo.delete(identity.key);
      routeCids.delete(identity.key);
      regionBlockedRoute = "";
      setRegionContent(identity.regionMode === "off" ? "OFF" : "UNVERIFIED", identity, null, { bootstrapUsed: false, bootstrapReason: "identity-changed" });
      restartTimer = setTimeout(startPlayer, 0);
      return;
    }
    if (activeProbe && activeProbe.identityKey !== route) cancelActiveProbe();
    if (regionBlockedRoute === route) {
      stats.playerState = "native-fallback";
      schedulePublish();
      return;
    }
    preconnectCdnNodes(route);
    if (takeoverFailureRoute && takeoverFailureRoute !== route) {
      clearTakeoverFailure();
      stats.lastError = "";
    }
    if (!player && failedRoute === route) return;
    if (player && playerRoute === route && playerContainer?.isConnected && player.video?.isConnected) return;
    let container = findContainer();
    if (regionBootstrap && container) {
      regionBootstrap.controller.abort(new DOMException("Native player became available", "AbortError"));
      regionBootstrap = null;
      advanceRouteGeneration(new DOMException("Native player became available", "AbortError"));
      routeRequestController = null;
      startingRoute = "";
      removeRegionBootstrapMount();
      setRegionContent("UNVERIFIED", identity, null, { bootstrapUsed: false, bootstrapReason: "native-player-appeared" });
      restartTimer = setTimeout(startPlayer, 0);
      return;
    }
    if (startingRoute === route) return;
    if (!container && identity.regionMode !== "off") {
      if (regionBootstrapMount?.element?.isConnected && regionBootstrapMount.contentKey === identity.contentKey) {
        container = regionBootstrapMount.element;
      } else {
        if (regionBootstrapMount) removeRegionBootstrapMount();
        const generation = routeGeneration;
        beginRegionBootstrap(identity, route, generation);
        return;
      }
    }
    // Bilibili's playback core appears a moment after its player. The compatibility mode
    // needs it, so each video waits briefly for it instead of falling back at once.
    const rangeTransport = identity.transportMode === "compat" ? root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__ : null;
    if (container && rangeTransport && !rangeTransport.supports(container)) {
      if (nativeCoreWait?.route !== route) nativeCoreWait = { route, at: Date.now() };
      if (Date.now() - nativeCoreWait.at < 3000) {
        restartTimer = setTimeout(startPlayer, 250);
        return;
      }
    } else {
      nativeCoreWait = null;
    }
    if (!container) {
      stats.playerState = stats.takeoverError?.route === route ? "error" : "waiting";
      schedulePublish();
      restartTimer = setTimeout(startPlayer, 350);
      return;
    }
    if (handleOpenBreaker(identity, route, container)) return;
    const probeTicket = acquireProbe(identity);
    if (!probeTicket.allowed) {
      if (takeoverCircuitOpen(route)) handleOpenBreaker(identity, route, container);
      return;
    }
    const generation = routeGeneration;
    let playinfo = currentPlayinfo(identity);
    notices?.log("准备接管这个视频", playinfo ? "已经有下载地址，可以继续准备播放。" : "还没有下载地址，正在向 B 站请求。", "info", "", route, "takeover");
    if (!playinfo) {
      startingRoute = route;
      routeRequestController?.abort();
      const controller = new AbortController();
      routeRequestController = controller;
      const releaseGeneration = trackGenerationController(controller, generation);
      stats.playerState = "waiting";
      schedulePublish();
      try {
        playinfo = await fetchRoutePlayinfo(identity, controller.signal);
      } catch (error) {
        if (error?.name !== "AbortError" && generation === routeGeneration && routeIdentity()?.key === route && routeIdentity()?.contentKey === identity.contentKey) {
          if (identity.regionMode !== "off") {
            // A control-plane failure has its own health and retry boundary. Keep it out of
            // route scoring and the player breaker; native playback remains in Bilibili's hands.
            regionBlockedRoute = route;
            stats.playerState = "native-fallback";
            stats.lastError = String(error?.message || error).slice(0, 180);
            const regionFailure = regionResolver.classifyFailure(error);
            setRegionContent(regionFailure, identity, error, { resolverType: "ugc-view-playurl", bootstrapUsed: false, bootstrapReason: "playinfo-failed" });
            if (regionFailure === "NETWORK_ERROR") reportRegionHealth("degraded", identity.regionMode);
            notices?.log("地區播放資訊暫不可用", "已停止此模式的自動重試；CDN 與播放器健康度不受影響。可切換地區模式或手動重試。", "info", "", route, "settings");
            publish();
            cancelActiveProbe(route);
            return;
          }
          recordBreakerFailure(route, error, "transport");
          recordTakeoverFailure(route, "playinfo", error);
          restartTimer = setTimeout(startPlayer, stats.takeoverError?.route === route ? 2500 : 700);
        } else {
          cancelActiveProbe(route);
        }
        return;
      } finally {
        releaseGeneration();
        if (startingRoute === route) startingRoute = "";
        if (routeRequestController === controller) routeRequestController = null;
      }
      if (generation !== routeGeneration || routeIdentity()?.key !== route || routeIdentity()?.contentKey !== identity.contentKey) return;
    }
    if (identity.regionMode !== "off") {
      setRegionContent("UNLOCKED", identity, null, { resolverType: "ugc-view-playurl", bootstrapUsed: false, bootstrapReason: "native-player-present" });
    }
    if (player) stopPlayer(false);
    stats.playerState = "loading";
    stats.lastError = "";
    stats.mode = settings.mode;
    publish();
    const isPodSwitch = Boolean(pendingPodSwitch && identity.key !== pendingPodSwitch.fromRoute);
    const lifecycle = ++playerLifecycle;
    if (cdnBanRoute !== route) {
      cdnBans?.reset();
      cdnBanRoute = route;
    }
    const preferredQuality = nativeQuality();
    const preferredCodec = nativeCodec();
    const preferredAudio = nativeAudio();
    const playbackRestore = identity.transportMode === "full" && regionPlaybackHint?.videoPartKey === identity.videoPartKey
      ? regionPlaybackHint
      : null;
    const isRegionBootstrapMount = container === regionBootstrapMount?.element;
    const resumeAfterStop = playbackRestore ? false : takeResumeHint(autoRetakeRoute === route && autoRetakeCount > 0);
    for (const meter of Object.values(speedMeters)) meter.shown = 0;
    try {
      // The compatibility mode needs Bilibili's own playback core; without it the video is
      // taken over as usual.
      const transport = identity.transportMode === "compat" ? root.__BILI_NATIVE_RANGE_PLAYER_FACTORY__ : null;
      const factory = transport?.supports(container) ? transport : playerFactory;
      if (playbackRestore) {
        const video = container.querySelector("video");
        if (video) {
          video.volume = playbackRestore.volume;
          video.muted = playbackRestore.muted;
          video.playbackRate = playbackRestore.playbackRate;
        }
      }
      let fatalReported = false;
      const nextPlayer = factory.createNativePlayer({
        container,
        identity,
        preferredQuality,
        preferredCodec,
        preferredAudio,
        // A collection item is a different video. Its native <video> element
        // can still expose the previous item's currentTime until new metadata
        // arrives, so carrying that value across would clamp short videos to
        // their final frame and make the switch look frozen.
        initialTime: isPodSwitch ? 0 : playbackRestore ? playbackRestore.time : undefined,
        initialTimeSource: isPodSwitch ? "NEW_CONTENT" : playbackRestore ? "REGION_RESTORE" : undefined,
        initialResume: isPodSwitch ? pendingPodSwitch.resume : playbackRestore ? playbackRestore.playing : resumeAfterStop ? true : undefined,
        autoplay: nativeAutoplay(),
        getSettings: () => settings,
        nativeFetch,
        poster: String(root.__INITIAL_STATE__?.videoData?.pic || ""),
        onTransfer,
        cdnBans,
        onLog(title, detail, level = "info", category = "other") {
          if (lifecycle !== playerLifecycle) return;
          notices?.log(title, detail, level, "", route, category);
        },
        onNativeSourceChange(detail) {
          if (lifecycle !== playerLifecycle) return;
          notices?.detach("B 站正在切换视频，准备重新接管");
          handleNativeSourceChange(route, lifecycle, detail?.resume);
        },
        onHandoffAbort({ reason = "handoff_aborted", previousCommittedOwner = false, committedOwnerPresent = previousCommittedOwner, resumeWanted = false } = {}) {
          const current = player;
          if (lifecycle !== playerLifecycle || !current || playerRoute !== route
              || current.video !== container.querySelector("video")) return;
          // A failed provisional replacement does not surrender the already committed
          // player. The runtime keeps that owner's source/session attached and usable.
          if (committedOwnerPresent) return;
          // A pre-commit failure leaves Bilibili in charge. Drop the provisional control
          // plane entry without reloading a native source that was never replaced.
          notices?.detach("接管未完成，已交回 B 站播放器");
          cancelDeadlineRefresh();
          clearTimeout(restartTimer);
          playerLifecycle += 1;
          player = null;
          playerRoute = "";
          playerContainer = null;
          qualityPlayer = null;
          syncedQuality = 0;
          codecPlayer = null;
          syncedCodec = "";
          nativeCoreWait = null;
          const restoreNative = Boolean(previousCommittedOwner) && reason !== "source_changed";
          current.destroy({ resumeNative: restoreNative, resumeIntent: resumeWanted });
          if (!current.nativeTransport) resumeNativeSchedulers();
          failedRoute = reason === "source_changed" ? "" : route;
          stats.playerState = "native-fallback";
          publish();
          if (!settings.enabled) return;
          if (reason === "source_changed") restartTimer = setTimeout(startPlayer, 650);
          else scheduleAutoRetake(route);
        },
        onSegment(event) {
          if (lifecycle !== playerLifecycle || fatalReported) return;
          if (Number(event.bytes) > 0 && ["video", "audio"].includes(event.kind)) markProbeProgress(route, "media-range");
          notices?.log("下载好的数据已经交给播放器", `这段${KIND_LABELS[event.kind] || "视频"}数据有 ${Math.round(event.bytes / 1024)} KiB，由 ${event.pieces} 路下载完成。`, "success", `segment-${event.kind}`, route, "buffer");
          if (takeoverFailureRoute === route || stats.takeoverError?.route === route) {
            clearTakeoverFailure();
            stats.lastError = "";
          }
          stats.acceleratedRequests += 1;
          stats.acceleratedBytes += Number(event.bytes) || 0;
          stats.parallelSubrequests += Number(event.pieces) || 0;
          publish();
        },
        onState(next) {
          if (lifecycle !== playerLifecycle || fatalReported) return;
          if (next.playerState === "ready") markProbeProgress(route, "ready");
          else resetProbeStability(route);
          if (next.playerState !== stats.playerState || next.quality !== stats.quality) notices?.log(STATE_LABELS[next.playerState] || "播放状态发生变化", `当前清晰度是 ${next.quality || "默认清晰度"}，已经缓冲 ${(Number(next.bufferedAhead) || 0).toFixed(1)} 秒。`, next.playerState === "error" ? "error" : ["ready", "ended"].includes(next.playerState) ? "success" : "info", "", route, "playback");
          stats.mode = next.mode || settings.mode;
          stats.playerState = next.playerState || stats.playerState;
          if (next.playerState === "ready" && (takeoverFailureRoute === route || stats.takeoverError?.route === route)) {
            clearTakeoverFailure();
            stats.lastError = "";
          }
          stats.quality = next.quality || stats.quality;
          stats.bufferedAhead = Number(next.bufferedAhead) || 0;
          if (typeof next.lastError === "string") stats.lastError = next.lastError.slice(0, 180);
          const byHost = new Map();
          for (const item of next.cdnHosts || []) {
            const current = byHost.get(item.host);
            if (!current || current.state === "untested" || ["blocked", "banned"].includes(item.state)) byHost.set(item.host, item);
          }
          stats.cdnHosts = Array.from(byHost.values()).slice(0, 32);
          stats.discoveredCdns = stats.cdnHosts.length;
          stats.healthyCdns = stats.cdnHosts.filter((item) => item.state === "healthy").length;
          stats.blockedCdns = stats.cdnHosts.filter((item) => ["blocked", "banned"].includes(item.state)).length;
          schedulePublish();
        },
        onFatal(error, failureDomain = "mse", { committedOwnerKept = false } = {}) {
          if (lifecycle !== playerLifecycle || fatalReported) return;
          // One fatal report per player. A failed provisional replacement while the committed
          // session still plays is not one: as before 0.7.3, that session's next "ready" state
          // stops the fallback timer below.
          if (!committedOwnerKept) fatalReported = true;
          if (isRegionBootstrapMount) {
            cancelActiveProbe(route);
            regionBlockedRoute = route;
            stats.lastError = String(error?.message || error).slice(0, 180);
            setRegionContent("BOOTSTRAP_FAILED", identity, Object.assign(error || new Error("Region Full mount failed"), { regionClass: "BOOTSTRAP_FAILED" }), {
              resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "full-playback-failed"
            });
            setTimeout(() => {
              if (lifecycle !== playerLifecycle || playerRoute !== route) return;
              stopPlayer(false);
              removeRegionBootstrapMount();
              stats.playerState = "error";
              publish();
            }, 0);
            return;
          }
          remember("playback failed", error?.message || error);
          failedRoute = route;
          recordTakeoverFailure(route, failureDomain === "transport" ? "transport" : "mse", error, true);
          const breakerState = recordBreakerFailure(route, error, failureDomain);
          if (tryFullToCompat(route, error, failureDomain, identity, container)) return;
          if (breakerState.state === "OPEN") scheduleBreakerProbe(route);
          setTimeout(() => {
            if (lifecycle === playerLifecycle && player && playerRoute === route && stats.playerState === "error") {
              stopPlayer(true);
              stats.playerState = "native-fallback";
              publish();
              if (takeoverCircuitOpen(route)) scheduleBreakerProbe(route);
              else scheduleAutoRetake(route);
            }
          }, 3500);
        },
        playinfo
      });
      if (lifecycle !== playerLifecycle) {
        nextPlayer?.destroy?.({ resumeNative: false });
        return;
      }
      player = nextPlayer;
      markProbeProgress(route, "created");
      if (playbackRestore && regionPlaybackHint === playbackRestore) regionPlaybackHint = null;
      remember("took over", `${route}${nextPlayer.nativeTransport ? " (兼容模式)" : ""}`);
      stats.architecture = nextPlayer.nativeTransport ? "native-player-range-transport" : "bilibili-native-ui-progressive-mse-0.8-core";
      playerRoute = route;
      playerContainer = container;
      suppressNativeSchedulers();
      qualityPlayer = nextPlayer;
      syncedQuality = preferredQuality;
      codecPlayer = nextPlayer;
      syncedCodec = preferredCodec;
      notices?.attach(nextPlayer.video, route, lifecycle, () => lifecycle === playerLifecycle && player === nextPlayer && playerRoute === routeIdentity()?.key && playerContainer?.isConnected && !["error", "native-fallback", "disabled"].includes(stats.playerState));
      if (isPodSwitch) {
        trustedPodVideoKey = identity.videoKey;
        pendingPodSwitch = null;
      }
    } catch (error) {
      if (lifecycle !== playerLifecycle) return;
      if (isRegionBootstrapMount) {
        cancelActiveProbe(route);
        regionBlockedRoute = route;
        stats.playerState = "error";
        stats.lastError = String(error?.message || error).slice(0, 180);
        setRegionContent("BOOTSTRAP_FAILED", identity, Object.assign(error, { regionClass: "BOOTSTRAP_FAILED" }), {
          resolverType: "ugc-view-playurl", bootstrapUsed: true, bootstrapReason: "full-mount-create-failed"
        });
        removeRegionBootstrapMount();
        publish();
        return;
      }
      recordTakeoverFailure(route, "create", error, true);
      const breakerState = recordBreakerFailure(route, error, "mse");
      if (tryFullToCompat(route, error, "mse", identity, container)) return;
      if (breakerState.state === "OPEN") {
        stats.playerState = "native-fallback";
        schedulePublish();
        scheduleBreakerProbe(route);
        return;
      }
      restartTimer = setTimeout(startPlayer, 2000);
    }
  }

  function restartPlayer(force = false) {
    clearTimeout(restartTimer);
    const identity = routeIdentity();
    if (!force && player && identity?.key === playerRoute && playerContainer?.isConnected && player.video?.isConnected) return;
    observedPageIdentity = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__) || null;
    advanceRouteGeneration(new DOMException("Playback session restarted", "AbortError"));
    routeRequestController?.abort();
    routeRequestController = null;
    startingRoute = "";
    failedRoute = "";
    if (player) stopPlayer(false);
    if (regionBootstrapMount && (!identity || identity.contentKey !== regionBootstrapMount.contentKey || identity.regionMode === "off" || !settings.enabled)) {
      removeRegionBootstrapMount();
    }
    if (identity && identity.contentKey !== regionContentKey) {
      routePlayinfo.delete(identity.key);
      routeCids.delete(identity.key);
      regionBlockedRoute = "";
      setRegionContent(identity.regionMode === "off" ? "OFF" : "UNVERIFIED", identity, null, {
        resolverType: "", bootstrapUsed: false, bootstrapReason: "content-identity-changed"
      });
    }
    restartTimer = setTimeout(startPlayer, 50);
  }

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.data?.channel !== CHANNEL) return;
    if (event.data.type === "region-state") {
      applyRegionState(event.data.payload);
    } else if (event.data.type === "settings") {
      const previous = settings;
      const hadLoadedSettings = settingsLoaded;
      settings = core.normalizeSettings(event.data.payload);
      if (previous.takeover !== settings.takeover) compatFallbackKey = "";
      settingsLoaded = true;
      notices?.configure(settings);
      const serversChanged = settings.mode === "custom" && previous.customHosts.join(",") !== settings.customHosts.join(",");
      if (!hadLoadedSettings || previous.enabled !== settings.enabled || previous.takeover !== settings.takeover || previous.mode !== settings.mode || previous.concurrency !== settings.concurrency || previous.autoConcurrency !== settings.autoConcurrency || serversChanged) {
        const cdn = settings.mode === "overseas" ? "海外 CDN"
          : settings.mode !== "custom" ? "大陆 CDN"
            : settings.customHosts.length ? `自定义的 ${settings.customHosts.length} 个服务器` : "大陆 CDN（自定义里还没选服务器）";
        const threads = settings.autoConcurrency ? `线程数自动调整（当前 ${autoThreads?.threads() || 8}，8 到 32）` : `开启 ${settings.concurrency} 条下载线程`;
        notices?.log("设置已经生效", `${settings.takeover === "compat" ? "兼容模式" : "全接管"}，使用${cdn}，${threads}。`, "success", "", undefined, "settings");
      }
      stats.autoThreads = settings.autoConcurrency ? autoThreads?.threads() || 0 : 0;
      stats.mode = settings.mode;
      syncSettingsMenu();
      if (!settings.enabled) {
        clearTakeoverFailure();
        clearTakeoverCircuit();
        failedRoute = "";
        stats.lastError = "";
        if (regionBootstrap) {
          advanceRouteGeneration(new DOMException("BTR disabled", "AbortError"));
          routeRequestController?.abort();
          routeRequestController = null;
          startingRoute = "";
          setRegionContent(regionState.regionMode === "off" ? "OFF" : "UNVERIFIED", routeIdentity(), null, {
            bootstrapUsed: false, bootstrapReason: "btr-disabled"
          });
        }
        stopPlayer(true);
        removeRegionBootstrapMount();
      }
      else if (!previous.enabled || previous.takeover !== settings.takeover) {
        if (previous.takeover !== settings.takeover) {
          clearTakeoverCircuit();
          failedRoute = "";
          // Compat needs a playable native source and the schedulers stopped by Full.
          if (settings.takeover === "compat" && player && !player.nativeTransport) stopPlayer(true);
        }
        restartPlayer(true);
      }
      else {
        // The download lists read the CDN mode and servers for every request, so a new choice
        // applies to the next downloads. Restarting the player used to send the video back to
        // its start.
        if (hadLoadedSettings && (previous.mode !== settings.mode || serversChanged) && playerRoute) preconnectCdnNodes(playerRoute);
        player?.applySettings?.(settings);
        startPlayer();
      }
    } else if (event.data.type === "get-stats") {
      publish();
    } else if (event.data.type === "retry-takeover") {
      clearTimeout(autoRetakeTimer);
      autoRetakeCount = 0;
      clearTakeoverFailure();
      clearTakeoverCircuit();
      regionBlockedRoute = "";
      stats.lastError = "";
      failedRoute = "";
      restartPlayer(true);
    }
  });

  const nativePushState = history.pushState.bind(history);
  const nativeReplaceState = history.replaceState.bind(history);
  const pathVideoKey = () => urlPathId().toLowerCase();
  history.pushState = function (...args) {
    const previousPathVideoKey = pathVideoKey();
    const result = nativePushState(...args);
    if (!pendingPodSwitch && pathVideoKey() !== previousPathVideoKey) trustedPodVideoKey = "";
    restartPlayer(false);
    return result;
  };
  history.replaceState = function (...args) {
    const previousPathVideoKey = pathVideoKey();
    const result = nativeReplaceState(...args);
    if (!pendingPodSwitch && pathVideoKey() !== previousPathVideoKey) trustedPodVideoKey = "";
    restartPlayer(false);
    return result;
  };
  root.addEventListener("popstate", () => {
    trustedPodVideoKey = "";
    restartPlayer(false);
  });
  document.addEventListener("click", preparePodSwitch, true);
  document.addEventListener("click", watchQualityMenu, true);
  const settingsObserver = new MutationObserver(scheduleSettingsMenuSync);
  const startSettingsObserver = () => {
    if (!document.documentElement) {
      document.addEventListener("readystatechange", startSettingsObserver, { once: true });
      return;
    }
    settingsObserver.observe(document.documentElement, { childList: true, subtree: true });
    syncSettingsMenu();
  };
  startSettingsObserver();
  setInterval(() => {
    const pageIdentity = regionResolver?.parseContentIdentity?.(location.href, root.__INITIAL_STATE__) || null;
    const transition = regionResolver?.classifyContentIdentityTransition?.(observedPageIdentity, pageIdentity)
      || ((pageIdentity?.contentKey || "") === (observedPageIdentity?.contentKey || "") ? "SAME" : "CONTENT_CHANGE");
    if (transition === "METADATA_ENRICHMENT") {
      observedPageIdentity = pageIdentity;
      const identity = routeIdentity();
      if (identity?.key && Number(pageIdentity?.cid) > 0) routeCids.set(identity.key, Number(pageIdentity.cid));
      remember("region content identity enriched", `${regionResolver?.semanticContentKey?.(pageIdentity) || identity?.videoPartKey || "ugc"} cid=${Number(pageIdentity?.cid) || 0}`);
    } else if (transition !== "SAME") {
      if (regionState.regionMode !== "off") restartPlayer(true);
      else observedPageIdentity = pageIdentity;
    } else {
      observedPageIdentity = pageIdentity;
    }
    const identity = routeIdentity();
    if (settingsLoaded && settings.enabled && (!player || playerRoute !== identity?.key || !playerContainer?.isConnected || !player.video?.isConnected)) startPlayer();
    else {
      syncNativeQuality();
      syncNativeCodec();
      resolveNativeQualitySwitch();
      suppressNativeSchedulers();
      refreshExpiringPlayinfo();
    }
    updateNativeInfoPanel();
    syncSettingsMenu();
  }, 1000);

  Object.defineProperty(root, "__biliThreadRipperDebug", {
    configurable: false,
    value: Object.freeze({
      getPlayer: () => player,
      getSettings: () => ({ ...settings }),
      getStats: () => ({ ...stats,
        takeoverError: stats.takeoverError ? { ...stats.takeoverError } : null,
        regionContent: stats.regionContent ? { ...stats.regionContent, identity: stats.regionContent.identity ? { ...stats.regionContent.identity } : null } : null,
        threadSpeeds: stats.threadSpeeds.map((item) => ({ ...item }))
      }),
      restart: () => restartPlayer(true),
      // Everything needed to see where the time went: run copy(__biliThreadRipperDebug.report())
      // in the console and paste the result.
      report: () => {
        const debug = player?.getDebug?.() || {};
        const { timeline = [], ...rest } = debug;
        const identity = routeIdentity();
        // Node names and states only: no download address or account data.
        return JSON.stringify({
          version: stats.version, scriptManager: document.documentElement?.getAttribute("data-btr-userscript-manager") || "", at: Math.round(performance.now()),
          identity: identity ? { bvid: identity.bvid || "", aid: identity.aid || 0, part: identity.part || 1,
            transportMode: identity.transportMode, regionMode: identity.regionMode } : null,
          region: {
            mode: regionState.regionMode,
            companionAvailability: regionState.availability,
            proxyOwnership: regionState.controlOwnership,
            proxyHealth: regionState.health,
            contentRegionState: regionContent.state,
            resolverType: regionContent.resolverType,
            identity: regionContent.identity ? { ...regionContent.identity } : null,
            generation: regionContent.generation,
            lastRegionErrorClass: regionContent.lastErrorClass,
            bootstrapUsed: regionContent.bootstrapUsed,
            bootstrapReason: regionContent.bootstrapReason
          },
          settings: { takeover: settings.takeover, mode: settings.mode, customHosts: settings.customHosts.slice(), concurrency: settings.concurrency, codec: nativeCodec() || "default" },
          state: stats.playerState, lastError: stats.lastError,
          fallback: { breakers: identity ? {
            full: takeoverCircuitState(`${identity.videoPartKey}|full|${identity.regionMode}`),
            compat: takeoverCircuitState(`${identity.videoPartKey}|compat|${identity.regionMode}`)
          } : {}, effectiveTransport: identity?.transportMode || settings.takeover, transitions: fallbackTransitions.slice() },
          player: rest, nodes: stats.cdnHosts.map((item) => ({ ...item })), bannedNodes: cdnBans?.hosts?.() || [], page: pageEvents.slice(), timeline
        }, null, 1);
      },
      version: "0.7.3-experimental"
    })
  });
  publish();
})(globalThis);

/* src/live-core.js */
(function installLiveCore(root) {
  "use strict";

  // The parts of the live module that carry logic: playinfo parsing, playlist parsing,
  // P2P/proxy URL handling and the host pool. No DOM and no timers, so dev tests can run
  // all of it in Node.

  // fMP4 HLS nodes that accept each other's signatures, verified by probing real streams
  // (2026-09): a segment signed for one of them downloads from all of them with HTTP 206,
  // while FLV-line (ov-gotcha07) and TS-line (gotcha105) nodes answer 403. The pool probes
  // each candidate once per stream before trusting it.
  const KNOWN_FMP4_HOSTS = Object.freeze([
    "d1--cn-gotcha204.bilivideo.com",
    "d1--cn-gotcha208.bilivideo.com",
    "d1--ov-gotcha208.bilivideo.com",
    "d1--ov-gotcha208b.bilivideo.com"
  ]);

  const LIVE_HOST_RE = /(?:^|\.)bilivideo\.(?:com|cn|net)$/i;
  const P2P_HOST_RE = /(?:^|\.)(?:mcdn\.bilivideo\.(?:com|cn|net)|szbdyd\.com|nexusedgeio\.com|ahdohpiechei\.com)$/i;
  // A stream URL wrapped in a commercial relay: https://xxx.smtcdns.net/d1--yy.bilivideo.com/...
  const PROXY_WRAP_RE = /^(https?:)\/\/[\w.-]+\.smtcdns\.(?:net|com)\/([\w-]+\.bilivideo\.(?:com|cn|net))(\/.*)$/i;

  function hostnameOf(value) {
    try { return new URL(value).hostname.toLowerCase(); }
    catch (_error) { return ""; }
  }

  function isLiveSegmentUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && LIVE_HOST_RE.test(url.hostname) && /\/live-bvc\//.test(url.pathname) && /\.m4s$/i.test(url.pathname);
    } catch (_error) { return false; }
  }

  function isLivePlaylistUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && LIVE_HOST_RE.test(url.hostname) && /\.m3u8$/i.test(url.pathname);
    } catch (_error) { return false; }
  }

  function isP2pUrl(value) {
    const host = hostnameOf(value);
    if (!host) return false;
    return P2P_HOST_RE.test(host) || host.split(".")[0].includes("302");
  }

  // A smtcdns-wrapped URL unwraps to the official node it relays for; anything else
  // returns "" and stays untouched.
  function unwrapProxyUrl(value) {
    const match = PROXY_WRAP_RE.exec(String(value || ""));
    return match ? `${match[1]}//${match[2]}${match[3]}` : "";
  }

  // The playurl of getRoomPlayInfo, flattened to one entry per protocol/format/codec.
  function parseRoomPlayInfo(payload) {
    const playurl = payload?.data?.playurl_info?.playurl
      || payload?.result?.playurl_info?.playurl
      || payload?.playurl_info?.playurl;
    const out = [];
    for (const stream of playurl?.stream || []) {
      for (const format of stream.format || []) {
        for (const codec of format.codec || []) {
          const urls = (codec.url_info || [])
            .map((info) => ({ host: String(info?.host || ""), extra: String(info?.extra || "") }))
            .filter((info) => info.host && !isP2pUrl(info.host));
          if (!urls.length || !codec.base_url) continue;
          out.push({
            protocol: String(stream.protocol_name || ""),
            format: String(format.format_name || ""),
            codec: String(codec.codec_name || ""),
            qn: Number(codec.current_qn) || 0,
            acceptQn: Array.isArray(codec.accept_qn) ? codec.accept_qn.map(Number) : [],
            baseUrl: String(codec.base_url),
            urls
          });
        }
      }
    }
    return out;
  }

  function segmentNumber(name) {
    const match = /(\d+)\.m4s$/i.exec(String(name || ""));
    return match ? Number(match[1]) : 0;
  }

  // A live media playlist. Segment URLs resolve against the playlist URL, so a playlist
  // fetched from any node names segments on that same node.
  function parseM3u8(text, playlistUrl) {
    const lines = String(text || "").split(/\r?\n/);
    const segments = [];
    let mapUrl = "";
    let duration = 0;
    for (const line of lines) {
      if (line.startsWith("#EXT-X-MAP")) {
        const uri = /URI="([^"]+)"/.exec(line)?.[1];
        if (uri) try { mapUrl = new URL(uri, playlistUrl).href; } catch (_error) {}
        continue;
      }
      if (line.startsWith("#EXTINF")) {
        duration = Number(/#EXTINF:([\d.]+)/.exec(line)?.[1]) || 0;
        continue;
      }
      if (!line || line.startsWith("#")) continue;
      try {
        segments.push({ name: line.trim(), url: new URL(line.trim(), playlistUrl).href, num: segmentNumber(line), duration });
      } catch (_error) {}
      duration = 0;
    }
    return { mapUrl, segments, lastNum: segments.at(-1)?.num || 0 };
  }

  // Node health for one live stream. Live pieces are one second long, so the pool acts
  // fast: it ranks by first-byte time, blocks a failing node briefly, and bans one that
  // twice sent nothing. An unproven candidate must pass a probe before it enters ranking.
  function createHostPool(options = {}) {
    const health = new Map(); // host -> {fbMs, bps, failures, blockedUntil, lastSuccessAt, proven}
    const now = () => (options.now ? options.now() : Date.now());

    function entry(host) {
      if (!health.has(host)) health.set(host, { fbMs: 0, bps: 0, failures: 0, blockedUntil: 0, lastSuccessAt: 0, proven: false, emptyReplies: 0, banned: false });
      return health.get(host);
    }

    return Object.freeze({
      add(host, proven = false) {
        const item = entry(String(host || "").toLowerCase());
        if (proven) item.proven = true;
      },
      success(host, fbMs, bps) {
        const item = entry(host);
        item.proven = true;
        item.banned = false;
        item.emptyReplies = 0;
        item.failures = 0;
        item.blockedUntil = 0;
        item.lastSuccessAt = now();
        if (Number(fbMs) > 0) item.fbMs = item.fbMs ? item.fbMs * 0.6 + fbMs * 0.4 : fbMs;
        if (Number(bps) > 0) item.bps = item.bps ? item.bps * 0.6 + bps * 0.4 : bps;
      },
      failure(host, receivedBytes = 0) {
        const item = entry(host);
        item.failures += 1;
        item.blockedUntil = now() + Math.min(20000, 1500 * (2 ** Math.min(item.failures, 3)));
        if (Number(receivedBytes) <= 0) {
          item.emptyReplies += 1;
          if (item.emptyReplies >= 2 && !item.banned) {
            item.banned = true;
            try { options.onBan?.(host); } catch (_error) {}
          }
        }
      },
      // Ranked hosts: proven ones by first-byte speed, then unproven candidates. Blocked
      // and banned hosts drop out unless nothing else is left.
      pick(count = 3) {
        const time = now();
        const all = [...health.entries()];
        const open = all.filter(([, item]) => !item.banned && item.blockedUntil <= time);
        const pool = (open.length ? open : all.filter(([, item]) => !item.banned)).length
          ? (open.length ? open : all.filter(([, item]) => !item.banned))
          : all;
        const ranked = pool.sort(([, a], [, b]) =>
          Number(b.proven) - Number(a.proven)
          || (a.fbMs || 9e9) - (b.fbMs || 9e9)
          || (b.bps || 0) - (a.bps || 0));
        return ranked.slice(0, Math.max(1, count)).map(([host]) => host);
      },
      unproven() {
        return [...health.entries()].filter(([, item]) => !item.proven && !item.banned).map(([host]) => host);
      },
      status() {
        const time = now();
        return [...health.entries()].map(([host, item]) => ({
          host,
          state: item.banned ? "banned" : item.blockedUntil > time ? "blocked" : item.proven ? "healthy" : "untested",
          bps: Math.round(item.bps || 0)
        }));
      }
    });
  }

  root.__BILI_LIVE_CORE__ = Object.freeze({
    KNOWN_FMP4_HOSTS,
    createHostPool,
    isLivePlaylistUrl,
    isLiveSegmentUrl,
    isP2pUrl,
    parseM3u8,
    parseRoomPlayInfo,
    segmentNumber,
    unwrapProxyUrl
  });
})(globalThis);

/* src/live-hook.js */
(function installLiveHook(root) {
  "use strict";

  // The live module: only the live site, and the userscript build loads every file on
  // every bilibili page, so the hostname decides. The dev fixtures run on 127.0.0.1 and
  // opt in explicitly.
  if (!/^live\.bilibili\.com$/i.test(root.location?.hostname || "") && root.__BTR_TEST_ALLOW_LIVE__ !== true) return;

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const INSTALL_FLAG = "__biliThreadRipperLiveInstalled";
  const core = root.__BILI_LIVE_CORE__;
  const rangeCore = root.__BILI_RANGE_CORE__;
  const notices = root.__BTR_RUNTIME_NOTICES__;
  if (!core || !rangeCore || typeof root.fetch !== "function" || root[INSTALL_FLAG]) return;
  Object.defineProperty(root, INSTALL_FLAG, { value: true });

  const nativeFetch = root.fetch.bind(root);
  const HEDGE_MS = 400;
  // A piece the player is actively waiting for hedges sooner: pieces are one second long
  // and its own buffer is shallow.
  const URGENT_HEDGE_MS = 150;
  const FIRST_BYTE_TIMEOUT_MS = 2500;
  const SEGMENT_TIMEOUT_MS = 8000;
  const CACHE_LIMIT = 32;
  const CACHE_TTL_MS = 45000;

  let settings = rangeCore.normalizeSettings({});
  let settingsLoaded = false;
  // Off until the saved settings have arrived: a viewer who switched the module off must
  // not be taken over during the first second of the page.
  const liveOn = () => settingsLoaded && settings.enabled && settings.liveEnabled !== false;

  // Bilibili's web player loads P2P SDKs that pull pieces from other viewers over WebRTC.
  // Overseas there are few viewers nearby, so P2P only adds stalls; the mocks keep the
  // player on the HTTP path. (Approach proven by Make-Bilibili-Great-Than-Ever-Before.)
  // The page's own SDK is kept and handed out whenever the module is off.
  class MockPcdn { on() {} off() {} emit() {} destroy() {} }
  for (const name of ["PCDNLoader", "BPP2PSDK", "SeederSDK"]) {
    let real = root[name];
    try {
      Object.defineProperty(root, name, {
        configurable: true,
        get() { return liveOn() ? MockPcdn : real; },
        set(value) { real = value; }
      });
    } catch (_error) {}
  }

  // ---- stats for the settings panel ----
  const stats = {
    version: "0.7.3-experimental",
    architecture: "live-segment-ripper",
    mode: "live",
    playerState: "waiting",
    quality: "直播",
    bufferedAhead: 0,
    acceleratedRequests: 0,
    acceleratedBytes: 0,
    parallelSubrequests: 0,
    activeThreads: 0,
    totalSpeedBps: 0,
    threadSpeeds: [],
    discoveredCdns: 0,
    healthyCdns: 0,
    blockedCdns: 0,
    cdnHosts: [],
    lastHost: "",
    lastError: "",
    takeoverError: null
  };
  const activeTransfers = new Map();
  let transferSequence = 1;
  let publishTimer = null;
  function publish() {
    clearTimeout(publishTimer);
    publishTimer = null;
    const now = Date.now();
    stats.activeThreads = activeTransfers.size;
    stats.totalSpeedBps = Math.round([...activeTransfers.values()].reduce((sum, item) => now - item.at < 2000 ? sum + item.bps : sum, 0));
    if (context) {
      stats.cdnHosts = context.pool.status();
      stats.discoveredCdns = stats.cdnHosts.length;
      stats.healthyCdns = stats.cdnHosts.filter((item) => item.state === "healthy").length;
      stats.blockedCdns = stats.cdnHosts.filter((item) => ["blocked", "banned"].includes(item.state)).length;
    }
    root.postMessage({ channel: CHANNEL, type: "stats", payload: { ...stats } }, "*");
  }
  function schedulePublish() {
    if (!publishTimer) publishTimer = setTimeout(publish, 250);
  }

  // ---- one live stream: the playlist currently being played ----
  // context: { key, playlistUrl, pool, cache: Map(url -> {promise, at, hit}), lastNum, mapUrl, probing }
  let context = null;
  // The stream the player asked for most recently. A playlist answer that arrives late,
  // after the player moved on to another stream, must not bring the old one back.
  let latestPlaylistKey = "";

  const swapHost = (url, host) => { const u = new URL(url); u.hostname = host; u.port = ""; return u.href; };
  // Everything of a stream stops with it: queued prefetches, running downloads, probes.
  function dropContext() {
    if (!context) return;
    context.prefetchQueue.length = 0;
    context.abort.abort(new DOMException("直播已切换或加速已关闭", "AbortError"));
    context = null;
  }
  const directoryOf = (url) => { try { const u = new URL(url); return u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1); } catch (_error) { return ""; } };

  function contextFor(playlistUrl) {
    const key = directoryOf(playlistUrl);
    if (context?.key === key) {
      context.playlistUrl = playlistUrl;
      return context;
    }
    dropContext();
    const pool = core.createHostPool({
      onBan(host) { notices?.log("已停用一个直播节点", `${host} 两次没有返回数据，这个直播接下来不再使用它。`, "error", "", "live", "download"); }
    });
    let origin = "";
    try { origin = new URL(playlistUrl).hostname; } catch (_error) {}
    // The node Bilibili handed out is trusted unless it is a P2P relay. In the custom CDN
    // mode only the servers the viewer picked join it; otherwise the known fMP4 group does.
    if (origin && !core.isP2pUrl(playlistUrl)) pool.add(origin, true);
    const extra = settings.mode === "custom" ? settings.customHosts : core.KNOWN_FMP4_HOSTS;
    for (const host of extra) if (host !== origin) pool.add(host, false);
    context = { key, playlistUrl, pool, cache: new Map(), lastNum: 0, mapUrl: "", probing: false, speculativeMisses: 0, prefetchQueue: [], inflightPrefetch: 0, urgentInflight: 0, abort: new AbortController() };
    stats.playerState = "ready";
    notices?.log("已接管这个直播", "直播分片改为多节点竞速下载，并提前缓存即将播放的分片。", "success", "", "live", "takeover");
    schedulePublish();
    return context;
  }

  // Candidate nodes must prove they serve this stream before ranking uses them: the
  // signature is shared within the fMP4 node group, but a node may still lack the stream.
  function probeCandidates(ctx, sampleUrl) {
    if (ctx.probing) return;
    const unproven = ctx.pool.unproven();
    if (!unproven.length) return;
    ctx.probing = true;
    Promise.allSettled(unproven.map(async (host) => {
      const startedAt = performance.now();
      try {
        const probe = new AbortController();
        const probeTimer = setTimeout(() => probe.abort(new DOMException("直播节点探测超时", "TimeoutError")), 4000);
        const dropProbe = () => probe.abort(ctx.abort.signal.reason);
        ctx.abort.signal.addEventListener("abort", dropProbe, { once: true });
        let response;
        let body;
        try {
          response = await nativeFetch(swapHost(sampleUrl, host), {
            headers: { Range: "bytes=0-2047" },
            credentials: "omit",
            cache: "no-store",
            signal: probe.signal
          });
          body = new Uint8Array(await response.arrayBuffer());
        } finally {
          clearTimeout(probeTimer);
          ctx.abort.signal.removeEventListener("abort", dropProbe);
        }
        if ((response.status === 206 || response.status === 200) && body.byteLength > 0) {
          ctx.pool.success(host, performance.now() - startedAt, 0);
        } else {
          ctx.pool.failure(host, body.byteLength);
        }
      } catch (_error) {
        ctx.pool.failure(host, 0);
      }
    })).then(() => {
      ctx.probing = false;
      schedulePublish();
    });
  }

  async function attemptSegment(ctx, url, host, signal) {
    const startedAt = performance.now();
    const transferId = transferSequence++;
    activeTransfers.set(transferId, { at: Date.now(), bps: 0 });
    schedulePublish();
    let received = 0;
    try {
      const response = await nativeFetch(swapHost(url, host), {
        credentials: "omit",
        cache: "no-store",
        signal
      });
      if (response.status !== 200 && response.status !== 206) {
        throw Object.assign(new Error(`直播分片响应异常：HTTP ${response.status}`), { status: response.status });
      }
      // Nothing here asks for a range, so a 206 is only acceptable when it covers the file.
      const contentRange = rangeCore.parseContentRange(response.headers.get("content-range"));
      if (response.status === 206 && (!contentRange || contentRange.start !== 0 || contentRange.total === null || contentRange.end !== contentRange.total - 1)) {
        throw new Error("直播分片只返回了一部分");
      }
      const reader = response.body?.getReader?.();
      const chunks = [];
      let firstByteMs = 0;
      if (reader) {
        const firstByteTimer = setTimeout(() => reader.cancel(new DOMException("直播分片首字节超时", "TimeoutError")).catch(() => {}), FIRST_BYTE_TIMEOUT_MS);
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!firstByteMs) {
            firstByteMs = performance.now() - startedAt;
            clearTimeout(firstByteTimer);
          }
          chunks.push(value);
          received += value.byteLength;
          const item = activeTransfers.get(transferId);
          if (item) item.bps = received * 1000 / Math.max(1, performance.now() - startedAt);
        }
        clearTimeout(firstByteTimer);
      } else {
        const body = new Uint8Array(await response.arrayBuffer());
        firstByteMs = performance.now() - startedAt;
        chunks.push(body);
        received = body.byteLength;
      }
      if (signal?.aborted) throw new DOMException("已取消", "AbortError");
      if (received <= 0) throw new Error("直播分片为空");
      const declared = response.status === 206 ? contentRange.total : Number(response.headers.get("content-length"));
      if (Number.isFinite(declared) && declared > 0 && received !== declared) throw new Error(`直播分片长度不对：收到 ${received}，应为 ${declared}`);
      const bytes = new Uint8Array(received);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      const elapsed = Math.max(1, performance.now() - startedAt);
      ctx.pool.success(host, firstByteMs || elapsed, received * 1000 / elapsed);
      stats.lastHost = host;
      return { bytes, contentType: response.headers.get("content-type") || "video/iso.segment", host };
    } catch (error) {
      if (error?.name !== "AbortError" && Number(error?.status) !== 404) ctx.pool.failure(host, received);
      throw error;
    } finally {
      activeTransfers.delete(transferId);
      schedulePublish();
    }
  }

  // One segment: the best node first, a hedge copy on the second-best when the first is
  // slow to produce bytes. 404 means "not born yet" for a speculative fetch and is not a
  // node failure.
  async function downloadSegment(ctx, url, { speculative = false, urgent = false, priority = null } = {}) {
    const startedAt = performance.now();
    const hosts = ctx.pool.pick(2);
    if (!hosts.length) throw new Error("没有可用直播节点");
    const controllers = hosts.map(() => new AbortController());
    const dropped = () => controllers.forEach((c) => { if (!c.signal.aborted) c.abort(ctx.abort.signal.reason); });
    if (ctx.abort.signal.aborted) dropped();
    else ctx.abort.signal.addEventListener("abort", dropped, { once: true });
    const overall = setTimeout(() => controllers.forEach((c) => c.abort(new DOMException("直播分片总超时", "TimeoutError"))), SEGMENT_TIMEOUT_MS);
    let primaryFailed = () => {};
    const primaryFailure = new Promise((resolve) => { primaryFailed = resolve; });
    try {
      const attempts = hosts.map((host, index) => (async () => {
        if (index) {
          await new Promise((resolve) => {
            let timer = null;
            let settled = false;
            const release = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              controllers[index].signal.removeEventListener("abort", release);
              if (priority?.promote === promote) priority.promote = null;
              resolve();
            };
            const schedule = (delay) => {
              if (settled) return;
              clearTimeout(timer);
              timer = setTimeout(release, Math.max(0, startedAt + delay - performance.now()));
            };
            // A pending prefetch becomes the player's request without starting a second
            // cache transfer. Its existing hedge deadline must become urgent too.
            const promote = () => schedule(URGENT_HEDGE_MS);
            if (priority) priority.promote = promote;
            controllers[index].signal.addEventListener("abort", release, { once: true });
            if (controllers[index].signal.aborted) release();
            else schedule(urgent || priority?.urgent ? URGENT_HEDGE_MS : speculative ? HEDGE_MS * 3 : HEDGE_MS);
            primaryFailure.then(release);
          });
          if (controllers[index].signal.aborted) throw new DOMException("已取消", "AbortError");
        }
        try {
          return await attemptSegment(ctx, url, host, controllers[index].signal);
        } catch (error) {
          if (!index) primaryFailed();
          throw error;
        }
      })());
      const winner = await Promise.any(attempts);
      controllers.forEach((controller) => { if (!controller.signal.aborted) controller.abort(new DOMException("并发副本已取消", "AbortError")); });
      return winner;
    } catch (aggregate) {
      throw aggregate?.errors?.at?.(-1) || aggregate;
    } finally {
      clearTimeout(overall);
      if (priority) priority.promote = null;
      ctx.abort.signal.removeEventListener("abort", dropped);
    }
  }

  function pruneCache(ctx) {
    const now = Date.now();
    for (const [key, item] of ctx.cache) {
      if (key === ctx.mapUrl) continue;
      if (now - item.at > CACHE_TTL_MS) ctx.cache.delete(key);
    }
    while (ctx.cache.size > CACHE_LIMIT) {
      const oldest = [...ctx.cache.keys()].find((key) => key !== ctx.mapUrl);
      if (!oldest) break;
      ctx.cache.delete(oldest);
    }
  }

  function cacheSegment(ctx, url, options = {}) {
    let item = ctx.cache.get(url);
    if (item) return item;
    const priority = { urgent: options.urgent === true, promote: null };
    item = {
      at: Date.now(), hit: false, settled: false,
      promote() { priority.urgent = true; priority.promote?.(); },
      promise: downloadSegment(ctx, url, { ...options, priority })
    };
    item.promise.then(() => { item.settled = true; }, () => {
      item.settled = true;
      if (ctx.cache.get(url) === item) ctx.cache.delete(url);
    });
    ctx.cache.set(url, item);
    pruneCache(ctx);
    return item;
  }

  // Prefetch runs through a small queue instead of all at once: the first playlist would
  // otherwise burst eight segments that compete for bandwidth with the very segment the
  // player is waiting for, which is exactly when its shallow buffer runs dry. While the
  // player waits for a segment (urgent), the queue nearly stops.
  function pumpPrefetch(ctx) {
    while (ctx.inflightPrefetch < (ctx.urgentInflight > 0 ? 1 : 3) && ctx.prefetchQueue.length) {
      const next = ctx.prefetchQueue.shift();
      if (ctx.cache.has(next.url)) continue;
      ctx.inflightPrefetch += 1;
      const item = cacheSegment(ctx, next.url, next.options);
      const done = (ok) => {
        try { next.options.onSettled?.(ok); } catch (_error) {}
        ctx.inflightPrefetch = Math.max(0, ctx.inflightPrefetch - 1);
        pumpPrefetch(ctx);
      };
      item.promise.then(() => done(true), () => done(false));
    }
  }

  function enqueuePrefetch(ctx, url, options = {}) {
    if (ctx.cache.has(url) || ctx.prefetchQueue.some((entry) => entry.url === url)) return;
    ctx.prefetchQueue.push({ url, options });
    if (ctx.prefetchQueue.length > 16) ctx.prefetchQueue.shift();
    pumpPrefetch(ctx);
  }

  // What a new playlist drives: prefetch the announced-but-uncached tail, the init map,
  // and — once everything announced is in hand — one speculative future segment, whose
  // 404 only means the encoder has not produced it yet.
  function onPlaylist(playlistUrl, text, requestedKey) {
    if (!liveOn() || requestedKey !== latestPlaylistKey) return;
    // Only fMP4 media playlists: a master playlist or a TS stream is not the module's business.
    if (/#EXT-X-STREAM-INF/.test(text) || !/#EXT-X-MAP/.test(text)) return;
    const parsed = core.parseM3u8(text, playlistUrl);
    if (!parsed.segments.length || !parsed.segments.every((segment) => /\.m4s$/i.test(segment.name))) return;
    const ctx = contextFor(playlistUrl);
    ctx.lastNum = Math.max(ctx.lastNum, parsed.lastNum);
    if (parsed.mapUrl) {
      ctx.mapUrl = parsed.mapUrl;
      // The init segment is tiny and everything needs it: fetched at once, outside the queue.
      if (!ctx.cache.has(parsed.mapUrl)) cacheSegment(ctx, parsed.mapUrl);
    }
    probeCandidates(ctx, parsed.segments[0].url);
    // The whole announced window, not just the newest pieces: the player usually plays a
    // few seconds behind the live edge, and a piece it is about to ask for must already
    // be in hand — a cache miss there costs a fresh download against its shallow buffer.
    // Oldest first: that is the order the player will consume them in.
    let pending = 0;
    for (const segment of parsed.segments) {
      if (!ctx.cache.has(segment.url)) {
        enqueuePrefetch(ctx, segment.url);
        pending += 1;
      }
    }
    if (!pending && parsed.lastNum > 0 && ctx.speculativeMisses < 6) {
      const last = parsed.segments.at(-1);
      const nextUrl = last.url.replace(`${last.num}.m4s`, `${last.num + 1}.m4s`);
      if (!ctx.cache.has(nextUrl)) {
        enqueuePrefetch(ctx, nextUrl, {
          speculative: true,
          onSettled: (ok) => { ctx.speculativeMisses = ok ? 0 : ctx.speculativeMisses + 1; }
        });
      }
    }
    stats.bufferedAhead = parsed.segments.filter((segment) => ctx.cache.get(segment.url)).length;
    schedulePublish();
  }

  async function serveSegment(url, input, init) {
    const ctx = context;
    const signal = init?.signal || (input instanceof Request ? input.signal : null);
    if (signal?.aborted) throw signal.reason || new DOMException("已取消", "AbortError");
    const cached = ctx?.cache.get(url);
    const item = cached || (ctx && directoryOf(url) === ctx.key ? cacheSegment(ctx, url, { urgent: true }) : null);
    if (!item) return nativeFetch(input, init);
    // While the player waits here, the prefetch queue slows to a trickle so the waited-for
    // segment gets the bandwidth.
    const waiting = Boolean(ctx && !item.settled);
    if (waiting) {
      ctx.urgentInflight += 1;
      item.promote();
    }
    let stopWaiting = () => {};
    try {
      // The download goes on for the cache; only this caller stops waiting.
      const result = await (signal ? Promise.race([item.promise, new Promise((_resolve, reject) => {
        stopWaiting = () => reject(signal.reason || new DOMException("已取消", "AbortError"));
        signal.addEventListener("abort", stopWaiting, { once: true });
      })]) : item.promise);
      if (!item.hit) {
        item.hit = true;
        stats.acceleratedRequests += 1;
        stats.acceleratedBytes += result.bytes.byteLength;
        schedulePublish();
      }
      const response = new Response(result.bytes.slice(), {
        status: 200,
        headers: { "Content-Type": result.contentType, "Content-Length": String(result.bytes.byteLength) }
      });
      try { Object.defineProperty(response, "url", { value: url }); } catch (_error) {}
      return response;
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      stats.lastError = String(error?.message || error).slice(0, 160);
      notices?.log("直播分片下载失败", `${stats.lastError}\n这一片交回给 B 站原来的连接。`, "error", "seg-fallback", "live", "download");
      schedulePublish();
      return nativeFetch(input, init);
    } finally {
      signal?.removeEventListener("abort", stopWaiting);
      if (waiting) {
        ctx.urgentInflight = Math.max(0, ctx.urgentInflight - 1);
        pumpPrefetch(ctx);
      }
    }
  }

  // A request whose URL was rewritten keeps everything else the player gave it: headers,
  // credentials, signal, cache mode.
  function withUrl(input, url) {
    if (!(input instanceof Request)) return url;
    try { return new Request(url, input); } catch (_error) { return url; }
  }

  // P2P and relay-wrapped URLs route back to the best official node; without a pool yet,
  // an smtcdns wrapper at least unwraps to the node it fronts.
  function rewriteUrl(url) {
    const unwrapped = core.unwrapProxyUrl(url) || url;
    if (!core.isP2pUrl(unwrapped)) return unwrapped;
    if (context && (core.isLiveSegmentUrl(unwrapped) || /\.m4s(?:\?|$)/i.test(unwrapped))) {
      const best = context.pool.pick(1)[0];
      if (best) try { return swapHost(unwrapped, best); } catch (_error) {}
    }
    return unwrapped;
  }

  root.fetch = function (input, init) {
    let url = "";
    try { url = input instanceof Request ? input.url : String(input); } catch (_error) {}
    if (!liveOn() || !url) return nativeFetch(input, init);
    const method = String(init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET") return nativeFetch(input, init);
    const rewritten = rewriteUrl(url);
    if (core.isLivePlaylistUrl(rewritten)) {
      const requestedKey = directoryOf(rewritten);
      latestPlaylistKey = requestedKey;
      const pending = nativeFetch(rewritten === url ? input : withUrl(input, rewritten), init);
      pending.then((response) => {
        response.clone().text().then((text) => onPlaylist(response.url || rewritten, text, requestedKey)).catch(() => {});
      }).catch(() => {});
      return pending;
    }
    let ranged = false;
    try { ranged = Boolean((init?.headers && new Headers(init.headers).get("range")) || (input instanceof Request && input.headers.get("range"))); } catch (_error) {}
    if (core.isLiveSegmentUrl(rewritten) && !ranged) {
      return serveSegment(rewritten, rewritten === url ? input : withUrl(input, rewritten), init);
    }
    if (rewritten !== url) return nativeFetch(withUrl(input, rewritten), init);
    return nativeFetch(input, init);
  };

  // A player that loads media over XMLHttpRequest gets the URL rewrite (P2P removal and
  // best-node routing); synthesizing full XHR responses is not worth the risk here.
  const xhrPrototype = root.XMLHttpRequest?.prototype;
  if (xhrPrototype) {
    const nativeOpen = xhrPrototype.open;
    xhrPrototype.open = function (method, url, ...rest) {
      let target = url;
      try {
        if (liveOn() && String(method).toUpperCase() === "GET") {
          const value = String(url || "");
          const rewritten = rewriteUrl(value);
          if (rewritten !== value) target = rewritten;
          else if (core.isLiveSegmentUrl(value) && context) {
            const best = context.pool.pick(1)[0];
            const origin = new URL(value).hostname;
            if (best && best !== origin && context.pool.status().find((item) => item.host === origin)?.state === "banned") {
              target = swapHost(value, best);
            }
          }
        }
      } catch (_error) { target = url; }
      return nativeOpen.call(this, method, target, ...rest);
    };
  }

  root.addEventListener("message", (event) => {
    if (event.source !== root || event.data?.channel !== CHANNEL) return;
    if (event.data.type === "settings") {
      const previous = settings;
      settings = rangeCore.normalizeSettings(event.data.payload);
      notices?.configure(settings);
      if (!settingsLoaded || previous.enabled !== settings.enabled || previous.liveEnabled !== settings.liveEnabled) {
        settingsLoaded = true;
        notices?.log("直播加速设置已生效", liveOn() ? "直播分片使用多节点竞速下载。" : "直播加速已关闭，使用 B 站原来的连接。", "success", "", "live", "settings");
      }
      if (!liveOn()) {
        dropContext();
        stats.playerState = "disabled";
      } else if (previous.mode !== settings.mode || previous.customHosts.join() !== settings.customHosts.join()) {
        // A new CDN choice means a new node pool; the next playlist builds it.
        dropContext();
      }
      publish();
    } else if (event.data.type === "get-stats") {
      publish();
    }
  });

  Object.defineProperty(root, "__biliThreadRipperLiveDebug", {
    value: Object.freeze({
      getContext: () => context && {
        key: context.key,
        lastNum: context.lastNum,
        cached: context.cache.size,
        hosts: context.pool.status()
      },
      getStats: () => ({ ...stats }),
      version: "0.7.3-experimental"
    })
  });
  publish();
})(globalThis);

/* src/notification-view.js */
(function installNotificationView(root) {
  "use strict";

  const ID = "__btr_notification_stack__";
  const MAX_CARDS = 6;
  const MAX_ERROR_CARDS = 3;
  const LIFETIME = 6500;
  const ERROR_LIFETIME = 20000;
  const ENTER_MS = 600;
  const MOVE_MS = 560;
  const EXIT_MS = 480;
  const EASING = "cubic-bezier(.2,.75,.25,1)";
  const reducedMotion = root.matchMedia("(prefers-reduced-motion: reduce)");
  const cards = new Set();
  const leaving = new Set();
  let settings = {};
  let host = null;
  let stack = null;
  let normalLayer = null;
  let errorLayer = null;
  let idleCard = null;
  let playback = null;
  let receivedAt = 0;
  let lastMode = "";
  let sequence = 0;
  let timer = null;

  function plainText(value, limit = 320) {
    return String(value ?? "").replace(/[\u00b7\u2022\u2027\u2219\u22c5]+/g, "，").slice(0, limit);
  }

  function categoryOf(entry) {
    return ["takeover", "playback", "download", "buffer", "settings", "other"].includes(entry?.category) ? entry.category : "other";
  }

  function allCards() {
    return [...cards, ...leaving].sort((a, b) => b.id - a.id);
  }

  function moveUp(card, target) {
    if (Number.isFinite(card.y) && target >= card.y - .5) return;
    const current = Number.isFinite(card.y) ? card.wrapper.getBoundingClientRect().top - stack.getBoundingClientRect().top : target;
    // Never reverse an interrupted animation, even when a newer layout request
    // arrives before the previous upward movement has finished.
    target = Math.min(target, current);
    card.motion?.cancel();
    card.y = target;
    card.wrapper.style.transform = `translateY(${target}px)`;
    if (!reducedMotion.matches && current - target > .5) {
      card.motion = card.wrapper.animate([{ transform: `translateY(${current}px)` }, { transform: `translateY(${target}px)` }], { duration: MOVE_MS, easing: EASING });
    }
  }

  function packUpwards() {
    if (!stack) return;
    const ordered = allCards();
    for (const card of ordered) card.height = card.wrapper.offsetHeight;
    const errors = ordered.filter(card => card.isError).reverse();
    // Red messages occupy a protected lane at the top of the notification
    // column. Ordinary traffic cannot evict them or push them offscreen.
    let top = Math.max(2, stack.clientHeight - 560);
    for (const card of errors) {
      moveUp(card, Math.min(card.y, top));
      top = card.y + card.height + 8;
    }
    const boundary = errors.length ? top : 0;
    normalLayer.style.clipPath = `inset(${Math.max(0, boundary)}px 0 0 0)`;
    let bottom = stack.clientHeight - 2;
    for (const card of ordered.filter(card => !card.isError)) {
      moveUp(card, Math.min(card.y, bottom - card.height));
      bottom = card.y - 8;
      if (card.y < boundary) {
        // Once clipped out, do not reveal an old message again when an error
        // expires and the protected area becomes smaller.
        retire(card);
        card.wrapper.style.visibility = "hidden";
      }
    }
  }

  function positionStack() {
    if (!host) return;
    const errorNotice = document.getElementById("__bilibili_thread_ripper_error_notice__");
    const fullscreen = document.fullscreenElement;
    const errorVisible = errorNotice?.getClientRects().length && (!fullscreen || fullscreen.contains(errorNotice));
    const bottom = errorVisible ? Math.max(14, innerHeight - errorNotice.getBoundingClientRect().top + 8) : 14;
    const height = `${Math.max(0, innerHeight - bottom - 14)}px`;
    if (host.style.height === height) return;
    host.style.setProperty("height", height, "important");
    // A cleared error or taller viewport may offer more space below. Existing
    // messages keep their positions; only newly created messages use that space.
    trimErrors();
    packUpwards();
  }

  function mount() {
    if (!host) {
      host = document.createElement("div");
      host.id = ID;
      host.style.cssText = "all:initial!important;position:fixed!important;left:14px!important;top:14px!important;width:min(280px,calc(100vw - 28px))!important;z-index:2147483647!important;pointer-events:none!important;";
      const shadow = host.attachShadow({ mode: "open" });
      const style = document.createElement("style");
      style.textContent = `
        :host{color-scheme:dark}
        .stack{position:absolute;inset:0;overflow:hidden}
        .layer{position:absolute;inset:0}
        .errors{z-index:1}
        .entry{position:absolute;top:0;left:2px;right:2px;min-width:0}
        .bubble{--edge:#a5913a;--accent:#f0d66b;box-sizing:border-box;display:block;width:100%;margin:0;padding:7px 9px;border:1px solid var(--edge);border-radius:5px;background:rgba(8,8,10,.78);box-shadow:inset 0 1px 0 #ffffff12,1px 1px 2px #0007;color:#f2f2ee;font:700 13px/1.35 Tahoma,"Microsoft YaHei",sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;text-shadow:1px 1px 0 #0009}
        .bubble[data-level="success"]{--edge:#518346;--accent:#a2d983}
        .bubble[data-level="error"]{--edge:#a44949;--accent:#f28b85}
        .debug{cursor:pointer;pointer-events:auto;appearance:none}
        .debug:focus-visible{outline:2px solid #fff;outline-offset:-3px}
        .leaving{pointer-events:none}
        .heading{display:block;font-weight:700;color:var(--accent)}
        .detail{display:block;margin-top:3px}
        .meta{display:block;margin-top:5px;font-size:10px;line-height:1.3;color:#c4c4bc;font-weight:400}
      `;
      stack = document.createElement("div");
      stack.className = "stack";
      normalLayer = document.createElement("div");
      normalLayer.className = "layer normal";
      errorLayer = document.createElement("div");
      errorLayer.className = "layer errors";
      stack.append(normalLayer, errorLayer);
      shadow.append(style, stack);
    }
    const fullscreen = document.fullscreenElement;
    const parent = fullscreen && fullscreen.tagName !== "VIDEO" ? fullscreen : document.documentElement;
    if (parent && host.parentNode !== parent) parent.append(host);
    positionStack();
    if (!timer) timer = setInterval(tick, 250);
  }

  function createCard(entry, kind) {
    const id = ++sequence;
    const wrapper = document.createElement("div");
    wrapper.className = "entry";
    wrapper.dataset.id = String(id);
    const node = document.createElement(kind === "debug" ? "button" : "div");
    node.className = `bubble ${kind}`;
    node.dataset.level = ["success", "error"].includes(entry.level) ? entry.level : "info";
    if (kind === "debug") {
      node.type = "button";
      node.setAttribute("aria-label", "关闭这条 Debug 提示");
    } else node.setAttribute("role", "status");
    const heading = document.createElement("span");
    heading.className = "heading";
    heading.textContent = entry.level === "error" && !settings.debugNotices ? "BTR 提示" : "BTR Debug";
    const detail = document.createElement("span");
    detail.className = "detail";
    detail.textContent = [plainText(entry.title, 80), plainText(entry.detail)].filter(Boolean).join("\n");
    node.append(heading, detail);
    if (kind === "debug") {
      const meta = document.createElement("span");
      meta.className = "meta";
      const route = plainText(entry.route, 100);
      const part = /^(.*):p(\d+)$/.exec(route);
      const videoLabel = part ? `视频 ${part[1]}，第 ${part[2]} P` : route;
      const count = Math.max(1, Math.min(10000, Number(entry.count) || 1));
      meta.textContent = [`时间 ${new Date().toLocaleTimeString("zh-CN", { hour12: false })}`, videoLabel, count > 1 ? `本条包含 ${count} 条同类记录` : ""].filter(Boolean).join("\n");
      node.append(meta);
    }
    wrapper.append(node);
    const isError = entry.level === "error";
    const card = { id, kind, isError, category: kind === "mode" && !entry.category ? "mode" : categoryOf(entry), wrapper, node, y: Infinity, height: 0, expires: Date.now() + (isError ? ERROR_LIFETIME : LIFETIME), fade: null, motion: null };
    if (kind === "debug") node.addEventListener("click", () => retire(card));
    return card;
  }

  function appendCards(entries, kind = "debug") {
    mount();
    if (idleCard) { idleCard.expires = Date.now() + LIFETIME; idleCard = null; }
    const added = entries.map(entry => createCard(entry, kind));
    for (const card of added) {
      cards.add(card);
      (card.isError ? errorLayer : normalLayer).append(card.wrapper);
    }
    trimErrors();
    packUpwards();
    for (const card of added) if (cards.has(card) && !reducedMotion.matches) {
      card.fade = card.node.animate([{ opacity: 0, transform: "translateX(-32px)" }, { opacity: 1, transform: "translateX(0)" }], { duration: ENTER_MS, easing: EASING });
    }
    const ordinary = [...cards].filter(card => !card.isError);
    while (ordinary.length > MAX_CARDS) retire(ordinary.shift());
    return added.at(-1);
  }

  function trimErrors() {
    if (!stack) return;
    const errors = allCards().filter(card => card.isError).reverse();
    const available = Math.min(560, stack.clientHeight) - 4;
    let occupied = errors.reduce((sum, card) => sum + card.wrapper.offsetHeight + 8, 0);
    // Bounded even for a burst of large errors or a very short viewport.
    // Keep the most recent errors when the protected lane is full.
    while (errors.length > MAX_ERROR_CARDS || (errors.length > 1 && occupied > available)) {
      const card = errors.shift();
      occupied -= card.wrapper.offsetHeight + 8;
      retire(card);
      finishLeaving(card);
    }
  }

  function finishLeaving(card) {
    if (!leaving.delete(card)) return;
    clearTimeout(card.exitTimer);
    card.fade?.cancel();
    card.motion?.cancel();
    card.wrapper.remove();
    // Absolute positions intentionally leave a gap. Removing a bubble must not
    // pull older bubbles down to refill a bottom-aligned flex layout.
  }

  function retire(card) {
    if (!cards.delete(card)) return;
    if (idleCard === card) idleCard = null;
    const opacity = getComputedStyle(card.node).opacity;
    const transform = getComputedStyle(card.node).transform;
    card.fade?.cancel();
    card.node.classList.add("leaving");
    card.node.disabled = true;
    leaving.add(card);
    if (reducedMotion.matches) { finishLeaving(card); return; }
    card.fade = card.node.animate([{ opacity, transform }, { opacity: 0, transform: "translateX(-28px)" }], { duration: EXIT_MS, easing: "ease-in", fill: "forwards" });
    card.fade.finished.then(() => finishLeaving(card), () => {});
    // Hidden/background tabs may suspend animation completion callbacks.
    card.exitTimer = setTimeout(() => finishLeaving(card), EXIT_MS + 80);
    const sameLevel = [...leaving].filter(item => item.isError === card.isError);
    while (sameLevel.length > (card.isError ? MAX_ERROR_CARDS : MAX_CARDS)) finishLeaving(sameLevel.shift());
  }

  function reset() {
    for (const card of allCards()) { clearTimeout(card.exitTimer); card.fade?.cancel(); card.motion?.cancel(); }
    cards.clear();
    leaving.clear();
    host?.remove();
    host = stack = normalLayer = errorLayer = idleCard = playback = null;
    lastMode = "";
    clearInterval(timer);
    timer = null;
  }

  function syncMode() {
    if (!settings.debugNotices) {
      if (!cards.size && !leaving.size) reset();
      return;
    }
    mount();
    const fresh = settings.debugCategories?.playback !== false && playback?.attached && Date.now() - receivedAt < 2500;
    const detail = !settings.enabled ? "视频加速目前已关闭。" : fresh ? (playback.playing ? "加速已接管，视频正在播放。" : "加速已接管，视频还没播放。\n如果视频正在播放，请刷新网页。") : "有新的运行消息时，会显示在这里。";
    const signature = `${fresh ? `${playback.route}:${playback.session}` : ""}\n${detail}`;
    if (signature === lastMode && (cards.size || leaving.size)) return;
    lastMode = signature;
    // Status changes create a new immutable snapshot too. When the stack is
    // empty, create a fresh idle card; never bring an old card back down.
    idleCard = appendCards([{ title: "Debug 模式已开启", detail, category: fresh ? "playback" : undefined, level: settings.enabled && (!fresh || playback.playing) ? "success" : "info" }], "mode");
    idleCard.expires = Infinity;
  }

  function tick() {
    positionStack();
    for (const card of cards) if (card.expires <= Date.now()) retire(card);
    packUpwards();
    syncMode();
  }

  root.__BTR_NOTIFICATION_VIEW__ = Object.freeze({
    configure(next) {
      if (settings.enabled !== next.enabled || settings.debugNotices !== next.debugNotices) playback = null;
      settings = { enabled: next.enabled !== false, debugNotices: next.debugNotices === true, errorNotices: next.errorNotices === true, debugCategories: { ...next.debugCategories } };
      if (!settings.debugNotices) lastMode = "";
      for (const card of cards) {
        const debugAllowed = settings.debugNotices && settings.debugCategories[card.category] !== false;
        const keep = card.kind === "mode" ? debugAllowed : settings.enabled && (card.isError ? settings.errorNotices : debugAllowed);
        if (!keep) retire(card);
      }
      syncMode();
    },
    playback(next) {
      if (!settings.enabled || !settings.debugNotices || settings.debugCategories.playback === false) return;
      playback = { attached: next?.attached === true, playing: next?.playing === true, route: String(next?.route || "").slice(0, 100), session: Number(next?.session) || 0 };
      receivedAt = Date.now();
      syncMode();
    },
    logs(entries) {
      if (!settings.enabled || !Array.isArray(entries)) return;
      const allowed = entries.filter(entry => entry && typeof entry === "object" && (entry.level === "error" ? settings.errorNotices : settings.debugNotices && settings.debugCategories[categoryOf(entry)] !== false));
      const selected = new Set([
        ...allowed.filter(entry => entry.level === "error").slice(-MAX_ERROR_CARDS),
        ...allowed.filter(entry => entry.level !== "error").slice(-MAX_CARDS)
      ]);
      const snapshots = allowed.filter(entry => selected.has(entry));
      if (snapshots.length) appendCards(snapshots);
    }
  });
  document.addEventListener("DOMContentLoaded", () => { if (settings.debugNotices) syncMode(); }, { once: true });
  document.addEventListener("fullscreenchange", () => { if (host) mount(); });
  root.addEventListener("resize", () => { positionStack(); packUpwards(); });
  reducedMotion.addEventListener("change", () => {
    if (!reducedMotion.matches) return;
    for (const card of allCards()) { card.fade?.cancel(); card.motion?.cancel(); }
    for (const card of [...leaving]) finishLeaving(card);
  });
})(globalThis);

/* src/bridge.js */
(function installBridge() {
  "use strict";

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const REGION_CHANNEL = "__BTR_REGION_CONTROL_V1__";
  const VERSION = "0.7.3-experimental";
  const notices = globalThis.__BTR_NOTIFICATION_VIEW__;
  const ERROR_NOTICE_ID = "__bilibili_thread_ripper_error_notice__";
  const ERROR_NOTICE_STYLE_ID = "__bilibili_thread_ripper_error_notice_style__";
  const THREAD_OPTIONS = Object.freeze([4, 8, 16, 32, 64, 128]);
  const DEFAULTS = { enabled: true, liveEnabled: true, concurrency: 8, autoConcurrency: true, takeover: "full", mode: "smart", customHosts: [], floatingButton: true, floatingButtonLeft: null, floatingButtonTop: null, debugNotices: false, errorNotices: false, debugCategories: {} };
  // Settings of the old ArtPlayer version, of the removed compatibility modes, and the flag
  // of the first-run guide that 0.9.4.2 removed.
  const RETIRED_KEYS = ["statusNotice", "compatibilityMode", "volume", "danmaku", "danmakuFontSize", "subtitleLanguage", "subtitleLastLanguage", "btrOnboardingRevision"];
  const REGION_MODES = new Set(["off", "hkmt", "mainland"]);
  const REGION_HEALTH = new Set(["off", "unverified", "healthy", "degraded", "unavailable"]);
  const REGION_OWNERSHIP = new Set(["owned", "released", "conflict", "lost", "unknown"]);
  const REGION_CONTENT_STATES = new Set([
    "OFF", "UNVERIFIED", "DISCOVERING", "RESOLVING_METADATA", "FETCHING_PLAYINFO", "VALIDATING", "UNLOCKED",
    "GEO_BLOCKED", "REMOVED_OR_UNAVAILABLE", "LOGIN_REQUIRED", "ENTITLEMENT_REQUIRED", "PROXY_UNAVAILABLE",
    "CONTROL_CONFLICT", "NETWORK_ERROR", "API_ERROR", "INVALID_IDENTITY", "PLAYINFO_EMPTY", "BOOTSTRAP_FAILED", "UNSUPPORTED_PGC"
  ]);
  const REGION_REQUEST_TIMEOUT_MS = 8000;
  const REGION_PENDING_LIMIT = 8;
  let regionRequestSequence = 1;
  const regionPending = new Map();
  let latestRegionStatus = { regionMode: "off", availability: false, health: "unavailable", controlOwnership: "unknown" };
  let latestSettings = { ...DEFAULTS };
  let latestStats = null;
  let loaded = false;
  let errorNoticeMotion = null;

  // The page checks each custom server again with the full rules before using it; here it
  // only has to look like a host name.
  function normalizeStoredSettings(input) {
    const threads = Math.trunc(Number(input?.concurrency));
    return {
      enabled: input?.enabled !== false,
      liveEnabled: input?.liveEnabled !== false,
      concurrency: THREAD_OPTIONS.includes(threads) ? threads : 8,
      autoConcurrency: input?.autoConcurrency !== false,
      takeover: input?.takeover === "compat" ? "compat" : "full",
      mode: ["mainland", "overseas", "custom", "smart"].includes(input?.mode) ? input.mode : "smart",
      customHosts: (Array.isArray(input?.customHosts) ? input.customHosts : [])
        .map((host) => String(host).trim().toLowerCase())
        .filter((host, index, all) => /^[a-z\d](?:[a-z\d.-]{0,251}[a-z\d])?$/.test(host) && all.indexOf(host) === index)
        .slice(0, 32),
      floatingButton: input?.floatingButton !== false,
      floatingButtonLeft: input?.floatingButtonLeft != null && Number(input.floatingButtonLeft) >= 0 && Number(input.floatingButtonLeft) <= 1 ? Number(input.floatingButtonLeft) : null,
      floatingButtonTop: input?.floatingButtonTop != null && Number(input.floatingButtonTop) >= 0 && Number(input.floatingButtonTop) <= 1 ? Number(input.floatingButtonTop) : null,
      debugNotices: input?.debugNotices === true,
      errorNotices: input?.errorNotices === true,
      debugCategories: Object.fromEntries(["takeover", "playback", "download", "buffer", "settings", "other"].map(key => [key, input?.debugCategories?.[key] !== false]))
    };
  }

  function postSettings() {
    window.postMessage({ channel: CHANNEL, type: "settings", payload: latestSettings }, "*");
  }

  // Region state crosses only the four public control fields. Keeping this bridge separate
  // prevents the companion from becoming another playinfo or media transport interceptor.
  function normalizeRegionStatus(input = {}) {
    return {
      regionMode: REGION_MODES.has(input.regionMode) ? input.regionMode : "off",
      availability: input.availability === true,
      health: REGION_HEALTH.has(input.health) ? input.health : "unavailable",
      controlOwnership: REGION_OWNERSHIP.has(input.controlOwnership) ? input.controlOwnership : "unknown"
    };
  }

  function publishRegionStatus(status) {
    latestRegionStatus = normalizeRegionStatus(status);
    window.postMessage({ channel: CHANNEL, type: "region-state", payload: latestRegionStatus }, location.origin);
  }

  function requestRegion(operation, regionMode, health) {
    if (window.top !== window || location.hostname !== "www.bilibili.com") {
      publishRegionStatus({ ...latestRegionStatus, availability: false, health: "unavailable", controlOwnership: "unknown" });
      return;
    }
    // A newer user choice supersedes an earlier in-flight get/set acknowledgement. This
    // prevents a late answer from briefly switching the player back to an older mode.
    if (operation === "set") {
      for (const pending of regionPending.values()) clearTimeout(pending.timeout);
      regionPending.clear();
    }
    const requestId = `r${regionRequestSequence++}`;
    const request = {
      operation,
      ...(operation === "set" || operation === "health" ? { regionMode } : {}),
      ...(operation === "health" ? { health } : {})
    };
    const timeout = setTimeout(() => {
      if (!regionPending.delete(requestId)) return;
      publishRegionStatus({ ...latestRegionStatus, availability: false, health: "unavailable", controlOwnership: "unknown" });
    }, REGION_REQUEST_TIMEOUT_MS);
    regionPending.set(requestId, { timeout, regionMode: regionMode || latestRegionStatus.regionMode });
    while (regionPending.size > REGION_PENDING_LIMIT) {
      const [oldestId, oldest] = regionPending.entries().next().value;
      clearTimeout(oldest.timeout);
      regionPending.delete(oldestId);
    }
    if (operation === "set") window.postMessage({ channel: CHANNEL, type: "region-pending", payload: { regionMode } }, location.origin);
    window.postMessage({
      channel: REGION_CHANNEL,
      direction: "page-to-companion",
      requestId,
      operation,
      ...(operation === "set" || operation === "health" ? { regionMode } : {}),
      ...(operation === "health" ? { health } : {})
    }, location.origin);
  }

  window.addEventListener("message", (event) => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.channel !== REGION_CHANNEL
      || data?.direction !== "companion-to-page" || typeof data.requestId !== "string") return;
    const pending = regionPending.get(data.requestId);
    if (!pending) return;
    clearTimeout(pending.timeout);
    regionPending.delete(data.requestId);
    publishRegionStatus(normalizeRegionStatus(data.status));
  });

  function normalizeTakeoverError(input) {
    if (!input || typeof input !== "object") return null;
    const at = Math.max(0, Number(input.at) || 0);
    const retryCount = Math.max(0, Math.min(999, Math.trunc(Number(input.retryCount) || 0)));
    const message = String(input.message || "接管失败").replace(/[\u00b7\u2022\u2027\u2219\u22c5]+/g, "，").slice(0, 500);
    return {
      id: String(input.id || `${at}:${message}`).slice(0, 160),
      at,
      route: String(input.route || "").slice(0, 180),
      stage: String(input.stage || "unknown").slice(0, 80),
      message,
      retryCount
    };
  }

  function normalizeRegionContent(input) {
    if (!input || typeof input !== "object") return null;
    const identity = input.identity && typeof input.identity === "object" ? {
      family: input.identity.family === "pgc" ? "pgc" : "ugc",
      bvid: String(input.identity.bvid || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 16),
      aid: Math.max(0, Number(input.identity.aid) || 0),
      cid: Math.max(0, Number(input.identity.cid) || 0),
      epId: Math.max(0, Number(input.identity.epId) || 0),
      seasonId: Math.max(0, Number(input.identity.seasonId) || 0),
      part: Math.max(0, Number(input.identity.part) || 0)
    } : null;
    const resolverType = ["", "ugc-view-playurl", "page-observed-playurl", "native-pgc"].includes(input.resolverType) ? input.resolverType : "";
    const reasons = new Set(["", "native-player-missing", "native-player-present", "native-player-appeared", "native-playinfo-observed", "identity-changed", "content-identity-changed", "btr-disabled", "companion-unavailable", "proxy-ownership", "playinfo-failed", "full-mount-failed", "full-playback-failed", "full-mount-create-failed", "no-verified-pgc-resolver"]);
    return {
      state: REGION_CONTENT_STATES.has(input.state) ? input.state : "UNVERIFIED",
      resolverType,
      identity,
      generation: Math.max(0, Number(input.generation) || 0),
      lastErrorClass: REGION_CONTENT_STATES.has(input.lastErrorClass) ? input.lastErrorClass : "",
      bootstrapUsed: input.bootstrapUsed === true,
      bootstrapReason: reasons.has(input.bootstrapReason) ? input.bootstrapReason : ""
    };
  }

  function removeTakeoverErrorNotice() {
    const notice = document.getElementById(ERROR_NOTICE_ID);
    if (!notice) { document.getElementById(ERROR_NOTICE_STYLE_ID)?.remove(); return; }
    if (notice.dataset.leaving === "true") return;
    const finish = () => {
      notice.remove();
      document.getElementById(ERROR_NOTICE_STYLE_ID)?.remove();
      errorNoticeMotion = null;
    };
    const opacity = getComputedStyle(notice).opacity;
    const transform = getComputedStyle(notice).transform;
    errorNoticeMotion?.cancel();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || latestSettings.enabled === false) { finish(); return; }
    notice.dataset.leaving = "true";
    notice.style.setProperty("pointer-events", "none", "important");
    errorNoticeMotion = notice.animate([{ opacity, transform }, { opacity: 0, transform: "translateX(-28px)" }], { duration: 480, easing: "ease-in", fill: "forwards" });
    errorNoticeMotion.finished.then(finish, () => {});
  }

  function formatErrorTime(timestamp) {
    if (!Number.isFinite(timestamp) || timestamp <= 0) return "未知";
    try {
      return new Date(timestamp).toLocaleString("zh-CN", { hour12: false });
    } catch (_error) {
      return new Date(timestamp).toISOString();
    }
  }

  function syncTakeoverErrorNotice() {
    const error = latestStats?.takeoverError;
    if (!loaded || latestSettings.enabled === false || latestSettings.errorNotices !== true || !error || ["ready", "disabled"].includes(latestStats?.playerState)) {
      removeTakeoverErrorNotice();
      return;
    }
    if (window.top !== window) return;
    const mount = document.body || document.documentElement;
    if (!mount) {
      document.addEventListener("DOMContentLoaded", syncTakeoverErrorNotice, { once: true });
      return;
    }

    if (!document.getElementById(ERROR_NOTICE_STYLE_ID)) {
      const style = document.createElement("style");
      style.id = ERROR_NOTICE_STYLE_ID;
      style.textContent = `
        #${ERROR_NOTICE_ID}{position:fixed!important;left:14px!important;bottom:14px!important;z-index:2147483646!important;width:min(280px,calc(100vw - 28px))!important;max-height:65vh!important;overflow:auto!important;box-sizing:border-box!important;border:1px solid #a44949!important;border-radius:5px!important;background:rgba(8,8,10,.78)!important;color:#f2f2ee!important;font-family:Tahoma,"Microsoft YaHei",sans-serif!important;text-shadow:1px 1px 0 #0009!important;box-shadow:inset 0 1px 0 #ffffff12,1px 1px 2px #0007!important}
        #${ERROR_NOTICE_ID} *{box-sizing:border-box!important}
        #${ERROR_NOTICE_ID} .btr-error-summary{padding:7px 9px!important}
        #${ERROR_NOTICE_ID} .btr-error-title{margin:0!important;color:#f28b85!important;font-size:13px!important;font-weight:700!important;line-height:18px!important}
        #${ERROR_NOTICE_ID} .btr-error-description{margin:3px 0 0!important;font-size:13px!important;line-height:18px!important;font-weight:700!important}
        #${ERROR_NOTICE_ID} .btr-error-toggle{display:inline-block!important;margin:3px 0 0!important;padding:0!important;border:0!important;background:transparent!important;color:#f28b85!important;font:400 12px/18px Tahoma,"Microsoft YaHei",sans-serif!important;text-align:left!important;cursor:pointer!important}
        #${ERROR_NOTICE_ID} .btr-error-toggle:hover{text-decoration:underline!important}
        #${ERROR_NOTICE_ID} .btr-error-toggle:focus-visible,#${ERROR_NOTICE_ID} .btr-error-retry:focus-visible{outline:2px solid #00aeec!important;outline-offset:2px!important}
        #${ERROR_NOTICE_ID} .btr-error-details{display:none!important;padding:0 15px 14px!important;border-top:1px solid #2f3136!important}
        #${ERROR_NOTICE_ID}[data-expanded="true"] .btr-error-details{display:block!important}
        #${ERROR_NOTICE_ID} .btr-error-log{margin:11px 0 12px!important;padding:10px!important;border:0!important;border-radius:4px!important;background:#222328!important;color:#c9ccd0!important;font:12px/1.6 Consolas,"Microsoft YaHei",monospace!important;white-space:pre-wrap!important;overflow-wrap:anywhere!important;user-select:text!important}
        #${ERROR_NOTICE_ID} .btr-error-retry{height:30px!important;margin:0!important;padding:0 13px!important;border:1px solid #a44949!important;border-radius:3px!important;background:#713b3b!important;color:#fff!important;font:700 12px/28px Tahoma,"Microsoft YaHei",sans-serif!important;cursor:pointer!important}
        #${ERROR_NOTICE_ID} .btr-error-retry:hover{background:#8a4545!important}
        #${ERROR_NOTICE_ID} .btr-error-retry:disabled{background:#6b4b55!important;color:#d8c5cb!important;cursor:default!important}
      `;
      (document.head || document.documentElement).append(style);
    }

    let notice = document.getElementById(ERROR_NOTICE_ID);
    if (!notice) {
      notice = document.createElement("section");
      notice.id = ERROR_NOTICE_ID;
      notice.dataset.expanded = "false";
      notice.setAttribute("role", "alert");
      notice.setAttribute("aria-live", "assertive");
      notice.setAttribute("aria-atomic", "true");

      const summary = document.createElement("div");
      summary.className = "btr-error-summary";
      const title = document.createElement("p");
      title.className = "btr-error-title";
      title.textContent = "BTR 提示";
      const description = document.createElement("p");
      description.className = "btr-error-description";
      description.textContent = "没能接管这个视频。";
      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "btr-error-toggle";
      toggle.textContent = "检查错误日志";
      toggle.setAttribute("aria-expanded", "false");
      summary.append(title, description, toggle);

      const details = document.createElement("div");
      details.className = "btr-error-details";
      const log = document.createElement("pre");
      log.className = "btr-error-log";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btr-error-retry";
      retry.textContent = "重新接管";
      details.append(log, retry);
      notice.append(summary, details);

      toggle.addEventListener("click", () => {
        const expanded = notice.dataset.expanded !== "true";
        notice.dataset.expanded = String(expanded);
        toggle.setAttribute("aria-expanded", String(expanded));
      });
      retry.addEventListener("click", () => {
        retry.disabled = true;
        retry.textContent = "正在重新接管…";
        window.postMessage({ channel: CHANNEL, type: "retry-takeover" }, "*");
        setTimeout(() => {
          if (!retry.isConnected) return;
          retry.disabled = false;
          retry.textContent = "重新接管";
        }, 1800);
      });
      mount.append(notice);
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) errorNoticeMotion = notice.animate([{ opacity: 0, transform: "translateX(-32px)" }, { opacity: 1, transform: "translateX(0)" }], { duration: 600, easing: "cubic-bezier(.2,.75,.25,1)" });
    }

    if (notice.dataset.leaving === "true") {
      errorNoticeMotion?.cancel();
      errorNoticeMotion = null;
      delete notice.dataset.leaving;
      notice.style.removeProperty("pointer-events");
    }
    notice.dataset.errorId = error.id;
    const log = notice.querySelector(".btr-error-log");
    if (log) {
      log.textContent = [
        `当前 URL：${String(location.href).slice(0, 2048)}`,
        `时间：${formatErrorTime(error.at)}`,
        `阶段：${error.stage || "unknown"}`,
        `路由：${error.route || "未知"}`,
        `错误：${error.message}`,
        `重试次数：${error.retryCount}`
      ].join("\n");
    }
  }

  chrome.storage.sync.get(null, (stored) => {
    latestSettings = normalizeStoredSettings({ ...DEFAULTS, ...stored });
    const retired = RETIRED_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(stored, key));
    if (retired.length) chrome.storage.sync.remove(retired);
    const changed = Object.keys(DEFAULTS).filter((key) => JSON.stringify(stored[key]) !== JSON.stringify(latestSettings[key]));
    if (changed.length) chrome.storage.sync.set(Object.fromEntries(changed.map((key) => [key, latestSettings[key]])));
    loaded = true;
    notices?.configure(latestSettings);
    syncTakeoverErrorNotice();
    postSettings();
  });

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "sync") return;
    for (const key of Object.keys(DEFAULTS)) {
      if (changes[key]) latestSettings[key] = changes[key].newValue;
    }
    latestSettings = normalizeStoredSettings(latestSettings);
    loaded = true;
    notices?.configure(latestSettings);
    syncTakeoverErrorNotice();
    postSettings();
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.channel !== CHANNEL) return;
    if (event.data.type === "region-get") {
      requestRegion("get");
      return;
    }
    if (event.data.type === "region-set") {
      const regionMode = event.data.payload?.regionMode;
      if (REGION_MODES.has(regionMode)) requestRegion("set", regionMode);
      return;
    }
    if (event.data.type === "region-health") {
      const { regionMode, health } = event.data.payload || {};
      if (REGION_MODES.has(regionMode) && regionMode !== "off" && ["healthy", "degraded"].includes(health)) {
        requestRegion("health", regionMode, health);
      }
      return;
    }
    if (event.data.type === "playback-notice") {
      notices?.playback(event.data.payload);
      return;
    }
    if (event.data.type === "debug-notices") {
      notices?.logs(event.data.payload);
      return;
    }
    // The settings panel and the player's gear menu save through here.
    if (event.data.type === "get-settings") {
      if (loaded) postSettings();
      return;
    }
    if (event.data.type === "settings-update") {
      const input = event.data.payload;
      if (!input || typeof input !== "object") return;
      const keys = Object.keys(DEFAULTS).filter((key) => Object.prototype.hasOwnProperty.call(input, key));
      if (!keys.length) return;
      const next = normalizeStoredSettings({ ...latestSettings, ...Object.fromEntries(keys.map((key) => [key, input[key]])) });
      chrome.storage.sync.set(Object.fromEntries(keys.map((key) => [key, next[key]])));
      return;
    }
    if (event.data.type !== "stats") return;
    const input = event.data.payload;
    if (!input || typeof input !== "object") return;
    latestStats = {
      version: String(input.version || ""),
      architecture: String(input.architecture || ""),
      mode: ["mainland", "overseas", "custom", "smart"].includes(input.mode) ? input.mode : "smart",
      playerState: String(input.playerState || "waiting").slice(0, 32),
      quality: String(input.quality || "").slice(0, 24),
      bufferedAhead: Math.max(0, Number(input.bufferedAhead) || 0),
      acceleratedRequests: Math.max(0, Number(input.acceleratedRequests) || 0),
      acceleratedBytes: Math.max(0, Number(input.acceleratedBytes) || 0),
      parallelSubrequests: Math.max(0, Number(input.parallelSubrequests) || 0),
      activeThreads: Math.max(0, Number(input.activeThreads) || 0),
      totalSpeedBps: Math.max(0, Number(input.totalSpeedBps) || 0),
      discoveredCdns: Math.max(0, Number(input.discoveredCdns) || 0),
      healthyCdns: Math.max(0, Number(input.healthyCdns) || 0),
      blockedCdns: Math.max(0, Number(input.blockedCdns) || 0),
      lastHost: String(input.lastHost || "").slice(0, 120),
      lastError: String(input.lastError || "").replace(/[·•‧∙⋅]+/g, "，").slice(0, 180),
      takeoverError: normalizeTakeoverError(input.takeoverError),
      regionContent: normalizeRegionContent(input.regionContent),
      cdnHosts: Array.isArray(input.cdnHosts) ? input.cdnHosts.slice(0, 32).map((item) => ({
        host: String(item?.host || "").slice(0, 120),
        state: ["healthy", "blocked", "banned", "untested"].includes(item?.state) ? item.state : "untested"
      })) : [],
      threadSpeeds: Array.isArray(input.threadSpeeds) ? input.threadSpeeds.slice(0, 512).map((item) => ({
        id: Number(item?.id) || 0,
        label: String(item?.label || "").slice(0, 12),
        kind: ["video", "audio", "meta"].includes(item?.kind) ? item.kind : "video",
        loaded: Math.max(0, Number(item?.loaded) || 0),
        totalBytes: Math.max(0, Number(item?.totalBytes) || 0),
        bps: Math.max(0, Number(item?.bps) || 0),
        state: ["active", "done", "error"].includes(item?.state) ? item.state : "active",
        host: String(item?.host || "").slice(0, 120)
      })) : []
    };
    syncTakeoverErrorNotice();
  });

  // The companion persists the selected region mode. BTR asks for that state but does not
  // mirror it into userscript storage, so only the companion owns region configuration.
  requestRegion("get");
})();
}

/* NOVA per-load command key: written into the injected page code, kept here to sign menu commands */
const __btrNovaCommandKey = (() => {
  try {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  } catch (_error) { return "__BTR_NOVA_" + "COMMAND_KEY__"; }
})();

/* user_scripts/adapter/loader.js */
// Runs wherever the userscript manager puts the script. The accelerator itself has to run in
// the bilibili page, so pageCode is started there. The manager's menu only sends a page
// event that opens the settings panel.
//
// pageCode is called directly only when this script already runs as a page script (window
// is the page's own). Otherwise it is injected as a script element: with any @grant,
// Tampermonkey and Violentmonkey both wrap window in a sandbox that keeps globals to the
// script, and in Violentmonkey's "content" mode (the one the header asks for) even
// unsafeWindow is the content script's global rather than the page's.
const LOADED = "data-btr-userscript";
const pageWindow = typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;

// Which manager runs the script, its version and injection mode, for the diagnostic report
// (Tampermonkey and Violentmonkey both describe themselves in GM_info).
const MANAGER_MARK = "data-btr-userscript-manager";
function describeManager() {
  try {
    const info = typeof GM_info === "object" && GM_info ? GM_info : null;
    return info ? [info.scriptHandler, info.version, info.injectInto].filter(Boolean).map(String).join(" ").slice(0, 80) : "";
  } catch (_error) { return ""; }
}

// The settings live in the manager's storage, which every bilibili subdomain shares; this
// site's localStorage is separate on each one, so a setting changed on space.bilibili.com
// never reached the video pages. Only this side of the script can use the manager's storage:
// the page code (storage-shim.js) asks for it with events carrying JSON text. The first time,
// what this subdomain's localStorage held is taken over; it stays there too.
const STORAGE_MARK = "data-btr-userscript-storage";
const manager = typeof GM !== "undefined" && typeof GM?.getValue === "function" && typeof GM?.setValue === "function" ? GM : null;
const managerReportsChanges = typeof GM_addValueChangeListener === "function";

function answerPage(type, message) {
  document.dispatchEvent(new CustomEvent(type, { detail: JSON.stringify(message) }));
}

function serveStorage() {
  const read = async (area) => {
    const stored = await manager.getValue(area);
    if (typeof stored === "string") return stored;
    let earlier = null;
    try { earlier = localStorage.getItem(`BTR_NOVA_Experimental.${area}`) || localStorage.getItem(`BTR_Userscript.${area}`); } catch (_error) {}
    if (earlier) await manager.setValue(area, earlier);
    return earlier || "{}";
  };
  // One request at a time: a change reads what is stored and writes it back.
  let queue = Promise.resolve();
  document.addEventListener("btr-userscript-storage-request", (event) => {
    let request = null;
    try { request = JSON.parse(event.detail); } catch (_error) { return; }
    if (!request || !["sync", "local"].includes(request.area)) return;
    queue = queue.then(async () => {
      let value = {};
      try { value = JSON.parse(await read(request.area)) || {}; } catch (_error) {}
      if (request.op === "set") Object.assign(value, request.items);
      else if (request.op === "remove") for (const key of [].concat(request.keys)) delete value[key];
      if (request.op === "set" || request.op === "remove") await manager.setValue(request.area, JSON.stringify(value));
      answerPage("btr-userscript-storage-reply", { id: request.id, value });
    }).catch((error) => answerPage("btr-userscript-storage-reply", { id: request.id, error: String(error?.message || error) }));
  });
  if (managerReportsChanges) {
    for (const area of ["sync", "local"]) {
      GM_addValueChangeListener(area, (_name, _oldValue, value, remote) => {
        if (remote) answerPage("btr-userscript-storage-change", { area, value: typeof value === "string" ? value : "{}" });
      });
    }
  }
}
if (manager) serveStorage();

function injected() {
  return document.documentElement?.hasAttribute(LOADED) === true;
}

function inject() {
  const source = `(${pageCode})();`.split("__BTR_NOVA_COMMAND_KEY__").join(__btrNovaCommandKey);
  // Prefer the manager's own injection, which also works on pages with a strict CSP.
  if (typeof GM_addElement === "function") {
    try { GM_addElement(document.documentElement, "script", { textContent: source })?.remove?.(); }
    catch (_error) {}
  }
  if (injected()) return;
  const script = document.createElement("script");
  script.textContent = source;
  document.documentElement.append(script);
  script.remove();
  if (!injected()) console.error("BTR: 无法在页面里启动线程撕裂者");
}

// The page code reads this mark once, when it starts, to know whether its settings go
// through the manager ("live": the manager also reports other tabs' changes).
function start() {
  if (manager) document.documentElement.setAttribute(STORAGE_MARK, managerReportsChanges ? "manager live" : "manager");
  const described = describeManager();
  if (described) document.documentElement.setAttribute(MANAGER_MARK, described);
  if (pageWindow === window) pageCode();
  else inject();
}

if (document.documentElement) start();
else {
  const observer = new MutationObserver(() => {
    if (!document.documentElement) return;
    observer.disconnect();
    start();
  });
  observer.observe(document, { childList: true });
}

// The script now runs in live-site iframes too; the manager menu entry stays one per tab.
let topLevelFrame = true;
try { topLevelFrame = window.self === window.top; } catch (_error) {}
if (typeof GM_registerMenuCommand === "function" && topLevelFrame) {
  GM_registerMenuCommand("线程撕裂者设置", () => document.dispatchEvent(new CustomEvent("btr-userscript-open-settings")));
}

/* NOVA manager-realm preferences and menus */
;(() => {
  const managerRoot = globalThis;
  const doc = typeof document !== "undefined" ? document : null;
  if (!doc || typeof doc.addEventListener !== "function") return;
  try { if (managerRoot.__BTR_NOVA_MANAGER_BRIDGE__) return; } catch (_error) {}
  const state = {
    ready: false,
    preferenceReady: false,
    preferenceEnabled: false,
    userChoice: null,
    takeoverReady: false,
    takeoverEnabled: false,
    takeoverChoice: null,
    queuedCommands: []
  };
  try { Object.defineProperty(managerRoot, "__BTR_NOVA_MANAGER_BRIDGE__", { configurable: false, value: state }); }
  catch (_error) { try { managerRoot.__BTR_NOVA_MANAGER_BRIDGE__ = state; } catch (_ignored) { return; } }

  const managerApi = typeof GM !== "undefined" && GM ? GM : null;
  const register = typeof GM_registerMenuCommand === "function" ? GM_registerMenuCommand : null;
  const allowed = new Set(["enable", "disable", "diagnostics", "export", "clear", "takeover-on", "takeover-off"]);
  // The command key lives only in this realm and in the injected page code. It is folded into
  // the MAC's pads here, at once; the DOM carries the command, a rising sequence number and the
  // MAC. Tagging is synchronous, so commands reach the page in the order they were sent.
  const commandMacApi = (() => {
    const module = { exports: null };
(function installNovaCommandMac(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module && "exports" in module) module.exports = api;
  else if (root) root.__BTR_NOVA_COMMAND_MAC__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaCommandMacApi() {
  "use strict";

  // HMAC-SHA256 for the userscript menu's commands (NOVA 0.7.3), in plain JavaScript and
  // synchronous. The manager tags each command and the page bridge checks it in the same turn.
  // Every built-in it needs is captured when this file runs, at document-start, before any
  // page script; at call time it uses only operators, typed-array elements and those captured
  // functions. A page script that later patches String, Array, Promise, Object or WebCrypto
  // cannot change a result, see the key, or hand back a key of its own through a promise.
  // Commands are rare and short, so speed does not matter.
  const Bytes = Uint8Array;
  const Words = Uint32Array;
  const freeze = Object.freeze;
  const charCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
  const HEX = "0123456789abcdef";
  const MAX_TEXT = 200;
  const ROUND = new Words([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);
  const START = new Words([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);

  const rotate = (value, count) => (value >>> count) | (value << (32 - count));

  // SHA-256 of the first "length" bytes (under 2^29) of "input".
  function sha256(input, length) {
    const blocks = (length + 9 + 63) >>> 6;
    const padded = new Bytes(blocks * 64);
    for (let index = 0; index < length; index += 1) padded[index] = input[index];
    padded[length] = 0x80;
    const bits = length * 8;
    const end = blocks * 64;
    padded[end - 4] = (bits >>> 24) & 255;
    padded[end - 3] = (bits >>> 16) & 255;
    padded[end - 2] = (bits >>> 8) & 255;
    padded[end - 1] = bits & 255;
    const state = new Words(8);
    for (let index = 0; index < 8; index += 1) state[index] = START[index];
    const schedule = new Words(64);
    for (let offset = 0; offset < end; offset += 64) {
      for (let index = 0; index < 16; index += 1) {
        const at = offset + index * 4;
        schedule[index] = (padded[at] << 24) | (padded[at + 1] << 16) | (padded[at + 2] << 8) | padded[at + 3];
      }
      for (let index = 16; index < 64; index += 1) {
        const before15 = schedule[index - 15];
        const before2 = schedule[index - 2];
        const s0 = rotate(before15, 7) ^ rotate(before15, 18) ^ (before15 >>> 3);
        const s1 = rotate(before2, 17) ^ rotate(before2, 19) ^ (before2 >>> 10);
        schedule[index] = (schedule[index - 16] + s0 + schedule[index - 7] + s1) | 0;
      }
      let a = state[0]; let b = state[1]; let c = state[2]; let d = state[3];
      let e = state[4]; let f = state[5]; let g = state[6]; let h = state[7];
      for (let index = 0; index < 64; index += 1) {
        const sum1 = rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25);
        const choose = (e & f) ^ (~e & g);
        const first = (h + sum1 + choose + ROUND[index] + schedule[index]) | 0;
        const sum0 = rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22);
        const majority = (a & b) ^ (a & c) ^ (b & c);
        const second = (sum0 + majority) | 0;
        h = g; g = f; f = e; e = (d + first) | 0;
        d = c; c = b; b = a; a = (first + second) | 0;
      }
      state[0] = (state[0] + a) | 0; state[1] = (state[1] + b) | 0;
      state[2] = (state[2] + c) | 0; state[3] = (state[3] + d) | 0;
      state[4] = (state[4] + e) | 0; state[5] = (state[5] + f) | 0;
      state[6] = (state[6] + g) | 0; state[7] = (state[7] + h) | 0;
    }
    const digest = new Bytes(32);
    for (let index = 0; index < 8; index += 1) {
      const word = state[index];
      digest[index * 4] = (word >>> 24) & 255;
      digest[index * 4 + 1] = (word >>> 16) & 255;
      digest[index * 4 + 2] = (word >>> 8) & 255;
      digest[index * 4 + 3] = word & 255;
    }
    return digest;
  }

  function hexDigit(code) {
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 97 && code <= 102) return code - 87;
    return -1;
  }

  // HMAC-SHA256 of ASCII "text" under a key already folded into the inner and outer pads.
  function hmacHex(innerPad, outerPad, text) {
    const length = text.length;
    if (length > MAX_TEXT) return "";
    const inner = new Bytes(64 + length);
    for (let index = 0; index < 64; index += 1) inner[index] = innerPad[index];
    for (let index = 0; index < length; index += 1) {
      const code = charCodeAt(text, index);
      if (code > 127) return "";
      inner[64 + index] = code;
    }
    const innerDigest = sha256(inner, 64 + length);
    const outer = new Bytes(96);
    for (let index = 0; index < 64; index += 1) outer[index] = outerPad[index];
    for (let index = 0; index < 32; index += 1) outer[64 + index] = innerDigest[index];
    const digest = sha256(outer, 96);
    let hex = "";
    for (let index = 0; index < 32; index += 1) hex += HEX[digest[index] >>> 4] + HEX[digest[index] & 15];
    return hex;
  }

  // The keyed signer and checker for one page load. "keyHex" is 64 lowercase hex digits; the
  // key is folded into its pads at once and not kept. Anything else gives null.
  function createCommandMac(keyHex) {
    if (typeof keyHex !== "string" || keyHex.length !== 64) return null;
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index < 32) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return null;
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    const message = (command, sequence) => "btr-nova-command|2|" + command + "|" + sequence;
    function tag(command, sequence) {
      if (typeof command !== "string" || typeof sequence !== "number") return "";
      return hmacHex(innerPad, outerPad, message(command, sequence));
    }
    function verify(command, sequence, macHex) {
      if (typeof macHex !== "string" || macHex.length !== 64) return false;
      const expected = tag(command, sequence);
      if (expected.length !== 64) return false;
      let difference = 0;
      for (let index = 0; index < 64; index += 1) difference |= charCodeAt(expected, index) ^ charCodeAt(macHex, index);
      return difference === 0;
    }
    return freeze({ tag, verify });
  }

  // Exposed for tests: HMAC-SHA256 of ASCII text under a hex key of 64 digits or fewer bytes.
  function hmacSha256Hex(keyHex, text) {
    if (typeof keyHex !== "string" || keyHex.length > 128 || keyHex.length % 2 || typeof text !== "string") return "";
    const innerPad = new Bytes(64);
    const outerPad = new Bytes(64);
    for (let index = 0; index < 64; index += 1) {
      let value = 0;
      if (index * 2 < keyHex.length) {
        const high = hexDigit(charCodeAt(keyHex, index * 2));
        const low = hexDigit(charCodeAt(keyHex, index * 2 + 1));
        if (high < 0 || low < 0) return "";
        value = high * 16 + low;
      }
      innerPad[index] = value ^ 0x36;
      outerPad[index] = value ^ 0x5c;
    }
    return hmacHex(innerPad, outerPad, text);
  }

  return freeze({ createCommandMac, hmacSha256Hex });
});

    return module.exports;
  })();
  const commandMac = typeof __btrNovaCommandKey === "string" && commandMacApi
    ? commandMacApi.createCommandMac(__btrNovaCommandKey) : null;
  let sequence = 0;
  function send(command) {
    if (!state.ready || !allowed.has(command) || !commandMac) return false;
    const next = ++sequence;
    const mac = commandMac.tag(command, next);
    if (mac.length !== 64) return false;
    doc.dispatchEvent(new CustomEvent("btr-nova-manager-command", {
      detail: JSON.stringify({ v: 2, command, sequence: next, mac })
    }));
    return true;
  }
  function applySavedPreference() {
    if (!state.ready || !state.preferenceReady) return;
    send(state.userChoice || (state.preferenceEnabled ? "enable" : "disable"));
  }
  // The takeover switch is saved apart from N9 and is off unless it was turned on.
  function applySavedTakeover() {
    if (!state.ready || !state.takeoverReady) return;
    send(state.takeoverChoice || (state.takeoverEnabled ? "takeover-on" : "takeover-off"));
  }
  function ready(event) {
    let message = null;
    try {
      if (typeof event?.detail !== "string") return;
      message = JSON.parse(event.detail);
    } catch (_error) { return; }
    if (!message || message.v !== 2 || message.ready !== true || Object.keys(message).length !== 2) return;
    // Only the first ready counts: a page script repeating the event cannot make the manager
    // send its saved choices again.
    if (state.ready) return;
    state.ready = true;
    applySavedPreference();
    applySavedTakeover();
    const queued = state.queuedCommands.splice(0);
    for (const command of queued) send(command);
  }
  doc.addEventListener("btr-nova-page-ready", ready);

  // The user's takeover choice, from the menu or from the switch in BTR's panel: saved here,
  // in the manager, and sent to the page as a signed command.
  function chooseTakeover(command) {
    state.takeoverChoice = command;
    try { Promise.resolve(managerApi?.setValue?.("novaTakeoverEnabled", command === "takeover-on")).catch(() => {}); }
    catch (_error) {}
    if (state.ready) send(command);
  }
  // The same switch in BTR's settings panel (0.7.3). The panel is page DOM; this listener is
  // added at document-start, before page scripts, and normally runs in the manager's isolated
  // world, out of the page's reach. Only a real click counts: isTrusted cannot be forged, and is
  // false for script clicks and dispatched events. What it reads of the event and the switch
  // uses accessors captured here, so a page sharing this world cannot redirect a real click.
  const panelClick = (() => {
    try {
      const call = Function.prototype.call;
      const accessor = (proto, name) => {
        const get = Object.getOwnPropertyDescriptor(proto, name)?.get;
        return typeof get === "function" ? call.bind(get) : null;
      };
      const pathOf = typeof Event.prototype.composedPath === "function" ? call.bind(Event.prototype.composedPath) : null;
      const idOf = accessor(Element.prototype, "id");
      const typeOf = accessor(HTMLInputElement.prototype, "type");
      const checkedOf = accessor(HTMLInputElement.prototype, "checked");
      if (!pathOf || !idOf || !typeOf || !checkedOf) return null;
      return (event) => {
        try {
          if (event.isTrusted !== true) return;
          const target = pathOf(event)[0];
          if (!target || idOf(target) !== "nova-takeover" || typeOf(target) !== "checkbox") return;
          chooseTakeover(checkedOf(target) ? "takeover-on" : "takeover-off");
        } catch (_error) {}
      };
    } catch (_error) { return null; }
  })();
  try { if (panelClick) doc.defaultView?.addEventListener?.("click", panelClick, true); } catch (_error) {}

  const commands = [
    ["NOVA: Enable local N9 shadow telemetry", "enable"],
    ["NOVA: Disable local N9 shadow telemetry", "disable"],
    ["NOVA 接管（實驗）：開啟", "takeover-on"],
    ["NOVA 接管（實驗）：關閉", "takeover-off"],
    ["NOVA: Open local diagnostics", "diagnostics"],
    ["NOVA: Export current local trace", "export"],
    ["NOVA: Clear current local trace", "clear"]
  ];
  if (register) {
    for (const [label, command] of commands) {
      try {
        register(label, () => {
          if (command === "enable" || command === "disable") {
            state.userChoice = command;
            const enabled = command === "enable";
            try { Promise.resolve(managerApi?.setValue?.("n9TelemetryEnabled", enabled)).catch(() => {}); }
            catch (_error) {}
            if (state.ready) send(command);
          } else if (command === "takeover-on" || command === "takeover-off") {
            chooseTakeover(command);
          } else if (!send(command)) {
            state.queuedCommands.push(command);
            if (state.queuedCommands.length > 5) state.queuedCommands.shift();
          }
        });
      } catch (_error) {}
    }
  }

  if (typeof managerApi?.getValue === "function") {
    try {
      Promise.resolve(managerApi.getValue("n9TelemetryEnabled", false)).then((value) => {
        state.preferenceEnabled = value === true;
        state.preferenceReady = true;
        applySavedPreference();
      }, () => { state.preferenceReady = true; applySavedPreference(); });
    } catch (_error) { state.preferenceReady = true; }
  } else {
    state.preferenceReady = true;
  }
  if (typeof managerApi?.getValue === "function") {
    try {
      Promise.resolve(managerApi.getValue("novaTakeoverEnabled", false)).then((value) => {
        state.takeoverEnabled = value === true;
        state.takeoverReady = true;
        applySavedTakeover();
      }, () => { state.takeoverReady = true; applySavedTakeover(); });
    } catch (_error) { state.takeoverReady = true; }
  } else {
    state.takeoverReady = true;
  }
  if (doc.documentElement?.hasAttribute?.("data-btr-nova-page-ready")) {
    ready({ detail: JSON.stringify({ v: 2, ready: true }) });
  }
})();

})();
