/* Region unlock control: talks to the optional Region Companion, on www.bilibili.com only */
var __btrRegionControl = null;
;(() => {
  try {
    if (globalThis.top !== globalThis || globalThis.location.hostname !== "www.bilibili.com") return;
    __btrRegionControl = createRegionControl({ root: globalThis });
    __btrRegionControl.refresh();
    // The Companion's content script may attach after this script: ask once more when the page is parsed.
    globalThis.document.addEventListener("DOMContentLoaded", () => {
      if (!__btrRegionControl.connected()) __btrRegionControl.refresh();
    }, { once: true });
  } catch (_error) { __btrRegionControl = null; }
})();
