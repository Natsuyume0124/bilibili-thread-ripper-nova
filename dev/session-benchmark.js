"use strict";
// Plays a whole viewing session on the download core in virtual time: start a video, play, seek
// out of the buffer, change quality, start the next video. The segment window, priorities,
// deadlines and start rules are those of native-mse-player.js; the network is simulated, so the
// figures compare two versions of the code and say nothing about real Bilibili routes.
//
//   node dev/session-benchmark.js [options] [dir] [other dir]
//     --seeds=12               sessions per scenario; both directories get the same ones
//     --scenarios=mixed,dead   names from SCENARIOS, all by default
//     --per-host=6             at most this many connections per host (HTTP/1.1)
//     --stale=slow|dead        the two fastest nodes turn slow or silent between the steps
//     --no-deadline            requests carry no playback deadline (compatibility mode)
//     --threads=8              fixed thread count instead of the automatic one
//     --audio-seconds=4.7      audio segments that do not line up with the 5 s video ones
//     --json                   one line of raw results per session
// A directory holds range-core.js, cdn-resolver.js and idm-downloader.js; src by default. The
// table gives median/p90, and for the second directory how many sessions it won and lost by 3%.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { Worker, isMainThread, parentPort } = require("node:worker_threads");

const KB = 1024;
const MB = 1024 * KB;
const FILES = ["range-core.js", "cdn-resolver.js", "idm-downloader.js"];
const DEFAULT_DIRECTORY = path.resolve(__dirname, "../src");
const HOSTS = ["mirrorali", "mirrorhw", "mirrorbos", "mirror08c", "mirrorbd", "mirror14b", "estgoss", "mirrorcos", "mirrorcoso1"]
  .map((name) => `upos-sz-${name}.bilivideo.com`);
// The addresses the playlist hands out: the primary and two backups. The rest are swapped in.
const HANDED_OUT = [0, 1, 3];

const FAST_LINE = 12.5 * MB;
// speeds: MB/s per node, shuffled over the hosts by the seed. 0 is a node that never answers.
const SCENARIOS = {
  uniform: { about: "每个节点 3 MB/s", speeds: [3], rtt: 150, line: FAST_LINE, first: 4 * MB, second: 6 * MB },
  mixed: { about: "节点 0.3 到 8 MB/s", speeds: [8, 6, 4, 3, 2, 1.5, 1, 0.5, 0.3], rtt: 150, line: FAST_LINE, first: 4 * MB, second: 6 * MB },
  halfbad: { about: "四个节点只有 50 KB/s", speeds: [4, 4, 4, 4, 4, 0.05, 0.05, 0.05, 0.05], rtt: 300, line: FAST_LINE, first: 4 * MB, second: 6 * MB },
  dead: { about: "主地址和另外两个节点没有响应", speeds: [4, 4, 4, 4, 3, 2, 1, 0, 0], rtt: 150, line: FAST_LINE, first: 4 * MB, second: 6 * MB, silent: [0] },
  hand3: { about: "播放清单给的三个节点都没有响应", speeds: [4, 3], rtt: 150, line: FAST_LINE, first: 4 * MB, second: 6 * MB, silent: HANDED_OUT },
  line1000: { about: "线路 1 MB/s", speeds: [3], rtt: 60, line: 1 * MB, first: 1.5 * MB, second: 2.2 * MB },
  line500: { about: "线路 0.5 MB/s", speeds: [3], rtt: 60, line: 0.5 * MB, first: 0.75 * MB, second: 1.1 * MB },
  line700: { about: "线路 0.7 MB/s，节点快慢不一", speeds: [8, 6, 4, 3, 2, 1, 0.5, 0.2, 0.1], rtt: 80, line: 0.7 * MB, first: 1 * MB, second: 1.5 * MB },
  capped: { about: "每个请求限速 150 KB/s", speeds: [40], rtt: 200, line: FAST_LINE, perRequest: 150 * KB, first: 1.5 * MB, second: 3 * MB }
};
const METRICS = ["start", "seek", "quality", "next", "stall", "fill", "waste", "requests"];

function createRandom(seed) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return () => {
    state ^= state << 13; state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5; state >>>= 0;
    return state / 4294967296;
  };
}

