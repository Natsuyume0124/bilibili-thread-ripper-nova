# NOVA experimental checkpoints

## 0.9.0 Experimental — silent nodes, playback-first scheduling, live copies, steadier takeover

- **The build's string patches are now source.** Every edit `scripts/nova/build.mjs` used to make lives in the file it changed; laid out as the 0.8.2 builder did, they reproduce the 0.8.2 file byte for byte. The baseline seal is retired. The N1 takeover switch and the unconnected N3–N7 modules are removed.
- **Headers and index:** up to six addresses at 0/120/300/700/1100/1500 ms. A node that said nothing for a second while another copy won is asked last for a minute; host speeds of the last five minutes order startup only. Bilibili's primary address stays within the first three.
- **Scheduling:** while a segment is due within 8 s, those due over a second later wait for it. Startup requests and requests without a deadline (compatibility mode) are never held.
- **Live and replay:** a second copy starts on a failure, a late first byte, silence, or one at a time for a slow node. Timeouts cover the response headers. Only the caller's own abort is passed on; anything else falls back to the native fetch.
- **Takeover:** playlist requests get 12 s, then 20 s (mainland routes keep 4.8/9 s); one new attempt after the network returns, at most every 30 s; nothing runs in unrelated frames.
- **Region Companion 2026.12.25.0:** state survives the service worker, commands run one at a time, a chosen region skips the back-off, a non-fatal proxy error uses the direct route for five minutes. It must be reloaded by hand.
- **Replay keeps a 6 s first-byte limit** instead of the live path's 2.5 s.
- **Simulated medians against 0.8.2** (`dev/session-benchmark.js`, 24 paired seeds, not real pages): 1 MB/s line start 5.4 → 2.9 s, seek 7.6 → 4.3 s, stall 5.4 → 0 s; three silent nodes start 8.0 → 2.7 s, next video 7.6 → 1.3 s; healthy nodes seek 1.36 → 1.23 s. With half the nodes bad a quality change takes 2.6 → 2.3 s, but its p90 falls from 19.1 to 2.5 s.
- **Costs:** filling the buffer 3.9 → 4.3 s with healthy nodes, 15.4 → 19.9 s at 1 MB/s, 15.9 → 19.3 s at 0.5 MB/s, 5.9 → 7.3 s with dead nodes; a quality change right after the fastest nodes slow down on a 0.7 MB/s line 3.7 → 5.9 s; in simulated live playback some cases with a failing node wait longer (p90 1.05 → 1.75 s).
- **Automatic threads** end no higher than before on slow lines (mean at 1 MB/s 41 → 23, at 0.7 MB/s 48 → 17, 12 seeds).
- **Limit:** episodes run in compatibility mode, without deadlines; the scheduling and header changes do not reach them.
- **On bilibili.com** (Chrome, Tampermonkey 5.5.1, a fresh profile, signed out, 360p, one fast line, 12 loads each): start median 1.25 s in 0.8.2 and 1.09 s in 0.9.0, seek about 0.42 s in both, no errors. That is no measurable difference on this line. Installing over 0.8.2 is offered as an update and kept three changed settings.
- Not verified: episodes, quality changes and the next video on real pages (they need an account), real live streams, a live proxy, Safari.
- **Updates:** 0.9.0 keeps 0.8.3's update address, so managers with update checks on move from 0.8.3 to 0.9.0 by themselves.
- [Install NOVA 0.9.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.9.0-experimental.user.js) · [Roll back to 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) with update checks off
- SHA-256 of the 0.9.0 userscript is `8d5d86dc50b2e5337672a2b43548c301a274796ac1dadfc042f55726cc43d843`.

## 0.8.3 Experimental — userscript manager updates

- Added fixed NOVA metadata and script URLs for userscript manager updates. Install once over 0.8.2 and enable update checks.
- The normal build emits a header-only metadata file and an identical copy of the versioned script. Custom output and historical rebuilds leave the update channel alone.
- [Install NOVA 0.8.3](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.3-experimental.user.js) · [Roll back to 0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js)
- SHA-256 of the 0.8.3 userscript is A328077AAC4CDDCBF801FA4B95F2296A74F882D596F73CB21F749EEC19512EAB.

## 0.8.2 Experimental — mainland episode startup

