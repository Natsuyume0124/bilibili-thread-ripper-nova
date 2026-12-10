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
    n1RouteIntelligence: false,
    n2BufferForecast: false,
    n3StartupPolicy: false,
    n4RangePolicy: false,
    n5HedgeController: false,
    n6VerifiedCache: false,
    n7FlowPacer: false,
    n8AbrLab: false,
    n9Telemetry: false,
    shadowMode: false,
    controlledMode: false
  });
  const FLAG_NAMES = freeze(Object.keys(DEFAULT_FLAGS));

  function createFeatureFlags() {
    const values = { ...DEFAULT_FLAGS };

    function recomputeShadowMode() {
      values.shadowMode = values.n1RouteIntelligence || values.n2BufferForecast || values.n3StartupPolicy
        || values.n4RangePolicy || values.n5HedgeController || values.n7FlowPacer || values.n9Telemetry;
    }

    // Compared with ===, not looked up through a Set: the session's flags are reachable from the
    // page, and a page script that patched Set.prototype.has could otherwise name the takeover
    // switch here (0.7.3 review).
    function isShadowFlag(name) {
      return name === "n1RouteIntelligence" || name === "n2BufferForecast" || name === "n3StartupPolicy"
        || name === "n4RangePolicy" || name === "n5HedgeController" || name === "n7FlowPacer" || name === "n9Telemetry";
    }

    function setShadowFlag(name, enabled) {
      if (!isShadowFlag(name)) return false;
      values[name] = enabled === true;
      recomputeShadowMode();
      return true;
    }

    const setShadowRouteIntelligence = (enabled) => setShadowFlag("n1RouteIntelligence", enabled);
    const setShadowBufferForecast = (enabled) => setShadowFlag("n2BufferForecast", enabled);
    const setShadowStartupPolicy = (enabled) => setShadowFlag("n3StartupPolicy", enabled);
    const setShadowRangePolicy = (enabled) => setShadowFlag("n4RangePolicy", enabled);
    const setShadowHedgeController = (enabled) => setShadowFlag("n5HedgeController", enabled);
    const setShadowFlowPacer = (enabled) => setShadowFlag("n7FlowPacer", enabled);
    const enableShadowTelemetry = () => setShadowFlag("n9Telemetry", true);
    const disableShadowTelemetry = () => setShadowFlag("n9Telemetry", false);

    function set(name, enabled) {
      return setShadowFlag(name, enabled);
    }

    // The takeover switch (0.7.0). Only this explicit call turns it on: no shadow flag does.
    // While on, N1 orders the routes a piece tries after its first; every proposal is still
    // checked by the downloader, and anything it cannot use keeps BTR's own order.
    function setControlledMode(enabled) {
      values.controlledMode = enabled === true;
      return true;
    }

    return freeze({
      isEnabled(name) { return hasOwn(values, name) && values[name] === true; },
      set,
      setControlledMode,
      setShadowRouteIntelligence,
      setShadowBufferForecast,
      setShadowStartupPolicy,
      setShadowRangePolicy,
      setShadowHedgeController,
      setShadowFlowPacer,
      enableShadowTelemetry,
      disableShadowTelemetry,
      snapshot() { return freeze({ ...values }); }
    });
  }

  return freeze({ DEFAULT_FLAGS, FLAG_NAMES, createFeatureFlags });
});
