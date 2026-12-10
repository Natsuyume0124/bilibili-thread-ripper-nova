# BTR NOVA 0.6.0 Experimental — N1–N7/N9 architecture and contracts

Status: **EXPERIMENTAL**. This recovery builds on the accepted F10 source with F11–F13 hardening, a non-mutating transport-capability bridge, the standalone N6 verified OPFS cache API, and the focused F01–F10 repairs. The 8.0 archive, its sealed runtime/Region files, release toolkit, manifest, and release evidence remain unchanged.

## Source and build boundary

- The repository root is the new NOVA source-of-record. Its first Git commit (`1a1902f`) is a local baseline import, not an upstream commit.
- Frozen 8.0 source remains byte-identical to the release manifest recorded in `src/nova/baseline-source-seals.json`.
- `scripts/nova/build.mjs` verifies those seals, calls the existing BTR source builder at the 8.0 baseline version, rebrands only generated userscript metadata, changes the generated local-storage prefix, and adds a second NOVA marker while retaining the common BTR takeover guard. It installs a non-mutating transport-capability bridge before native player modules capture the Golden factories; N9 playback observation still starts only after explicit menu opt-in.
- The 0.2.0 candidate bundles `route-intelligence.js`; 0.3.0 adds buffer forecasting and startup policy; 0.4.0 adds range, hedge, and pacing policies; 0.5.0 bundles the standalone `verified-cache.js` API and focused review repairs. Transport outcome observation and transport-to-N1 ingestion are disabled because the frozen baseline has no immutable attempt provenance hook. No N1 proposal is applied to the resolver or downloader, and N6 remains disconnected.
- Golden's resolver, owner and factory identities always pass through unchanged, independent of N9 preference state. The bridge does not read or replace factories, wrap methods or callbacks, inspect resolver arguments or Promise values, or retain transport state. N9 playback QoE telemetry remains independent and usable.
- If either BTR or NOVA already owns the page marker, the page-side BTR bundle exits before starting. The generated candidate also sets a unique `data-btr-nova-userscript` marker to prevent duplicate NOVA startup.

## Current feature flags

| Flag | Default | Current behavior |
| --- | --- | --- |
| N1 route intelligence | OFF | Standalone shadow API remains available; automatic transport ingestion unavailable; proposals never applied |
| N2 buffer forecast | OFF | Fail-closed audio/video coverage; empirical success-duration proxy is explicitly uncalibrated |
| N3 startup policy | OFF | Baseline-only unless an explicit calibrated forecast is supplied; no startup-gate integration |
| N4 range policy | OFF | Strictly typed generation/context; priority/fragment-size shadow suggestion only |
| N5 hedge controller | OFF | Deadline and byte-budget shadow suggestion; no duplicate request is made |
| N6 verified cache | OFF | Explicitly constructed standalone OPFS API; no downloader integration |
| N7 application pacing | OFF | Route-isolated in-flight reservations settle only on completion or confirmed cancellation |
| N8 ABR lab | OFF | Not implemented |
| N9 telemetry | OFF | Passive observation only after explicit menu opt-in |
| Shadow mode | OFF | True while any N1–N5/N7/N9 shadow feature is explicitly enabled |
| Controlled mode | OFF | No enable path in this checkpoint |

All NOVA flags remain OFF by default. N1–N5 and N7 remain shadow-only, and no proposal is applied to the resolver, downloader, or startup gate. The flag API cannot enable N6/N8 or Controlled mode. N6 is separate: the cache factory itself must be explicitly constructed with `enabled: true`; module load never opens OPFS. N9 never proposes playback or transport changes.

## N1 route proposal contract

`createRouteIntelligence` accepts only actual-request samples with an opaque allowlisted `route_1`–`route_999` ID, current session generation, request class, and coarse ECT bucket. It stores bounded per-route/per-class/per-ECT statistics with TTL. The N1 API itself enforces the outcome taxonomy: HTTP 429 must be `rate_limited`; all other HTTP 4xx must be `http_refused`; neither trains Bayesian primary reliability. Generic `AbortError` cannot be recorded as `cancelled_race` without explicit hedge-copy provenance. Timeout and network failure labels require matching error/evidence fields, and `http_5xx` requires a 5xx status plus HTTP-status evidence. Hedge wins, serial failovers, canceled races, partial bytes, and latency-only measurements stay distinct from primary success/failure.

Each proposal draws one Thompson sample per route before sorting. The sort comparator only reads frozen scores. It emits only IDs from the approved candidate list, preserves baseline ECT ordering on cold start or invalid/stale context, expires after a short monotonic TTL, and may nominate at most one exploration slot when the caller explicitly allows it and the buffer is above the configured floor. Proposal confidence is only a bounded sample-support indicator (`uncalibrated_sample_support`), not a calibrated probability. N1 is shadow-only and cannot change playback or networking.

