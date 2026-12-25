/* NOVA per-load command key: written into the injected page code, kept here to sign menu commands */
const __btrNovaCommandKey = (() => {
  try {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  } catch (_error) { return "__BTR_NOVA_" + "COMMAND_KEY__"; }
})();
