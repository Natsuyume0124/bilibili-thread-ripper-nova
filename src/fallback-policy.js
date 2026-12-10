(function installFallbackPolicy(root) {
  "use strict";

  const ARCHITECTURE_FAILURE_DOMAINS = new Set(["integration", "mse"]);

  function shouldDowngradeToCompat({ transportMode, failureDomain, compatAvailable, alreadyUsed }) {
    return transportMode === "full"
      && ARCHITECTURE_FAILURE_DOMAINS.has(failureDomain)
      && compatAvailable === true
      && alreadyUsed !== true;
  }

  root.__BTR_FALLBACK_POLICY__ = Object.freeze({ shouldDowngradeToCompat });
})(globalThis);