The standalone N1 API retains its strict failure taxonomy and generation checks. Until 0.7.0 the transport bridge never called its ingestion/proposal API and created no route engine; see the 0.7.0 section below. An enabled preference is reported separately as `n1Requested`; its compatibility snapshot reports zero records. No confidence or proposal claims complete primary/hedge attribution.

## 0.6.0 one-shot transparency hardening

The frozen IDM reports work after internal queue/semaphore processing, but resolver calls and shared callbacks contain no immutable request/attempt token. The NOVA layer cannot safely attribute transport outcomes without changing that frozen interface. It must not infer ownership from URL, route, current generation, callback ID, time, FIFO, or active-request count. Transport attribution and async request provenance therefore remain unavailable.

Transport snapshots expose only `transportAttribution: "unavailable"`, `asyncRequestProvenance: "unavailable"`, `automaticN1Ingestion: "disabled"`, and `resolverOutcomeObservation: "disabled"`. Golden always receives the original resolver object, including across N9 OFF → ON → OFF → ON changes, so the sealed `trialStates` WeakMap continues to use the same key and cadence. The bridge does not replace factory/owner/resolver identities, wrap resolver methods or transfer callbacks, inspect callback arguments, or inspect Promise values. It retains no route aliases, transfer records, or stale resolver state.

N9 playback event admission validates, sanitizes, serializes, and checks the complete candidate before pruning or evicting retained events. Rejected records leave the ring, sequence, and byte accounting unchanged. Valid playback telemetry remains opt-in, bounded, local-only, and independent of transport observation.

The bridge issues no request and does not reorder CDN routes, alter Range, change concurrency/hedging, touch MSE/playback state, apply N1 proposals, or call play(). Golden sources/seals and accepted F10 cache source/tests remain untouched.

## 0.7.0 downloader attempt records and the takeover switch

0.7.0 adds the immutable per-attempt token that 0.6.0 lacked, inside the downloader itself (`registerAttemptObserver` in `src/idm-downloader.js`). Each attempt sends, after it has released its connection slot, one frozen record: the downloader's generation (one per player), the attempt id, kind, role (`primary`, `hedge`, `probe`, `last_chance`, `startup_meta`), copy index, host, HTTP status, outcome, error name, bytes, piece bytes, first-byte time and elapsed time. No path, query or signature leaves the downloader. One observer and one advisor can register, and only while the script that loads the downloader is still running (registration closes at the next microtask): NOVA registers in that turn, and a page script, which runs later, cannot register in either build. A second registration is refused, and whatever the observer or advisor does or throws stays out of the download. A piece's first try is `primary`; the first copy of a later pair or round is `retry`.

The transport observer validates every field, maps each host to a short route alias in a private in-memory map, and feeds:

- N9 `network_sample` events, while N9 is on;
- N1 samples, mapped to its strict taxonomy (`primary_success`, `hedge_race_win`, `latency_sample`, `rate_limited`, `http_refused`, `primary_failure` with evidence). Only a first try's success is `primary_success`. A timeout, a rejected fetch or a 5xx is `primary_failure` for its route whichever copy met it. A cut-off hedge copy carries no winner evidence and stays out of N1. An attempt from an older generation is counted as late and not learned;
- N2 delivery samples, from first-try audio/video successes only. N2's forecast reads the page's video element: its buffered ranges are already the intersection of the audio and video source buffers, so they serve as both, with zero offset.

Capabilities now read `transportAttribution: "downloader_attempt"`, `asyncRequestProvenance: "downloader_attempt_id"`, `automaticN1Ingestion: "shadow"` and `routeOrderControl: "takeover_switch"` (or `"unavailable"` with a downloader that has no advisor hook).