// Timers fire in the order of their time, then of their creation. Between two instants the
// event loop turns once, which settles every promise and stream read that is due.
function createClock() {
  let now = 1000;
  let sequence = 0;
  const heap = [];
  const before = (a, b) => a.at < b.at || (a.at === b.at && a.sequence < b.sequence);
  const swap = (a, b) => { [heap[a], heap[b]] = [heap[b], heap[a]]; };
  function push(entry) {
    let index = heap.push(entry) - 1;
    while (index) {
      const parent = (index - 1) >> 1;
      if (!before(heap[index], heap[parent])) break;
      swap(index, parent);
      index = parent;
    }
  }
  function pop() {
    const top = heap[0];
    const last = heap.pop();
    if (!heap.length) return top;
    heap[0] = last;
    for (let index = 0; ;) {
      let least = index;
      for (const child of [2 * index + 1, 2 * index + 2]) if (child < heap.length && before(heap[child], heap[least])) least = child;
      if (least === index) return top;
      swap(index, least);
      index = least;
    }
  }
  const turn = () => new Promise(setImmediate);
  return {
    now: () => now,
    setTimeout(callback, delay = 0) {
      const entry = { at: now + Math.max(0, Number(delay) || 0), sequence: sequence++, callback, canceled: false };
      push(entry);
      return entry;
    },
    clearTimeout(entry) { if (entry) entry.canceled = true; },
    pending: () => heap.filter((entry) => !entry.canceled).length,
    async run(promise, limitMs) {
      let settled = false;
      const outcome = promise.then((value) => { settled = true; return { value }; }, (error) => { settled = true; return { error }; });
      const stopAt = now + limitMs;
      await turn();
      while (!settled) {
        while (heap.length && heap[0].canceled) pop();
        if (!heap.length) throw new Error("没有计时器了，会话仍未结束");
        if (heap[0].at > stopAt) throw new Error("会话超过虚拟时间上限");
        now = Math.max(now, heap[0].at);
        while (heap.length && heap[0].at <= now) {
          const entry = pop();
          if (!entry.canceled) entry.callback();
        }
        await turn();
      }
      const { value, error } = await outcome;
      if (error) throw error;
      return value;
    }
  };
}

function loadCore(clock, directory = DEFAULT_DIRECTORY) {
  const context = vm.createContext({
    URL, AbortController, DOMException, Response, ReadableStream, Headers, console,
    Date: { now: clock.now }, performance: { now: clock.now },
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout
  });
  context.globalThis = context;
  for (const file of FILES) {
    const filename = path.join(directory, file);
    vm.runInContext(fs.readFileSync(filename, "utf8"), context, { filename });
  }
  return { cdn: context.__BILI_CDN_RESOLVER_FACTORY__, idm: context.__BILI_IDM_DOWNLOADER_FACTORY__ };
}

