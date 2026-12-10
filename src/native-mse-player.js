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
        version: "__BTR_VERSION__",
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