- Request the current manifest while the native player core initializes. Reuse embedded manifests, preserve in-flight requests on query changes and cancel stale requests on episode changes.
- Limit the first mainland episode manifest request to 4.8 seconds. Retries retain the 9-second timeout. A slow proxy may take longer than the first deadline.
- All 120 NOVA and Region tests, Companion tests, Chrome bundle tests and the new offline comparison passed. With a 1.4 s core delay and 1.1 s API delay, handoff took about 1.4 s versus 2.6 s in 0.8.1. The fixture measures player handoff. Live proxy and first-frame times remain unverified.
- [Install NOVA 0.8.2](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.2-experimental.user.js) · [Roll back to 0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js)
- SHA-256 of the 0.8.2 userscript is `bf6525810e6510ade1684e87ea377251fbfc34d1193336deeaec07dfb9f60dc4`.

## 0.8.1 Experimental — playback start and mainland episode recovery

- Added an opt-in start-from-zero setting to the managed BTR preferences. Apply it at first handoff and during initial native history seeks. Preserve same-route retakes, user seeks, pause and quality changes.
- Verify the Companion reply after switching regions. Ignore stale replies. Wait for late mainland episode cores and abort a pending initial manifest after 9 seconds so the regular backoff can retry. Confirm episode playback from advancing media time. After 15 seconds without startup progress, check the route again before one reload, limited to once per tab per two minutes.
- Kept the stock player sources sealed and the Companion unchanged. The floating-button regression now checks positions on consecutive frames within a time limit, with the original thresholds.
- Validation passed for 120 NOVA and Region tests, the Companion PAC tests, all 15 offline upstream test groups and the Chrome bundle tests. Browser coverage includes a delayed playback core, a hanging manifest, a missing player with a single reload, and an initial history seek to 00:43. These tests use local fixtures and a simulated Companion. No live proxy or subscriber session was used.
- [Install NOVA 0.8.1](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.1-experimental.user.js) · [Roll back to 0.8.0](https://raw.githubusercontent.com/Natsuyume0124/bilibili-thread-ripper-nova/main/dist/BTR-NOVA-0.8.0-experimental.user.js)
- SHA-256 of the 0.8.1 userscript is `72d3a4db045fd26c4bfbfaf6cdbb70c2a71215acc8fac0d792191cfd1310509d`.

## 0.8.0 Experimental — NOVA and Region unlock on upstream BTR 2026.12.9.1

- **New base.** Built on upstream MrTangLuyao/Bilibili-thread-ripper 2026.12.9.1 (commit 4509919, smooth quality switch) instead of our 2026.10.8.0 fork. Everything upstream changed since 0.9.4.3 comes along: the reworked settings panel, the smooth quality switch, its own retake limits and fixes.
- **One upstream file changed:** `src/idm-downloader.js`. It gains the attempt observer and route advisor NOVA needs (registered once, in the loading turn), with each attempt's role, kind and outcome; upstream's speed order is kept when no advisor is registered or it declines. Tests: `dev/nova/downloader-roles.test.js`.
- **The seal** (`src/nova/baseline-source-seals.json`) now records a hash of every other page file, the loader and `meta.json` at upstream tag 2026.12.9.1 (LF, no BOM); the build refuses to run if any of them differs. `node scripts/nova/build.mjs --reseal <tag>` writes it for a new tag.
- **Header:** name, namespace and storage namespace stay as in 0.7.x, so 0.8.0 updates 0.7.3 in place and keeps its settings. Upstream's `@icon`, `@updateURL` and `@downloadURL` are removed: the experimental build loads nothing remote and does not update itself.
- **NOVA in the panel:** the block "NOVA（實驗）" sits on the panel's first page, after 运行状态, greyed while BTR is off. Same switch and status line as 0.7.3. Upstream's 恢复默认设置 does not touch it.
- **Region unlock, reworked for the new base.** The Region Companion extension comes along unchanged. On the BTR side, `src/region/region-control.js` speaks the Companion's window-message protocol, and the panel gains "地區解鎖" (關閉／港澳台／大陸), hidden until the Companion answers and with the proxy scope stated: all HTTPS to www.bilibili.com and api.bilibili.com goes through the third-party proxy; other hosts and the video CDN stay direct. A change of region reloads the page, so Bilibili's own page and BTR's normal takeover fetch through the route; the first playback through it reports the route healthy. Upstream's files stay unchanged. Not ported: 0.7.x's own player for a page whose native player never appears under a region route; that depended on the old page hook.
- **Our stability fixes, checked against upstream one by one:**
  - storage write never answered: upstream's page side does not queue writes; a probe with an unanswered write shows the next write answered. Not needed.
  - one-fatal latch and `committedOwnerKept`: upstream's smooth switch changes quality inside the playing session, and `fatal()` ignores a session that is no longer current. Not needed.
  - takeover breaker: upstream retries a failed takeover three times with 4/8/16 s pauses, then leaves Bilibili's player. Not ported.
  - playing after Bilibili's own source change: upstream fixed it its own way (#65). Not needed.
  - a seek's wait counted as a stall: upstream only reports that count. Not needed.
  - a node that answered counting as measured: the regression it fixed was our own; upstream never had it.
  - a seek into the last seconds: `dev/native-mse-test.js` no longer calls `play()` again while the end plays, as a viewer would not; upstream's player still reaches the end with avc, av1 and hevc. Not needed.
  - replaying an ended video: upstream resumes a restart from an ended video itself (read in the code, not tested separately).
- **Fixed in the port:** a `"use strict"` in the region module made the whole bundle a syntax error; a test now compiles the bundle. Text inserted by the build is inserted literally.
- **Tests:** `node --test dev/nova/*.test.js dev/region/*.test.js` 112/112; `dev/region-companion-test.js` PASS; upstream's `node dev/run-tests.js` all pass with `BTR_CHROME_PATH` set to the installed Chrome, real video included. Without it, upstream's runner uses Playwright's own Chromium, which is not installed here: six browser tests failed for that reason only. The 0.7.3 tests under `dev/repair/` belonged to the old player and do not come along.
- **Checked in Chrome on bilibili.com** (Tampermonkey 5.5.1, installed over 0.7.3, signed in, muted): BTR took over (MSE); the page sees no `GM`, menu command, manager bridge, NOVA panel view or Region control; the panel shows "v0.8.0-experimental · BTR 2026.12.9.1" and the NOVA block on its first page with the takeover still on from 0.7.3; the Region block stays hidden without the Companion. `click()`, a dispatched composed click and a synthetic `change` left the switch as it was; a real click turned it off, the choice held across a reload, and a real click turned it on again. `player.requestQuality(80)` from 4K kept the same element and media source with no pause or `waiting` event, and playback went on. Not checked: the Region route itself, which needs the Companion loaded.
- Candidate SHA-256: `94a0564bcb2fe0dbea7b47a3fdd835ac2d35c65f098f4a5d87a2b45feb1dfa69` (two builds byte-identical).

## 0.7.3 Experimental — an outside review adopted in part, and the takeover switch secured

- Built on 0.7.0. ChatGPT reviewed 0.7.0 and proposed 0.7.1/0.7.2. Its repairs were read one by one; most are adopted (root CHANGELOG lists them). Its tests come along in `dev/repair/`.
- **Not adopted: the 25 s budget per range.** It counted time spent queued and failed ranges still downloading at full link speed; through the player's fatal path that ended playback. In `dev/range-queue-check.js` (ten 3 MiB ranges sharing 1200 KB/s) 0.7.2 failed 2 of 7 at 25 s; 0.7.3 completes all ten. Its three tests are left out.
- **Not adopted: N3–N7 runtime pruning.** They stay as in 0.7.0.
- **N1 takes the review's rules:** an "unknown" network group, backup roles, body-time goodput on at least 48 KiB, per-route sample counts, unmeasured routes as barriers, a route that only failed moved back only.
- **Fixed in the port:** keeping speed and first-byte freshness apart made a node that answered and then stalled count as never tried; it was explored in every segment (simulated "one node stops", ×0.90 against 0.7.0). It counts as tried again (×1.00).
- **Menu commands.** 0.7.0 sent a nonce a page could read; 0.7.2 proposed WebCrypto signatures that delay BTR's start. 0.7.3 signs each command with HMAC-SHA256 under a per-load key and a rising sequence number, in synchronous plain JavaScript (`src/nova/command-mac.js`, RFC 4231 checked), embedded in the page code and the manager.
- **The takeover switch in BTR's settings panel.** "NOVA 接管（實驗）" sits under live acceleration, with one line of state: off, on and waiting, or how many pieces' backup order it changed and the most common reason it did not. The manager handles the click: a capture-phase listener added at document-start acts only on a trusted click whose composed path starts at the switch, with event and input accessors captured at load, and then does what the menu item does. The panel only reads the state. Checked in Chrome on bilibili.com with the installed build: a real click turned the takeover off and on, and the choice held across a reload; `input.click()`, a dispatched composed `MouseEvent` and a synthetic `change` changed nothing, and the box returned to the real state within a second. Limit: a page could place its own element under the user's pointer to collect a real click; that can only toggle the takeover, and the panel shows the result. Tests: `dev/nova/panel-switch.test.js`.
- **Two independent reviews (subagents, read-only) of 0.7.3, and what they changed.** A page script could turn the takeover switch on:
  - by calling `installPageBridge` again with its own root and key, adopting the real session from the page's global object (0.7.0 too);
  - by patching `Set.prototype.has`, so `controlledMode` passed as a shadow flag;
  - by capturing the setter from a patched `WeakMap` if the session were created after page scripts;
  - by defining `Object.prototype.then` in time to substitute its own WebCrypto key.
  - It could also switch an enabled takeover off by patching `Object.hasOwn`, and, on the deferred path, make the session writable by replacing `Object.freeze`.
  - Now the bridge installs once and keeps its own session and setter in its closure; flags are compared with `===`; `hasOwn` and `freeze` are captured at load; no WebCrypto or promise is involved. Each case has a test in `dev/nova/page-bridge-attack.test.js` that fails on the earlier code.
  - Also fixed: the one-fatal latch could stop a player whose committed session still played after a provisional replacement failed; a write the extension never answered held every later write.
  - Left, documented: a page can hold back a command it sees; it can toggle N9's local telemetry through the published session; while takeover is on it can steer backup order by patching array built-ins, no more than patching `fetch` already allows. Unverified: before the first commit a `seeking` event may overwrite a region-restore start position.
- **Simulated download benchmark**, median of 5:
  - Switch off, 0.7.0 vs 0.7.3: ×0.95–1.03 over 11 scenarios; the two lowest rerun with 9 runs: cap-2 ×1.00 (control ×1.00), pool-3 ×1.00.
  - 0.7.3 switch off vs on: ×0.94–1.05; pool-4 ×1.05 (0.7.0: ×1.48), confirmed with 9 runs; pool-3 ×1.00 with 9 runs. The stricter N1 rules keep unmeasured nodes in place, which removed most of 0.7.0's spreading gain in pool-4. Unmeasured: Compat no longer marking every range as startup.
  - These are simulations.
- Tests: `node --test dev/nova/*.test.js dev/repair/*.test.js dev/visible-handoff-repair-test.js` 169/169 (not run by `npm test`); `dev/optimization-test.js` 32/32; `npm test` deterministic 15/15, browser PASS, real-video PASS (run at 9192cc2; later changes touch only the NOVA build: `feature-flags.js`, `legacy-adapter.js`, `scripts/nova/build.mjs`).
- Candidate SHA-256: `896954c80e28fd469cbcb3ef81fef35ad7e2c2e54b1930f3d091838205069ab5` (two builds byte-identical).

## 0.7.0 Experimental — NOVA connected, with a takeover switch

- Built on 0.6.3.
- **The downloader reports its attempts.** Each network attempt sends one frozen record of scalars and the host to one observer, registered before any page script runs.
  - The record names the downloader (one per player) and the attempt, so nothing is inferred from URLs, timing or callback order.
  - This resolves RT-P1-02 (`BLOCKED_NEEDS_BASELINE_HOOK`), the reason 0.6.0 left transport attribution unavailable.
- **What learns from it.**
  - N9 keeps route-aliased `network_sample` events, while N9 is on.
  - N1 learns route order per request class and network type.
  - N2 learns delivery times and forecasts the playable buffer from the page's video element. Its forecast is uncalibrated and shown only.
  - Diagnostics show per-route and per-role means, N1's agreement with the route BTR used, and the switch's counts.
- **The takeover switch**, in the userscript menu as 「NOVA 接管（實驗）：開啟／關閉」, off by default and saved under its own key.
  - While on, N1 orders the addresses a piece tries after its first: where a hedge copy and a retry go next.
  - The first address stays the node the piece was assigned by speed, so pieces still spread over hosts.
  - The downloader uses the answer only when it is an exact reordering of what it asked about. Anything else, an error, a cold start, another player's generation or an unknown network type keeps BTR's own order.
  - Learning runs while N9 or the switch is on. With both off, everything learned is forgotten.
- **What is not connected, and why.**
  - N3 raises the startup target only on a calibrated stall probability. N2 cannot give one, so under takeover it would always return BTR's target.
  - N4 sizes pieces for 50–300 ms of transfer. BTR sizes them for about 0.6 s, because round trips dominate on slow routes.
  - N5 hedges more strictly than BTR: no copy on "no bytes yet" or a stalled transfer. Taking over would mean fewer rescues.
  - N7 can only add delay.
  - N6 would store video on disk; left off.
  - N8 has no code.
- `src/idm-downloader.js` joins the build's list of sealed files that may differ from the 0.5.0 commit.
- **Independent review, and what it changed.** A reviewer that had not written the code read both commits. It found no change to downloading with the switch off. Fixed:
  - **A page script could control the switch.**
    - The page-reachable session exposed the takeover setter, the manager's command event was accepted from anyone, and the transport bridge sat on the page's global object, where a second `connect()` took over the records and the advice.
    - Now:
      - The setter is private to the userscript.
      - The bridge is handed over in the page code's own scope.
      - `connect()` works once.
      - Every menu command carries a nonce made at each page load, which the loader writes into the page code it injects.
  - **The advisor's answer was read outside the downloader's guard.** An answer whose `length` threw failed the whole download; one that changed while read could repeat an address. The answer is now copied once inside the guard, and only the copy is checked and used.
  - **The hooks were open to page scripts, in the BTR build too.** Registration now closes once the script that loads the downloader has run, so only NOVA, which registers in that same turn, can register.
  - **N1 learned failures from first tries only**, while BTR reacts to every failure. A timeout, a rejected fetch or a 5xx now counts for its route whichever copy met it.
  - **Retries were labelled as first tries.** The first copy of a later pair or round is now `retry`. It gives N1 timing but is not a first-try success, and N2 does not take it.
- **Left as they are, from the review:**
  - With two players alive at once, the newer one's first record resets what N1 learned. BTR stops the old player before it creates a new one, so this cannot happen today, and it would fall back to BTR's order.
  - "Clear current local trace" also resets N1 and N2.
  - The route alias map stops at 999 hosts per page.
- **Simulated download benchmark** (`dev/download-benchmark.js`, new `BTR_BENCH_NOVA_TAKEOVER=1`), same 0.7.0 code, switch off vs on, median of 5:
  - 10 of 11 scenarios: ×0.98–1.07, within run-to-run spread.
  - "pool-4" (eight nodes of equal speed sharing their bandwidth among their requests, 8 threads): ×1.54. Rerun with 7 runs a side: off vs off ×1.00, off vs on ×1.51. Busy nodes went from 1.9 to 3.1, and the worst segment from 3.7 s to 2.2 s. BTR sends every hedge to the node it measured fastest; among nodes of nearly equal speed, N1's sampling spreads them.
  - These are simulations. Whether real CDN nodes share bandwidth this way is not known.
  - With the switch off, against 0.6.3's downloader: ×0.98–1.11, within spread.
  - After the review repairs (N1 now also learns from failed hedges), rerun with 5 runs a side: pool-4 ×1.48, the other ten ×0.97–1.05.
- Candidate SHA-256: `84fa0dd051538c0c6ed520b52edcbcd46226bd28f60a8f77d0d7de225711c9aa` (two builds byte-identical).
- Test results:
  - NOVA node tests 88/88 (including the end-to-end test), `dev/optimization-test.js` 32/32;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.

## 0.6.3 Experimental — a retake after Bilibili's own source change keeps playing

- Built on 0.6.2. NOVA modules, flags and storage are unchanged.
- **The bug.** Bilibili's player sometimes installs a new source while BTR plays. In signed-in Chrome at 4K it happened once in two runs of eight seeks.
  - BTR then releases the video and takes it over again.
  - By the time the change is seen, the new source's load has already paused the element without a pause event. The stopped player read as paused, so the retake stayed paused, and every later seek did too.
- **The fix.**
  - The player keeps whether the element played as of its last play or pause event, and reports the viewer's intent from before the reset with the source change.
  - The page hook resumes the retake from it.
  - A pause by the viewer still keeps the video paused.
- `src/page-hook.js` joins `src/native-mse-player.js` on the build's list of sealed files that may differ from the 0.5.0 commit.
- **Tests.**
  - `dev/native-handoff-test.js` 18b checks what the player reports, both when playing and after the viewer's pause.
  - `dev/source-change-retake-test.html` checks that the retake resumes.
  - Both failed before the fix.
- Candidate SHA-256: `24e5215c132f2caab5ee445524247ecf2822253df048cb0f11a527db9852ea26` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77, native handoff 171/171;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.
- **Installed in signed-in Chrome** at 4K60 AVC, BV15r1kz5Eod p=3:
  - All eight out-of-buffer seeks resumed, in 0.5–2.6 s, median about 2.3 s.
  - Bilibili did not replace the source in this run, so the retake path was covered only by the tests above.
  - A pause by the viewer before a seek kept the video paused at the target, and play then resumed it.
  - In an earlier run on a failing network, a seek waited with nothing buffered and the intent to play kept. That run is not counted.

## 0.6.2 Experimental — a seek's own wait is not a stall

- Built on 0.6.1. NOVA modules, flags and storage are unchanged.
- The waiting a seek causes is no longer counted as a stall.
  - Each seek used to add one.
  - From the second seek on, the session took the network for unstable and waited for 10 seconds of buffer instead of 6.
  - Measured in signed-in Chrome at 4K60 AVC with 5-second segments, later out-of-buffer seeks resumed with 12–19 s buffered, after 2.4–3.4 s.
  - A real stall, with no seek asked for or in progress, still counts.
  - After installing 0.6.2 in the same Chrome, the counter stayed at 0 over eight seeks.
    - Out-of-buffer seeks took 1.9–3.6 s, median about 2.5 s.
    - Under 0.6.1 they took 2.0–3.5 s, median about 2.8 s.
    - The gain is small. What remains is downloading the target's 5-second segment, about 1.1–1.4 s, then decoding forward from its keyframe in software.
- Seen once in two runs and not changed here: Bilibili replaced the video source during a seek. BTR took the video over again, but paused, because the viewer's intent to play was read after the element had already reset.
- `dev/buffer-window-test.js` now fires `waiting` during and right after a seek, and once with no seek. It failed before the fix.
- Candidate SHA-256: `24251ec67bea099bec1662cad09cf977cea87b7abc855778fa6789c817ecee4c` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77;
  - `npm test`: deterministic 15/15, browser PASS, real-video PASS.

## 0.6.1 Experimental — 0.6.0 with the playback end and replay repairs

- Built on 0.6.0. NOVA modules, flags and storage are unchanged.
- A seek into the last seconds of a playing video no longer leaves it paused there for good. The wait for buffer compared the shorter track with the duration, which follows the longer track.
- A video that ended and is sent back to its start plays again instead of stopping on the first frame.
- The NOVA build still checks every sealed file against the 0.5.0 commit that pins it. Only `src/native-mse-player.js` may now differ from it.
- Brings over the browser-test fixture repairs, so the browser and real-video groups run.
- Candidate SHA-256: `bdbbcb10d69e97257429017ab75e3f7df310aeae65ea56775ff424e9633137f6` (two builds byte-identical).
- Test results:
  - NOVA node tests 77/77;
  - `npm test`: deterministic 15/15, browser PASS, real-video 7/7 PASS.

## 0.6.0 Experimental — passive actual-request observer and F11–F13 recovery

- Restored a passive resolver/downloader observer before native player modules capture the frozen baseline factories. N1/N9 receive only baseline actual-request outcomes; N1 stays OFF and proposals are never applied.
- F11: preserved resolver/downloader return and throw behavior, retained `null` transfer IDs when no page callback exists, snapshotted provenance before caller mutation, and cleared terminal transfer state before forwarding or rethrowing callbacks.
- F12: hardened N1's own sample API: generic aborts require hedge-copy provenance, HTTP 429 remains `rate_limited`, every other HTTP 4xx is `http_refused`, and timeout/network/5xx failure labels require matching evidence. Hedge successes remain separate from primary Bayesian reliability.
- F13: followed existing successful baseline `newSession()` and downloader-owner boundaries without invoking `newSession()` independently. Generation rotation clears route aliases, transfer evidence, and N1 history; late callbacks fail closed.
- Privacy state retains no signed URL, query, BVID/CID, cookies, token/authorization material, or ETag. Route identities are bounded session-local aliases; N9 remains independent.
- Added deterministic observer, route-taxonomy, callback, generation, privacy, passivity, and build-order regressions. Browser and real-Bilibili groups remain NOT RUN; no QoE improvement is claimed. P0/P1 reviewer findings remain a fail-closed gate.

## 0.5.0 Experimental — N6 verified cache and Senior Review repairs

- Retained the standalone, opt-in N6 OPFS cache for verified HTTP 206 ranges; it remains disconnected from downloader and MSE paths.
- F01: N9 requires a primitive route ID string, rejects caller-owned mutable references, freezes stored events, and retains bounded privacy-filtered accounting.
- F02/F04: N2 rejects coerced position/alignment/generation values before deterministic assessment and handles legal 64-range inputs without internal-limit exceptions.
- F03: N2 empirical success-duration history is reported only as an uncalibrated proxy; `pStallWithinH` stays null, sampling precision is separate, and N3 cannot raise from it.
- F05: N3 output expiry is capped by its source forecast expiry.
- F06: disabled N1 rejects samples and clears retained evidence when disabled.
- F08: N7 measurement age and generation changes never free active reservations; only completion or confirmed cancellation settles them, and global/per-route accounting remains visible.
- F09: N4 generation and numeric ownership inputs are strict; fractional generations and coercible values fail closed.
- Strategy contract revisions: N2/N3 `0.3.1`, N4/N7 `0.4.1`.
- F07: CodeGraph revision attestation remains unverified; no writer-owned indexed commit is exposed by the available CodeGraph tool. The checkpoint records this limitation explicitly.
- The independent Sol probes are preserved both before and after repair. Browser/userscript-manager and real-video groups remain NOT RUN; the original 8.0 baseline is unchanged and Stable publication is prohibited.

## 0.4.0 Experimental — N4/N5/N7 shadow transport policies

- Added a deadline/age/audio-aware N4 priority and bounded fragment-size proposal. It never returns or mutates an in-flight Range.
- Added N5 hedge/serial-failover proposals with a 2 MiB hard duplicate-byte budget, one hedge per segment, two concurrent hedges, and separate cancellation/refusal handling.
- Added N7 route-isolated in-flight accounting and up to 250 ms application-layer pacing hints, with immediate baseline yield for low buffer, audio starvation, or urgent deadlines.
- Candidate SHA-256: `7fb6365edddbba5a5c68642d218b5ec1045b51321e417a28660dba42a819c61e` (two builds were byte-identical).
- Contract tests: 39/39 PASS; shared-core 11/11 PASS; deterministic BTR regression 15/15 PASS. Browser and real-video groups remain NOT RUN in this environment.

## 0.3.0 Experimental — N2/N3 shadow contracts

- Added contiguous audio/video common-buffer coverage and an ECT-scoped empirical delivery-risk upper bound with explicit uncertainty and unknown-state fallbacks.
- Added a short-lived N3 startup target proposal that accepts only a fresh, same-generation N2 forecast, requires both track readiness and native play intent, and stays in the 2.5–12 second range.
- Candidate build SHA-256: `a7a86ff8f4ef1d9c56139b65e02ed60fdc64b27c624cfc225292851350216b92`.
- Contract tests: 28/28 PASS; BTR deterministic regression groups: 15/15 PASS. Browser groups and real-video test remain NOT RUN.

## 0.2.0 Experimental — N1 shadow route proposals

- Added an isolated ECT/contextual route proposal API with jitter-aware completion scoring, bounded Bayesian reliability, frozen per-round Thompson samples, and one guarded exploration slot.
- Route proposals only contain IDs from caller-supplied approved candidates. No downloader/resolver adapter is connected.
- Contract tests: 17/17 PASS; candidate builds repeated byte-identically.

## 0.1.0 Experimental — N9 local telemetry

- Added opt-in local-only N9 observation, bounded privacy-filtered traces, a small local diagnostics view, and deterministic synthetic trace replay.
- Candidate default flags are OFF; no install, signing, release, or Stable promotion was performed.
- Contract tests: 8/8 PASS; BTR deterministic regression groups: 15/15 PASS. Browser groups and real-video test were NOT RUN.