// Every node shares its speed between its transfers, and all of them share the line.
function createNetwork(clock, scenario, options, random) {
  const TICK_MS = 20;
  const totals = { bytes: 0, requests: 0 };
  const speeds = scenario.speeds.slice();
  for (let index = speeds.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [speeds[index], speeds[other]] = [speeds[other], speeds[index]];
  }
  const nodes = new Map(HOSTS.map((host, index) => {
    const speed = speeds[index % speeds.length];
    return [host, { bps: speed * MB, rtt: scenario.rtt * (0.7 + 0.6 * random()), readyAt: null, turnedBad: false,
      silent: speed === 0 || Boolean(scenario.silent?.includes(index)), transfers: new Set(), connections: 0, waiting: [] }];
  }));

  let ticking = false;
  let lastTick = 0;
  function tick() {
    const elapsed = (clock.now() - lastTick) / 1000;
    lastTick = clock.now();
    const shares = [];
    for (const node of nodes.values()) {
      const share = Math.min(node.bps * elapsed / node.transfers.size, (scenario.perRequest || Infinity) * elapsed);
      for (const transfer of node.transfers) shares.push([transfer, share]);
    }
    if (!shares.length) { ticking = false; return; }
    const wanted = shares.reduce((sum, [, share]) => sum + share, 0);
    const scale = Math.min(1, scenario.line * elapsed / wanted);
    for (const [transfer, share] of shares) transfer.receive(share * scale);
    clock.setTimeout(tick, TICK_MS);
  }

  function fetch(url, init) {
    const node = nodes.get(new URL(url).hostname);
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
    const length = Number(last) - Number(first) + 1;
    totals.requests += 1;
    return new Promise((resolve, reject) => {
      const { signal } = init;
      let stream = null, sent = 0, credit = 0, ended = false, connected = false, answer = null;
      const transfer = {
        receive(bytes) {
          credit += bytes;
          const size = Math.min(Math.floor(credit), length - sent);
          if (size <= 0) return;
          credit -= size;
          sent += size;
          totals.bytes += size;
          stream.enqueue(new Uint8Array(size));
          if (sent < length) return;
          stream.close();
          end();
        }
      };
      function end() {
        if (ended) return;
        ended = true;
        signal.removeEventListener("abort", abort);
        clock.clearTimeout(answer);
        node.transfers.delete(transfer);
        if (connected) {
          node.connections -= 1;
          node.waiting.shift()?.();
        } else if (node.waiting.includes(connect)) node.waiting.splice(node.waiting.indexOf(connect), 1);
      }
      function abort() {
        if (ended) return;
        end();
        if (stream) stream.error(signal.reason); else reject(signal.reason);
      }
      function connect() {
        connected = true;
        node.connections += 1;
        if (node.silent) return;
        // The first request to a node also pays the TCP and TLS handshakes.
        node.readyAt ??= clock.now() + 2 * node.rtt;
        const answersAt = Math.max(clock.now(), node.readyAt) + node.rtt * (0.9 + 0.2 * random());
        answer = clock.setTimeout(() => {
          if (node.silent) return;
          const body = new ReadableStream({ start(controller) { stream = controller; }, cancel: end });
          node.transfers.add(transfer);
          if (!ticking) {
            ticking = true;
            lastTick = clock.now();
            clock.setTimeout(tick, TICK_MS);
          }
          resolve(new Response(body, { status: 206, headers: { "Content-Range": `bytes ${first}-${last}/${65536 * MB}` } }));
        }, answersAt - clock.now());
      }
      if (signal.aborted) { reject(signal.reason); return; }
      signal.addEventListener("abort", abort, { once: true });
      if (options.perHost && node.connections >= options.perHost) node.waiting.push(connect); else connect();
    });
  }

  function turnFastestBad() {
    if (!options.stale) return;
    const fastest = [...nodes.values()].filter((node) => !node.silent && !node.turnedBad).sort((a, b) => b.bps - a.bps).slice(0, 2);
    for (const node of fastest) {
      node.turnedBad = true;
      if (options.stale === "dead") {
        node.silent = true;
        node.transfers.clear();
      } else node.bps = 0.05 * MB;
    }
  }
  return { fetch, totals, turnFastestBad };
}

const VIDEO_SECONDS = 5;
const BUFFER_SECONDS = 45;
const FILLED_SECONDS = 38;
const AUDIO_BPS = 24 * KB;
const HEADER_BYTES = 65536;

