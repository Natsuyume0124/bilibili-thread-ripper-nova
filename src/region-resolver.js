(function installRegionResolver(root) {
  "use strict";

  if (root.__BTR_REGION_RESOLVER__) return;

  // Region bootstrap stays in the control plane: this module resolves identity and verified
  // UGC PlayURL data only, then lets page-hook hand that result to the existing player factory.
  // PGC identities are recognized for honest UI/lifecycle handling, but no unverified API is guessed.
  const MODES = new Set(["off", "hkmt", "mainland"]);
  const FAILURE_STATES = new Set([
    "GEO_BLOCKED", "REMOVED_OR_UNAVAILABLE", "LOGIN_REQUIRED", "ENTITLEMENT_REQUIRED",
    "PROXY_UNAVAILABLE", "CONTROL_CONFLICT", "NETWORK_ERROR", "API_ERROR",
    "INVALID_IDENTITY", "PLAYINFO_EMPTY", "BOOTSTRAP_FAILED"
  ]);

  function parseContentIdentity(locationLike, pageState = null) {
    let url;
    try { url = new URL(String(locationLike?.href || locationLike || ""), "https://www.bilibili.com/"); }
    catch (_error) { return null; }
    const path = url.pathname;
    const video = /\/video\/(BV[0-9A-Za-z]+|av\d+)/i.exec(path);
    if (video) {
      const rawId = video[1];
      const bvid = /^BV/i.test(rawId) ? rawId : "";
      const aid = /^av/i.test(rawId) ? Number(rawId.slice(2)) || 0 : 0;
      const part = Math.max(1, Number(url.searchParams.get("p")) || 1);
      const queryCid = Number(url.searchParams.get("cid")) || 0;
      const videoData = pageState?.videoData || pageState?.videoInfo || {};
      const sameVideo = bvid
        ? String(videoData.bvid || "").toLowerCase() === bvid.toLowerCase()
        : Number(videoData.aid || videoData.id) === aid;
      const pages = Array.isArray(videoData.pages) ? videoData.pages : [];
      const pageCid = sameVideo
        ? Number(pages[part - 1]?.cid || (part === 1 ? videoData.cid : 0)) || 0
        : 0;
      return Object.freeze({
        family: "ugc", bvid, aid, part, cid: queryCid || pageCid,
        contentKey: `${bvid ? bvid.toLowerCase() : `av${aid}`}:p${part}:c${queryCid || pageCid}`
      });
    }

    const bangumi = /\/bangumi\/play\/(ep|ss)(\d+)/i.exec(path);
    if (bangumi) {
      const kind = bangumi[1].toLowerCase();
      const id = Number(bangumi[2]) || 0;
      if (!id) return null;
      const epId = kind === "ep" ? id : 0;
      const seasonId = kind === "ss" ? id : 0;
      return Object.freeze({
        family: "pgc", epId, seasonId,
        contentKey: epId ? `pgc:ep${epId}` : `pgc:ss${seasonId}`
      });
    }
    return null;
  }


  function semanticContentKey(identity) {
    if (identity?.family === "ugc") {
      const videoKey = identity.bvid ? String(identity.bvid).toLowerCase() : Number(identity.aid) > 0 ? `av${Number(identity.aid)}` : "";
      const part = Math.max(1, Number(identity.part) || 1);
      return videoKey ? `${videoKey}:p${part}` : "";
    }
    if (identity?.family === "pgc") return String(identity.contentKey || "");
    return "";
  }

  function classifyContentIdentityTransition(previous, next) {
    if (!previous && !next) return "SAME";
    if (!previous || !next) return "CONTENT_CHANGE";
    const previousSemantic = semanticContentKey(previous);
    const nextSemantic = semanticContentKey(next);
    if (!previousSemantic || previousSemantic !== nextSemantic) return "CONTENT_CHANGE";
    if (previous.family !== "ugc" || next.family !== "ugc") return "SAME";
    const previousCid = Number(previous.cid) || 0;
    const nextCid = Number(next.cid) || 0;
    if (previousCid === nextCid) return "SAME";
    if (!previousCid && nextCid > 0) return "METADATA_ENRICHMENT";
    return "CONTENT_CONFLICT";
  }

  function isUgcIdentity(identity) {
    return identity?.family === "ugc"
      && (Boolean(/^BV[0-9A-Za-z]+$/i.test(String(identity.bvid || ""))) || Number(identity.aid) > 0)
      && Number.isInteger(Number(identity.part)) && Number(identity.part) > 0;
  }

  function errorWithClass(message, regionClass, cause = null) {
    const error = new Error(String(message || regionClass));
    error.regionClass = regionClass;
    if (cause) error.cause = cause;
    return error;
  }

  function classifyMessage(message) {
    const text = String(message || "").toLowerCase();
    if (/地区限制|所在地区|地域限制|根据版权方要求|仅限.{0,8}地区|该地区.{0,8}(?:观看|播放)|geo.?blocked|region.?restricted|not available in your region/.test(text)) return "GEO_BLOCKED";
    if (/已删除|已下架|稿件不存在|稿件不可见|视频不存在|视频不可见|視頻不存在|内容不存在|内容不可用|资源不存在|无法查看|视频不见了|已失效|removed|deleted|not found/.test(text)) return "REMOVED_OR_UNAVAILABLE";
    if (/请先登录|需要登录|账号未登录|未登录|login required|please log in/.test(text)) return "LOGIN_REQUIRED";
    if (/大会员|会员专享|需要.{0,4}会员|vip|entitlement/.test(text)) return "ENTITLEMENT_REQUIRED";
    if (/没有.{0,6}dash|无.{0,6}播放清单|playinfo.{0,16}(?:empty|missing|unavailable|no playable)|empty playinfo/.test(text)) return "PLAYINFO_EMPTY";
    return "API_ERROR";
  }

  function classifyFailure(error) {
    if (error?.name === "AbortError") return "STALE";
    if (FAILURE_STATES.has(error?.regionClass)) return error.regionClass;
    if (error?.name === "TimeoutError" || error instanceof TypeError) return "NETWORK_ERROR";
    return classifyMessage(error?.message || error);
  }

  function dashPlayinfo(playinfo) {
    const data = playinfo?.data || playinfo;
    const video = data?.dash?.video;
    return Boolean(data?.dash && Array.isArray(video) && video.length
      && video.some((item) => typeof (item?.baseUrl || item?.base_url) === "string" && (item.baseUrl || item.base_url)));
  }

  async function resolveUgcPlayinfo(identity, options = {}) {
    const fetcher = options.fetch;
    const signal = options.signal;
    const onStage = typeof options.onStage === "function" ? options.onStage : () => {};
    const onResponse = typeof options.onResponse === "function" ? options.onResponse : () => {};
    const onCid = typeof options.onCid === "function" ? options.onCid : () => {};
    if (!isUgcIdentity(identity) || typeof fetcher !== "function") {
      throw errorWithClass("无法确认 UGC 视频身份", "INVALID_IDENTITY");
    }
    const checkAbort = () => {
      if (signal?.aborted) throw signal.reason || errorWithClass("Region request aborted", "NETWORK_ERROR");
    };
    let cid = Number(options.cachedCid || identity.cid) || 0;
    let canonicalBvid = String(identity.bvid || "");
    let canonicalAid = Number(identity.aid) || 0;
    if (!cid) {
      onStage("RESOLVING_METADATA");
      const query = identity.bvid
        ? `bvid=${encodeURIComponent(identity.bvid)}`
        : `aid=${encodeURIComponent(identity.aid)}`;
      let response;
      try {
        response = await fetcher(`https://api.bilibili.com/x/web-interface/view?${query}`, { credentials: "include", signal });
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        throw errorWithClass(error?.message || "metadata network error", "NETWORK_ERROR", error);
      }
      onResponse(response);
      if (!response?.ok) throw errorWithClass(`读取视频信息失败（HTTP ${Number(response?.status) || 0}）`, "API_ERROR");
      let viewPayload;
      try { viewPayload = await response.json(); }
      catch (error) { throw errorWithClass("视频信息响应无法解析", "API_ERROR", error); }
      if (Number(viewPayload?.code) !== 0) {
        throw errorWithClass(viewPayload?.message || "读取视频信息失败", classifyMessage(viewPayload?.message));
      }
      if (!viewPayload?.data) throw errorWithClass("视频信息中不存在可用内容", "REMOVED_OR_UNAVAILABLE");
      const pages = Array.isArray(viewPayload.data.pages) ? viewPayload.data.pages : [];
      const page = pages[Number(identity.part) - 1] || pages[0];
      cid = Number(identity.cid || page?.cid || viewPayload.data.cid) || 0;
      if (!cid) throw errorWithClass("新视频缺少 CID", "INVALID_IDENTITY");
      checkAbort();
      canonicalBvid = String(viewPayload.data.bvid || identity.bvid || "");
      canonicalAid = Number(viewPayload.data.aid || identity.aid) || 0;
    }

    checkAbort();
    onCid(cid, canonicalBvid, canonicalAid);
    onStage("FETCHING_PLAYINFO");
    const playQuery = canonicalBvid
      ? `bvid=${encodeURIComponent(canonicalBvid)}`
      : `avid=${encodeURIComponent(canonicalAid)}`;
    let playResponse;
    try {
      playResponse = await fetcher(`https://api.bilibili.com/x/player/playurl?${playQuery}&cid=${cid}&qn=127&fnval=4048&fnver=0&fourk=1`, {
        credentials: "include", signal
      });
    } catch (error) {
      if (error?.name === "AbortError") throw error;
      throw errorWithClass(error?.message || "playinfo network error", "NETWORK_ERROR", error);
    }
    onResponse(playResponse);
    if (!playResponse?.ok) throw errorWithClass(`读取播放清单失败（HTTP ${Number(playResponse?.status) || 0}）`, "API_ERROR");
    let playinfo;
    try { playinfo = await playResponse.json(); }
    catch (error) { throw errorWithClass("播放清单响应无法解析", "API_ERROR", error); }
    if (Number(playinfo?.code) !== 0) {
      throw errorWithClass(playinfo?.message || "读取播放清单失败", classifyMessage(playinfo?.message));
    }
    checkAbort();
    onStage("VALIDATING");
    if (!dashPlayinfo(playinfo)) throw errorWithClass(playinfo?.message || "新视频没有 DASH 播放清单", "PLAYINFO_EMPTY");
    return Object.freeze({ playinfo, cid, canonicalBvid, canonicalAid, resolverType: "ugc-view-playurl" });
  }

  async function runMissingPlayerBootstrap(options = {}) {
    const identity = options.identity;
    const mode = MODES.has(options.regionMode) ? options.regionMode : "off";
    const setState = typeof options.onState === "function" ? options.onState : () => {};
    if (mode === "off") { setState("OFF"); return { state: "OFF" }; }
    if (options.playerAvailable) { setState("UNVERIFIED"); return { state: "NATIVE_FLOW" }; }
    if (identity?.family === "pgc") { setState("UNSUPPORTED_PGC"); return { state: "UNSUPPORTED_PGC" }; }
    if (!isUgcIdentity(identity)) { setState("INVALID_IDENTITY"); return { state: "INVALID_IDENTITY" }; }

    setState("DISCOVERING");
    const current = () => options.signal?.aborted !== true && (typeof options.isCurrent !== "function" || options.isCurrent());
    if (!current()) return { state: "STALE" };
    try {
      const result = await options.resolvePlayinfo(identity, {
        signal: options.signal,
        onStage(stage) {
          if (stage === "RESOLVING_METADATA" || stage === "FETCHING_PLAYINFO" || stage === "VALIDATING") setState(stage);
        }
      });
      if (!current()) return { state: "STALE" };
      setState("VALIDATING");
      if (!dashPlayinfo(result?.playinfo)) {
        const error = errorWithClass("PlayURL 沒有可播放 DASH representation", "PLAYINFO_EMPTY");
        setState("PLAYINFO_EMPTY", error);
        return { state: "PLAYINFO_EMPTY", errorClass: "PLAYINFO_EMPTY", error };
      }
      if (typeof options.onUnlocked === "function") await options.onUnlocked(result);
      if (!current()) return { state: "STALE" };
      setState("UNLOCKED");
      return { state: "UNLOCKED", result };
    } catch (error) {
      if (!current() || error?.name === "AbortError") return { state: "STALE" };
      const errorClass = classifyFailure(error);
      const state = FAILURE_STATES.has(errorClass) ? errorClass : "BOOTSTRAP_FAILED";
      setState(state, error);
      return { state, errorClass, error };
    }
  }

  root.__BTR_REGION_RESOLVER__ = Object.freeze({
    parseContentIdentity, semanticContentKey, classifyContentIdentityTransition,
    isUgcIdentity, classifyFailure, resolveUgcPlayinfo,
    runMissingPlayerBootstrap, isPlayablePlayinfo: dashPlayinfo
  });
})(globalThis);