The takeover switch is the explicit `controlledMode` flag; no shadow flag sets it, and its setter is never put on the session object a page script can reach. The transport bridge is handed to the page bridge in the page code's own scope and never put on the page's global object; `connect()` works once. From 0.7.3 every menu command from the manager realm carries a rising sequence number and an HMAC-SHA256 under a per-load 32-byte key, which the loader writes into the page code it injects; the key never crosses the DOM. The MAC is computed and checked by `src/nova/command-mac.js`, synchronous plain JavaScript embedded in both the page code and the manager. It captures every built-in it uses when it loads, at document-start, so no promise, WebCrypto object or page-patchable method lies between a command and its check, and BTR's start waits for nothing. A command counts only if its MAC verifies and its sequence is higher than the last accepted one; the manager acts only on the first page-ready event. The page bridge installs once per page load: a later `installPageBridge` call, whatever root, document or key it passes, gets the first bridge. The bridge always creates its own session and keeps it and the takeover setter in its closure; the state it publishes is a frozen object of getters. Shadow flags are recognised with `===`, and `isEnabled`, the flags object and the session use `Object.hasOwn` and `Object.freeze` as captured at load. From 0.7.3 the switch is also in BTR's settings panel. The manager handles its click with a capture-phase window listener added at document-start: it acts only on an event whose `isTrusted` is true and whose composed path starts at the `#nova-takeover` checkbox, reading both through accessors captured at load, and then saves the choice and sends the signed command as the menu does. The panel reads the state through a two-function view (`isOn`, `describe`) that the page bridge hands to the page code's own scope. Limits: this does not protect against a script that already controls the page realm before BTR starts. A page can also place its own element under the pointer to collect a real click on the switch; that only toggles the takeover, which the panel then shows. A page script can hold back a signed command, including "takeover-off", since DOM events can be intercepted; the saved choice and the live state can then differ until the next page load. The session published on the page's global object lets a page script turn N9's local telemetry on or off, export or clear it; it reaches no setter of the takeover switch. While the switch is on, N1 and the advisor run in the page realm, so a page script that patches array or set built-ins can steer which backup host a piece tries next. That is no more than a page can already do to BTR, which reads the page's `fetch` for each player. The downloader asks a registered route advisor (`registerRouteAdvisor`) with the hosts a piece would try after its first, in its own order, and receives an order of indices. It uses the answer only when it is an exact permutation; anything else, or a throw, keeps its own order. The first address never moves, so pieces still spread over hosts. The observer answers only while the switch is on, for audio and video, with N1 warm for the same generation, at least two distinct routes and the network type of the moment (from 0.7.3, "unknown" when the browser gives none, its own group that never mixes with the four standard types); exploration is off. Every other case is counted under `takeover.fallbacks` and keeps BTR's order.

N3, N4, N5 and N7 stay shadow-only and unconnected in 0.7.0, for the reasons in the changelog. N6 stays off and N8 has no code.

## N2 common-buffer forecast contract

`commonPlayableCoverageSeconds` intersects contiguous buffered intervals from both audio and video at the supplied position, joining only intervals within 50 ms and accepting up to 64 caller ranges per track. Internal intersections can expand beyond that input limit and are merged without throwing. It does not treat a single video buffer as playable coverage. Position, AV alignment, playback rate, and generation must be finite primitive numbers; unknown or coerced values return an unknown forecast before any deterministic bound is considered. The forecaster stores only bounded, TTL-limited durations from actual successful audio/video requests, bucketed by ECT and generation. Hidden/paused pages, seeks, source switches, playback-rate transitions, missing context, stale generations, and missing class samples return an unknown forecast. If known common coverage alone exceeds the horizon, the result is tagged `deterministic_bound`. Otherwise, successful-duration observations produce only a `successDurationProxy`; `pStallWithinH` remains null, sampling precision is exposed separately, and confidence is `uncalibrated`. No empirical value is presented as a calibrated live-video stall probability.

## N3 startup proposal contract

N3 consumes only a fresh same-generation N2 forecast and the baseline startup target. It preserves the baseline for unknown or uncalibrated forecasts. A higher shadow target requires a `calibrated_stall_probability`, `calibrationStatus: "calibrated"`, a bounded calibration ID, explicit calibrated uncertainty, both tracks ready, native play intent, and an active page. The current N2 implementation emits no such calibrated forecast, so empirical N2 output cannot raise N3. Every proposal expires no later than its source forecast and remains within 2.5–12 seconds. N3 cannot call `play()`, bypass readiness, or modify the actual startup target.

## N4 range scheduler contract

N4 proposes a queue priority, bounded fragment size, and monotonic deadline only. Generation ownership requires a safe integer and numeric context fields reject null, booleans, strings, and fractional byte counts rather than coercing them. It preserves audio starvation priority and age-based promotion, returns a `yieldToAudio` hint for video work when audio coverage is critical, and caps fragment suggestions at 1 MiB. It observes the existing 8 MiB buffer cap and 7 MiB watermark. Proposal objects contain no Range start/end or URL, and explicitly mark `activeRangeMutation: false`; no in-flight request is resized or rewritten.

## N5 hedge controller contract

Parallel hedge suggestions require an approved faster alternate in a distinct failure domain, a predicted primary deadline miss, low common buffer, and a full segment-sized extra-byte budget. Hard caps are one hedge per segment, two concurrent hedges, and 2 MiB maximum extra bytes. Cancellation, HTTP 403/412, and HTTP 429 are not treated as ordinary route degradation. A qualifying primary failure can yield a serial-failover suggestion with zero duplicate bytes. No actual request is launched by this module.

