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