function createPlayer(core, clock, network, options) {
  const auto = core.idm.autoConcurrency;
  const settings = { mode: "mainland", concurrency: options.threads || 8, autoConcurrency: !options.threads };
  const downloader = core.idm.createDownloader({ getSettings: () => settings, nativeFetch: network.fetch });
  const bans = core.cdn.createBanList();
  const page = new AbortController();
  let alive = true, playing = false, position = 0, tracks = [], waiting = null, fatal = null;
  let restLaunched = false, profile = null, startedAt = 0, filledAt = 0, lastAt = clock.now();
  let payload = 0, stallMs = 0;

  const addressOn = (index, file) => `https://${HOSTS[index]}/upgcxcode/00/11/${file}.m4s?deadline=1&os=x`;
  const resolverFor = (file) => core.cdn.createResolver({
    baseUrl: addressOn(HANDED_OUT[0], file), backupUrl: HANDED_OUT.slice(1).map((index) => addressOn(index, file))
  }, () => "mainland", bans);
  const createTrack = (kind, seconds, bytes, resolver, first) => ({
    kind, seconds, bytes, resolver, first, next: first, have: new Set(), inFlight: new Map(), controller: new AbortController(),
    generation: 0, firstDone: false, started: false, scheduled: false, filling: false, partial: null
  });

  function bufferedEnd(track) {
    let index = Math.floor(position / track.seconds + 1e-9);
    let end = position;
    for (; track.have.has(index); index += 1) end = (index + 1) * track.seconds;
    return track.partial?.index === index ? Math.max(end, (index + track.partial.share) * track.seconds) : end;
  }
  const ahead = () => Math.min(...tracks.map((track) => bufferedEnd(track) - position));
  const deadlineOf = (seconds) => (options.noDeadline ? undefined
    : () => clock.now() + Math.max(0, (seconds - position) * 1000));

  async function readHeaders(...resolvers) {
    await Promise.all(resolvers.flatMap((resolver) => [[0, 1200], [1200, 6000]].map(([start, length]) => downloader.downloadRange(
      { start, end: start + length - 1, length }, resolver, { parallel: false, kind: "meta", signal: page.signal }))));
  }

  async function readSegment(track, index, { priority, startup = false, onStartupScheduled }) {
    const { generation, bytes: length } = track;
    const start = HEADER_BYTES + index * length;
    let received = 0;
    try {
      const result = await downloader.downloadRange({ start, end: start + length - 1, length }, track.resolver, {
        signal: track.controller.signal, parallel: true, kind: track.kind, priority, startup, onStartupScheduled,
        deadlineAt: deadlineOf(index * track.seconds),
        onOrderedChunk: startup ? async (bytes) => {
          if (track.generation !== generation) return;
          received += bytes.byteLength;
          track.partial = { index, share: received / length };
          checkWaiting();
        } : null
      });
      payload += result.byteLength;
      return null;
    } catch (error) {
      return error;
    }
  }

  // The second segments start once the first ones of both tracks have all their pieces queued.
  function startupScheduled(track) {
    track.scheduled = true;
    if (restLaunched || !tracks.every((item) => item.scheduled)) return;
    restLaunched = true;
    for (const item of tracks) {
      if (!item.inFlight.has(item.first + 1)) item.inFlight.set(item.first + 1, readSegment(item, item.first + 1, { priority: 70 }));
    }
  }

  async function fill(track) {
    if (track.filling || track.controller.signal.aborted) return;
    const { generation } = track;
    track.filling = true;
    while (alive && bufferedEnd(track) - position < BUFFER_SECONDS) {
      const width = !track.started ? 1 : track.kind === "video" ? 3 : 4;
      let end = bufferedEnd(track);
      for (let offset = 0; offset < width && end - position < BUFFER_SECONDS; offset += 1) {
        const index = track.next + offset;
        end = (index + 1) * track.seconds;
        if (track.inFlight.has(index)) continue;
        const startup = !track.firstDone && index === track.first;
        track.inFlight.set(index, readSegment(track, index, {
          startup, priority: startup ? 120 : Math.max(30, 55 - offset * 5),
          onStartupScheduled: startup ? () => startupScheduled(track) : undefined
        }));
      }
      const error = await track.inFlight.get(track.next);
      if (track.generation !== generation || !alive) return;
      if (error) { fatal = error; return; }
      track.inFlight.delete(track.next);
      track.have.add(track.next);
      track.partial = null;
      track.firstDone = track.started = true;
      track.next += 1;
      checkWaiting();
    }
    track.filling = false;
  }

  // How much must be buffered before playback starts, from how fast the first segments came.
  function requiredAhead() {
    if (waiting.kind !== "start") return Math.max(6, profile || 2.5);
    if (profile) return profile;
    const elapsed = Math.max(0.25, (clock.now() - startedAt) / 1000);
    const ratio = tracks.reduce((sum, track) => sum + track.bytes, 0) / elapsed
      / tracks.reduce((sum, track) => sum + track.bytes / track.seconds, 0);
    profile = ratio >= 3 ? 2.5 : ratio >= 1.8 ? 4 : ratio >= 1.25 ? 6 : 8;
    return profile;
  }
  function checkWaiting() {
    if (!waiting || (waiting.kind !== "stall" && !tracks.every((track) => track.firstDone)) || ahead() < requiredAhead()) return;
    const { resolve, since } = waiting;
    waiting = null;
    playing = true;
    resolve(clock.now() - since);
  }
  const waitFor = (kind, since = clock.now()) => new Promise((resolve, reject) => { waiting = { kind, since, resolve, reject }; });
  const fillAll = () => { for (const track of tracks) void fill(track); };

  (function heartbeat() {
    if (!alive) return;
    const elapsed = (clock.now() - lastAt) / 1000;
    lastAt = clock.now();
    if (fatal && waiting) {
      waiting.reject(fatal);
      waiting = null;
    }
    if (playing) {
      position += Math.min(elapsed, Math.max(0, ahead()));
      if (settings.autoConcurrency) auto.buffer(ahead(), true);
      if (ahead() < 1) {
        playing = false;
        if (settings.autoConcurrency) auto.stall();
        waitFor("stall").then((ms) => { stallMs += ms; }, () => {});
      }
    }
    if (!filledAt && playing && ahead() >= FILLED_SECONDS) filledAt = clock.now();
    fillAll();
    clock.setTimeout(heartbeat, 100);
  })();

  return {
    async start(video, bytes) {
      const since = clock.now();
      if (settings.autoConcurrency) auto.newSession();
      const videoResolver = resolverFor(video), audioResolver = resolverFor(video.replace(/\d+$/, "30280"));
      await readHeaders(videoResolver, audioResolver);
      startedAt = clock.now();
      const audioSeconds = options.audioSeconds || VIDEO_SECONDS;
      tracks = [createTrack("video", VIDEO_SECONDS, bytes, videoResolver, 0),
        createTrack("audio", audioSeconds, Math.round(AUDIO_BPS * audioSeconds), audioResolver, 0)];
      const started = waitFor("start", since);
      fillAll();
      return started;
    },
    async seek(seconds) {
      if (settings.autoConcurrency) auto.newSession();
      playing = false;
      waiting = null;
      position = seconds;
      restLaunched = true;
      for (const track of tracks) {
        track.controller.abort(new DOMException("seek", "AbortError"));
        const fresh = createTrack(track.kind, track.seconds, track.bytes, track.resolver, Math.floor(seconds / track.seconds));
        Object.assign(track, fresh, { generation: track.generation + 1 });
      }
      const arrived = waitFor("seek");
      fillAll();
      return arrived;
    },
    async changeQuality(video, bytes) {
      const since = clock.now();
      const resolver = resolverFor(video);
      await readHeaders(resolver);
      const index = Math.floor((position + 0.5) / VIDEO_SECONDS) + 1;
      const start = HEADER_BYTES + index * bytes;
      const result = await downloader.downloadRange({ start, end: start + bytes - 1, length: bytes }, resolver, {
        signal: page.signal, parallel: true, kind: "video", priority: 95, deadlineAt: deadlineOf(index * VIDEO_SECONDS)
      });
      payload += result.byteLength;
      const [old] = tracks;
      old.generation += 1;
      old.controller.abort(new DOMException("replaced", "AbortError"));
      const track = createTrack("video", VIDEO_SECONDS, bytes, resolver, index);
      track.have = new Set([...old.have].filter((item) => item < index)).add(index);
      track.next = index + 1;
      track.firstDone = track.started = true;
      tracks[0] = track;
      void fill(track);
      return clock.now() - since;
    },
    play: (ms) => new Promise((resolve) => { clock.setTimeout(resolve, ms); }),
    filledAt: () => filledAt || clock.now(),
    result: () => ({ payload, stallMs }),
    destroy() {
      alive = false;
      page.abort(new DOMException("closed", "AbortError"));
      for (const track of tracks) {
        track.generation += 1;
        track.controller.abort(new DOMException("closed", "AbortError"));
      }
    }
  };
}

