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
