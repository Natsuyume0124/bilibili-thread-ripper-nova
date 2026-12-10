# N9 telemetry privacy contract

- N9 is disabled on first run. The userscript manager menu provides explicit enable/disable controls.
- The persisted preferences are the booleans `n9TelemetryEnabled` and, from 0.7.0, `novaTakeoverEnabled` (the takeover switch, off by default), stored through the userscript manager's local script storage. The generated NOVA namespace separates them from BTR's storage.
- From 0.7.0 the downloader's attempt records feed NOVA while N9 or the takeover switch is on. The observer keeps a private in-memory map from CDN host to route alias for the page's lifetime. Hosts never appear in the trace, the diagnostics or the export. With the switch on and N9 off, route statistics and N1/N2 samples stay in memory and nothing is recorded for export. With both off, all of it is forgotten.
- Trace events stay in memory. The ring caps at 2,000 events, at most 10 MiB of serialized event data, and a 24-hour monotonic age. TTL pruning runs when a trace is recorded, viewed, or exported.
- Closing the page discards the trace. Export is an explicit local JSONL download; clear is available from the userscript menu.
- From 0.7.0 every menu command carries a nonce made at each page load and known only to the userscript, so a page script cannot enable N9, export, clear or turn the takeover switch on by dispatching the same event.
- From 0.7.3 that nonce is replaced: it travelled with each command over a DOM event a page script can read. Each command now carries a sequence number and an HMAC-SHA256 under a per-load key that stays in the userscript and in the injected page code. The check is synchronous plain JavaScript whose built-ins are captured before page scripts run, and a replayed or repeated command counts for nothing.
- A page script can still turn N9's local telemetry on or off, export or clear it through the session on the page's global object, and can hold back a menu command it sees; it cannot forge one or reach the takeover switch's setter. N9 data never leaves the browser.
- The network type is read when an attempt completes. When the browser gives none, the attempt is filed under "unknown"; nothing else about the connection is read or kept.
- The event schema has no fields for full URL, query string, signed URL, cookie, token, BVID, CID, title, or history. Network route IDs must be short local IDs; CDN host names are not retained in any event.
- The observer issues no requests. The N9 source contains no fetch, XHR, WebSocket, beacon, or resource probe. Blob URLs are used only for a user-requested local export.
- The observer never calls playback controls, assigns the playhead or source, or touches SourceBuffer/MediaSource. Its only decision is the takeover switch's route order, used by the downloader only when it is an exact reordering.

This describes the checked-in code. Browser/userscript-manager behavior has not been exercised in this environment and is therefore `NOT_RUN`.