async function runSession({ directory = DEFAULT_DIRECTORY, scenario, seed, options = {} }) {
  const setup = SCENARIOS[scenario];
  if (!setup) throw new Error(`没有这个场景：${scenario}`);
  const clock = createClock();
  const core = loadCore(clock, directory);
  const network = createNetwork(clock, setup, options, createRandom(seed * 7 + 3));
  const second = Math.round(setup.second);
  const result = { scenario, seed };
  let payload = 0;
  await clock.run((async () => {
    const player = createPlayer(core, clock, network, options);
    result.start = await player.start("111-1-30064", Math.round(setup.first));
    const playingSince = clock.now();
    await player.play(30000);
    result.fill = player.filledAt() - playingSince;
    result.seek = await player.seek(1000);
    await player.play(15000);
    network.turnFastestBad();
    result.quality = await player.changeQuality("111-1-30080", second);
    await player.play(15000);
    player.destroy();
    const next = createPlayer(core, clock, network, options);
    network.turnFastestBad();
    result.next = await next.start("222-1-30080", second);
    await next.play(15000);
    next.destroy();
    result.stall = player.result().stallMs + next.result().stallMs;
    payload = player.result().payload + next.result().payload;
  })(), 400000);
  result.requests = network.totals.requests;
  result.waste = 100 * (network.totals.bytes / payload - 1);
  result.threads = core.idm.autoConcurrency.threads();
  return result;
}

