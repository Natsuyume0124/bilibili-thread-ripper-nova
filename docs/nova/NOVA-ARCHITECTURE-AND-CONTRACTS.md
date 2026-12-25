# BTR NOVA architecture and contracts

As of 0.9.0. The reasons behind older designs, and everything removed since, are in [CHANGELOG.md](CHANGELOG.md).

## Source and build

- The sources in this repository are the product. They started from MrTangLuyao/Bilibili-thread-ripper at the tag in `UPSTREAM_TAG` and carry NOVA's changes directly; nothing is patched at build time.
- `scripts/nova/build.mjs` joins the header of `user_scripts/adapter/meta.json`, its `pageFiles` (inside `pageCode()`, which the loader injects into the page) and its `managerFiles` (which run in the script manager), in that order, and fills in a few named constants. It has no dependencies.
- `@name` and `@namespace` never change: a script manager would install a second script with empty settings.
- The page's own copy of the settings is under `STORAGE_PREFIX`, in one place for `storage-shim.js` and `bridge.js`. NOVA never reads the plain BTR script's `BTR_Userscript.` settings.
- If BTR or NOVA already owns the page, the second one exits before starting.
- The tests run against the built bundle, the file users install.

## What NOVA adds to BTR

| Part | Files | State |
| --- | --- | --- |
| Start from zero, mainland episode recovery | `src/nova/playback-start.js` | A setting; recovery only on the mainland route |
| Region unlock panel | `src/region/`, `region-companion/` | Shown only when the optional Companion answers |
| N9 local telemetry | `telemetry.js`, `legacy-adapter.js`, `transport-observer.js` | Off until switched on in the manager's menu |
| N2 buffer forecast | `buffer-forecaster.js` | Runs only with N9; shown in the diagnostics, never used by playback |

The N1 route takeover, the unconnected N3-N7 modules and the N8 label were removed in 0.9.0. A stored `novaTakeoverEnabled` value is left alone and read by nothing.

## Downloader attempt records

`registerAttemptObserver` in `src/idm-downloader.js` gives one observer a frozen record of each attempt after it has released its connection slot: the downloader's generation (one per player), attempt id, kind, role, copy index, host, HTTP status, outcome, error name, bytes, piece bytes, first-byte time and elapsed time. No path, query or signature. Registration closes at the first microtask, so a page script cannot register. Whatever the observer does or throws stays out of the download, and it has no way to answer: it cannot change the order of nodes.

The transport observer checks every field, maps each host to a route alias in a private map, and feeds N9 `network_sample` events and, from completed first tries, N2.

## Signed menu commands

The manager realm sends `enable`, `disable`, `diagnostics`, `export` and `clear` to the page with a rising sequence number and an HMAC-SHA256 under a per-load 32-byte key. The loader writes the key into the page code it injects; it never crosses the DOM. `command-mac.js` is embedded on both sides and captures the built-ins it uses at document-start. A command counts only if its MAC verifies and its sequence is higher than the last one; only the first page-ready event counts. The page bridge installs once per page load. This does not protect against a script that controls the page realm before BTR starts, and a page script can reach the published session and turn local telemetry on or off, export or clear it.

## N2 common-buffer forecast contract

`commonPlayableCoverageSeconds` intersects contiguous buffered intervals from both audio and video at the supplied position, joining only intervals within 50 ms and accepting up to 64 caller ranges per track. Internal intersections can expand beyond that input limit and are merged without throwing. It does not treat a single video buffer as playable coverage. Position, AV alignment, playback rate, and generation must be finite primitive numbers; unknown or coerced values return an unknown forecast before any deterministic bound is considered. The forecaster stores only bounded, TTL-limited durations from actual successful audio/video requests, bucketed by ECT and generation. Hidden/paused pages, seeks, source switches, playback-rate transitions, missing context, stale generations, and missing class samples return an unknown forecast. If known common coverage alone exceeds the horizon, the result is tagged `deterministic_bound`. Otherwise, successful-duration observations produce only a `successDurationProxy`; `pStallWithinH` remains null, sampling precision is exposed separately, and confidence is `uncalibrated`. No empirical value is presented as a calibrated live-video stall probability.

## N9 event contract

`src/nova/telemetry.js` accepts only the event names and scalar fields listed in `TRACE-SCHEMA.json`. It creates sequence numbers and monotonic relative timestamps itself. It copies no arbitrary event object fields. Unknown fields such as URLs, title, BVID, CID, cookies, tokens, and browsing history are dropped.

Playback events distinguish `data_ready`, `play_requested`, `playing`, and `first_frame_presented`. The last event is emitted only after an observed play attempt and a `requestVideoFrameCallback` callback. Unsupported frame telemetry is recorded explicitly; no estimate is substituted.

The media observer reads ready state, paused state, playback rate, and the buffer-ahead distance. It reads `currentTime` only to compute buffer-ahead and never stores the playhead. It does not read `src`, call `play()`/`pause()`, assign `currentTime`, touch MSE, or change network requests.

Network samples are accepted only with `provenance: "actual_request"`, a primitive string local `route_1`-style ID, an allowlisted request class, and an observed baseline outcome. Mutable caller references are rejected before accounting, and stored events and returned snapshots are immutable. A fixed-capacity ring evicts oldest entries in O(1) and immediately clears the evicted slot. Invalid input cannot trigger pruning or eviction. Snapshot event arrays are separately frozen containers referencing already-frozen event objects; older snapshots remain stable. Entry/byte/TTL caps, chronological export, sequence, clear, and byte accounting remain unchanged. N9 records no counterfactual or synthetic sample as an actual request.

## Replay boundary

`dev/nova/trace-replay.js` validates local JSONL traces and computes deterministic event counts, recovered stall duration, and observed first-frame delay. The checked-in fixtures are synthetic schema fixtures. They are not a network simulator, browser run, live Bilibili result, or QoE improvement claim.
