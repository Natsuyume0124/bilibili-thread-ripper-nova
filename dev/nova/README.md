# NOVA N9 offline checks

Run the unit and replay checks from the source root:

```text
node --test dev/nova/nova.test.js
node dev/nova/trace-replay.js dev/nova/fixtures/smooth.jsonl
node dev/nova/trace-replay.js dev/nova/fixtures/jittery.jsonl
```

The fixtures are deliberately synthetic and validate deterministic accounting only. They are not live Bilibili, browser, or real-video measurements. The observer reads only allowlisted media state and never sends requests or changes playback. Trace events stay in a bounded in-memory ring until the user exports or clears them.
