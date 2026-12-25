"use strict";
// Offline smoke test of the exact NOVA distribution in Chrome. Use the upstream
// userscript fixture with fake manager storage, native core and media clock.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

(async () => {
  const { NOVA_VERSION, buildNovaUserscript } = await import("../scripts/nova/build.mjs");
  const bundle = fs.readFileSync(path.resolve(__dirname, "../dist/BTR-NOVA-" + NOVA_VERSION + ".user.js"),"utf8");
  assert.equal(bundle === buildNovaUserscript(), true, "rebuild dist first");
  const browser = await chromium.launch({ executablePath: process.env.BTR_CHROME_PATH || undefined, headless:true });
  try {
    const store = new Map(), errors = [];
    const page = await browser.newPage();
    page.setDefaultTimeout(7500);
    page.on("pageerror", error => errors.push(error.message));
    await page.exposeFunction("__gmCall", (op,key,value) => op==="get" ? store.get(key) : void store.set(key,value));
    const fixture = fs.readFileSync(path.resolve(__dirname,"userscript-test.html"),"utf8");
    let blankLoads = 0;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      const blank = url.pathname === "/bangumi/play/ep103";
      if (url.pathname === "/dev/userscript-test.html" || blank) {
        if (blank) blankLoads++;
        const episode = blank || url.searchParams.has("episode");
        const setup = `
    const video = document.querySelector("video");
    Object.defineProperties(video,{
      currentTime:{ value:43, writable:true, configurable:true },
      readyState:{ value:3, configurable:true }
    });
    if (${episode}) {
      history.replaceState(null, "", "/bangumi/play/${blank ? 'ep103' : 'ep101'}");
      if (${blank}) video.remove();
      const readyAt = performance.now()+3800;
      const fixtureFetch = window.fetch;
      window.episodeAttempts = 0;
      window.fetch = (input, init) => {
        if (String(input).includes("ep_id=102") && ++window.episodeAttempts === 1) {
          return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), {once:true}));
        }
        return fixtureFetch(input, init);
      };
      const compat = { supports:()=>performance.now()>=readyAt,
        createNativePlayer(options){return {...factory.createNativePlayer(options),nativeTransport:true};} };
      Object.defineProperty(window,"__BILI_NATIVE_RANGE_PLAYER_FACTORY__",{get:()=>compat,set(){}});
      window.addEventListener("message", e=>{
        const msg=e.data;
        if(msg?.direction!=="page-to-companion") return;
        window.postMessage({channel:msg.channel,direction:"companion-to-page",requestId:msg.requestId,
          status:{regionMode:"mainland",health:"unverified",availability:true,controlOwnership:"owned"}},location.origin);
      });
    }
    `;
        const html = fixture.replace("    for (const file of scripts", setup + "\n    for (const file of scripts");
        return route.fulfill({ contentType:"text/html;charset=utf-8", body:html });
      }
      if (url.pathname === "/dist/userscript-test.user.js") return route.fulfill({ contentType:"text/javascript", body:bundle });
      return route.abort();
    });
    async function load(episode=false) {
      await page.goto("https://www.bilibili.com/dev/userscript-test.html?mode=sandbox&gm=plain" + (episode?"&episode=1":""));
      await page.waitForFunction(() => window.__userscriptTest.calls.length);
      await page.evaluate(() => document.dispatchEvent(new CustomEvent("btr-userscript-open-settings")));
      await page.locator("#nova-start-zero").waitFor({state:"attached"});
    }
    const toggle = page.locator("#nova-start-zero");
    const position = () => page.locator("video").evaluate(v=>v.currentTime);
    await load();
    assert.equal(await toggle.isChecked(),false);
    assert.equal(await position(),43);
    await page.locator('label[for="nova-start-zero"]').click();
    await page.waitForFunction(()=>__biliThreadRipperDebug.getSettings().startFromZero === true);
    assert.equal(await position(),43);
    await load();
    assert.equal(await toggle.isChecked(),true);
    assert.equal(await position(),0);
    assert.equal(await page.evaluate(()=>__userscriptTest.calls[0].options.initialTime),0);
    await page.evaluate(()=>{
      const video=document.querySelector("video");
      video.currentTime=43;
      video.dispatchEvent(new Event("seeking"));
    });
    assert.equal(await position(),0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("ArrowRight");
    await page.evaluate(()=>{
      const video=document.querySelector("video");
      video.currentTime=90;
      video.dispatchEvent(new Event("seeking"));
    });
    assert.equal(await position(),90);
    console.log("PASS from start switch, persistence, handoff, delayed 00:43 resume, user seek");
    await load(true);
    assert.equal(await position(),0);
    assert.equal(await page.evaluate(()=>__userscriptTest.calls[0].options.identity.epId),101);
    assert.match(await page.locator("#region-status").innerText(),/大陸/);
    await page.evaluate(()=>{
      history.pushState(null,"","/bangumi/play/ep102");
      const video=document.querySelector("video");
      video.currentTime=43;
      video.dispatchEvent(new Event("loadedmetadata"));
    });
    assert.equal(await position(),0);
    await page.waitForFunction(()=>__userscriptTest.calls.some(call=>call.options.identity.epId===102), null, {timeout:14500});
    assert.equal(await page.evaluate(()=>window.episodeAttempts),2);
    assert.deepEqual(errors,[]);
    console.log("PASS mainland: delayed compatibility core, hung manifest retry, episode switch on same element");
    await page.goto("https://www.bilibili.com/bangumi/play/ep103");
    await page.waitForEvent("load", {timeout:23000});
    assert.equal(blankLoads,2);
    await page.waitForFunction(()=>window.__biliThreadRipperDebug);
    await page.evaluate(()=>document.dispatchEvent(new CustomEvent("btr-userscript-open-settings")));
    await page.locator("#region-status").filter({hasText:"仍未開始播放"}).waitFor({state:"attached",timeout:22000});
    assert.equal(blankLoads,2);
    assert.deepEqual(errors,[]);
    console.log("PASS missing player: one verified reload, further retries suppressed");
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
