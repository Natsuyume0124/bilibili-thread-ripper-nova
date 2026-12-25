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
  // What each NOVA module does in this build, shown with the diagnostics.
  const MODULE_STATUS = freeze({
    n2: "learns delivery times; forecasts the playable buffer (uncalibrated, display only)",
    n9: "records a local trace in memory while it is switched on"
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

  function createSession(options = {}) {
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

    return freeze({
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

  let pageBridgeInstalled = false;
  let pageBridge = null;

  function isManagerCommand(command) {
    return command === "enable" || command === "disable" || command === "diagnostics" || command === "export"
      || command === "clear";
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
        session = createSession({ document: doc, clock: options.clock, MutationObserver: options.MutationObserver, transportBridge: options.transportBridge });
        pageRoot.__BTR_NOVA_SESSION__ = session;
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
    const session = createSession({ document: doc, clock: options.clock, MutationObserver: options.MutationObserver, transportBridge: options.transportBridge });
    try {
      if (typeof manager?.getValue === "function" && await manager.getValue(PREFERENCE_KEY, false) === true) session.enable();
    } catch (_error) {
      // A broken local preference API leaves N9 disabled.
    }
    const savePreference = async (enabled) => {
      try { if (typeof manager?.setValue === "function") await manager.setValue(PREFERENCE_KEY, enabled === true); }
      catch (_error) {}
    };
    const commands = [
      ["NOVA: Enable local N9 shadow telemetry", async () => { session.enable(); await savePreference(true); }],
      ["NOVA: Disable local N9 shadow telemetry", async () => { session.disable(); await savePreference(false); }],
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