## N6 verified cache contract

N6 is a standalone, opt-in OPFS block cache. It stores no URL, raw ETag, BVID, CID, cookie, or token. The cache key is SHA-256 over the schema version, hashed content identity, representation ID, codec key, byte range, total length, and hashed ETag. Representation and codec identifiers are restricted to short allowlisted characters. A write requires caller-marked `actual_request` provenance, HTTP 206, an exact matching `Content-Range`, and an exact byte count; entries are capped at 8 MiB. The cache hashes block bytes before writing and verifies byte length plus SHA-256 on every hit. Invalid metadata, corruption, expiry, unavailable OPFS/Web Locks/WebCrypto, quota pressure, or storage failures yield a network fallback.

The default per-entry TTL is 24 hours, bounded to seven days and further limited by the source cache expiry. The payload budget is capped at 512 MiB and 256 entries with least-recently-used eviction. `clear()` is an explicit deletion operation and remains available while the cache is disabled; a partial clear failure disables cache use until an explicit retry succeeds. N6 is not wired to the downloader, does not intercept or create requests, and does not feed bytes to MSE; no real-browser OPFS persistence run was performed for this checkpoint.

## N7 application pacer contract

N7 is an application-layer pacing suggestion; it makes no TCP/QUIC congestion-control claim. It tracks bounded in-flight bytes against allowlisted opaque route IDs and preserves global plus per-route totals. A measurement TTL may mark an old observation stale but never releases an active reservation; a generation change also does not prove the request settled. Only `completeRequest(token)` or explicit `confirmCancellation(token)` releases the reservation, and `clear()` refuses while any request remains active. The shadow delay is capped at 250 ms. Audio starvation, a low common buffer, or an urgent deadline immediately yields to the baseline scheduler with zero delay. The separate accounting cap is 8 MiB and does not change the legacy player buffer watermark.

## N9 event contract

`src/nova/telemetry.js` accepts only the event names and scalar fields listed in `TRACE-SCHEMA.json`. It creates sequence numbers and monotonic relative timestamps itself. It copies no arbitrary event object fields. Unknown fields such as URLs, title, BVID, CID, cookies, tokens, and browsing history are dropped.

Playback events distinguish `data_ready`, `play_requested`, `playing`, and `first_frame_presented`. The last event is emitted only after an observed play attempt and a `requestVideoFrameCallback` callback. Unsupported frame telemetry is recorded explicitly; no estimate is substituted.

The media observer reads ready state, paused state, playback rate, and the buffer-ahead distance. It reads `currentTime` only to compute buffer-ahead and never stores the playhead. It does not read `src`, call `play()`/`pause()`, assign `currentTime`, touch MSE, or change network requests.

Network samples are accepted only with `provenance: "actual_request"`, a primitive string local `route_1`-style ID, an allowlisted request class, and an observed baseline outcome. Mutable caller references are rejected before accounting, and stored events and returned snapshots are immutable. A fixed-capacity ring evicts oldest entries in O(1) and immediately clears the evicted slot. Invalid input cannot trigger pruning or eviction. Snapshot event arrays are separately frozen containers referencing already-frozen event objects; older snapshots remain stable. Entry/byte/TTL caps, chronological export, sequence, clear, and byte accounting remain unchanged. N9 records no counterfactual or synthetic sample as an actual request.

## Focused Senior Review repair status

This checkpoint keeps Golden transport untouched while marking transport attribution unavailable. CodeGraph freshness is unverified because this exact worktree has no indexed project. Browser, userscript-manager, OPFS-in-browser, and real-video testing remain unrun; no QoE improvement is claimed. Independent review has not run for this checkpoint.

## Replay boundary

`dev/nova/trace-replay.js` validates local JSONL traces and computes deterministic event counts, recovered stall duration, and observed first-frame delay. The checked-in fixtures are synthetic schema fixtures. They are not a network simulator, browser run, live Bilibili result, or QoE improvement claim.

## 0.7.3 N1 ranking rules

N1 (`nova-n1-range-0.3.0`) learns from completed, verified ranges of every role and from failures it can attribute (timeout, rejected fetch, 5xx). Hedge, probe, retry and last-chance results are kept as `backup_success`/`backup_failure`. Throughput is measured over the response body (elapsed time minus first byte) on at least 48 KiB, and a speed older than the record's lifetime is replaced rather than averaged. A route takes part in an order only with enough samples of its own and a fresh speed; one that has only failed may be moved back, never forward. An unmeasured route is a barrier: no measured route is moved past it, and measured routes on either side of it are ordered among themselves.

