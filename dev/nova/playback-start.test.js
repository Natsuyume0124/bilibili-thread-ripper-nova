"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNovaPlaybackStart } = require("../../src/nova/playback-start.js");

function fixture() {
  const handlers = {}, storage = new Map(), reports = [];
  const doc = { addEventListener(type, cb) { handlers[type] = cb; } };
  const f = { route: {key:"ep1:p1", epId:1}, time:1000000, mode:"mainland", reports, doc,
    settings:{ enabled:true, startFromZero:true }, reloads:0, video:null, storage };
  const root = { document:doc, sessionStorage:{ getItem:k=>storage.get(k), setItem:(k,v)=>storage.set(k,v) } };
  const region = { active:mode=>mode===f.mode, explain:msg=>{ f.note=msg; },
    report:msg=>reports.push(msg), refresh:async()=>true };
  f.visit = () => createNovaPlaybackStart({ root, region, identity:()=>f.route, settings:()=>f.settings,
    restricted:()=>!!f.restricted, now:()=>f.time, reload:()=>f.reloads++,
    container:()=>({querySelector:()=>f.video}) });
  f.start = f.visit();
  f.media = (time=43) => f.video = {tagName:"VIDEO", currentTime:time, readyState:3, paused:false};
  f.emit = (type, extras) => handlers[type]({type, target:f.video, ...extras});
  f.advance = async ms => { f.time+=ms; f.start.tick(); await Promise.resolve(); };
  return f;
}

test("zero applies to first handoff and late site history, not retakes or user seeks", async () => {
  const f=fixture();
  const v=f.media();
  f.start.tick();
  assert.equal(v.currentTime,0);
  assert.equal(f.start.firstHandoff("ep1:p1"),true);
  assert.equal(f.start.firstHandoff("ep1:p1"),false);
  v.currentTime=43;
  f.emit("seeking");
  assert.equal(v.currentTime,0);
  f.route={key:"ep2:p1",epId:2};
  f.emit("loadedmetadata");
  f.emit("keydown",{isTrusted:true,key:"ArrowRight"});
  v.currentTime=63;
  f.emit("seeking");
  assert.equal(v.currentTime,63);
  assert.equal(f.start.firstHandoff("ep2:p1"),false);
  f.route={key:"ep3:p1",epId:3};
  f.emit("loadedmetadata");
  assert.equal(v.currentTime,0);
  await f.advance(7000);
  v.currentTime=91;
  f.emit("seeking");
  assert.equal(v.currentTime,91);
});

test("toggle takes effect on next video or part; normal progress and pauses are preserved", async () => {
  const f=fixture();
  f.mode="off";
  f.route={key:"bv1:p1"};
  f.settings.startFromZero=false;
  const v=f.media();
  f.start.tick();
  f.settings.startFromZero=true;
  f.start.tick();
  assert.equal(v.currentTime,43);
  f.route={key:"bv1:p2"};
  v.paused=true;
  f.emit("loadedmetadata");
  assert.equal(v.currentTime,0);
  assert.equal(v.paused,true);
  v.currentTime=2;
  v.playbackRate=2;
  await f.advance(1000);
  assert.equal(v.currentTime,2);
  f.emit("pointerdown",{isTrusted:true,target:{closest:()=>true}});
  v.currentTime=52;
  f.emit("seeking");
  assert.equal(v.currentTime,52);
});

test("missing or frozen mainland player gets one bounded retry across a reload",async()=>{
  for(const present of [true,false]){
    const f=fixture();
    if(present) f.media(0);
    f.start.tick();
    await f.advance(14999);
    assert.equal(f.reloads,0);
    await f.advance(2);
    assert.equal(f.reloads,1);
    f.start=f.visit();
    f.start.tick();
    await f.advance(16000);
    await f.advance(180000);
    assert.equal(f.reloads,1);
    assert.deepEqual(f.reports,["degraded"]);
  }
});

test("visible progress ends startup monitoring even after subsequent pauses and stalls",async()=>{
  const f=fixture();
  const v=f.media(0);
  f.start.tick();
  v.currentTime=0.5;
  await f.advance(1000);
  await f.advance(16000);
  assert.deepEqual(f.reports,["healthy"]);
  assert.equal(f.reloads,0);
});

test("do not reload on hidden, protected, paused, disabled or unrelated pages",async()=>{
  for(const setup of [
    f=>{f.doc.hidden=true;}, f=>{f.restricted=true;}, f=>{f.media().paused=true;},
    f=>{f.settings.enabled=false;}, f=>{f.settings.episodeEnabled=false;},
    f=>{f.route={key:"bv1:p1"};}, f=>{f.mode="off";}, f=>{f.mode="hkmt";},
    f=>{f.storage.set=()=>{throw new Error("blocked");};}
  ]){
    const f=fixture();
    setup(f);
    f.start.tick();
    await f.advance(16000);
    assert.equal(f.reloads,0);
  }
});

test("a changed episode cancels a pending reload",async()=>{
  const f=fixture();
  f.start.tick();
  f.time+=16000;
  f.start.tick();
  f.route={key:"ep2:p1",epId:2};
  await Promise.resolve();
  assert.equal(f.reloads,0);
});
