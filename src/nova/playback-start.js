// One session per video/part/episode. Keep the startup policy separate from
// the transport: a retake, source replacement or quality switch is not a new visit.
function createNovaPlaybackStart({ root, region, identity, settings, container, restricted,
  now = () => Date.now(), reload = () => root.location.reload() }) {
  const doc = root.document;
  const retryKey = "BTR_NOVA_Experimental.mainlandRetry";
  let visit = null;

  function enabled() {
    const prefs = settings();
    return prefs?.enabled && (!visit?.episode || prefs.episodeEnabled !== false);
  }

  function current() {
    if (!settings()) return null;
    const route = identity();
    if (!route) { visit = null; return null; }
    if (visit?.key !== route.key) {
      const previous = visit?.video;
      visit = { key: route.key, episode: !!route.epId, video: null, previous,
        armed: settings()?.startFromZero === true, handoff: false, corrections: 0,
        began: null, lastTime: null, observed: false, waiting: null, retrying: false };
      if (visit.episode && region?.active("mainland")) region.explain("");
    }
    if (!enabled() || !settings()?.startFromZero) visit.armed = false;
    if (!enabled() || !region?.active("mainland")) visit.waiting = null;
    return visit;
  }

  function firstHandoff(route) {
    const v = current();
    if (!v || v.key !== route || v.handoff) return false;
    v.handoff = true;
    return v.armed;
  }

  function checkStart(v, video, event) {
    if (!v.armed || !video || video.readyState < 1 || video.ended) return;
    // A reused player can still show the old episode until its new source loads.
    if (video === v.previous && !["loadedmetadata", "playing", "seeking"].includes(event)) return;
    v.previous = null;
    const t = Number(video.currentTime);
    if (!Number.isFinite(t)) return;
    if (v.began === null) v.began = now();
    const elapsed = (now() - v.began) / 1000;
    // Never rewind ordinary progress. Catch the site's delayed history seek,
    // including one arriving after the initial handoff, for a short window only.
    if (elapsed > 6 || v.corrections >= 2) { v.armed = false; return; }
    if (t <= elapsed * Math.max(1, Number(video.playbackRate) || 1) + 0.75) return;
    try {
      v.corrections++;
      video.currentTime = 0;
    } catch (_error) { /* A replacement element may still be loading. */ }
  }

  function interrupt(event) {
    if (!event.isTrusted) return;
    if (event.type === "keydown") {
      if (!/^(ArrowLeft|ArrowRight|Home|End|[0-9jJlL])$/.test(event.key)) return;
    } else if (!event.target?.closest?.(".bpx-player-container, #bilibili-player, .bilibili-player")) return;
    if (visit) { visit.armed = false; visit.interacted = true; visit.waiting = null; }
  }
  for (const type of ["pointerdown", "keydown"]) doc.addEventListener(type, interrupt, true);

  function blocked(v, video) {
    return !enabled() || !v.episode || !region?.active("mainland") || doc.hidden
      || restricted() || video?.ended || video?.mediaKeys || video?.playbackRate === 0
      || (video?.paused && !video.error && (video.readyState >= 2 || v.interacted));
  }

  async function retry(v) {
    v.retrying = true;
    const answer = await region.refresh();
    if (v !== visit || identity()?.key !== v.key || v.observed) return;
    const video = container()?.querySelector("video");
    if (!answer || blocked(v, video) || v.waiting === null || v.video !== (video || null)) {
      v.retrying = false;
      v.waiting = null;
      return;
    }
    // The guard must survive reloads. If storage is unavailable do not reload.
    // No episode IDs, URLs or credentials are recorded.
    const message = "番劇仍未開始播放。請檢查 Companion 或手動重新整理。";
    try {
      const stamp = now();
      const previous = Number(root.sessionStorage.getItem(retryKey));
      if (previous > 0 && stamp - previous < 120000) {
        region.explain(message);
        region.report("degraded");
        return;
      }
      root.sessionStorage.setItem(retryKey, String(stamp));
      if (root.sessionStorage.getItem(retryKey) !== String(stamp)) throw new Error("storage");
    } catch (_error) { region.explain(message); return; }
    region.explain("大陸番劇載入逾時，正在重新整理一次。");
    reload();
  }

  function tick(event = "") {
    const v = current();
    const monitored = v?.episode && (region?.active("mainland") || region?.active("hkmt"));
    if (!v || !enabled() || (!v.armed && !monitored)) return;
    const video = container()?.querySelector("video") || null;
    if (event && event.target !== video) return;
    if (v.video !== video) { v.video = video; v.lastTime = null; v.waiting = null; }
    checkStart(v, video, event.type);
    if (!monitored || v.observed) return;
    if (video?.seeking || event.type === "seeked") v.lastTime = null;
    if (video && !video.paused && !video.seeking && video.readyState >= 2) {
      const t = video.currentTime;
      if (v.lastTime !== null && t > v.lastTime && t - v.lastTime < 5) {
        v.observed = true;
        region.explain("");
        region.report("healthy");
        return;
      }
      v.lastTime = t;
    }
    if (event) return;
    if (blocked(v, video)) { v.waiting = null; return; }
    if (v.waiting === null) v.waiting = now();
    if (!v.retrying && now() - v.waiting >= 15000) void retry(v);
  }

  for (const type of ["loadedmetadata", "playing", "seeking", "seeked"]) {
    doc.addEventListener(type, event => { if (event.target?.tagName === "VIDEO") tick(event); }, true);
  }
  return { tick, firstHandoff };
}
if (typeof module === "object" && module && "exports" in module) module.exports = { createNovaPlaybackStart };