function parseArguments(args) {
  const parsed = { seeds: 12, scenarios: Object.keys(SCENARIOS), directories: [], options: {}, json: false };
  for (const argument of args) {
    const [name, value = ""] = argument.split(/=(.*)/s);
    if (name === "--seeds") parsed.seeds = Number(value);
    else if (name === "--scenarios") parsed.scenarios = value.split(",");
    else if (name === "--per-host") parsed.options.perHost = Number(value);
    else if (name === "--stale" && ["slow", "dead"].includes(value)) parsed.options.stale = value;
    else if (name === "--no-deadline") parsed.options.noDeadline = true;
    else if (name === "--threads") parsed.options.threads = Number(value);
    else if (name === "--audio-seconds") parsed.options.audioSeconds = Number(value);
    else if (name === "--json") parsed.json = true;
    else if (name.startsWith("--")) throw new Error(`不认识的参数：${argument}`);
    else parsed.directories.push(path.resolve(argument));
  }
  if (!parsed.directories.length) parsed.directories.push(DEFAULT_DIRECTORY);
  return parsed;
}

async function runAll(jobs) {
  const results = new Array(jobs.length);
  let next = 0;
  const workers = Math.min(jobs.length, Math.max(1, os.availableParallelism() - 4));
  await Promise.all(Array.from({ length: workers }, () => new Promise((resolve, reject) => {
    const worker = new Worker(__filename);
    let current = -1;
    const advance = () => {
      if (next >= jobs.length) { void worker.terminate().then(resolve); return; }
      current = next++;
      worker.postMessage(jobs[current]);
    };
    worker.on("message", (result) => { results[current] = result; advance(); });
    worker.on("error", reject);
    advance();
  })));
  return results;
}

function quantile(values, share) {
  const sorted = [...values].sort((a, b) => a - b);
  // Between two samples, not the upper one: with an even count that made medians too high.
  const at = share * (sorted.length - 1), low = Math.floor(at);
  return Math.round(sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low));
}

async function main() {
  const { seeds, scenarios, directories, options, json } = parseArguments(process.argv.slice(2));
  const jobs = scenarios.flatMap((scenario) => directories.flatMap((directory) => Array.from({ length: seeds },
    (_item, index) => ({ directory, scenario, seed: index + 1, options }))));
  const results = await runAll(jobs);
  if (json) for (const [index, result] of results.entries()) console.log(JSON.stringify({ directory: jobs[index].directory, ...result }));
  for (const scenario of scenarios) {
    console.log(`\n${scenario}  ${SCENARIOS[scenario].about}`);
    let reference = null;
    for (const directory of directories) {
      const own = results.filter((_result, index) => jobs[index].scenario === scenario && jobs[index].directory === directory);
      const complete = own.filter((result) => !result.error);
      const failures = own.length - complete.length;
      if (failures) process.exitCode = 1;
      const cells = METRICS.map((name) => {
        if (!complete.length) return `${name} -`;
        const values = complete.map((result) => result[name]);
        const text = `${name} ${quantile(values, 0.5)}/${quantile(values, 0.9)}`;
        if (!reference || name === "waste" || name === "requests") return text;
        let won = 0, lost = 0;
        for (const [index, result] of own.entries()) {
          if (result.error || reference[index].error) continue;
          if (result[name] < reference[index][name] * 0.97) won += 1;
          else if (result[name] > reference[index][name] * 1.03) lost += 1;
        }
        return `${text} (${won}:${lost})`;
      });
      console.log(`  ${reference ? "B" : "A"}  ${cells.join("  ")}${failures ? `  失败 ${failures}：${own.find((result) => result.error).error}` : ""}`);
      reference ||= own;
    }
  }
  console.log(`\nA ${directories[0]}${directories[1] ? `\nB ${directories[1]}（括号里是胜:负）` : ""}\n毫秒，中位数/p90；waste 是 %。全部为模拟结果。`);
}

if (!isMainThread) {
  parentPort.on("message", async (job) => {
    parentPort.postMessage(await runSession(job).catch((error) => ({ scenario: job.scenario, seed: job.seed, error: String(error?.message || error) })));
  });
} else if (require.main === module) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}

module.exports = { SCENARIOS, createClock, loadCore, runAll, runSession };
