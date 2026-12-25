# N9 deterministic trace replay

The initial replay harness validates trace ordering and summarizes event counts from local JSONL. `smooth.jsonl` and `jittery.jsonl` are synthetic schema fixtures with fixed values. Replaying a fixture twice returns the same summary.

The replay harness does not simulate HTTP, CDN outcomes, request scheduling, audio/video track arrival, or a player. It does not produce counterfactual outcomes and cannot estimate a treatment effect. No real-video, browser, or performance result is claimed.

Download scheduling is simulated by a separate tool, `dev/session-benchmark.js`, which runs the files of `src/` on a virtual clock and compares two versions with paired seeds. Its figures describe the simulated scenarios, not real pages.

Commands:

```text
node dev/nova/trace-replay.js dev/nova/fixtures/smooth.jsonl
node dev/nova/trace-replay.js dev/nova/fixtures/jittery.jsonl
```

Expected synthetic summaries:

- Smooth fixture: 4 events, no stalls, observed frame delay 480 ms.
- Jittery fixture: 7 events, 2 recovered stalls, 2,250 ms recovered stall duration, observed frame delay 1,200 ms.
