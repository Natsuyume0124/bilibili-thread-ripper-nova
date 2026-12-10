// Bilibili's core installs a new source while BTR plays. By the time that is seen the element
// reads paused, because its load pauses it without a pause event, so the player that is
// stopped no longer looks like it wanted to play. Its source-change callback carries the
// intent from before the reset, and the player that takes the video over again must get it.
(function installSourceChangeRetakeTest(root) {
  "use strict";

  const CHANNEL = "__BILI_RANGE_ACCELERATOR_V1__";
  const BVID = "BV1srcChange1";
  const calls = [];
  history.replaceState(null, "", `/video/${BVID}`);
  root.__INITIAL_STATE__ = { videoData: { bvid: BVID, cid: 404 } };
  root.__playinfo__ = { data: { dash: { duration: 100, video: [], audio: [] } } };
  root.__BILI_RANGE_CORE__ = {
    normalizeSettings(value) {
      return { enabled: value?.enabled !== false, mode: value?.mode || "mainland", concurrency: 32 };
    }
  };
  root.__BILI_NATIVE_MSE_PLAYER_FACTORY__ = {
    createNativePlayer(options) {
      const record = { initialResume: options.initialResume, destroyed: false };
      calls.push(record);
      // The element has already been reset: paused, and the player can no longer tell.
      const video = { isConnected: true, paused: true };
      if (calls.length === 1) setTimeout(() => options.onNativeSourceChange?.({ src: "https://www.bilibili.com/replaced.mp4", resume: true }), 300);
      return {
        applySettings() {},
        async updatePlayinfo() {},
        wantsToPlay: () => false,
        destroy() { record.destroyed = true; },
        video
      };
    }
  };
  root.fetch = async function fakeFetch(input) {
    const url = new URL(String(input), location.href);
    if (url.pathname === "/x/web-interface/view") {
      return new Response(JSON.stringify({ code: 0, data: { aid: 404, bvid: BVID, cid: 404, pages: [{ cid: 404 }] } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/x/player/playurl") {
      const video = [{ id: 80, baseUrl: `https://test.bilivideo.com/${BVID}.m4s` }];
      return new Response(JSON.stringify({ code: 0, data: { dash: { duration: 100, video, audio: [] } } }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected request: ${url}`);
  };

  const result = document.getElementById("source-change-retake-result");
  setInterval(() => {
    const output = {
      calls,
      firstReleased: Boolean(calls[0]?.destroyed),
      retaken: calls.length === 2,
      retakeResumes: calls[1]?.initialResume === true
    };
    output.pass = output.firstReleased && output.retaken && output.retakeResumes;
    result.textContent = JSON.stringify(output);
    result.dataset.pass = String(output.pass);
  }, 50);
  document.addEventListener("DOMContentLoaded", () => {
    root.postMessage({ channel: CHANNEL, type: "settings", payload: { enabled: true, mode: "mainland", concurrency: 32 } }, "*");
  }, { once: true });
})(globalThis);
