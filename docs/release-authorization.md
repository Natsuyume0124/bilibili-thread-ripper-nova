# Product Owner authorization setup plan (not an implemented approval provider)

Official promotion is unavailable until a trusted external authorization verifier is installed.
`--approved`, `pmApprovalId` and manifest strings are caller assertions, not proof of PM or
Owner identity. The current gate rejects them as unauthenticated. DRY RUN remains functional.
No private signing key is included in this candidate. PM/browser/live gates are still pending.

## Practical release procedure

1. Product Owner receives this candidate ZIP, standalone Userscript, source/tooling diffs,
   test reports, executed evidence and SHA256SUMS. On an independently controlled machine,
   verify ZIP and Userscript hashes, frozen source hashes and source-to-bundle identity.
   Run the sealed required tests and a full clean/version-only DRY RUN. Review browser and
   live evidence; NOT RUN is not PASS and requires an explicitly adopted release policy.
2. PM reviews the exact hashed candidate and evidence. Owner explicitly approves the exact
   target Stable version (e.g. 2026.10.8.0-fork), not a moving branch or a generic version.
3. Owner generates and holds a signing key outside candidate/workspace tooling. A separately
   maintained release verifier pins the Owner public key through an out-of-band trust setup;
   a candidate cannot choose its own public key. Ed25519 or a mature detached-signature tool
   can be used. Key rotation/revocation must be controlled by the Owner, not manifest input.
4. Owner signs an immutable UTF-8 authorization document containing schema/domain separation,
   candidateVersion, candidate ZIP SHA-256, Userscript SHA-256, target Stable version,
   promotion-manifest SHA-256, runtime/tooling diff hashes, test-report and machine-result hashes, browser/live decisions
   and reasons, exact release policy version, authorization ID, issued/expiry times and a
   one-use release nonce. Sign exact bytes (or a reviewed canonical JSON standard), with no
   ambiguous newline/field coercion. Use separate PM-review provenance rather than claiming
   a ChatGPT decision is independently authenticated by a matching CLI string.
5. An independently reviewed verifier validates signature against its pinned key, all artifact
   bindings, expiry, allowed target, policy and replay ledger. It reruns authenticated test
   and clean-build checks, rechecks all seals immediately before output, and records the
   authorized output hashes plus evidence. A changed ZIP, Userscript, evidence or target
   invalidates approval and requires a new Owner signature. Missing/unknown/revoked keys,
   failed browser/live gates, skipped tests or failed rebuilds must reject promotion.
6. Only after that provider is installed and independently tested can the unconditional
   official-mode refusal be replaced by this verifier. Do not remove it first. A signature
   binds an Owner approval to evidence; it does not prove the evidence is correct by itself.

This document is a concrete setup proposal for Owner/PM review, not release authorization,
not a bundled key, and not a claim that signing support is implemented in 0.7.6.
