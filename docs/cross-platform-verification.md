# Cross-platform candidate ZIP verification

The SHA-256 of the ORIGINAL reviewed ZIP is always required before extraction; exact
Userscript and all production/Region bytes remain sealed. Rebuilt candidate Userscript
must match exactly. Two clean local builds must produce byte-identical Userscripts AND ZIPs.

The gate normally requires original ZIP raw identity too. Only if raw bytes differ and the
manifest explicitly records a different `compressionProvenance` (python, implementation,
zlibCompile, zlibRuntime) may it use CROSS_PLATFORM_DEFLATE_ONLY. These are artifact-bound
producer claims, not authenticated human authority. A false claim cannot bypass content
or metadata comparison. Existing candidates lacking provenance can use raw identity only.

Standard local headers, central directory and EOCD are compared in member order. Only
compressed stream bytes, compressed-size fields and stream-dependent header offsets are
normalized. Names/count/order, uncompressed bytes/sizes, CRC, decompression validity,
timestamps, permissions/types, creator/extractor versions, flags, compression METHOD,
local/central extra fields, member/archive comments, paths and directory information must
match exactly. Duplicate/case-duplicate entries, normalized names, symlinks, unsafe types,
missing/extra members, gaps, preambles, trailing junk, bad CRC and unused DEFLATE data reject.
Unsupported ZIP64/data-descriptor/non-DEFLATE candidate layouts reject rather than weaken
comparison. The deterministic packager does not emit these layouts.

Tests use independently re-compressed level-1 versus level-9 legal DEFLATE payloads and
explicit fixture provenance. This is simulated compressor variation on Linux, NOT native
Windows/zlib-ng execution. Windows/macOS native tests remain a separate validation gate.
The test fixture obtains actual browser/real-video capability and NOT RUN reason from the
same detector as the runner, then verifies actual executed status/reason; it does not force
a fake Chrome path or relabel Playwright unavailable. Availability prediction is never
substituted for actual test execution evidence.
