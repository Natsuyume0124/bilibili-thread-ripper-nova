(function installNovaFeatureFlags(root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.__BTR_NOVA_FEATURE_FLAGS__ = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createNovaFeatureFlagsModule() {
  "use strict";
  // Captured at load, at document-start: the flags are reachable from the page, and a page
  // script that later replaces Object.hasOwn or Object.freeze must not be able to change what
  // isEnabled answers, or make the flags object writable (0.7.3 review).
  const freeze = Object.freeze;
  const hasOwn = Object.hasOwn;

  const DEFAULT_FLAGS = freeze({
    n9Telemetry: false,
    shadowMode: false
  });
  const FLAG_NAMES = freeze(Object.keys(DEFAULT_FLAGS));

  function createFeatureFlags() {
    const values = { ...DEFAULT_FLAGS };

    // Compared with ===, not looked up through a Set: the session's flags are reachable from the
    // page, and a page script that patched Set.prototype.has could otherwise name other flags.
    function set(name, enabled) {
      if (name !== "n9Telemetry") return false;
      values.n9Telemetry = values.shadowMode = enabled === true;
      return true;
    }

    return freeze({
      isEnabled(name) { return hasOwn(values, name) && values[name] === true; },
      set,
      enableShadowTelemetry: () => set("n9Telemetry", true),
      disableShadowTelemetry: () => set("n9Telemetry", false),
      snapshot() { return freeze({ ...values }); }
    });
  }

  return freeze({ DEFAULT_FLAGS, FLAG_NAMES, createFeatureFlags });
});
