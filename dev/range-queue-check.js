"use strict";
// Manual check, about 30 s: several ranges started together share one link, as the player's
// look-ahead window does on a link slower than the video. Every range must finish: a range that
// is waiting in the queue, or downloading at full link speed, is not a failed range.
// 0.7.3 keeps BTR's per-request timeouts and does not adopt a range-wide wall-clock budget, which
// in this setup failed 2 of 7 ranges at 25 s and, through the player's fatal path, the playback.
// Usage: node dev/range-queue-check.js [srcDir] [ranges] [MiBPerRange] [KBps]
// Usage: node range-budget-sim.js <srcDir> <ranges> <MiBPerRange> <KBps>
const fs=require("fs"),path=require("path"),vm=require("vm");
const SRC=path.resolve(process.argv[2]||path.join(__dirname,"../src")),N=+(process.argv[3]||10),MIB=+(process.argv[4]||3),KBPS=+(process.argv[5]||1200);
const ctx=vm.createContext({URL,AbortController,DOMException,Response,ReadableStream,Headers,Uint8Array,Promise,setTimeout,clearTimeout,performance,console});
ctx.globalThis=ctx;
for(const f of ["range-core.js","cdn-resolver.js","idm-downloader.js"])vm.runInContext(fs.readFileSync(path.join(SRC,f),"utf8"),ctx,{filename:f});
const idm=ctx.__BILI_IDM_DOWNLOADER_FACTORY__;
const BW=KBPS*1024, CHUNK=64*1024, TOTAL=1<<30;
let linkFree=performance.now();
const hosts=["upos-sz-mirrorali.bilivideo.com","upos-sz-mirrorhw.bilivideo.com","upos-sz-mirrorcos.bilivideo.com"];
const urls=hosts.map(h=>`https://${h}/upgcxcode/00/00/1/1-1-30080.m4s?deadline=1&os=x`);
const nativeFetch=async(url,init)=>{
  const [,s,e]=/bytes=(\d+)-(\d+)/.exec(init.headers.Range).map(Number);
  let sent=s; const signal=init.signal;
  await new Promise(r=>setTimeout(r,40));
  const body=new ReadableStream({async pull(c){
    if(sent>e){c.close();return;}
    const n=Math.min(CHUNK,e-sent+1);
    linkFree=Math.max(linkFree,performance.now())+n*1000/BW;   // serialize bytes on one link
    await new Promise(r=>setTimeout(r,Math.max(0,linkFree-performance.now())));
    if(signal?.aborted){c.error(signal.reason);return;}
    c.enqueue(new Uint8Array(n)); sent+=n;
  }});
  return new Response(body,{status:206,headers:{"Content-Range":`bytes ${s}-${e}/${TOTAL}`}});
};
const resolver={urls:()=>urls,ordered:()=>urls,rescueCandidates:()=>urls.slice(1),rangeCandidates:()=>urls,allows:()=>true,success(){},failure(){},speed:()=>0};
const dl=idm.createDownloader({getSettings:()=>({concurrency:8}),nativeFetch});
const size=MIB*1024*1024, t0=performance.now();
Promise.all(Array.from({length:N},(_,i)=>{const start=i*size;
  return dl.downloadRange({start,end:start+size-1,length:size},resolver,{parallel:true,kind:"video"})
    .then(()=>({i,ok:true,s:((performance.now()-t0)/1000).toFixed(1)}),err=>({i,ok:false,s:((performance.now()-t0)/1000).toFixed(1),err:String(err?.message||err).slice(0,40)}));
})).then(r=>{const ok=r.filter(x=>x.ok).length;
  console.log(`${N}x${MIB}MiB @${KBPS}KB/s -> ok ${ok}/${N}, last done ${Math.max(...r.map(x=>+x.s))}s; fails: ${r.filter(x=>!x.ok).map(x=>`#${x.i}@${x.s}s ${x.err}`).join("; ")||"none"}`);
  process.exit(ok===N?0:1);});
