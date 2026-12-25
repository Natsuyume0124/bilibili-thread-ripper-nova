# Bilibili Thread Ripper - Stability & Region Fork Companion

This companion is part of an independent fork of Bilibili-thread-ripper by MrTangLuyao. It keeps the upstream MIT attribution; it is not an official upstream release.

This optional Manifest V3 extension owns only the Chrome proxy configuration
needed by the BTR Region Unlock control plane. It does not inspect or rewrite
fetch/XHR, read page cookies, add request headers, proxy media/CDN traffic, or
handle downloader ranges. BTR remains the only player and media transport
interceptor.

Region mode defaults to `off`. Chromium strips the path, query, fragment, and
identity from HTTPS URLs before calling PAC `FindProxyForURL`; there is no
supported switch to disable this sanitization. Therefore path-level HTTPS
routing cannot be implemented in PAC. With `hkmt` or `mainland` selected, this
fork deliberately proxies **all HTTPS requests to `www.bilibili.com` and
`api.bilibili.com`**, not only page or API paths. The PAC returns `DIRECT` for
every other host, including other Bilibili hosts and media/CDN hosts. For ordinary HTTPS CONNECT
traffic, the external proxy sees the destination host and connection metadata.
The encrypted tunnel carries the request's TLS payload, including any Bilibili
cookies, but the proxy cannot read it under ordinary TLS unless a client
explicitly trusts a TLS-interception certificate. This host-level scope is a
privacy and failure-domain tradeoff, not path-level isolation.

The configured UfunR proxy hosts come from the public server configuration in
哔哩助手 0.0.12; this is an external service dependency, not a local region
algorithm. The referenced extension is AGPL-3.0. Its behavior was researched,
but no JavaScript, PAC generator, or URL rule table was copied. The proxy
service is operated by a third party that has not authorized this project; it
may stop working at any time.

Chrome's proxy setting is profile-wide while active. The PAC returns `DIRECT`
for URLs outside the two explicit HTTPS host scopes (`www.bilibili.com` and
`api.bilibili.com`); turning Region Unlock
off clears this extension's setting so Chrome can restore the prior setting.
Another extension or enterprise policy that owns the proxy setting causes the
companion to report unavailable instead of taking control.

The companion has a minimal page bridge. It exchanges only region mode,
availability, health, proxy control ownership, a reason from a fixed list, the
time left before the next automatic attempt, and whether requests may currently
be going out without the proxy. It never carries a playinfo
body, URL, cookie, access token, or signed media address. The `.29.3` candidate
is built from the modified source tree based on the official `.29.2` upstream;
there is no separate upstream `.29.3` source baseline.

The current version is `2026.12.25.0-fork`; Chrome's manifest uses
numeric version `2026.12.25.0` and `version_name` carries the fork suffix.

If the proxy cannot be reached, Chrome connects to the two hosts directly (the
`DIRECT` after the proxy in the PAC), so that Bilibili itself stays usable. The
panel then says that the connection may be direct. A mode picked in the panel is
always tried at once; only automatic restores wait after a failure.

Chrome stops the extension's worker whenever it is idle. Its state is kept in
`chrome.storage.session` and is gone when the browser closes.

An unpacked extension does not update itself: after replacing these files, press
the reload button on `chrome://extensions` (or `edge://extensions`). NOVA also
works with the previous Companion, with a less detailed status.

## Local checks

Run `node dev/region-companion-test.js` from the repository root. Loading this
directory as an unpacked extension additionally requires Chrome's extension
runtime; a browser smoke test has not yet been run in this environment.
