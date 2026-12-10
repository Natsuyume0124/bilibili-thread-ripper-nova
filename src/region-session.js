(function installRegionSessionTools(root) {
  "use strict";

  const REGION_MODES = new Set(["off", "hkmt", "mainland"]);

  function createSessionIdentity(videoPartKey, transportMode, regionMode) {
    const videoPart = String(videoPartKey || "");
    if (!videoPart) throw new TypeError("videoPartKey is required");
    const transport = transportMode === "compat" ? "compat" : "full";
    const region = REGION_MODES.has(regionMode) ? regionMode : "off";
    return Object.freeze({
      videoPartKey: videoPart,
      transportMode: transport,
      regionMode: region,
      key: `${videoPart}|${transport}|${region}`
    });
  }

  function abortError(message = "Session generation replaced") {
    try { return new DOMException(message, "AbortError"); }
    catch (_error) {
      const error = new Error(message);
      error.name = "AbortError";
      return error;
    }
  }

  // One generation scope owns the page-control requests that must stop when identity changes.
  // Keeping only live controllers here makes cancellation bounded by in-flight work.
  function createGenerationScope() {
    let generation = 0;
    const controllers = new Map();

    function release(controller) {
      const entry = controllers.get(controller);
      if (!entry) return;
      controllers.delete(controller);
      if (entry.onAbort) controller.signal?.removeEventListener("abort", entry.onAbort);
    }

    return Object.freeze({
      get current() { return generation; },
      isCurrent(token) { return token === generation; },
      track(controller, token = generation) {
        if (!controller || typeof controller.abort !== "function") return () => {};
        if (token !== generation) {
          try { controller.abort(abortError()); } catch (_error) {}
          return () => {};
        }
        const entry = { onAbort: null };
        controllers.set(controller, entry);
        entry.onAbort = () => release(controller);
        controller.signal?.addEventListener("abort", entry.onAbort, { once: true });
        return () => release(controller);
      },
      advance(reason = abortError()) {
        generation += 1;
        const active = [...controllers.entries()];
        controllers.clear();
        for (const [controller, entry] of active) {
          if (entry.onAbort) controller.signal?.removeEventListener("abort", entry.onAbort);
          try { controller.abort(reason); } catch (_error) {}
        }
        return generation;
      }
    });
  }

  root.__BTR_REGION_SESSION__ = Object.freeze({ createGenerationScope, createSessionIdentity });
})(globalThis);
