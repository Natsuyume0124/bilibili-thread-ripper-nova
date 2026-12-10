// Region routing stays in Chrome's proxy layer. BTR keeps ownership of player fetch/XHR and
// media CDN requests; Chrome PAC can only restrict this to explicitly listed Bilibili hosts for HTTPS.
export const REGION_MODES = Object.freeze(["off", "hkmt", "mainland"]);

const PROXY_BY_MODE = Object.freeze({
  hkmt: "chromehk.paymentwiser.com:7777",
  mainland: "chrome.paymentwiser.com:7777"
});

const REGION_PROXY_HOSTS = Object.freeze(["api.bilibili.com", "www.bilibili.com"]);

export function normalizeRegionMode(value) {
  return REGION_MODES.includes(value) ? value : null;
}

export function buildRegionPacScript(mode) {
  const normalized = normalizeRegionMode(mode);
  if (!normalized) throw new TypeError("Unsupported region mode");
  if (normalized === "off") return null;

  const proxy = PROXY_BY_MODE[normalized];
  // Chromium strips HTTPS path/query/fragment/identity before FindProxyForURL. The
  // smallest truthful scope for this parity fix is these two explicit hosts, not individual
  // page/API paths. Keep media hosts and all other Bilibili hosts DIRECT.
  // See https://chromium.googlesource.com/chromium/src/+/master/net/docs/proxy.md.
  const hostAllowlist = JSON.stringify(REGION_PROXY_HOSTS);
  return [
    "function FindProxyForURL(url, host) {",
    `  if (${hostAllowlist}.indexOf(String(host).toLowerCase()) < 0) return "DIRECT";`,
    '  if (String(url).slice(0, 8).toLowerCase() !== "https://") return "DIRECT";',
    `  return "PROXY ${proxy}; DIRECT";`,
    "}"
  ].join("\n");
}

export function getRegionProxyHost(mode) {
  const normalized = normalizeRegionMode(mode);
  return normalized && normalized !== "off" ? PROXY_BY_MODE[normalized] : "";
}
