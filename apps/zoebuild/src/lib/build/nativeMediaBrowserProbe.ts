/** Operator-only browser decode probe. Not an editor or a public preview route. */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { access, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareDevelopmentPreviewBrowserResponse } from "./reactPreviewDevelopmentContentPolicy";

type MediaResponse={status:number;headers:Record<string,string>;bodyBase64:string};
type ProbeResult={opaque:boolean;images:number;videos:number;played:number};
const CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const EXT_MIME:Record<string,string>={png:"image/png",webp:"image/webp",jpg:"image/jpeg",jpeg:"image/jpeg",mp4:"video/mp4"};
function requireProbe(ok:unknown,code:string):asserts ok {if(!ok)throw Error(code);}

/** Chrome renders real verified Runner responses behind the existing response
 * policy in an opaque-origin fixture. Does not stand in for editor integration. */
export async function probeNativeMediaInChrome(media:ReadonlyMap<string,MediaResponse>) {
  requireProbe(process.platform==="darwin"&&process.env.NODE_ENV==="test"&&process.env.ZOEBUILD_PREVIEW_REHEARSAL==="1"&&process.env.ZOEBUILD_NATIVE_MEDIA_BROWSER_PROBE==="1","BROWSER_PROBE_NOT_AUTHORIZED");
  await access(CHROME,constants.X_OK);
  const items=[...media.entries()].map(([path,value],index)=>{
    const extension=path.split(".").at(-1)?.toLowerCase()??"";
    const mime=EXT_MIME[extension];
    requireProbe(Boolean(mime)&&value.status===200&&value.headers["content-type"]?.split(";")[0].trim()===mime,"BROWSER_MEDIA_MIME_MISMATCH");
    return {key:`asset-${index}.${extension}`,mime,value};
  });
  const videos=items.filter(x=>x.mime==="video/mp4").length;
  requireProbe(items.length===7&&videos===2,"BROWSER_MEDIA_INVENTORY_MISMATCH");
  const token=randomBytes(32).toString("hex");
  const base=`/probe/${token}/`;
  const parent=base+"parent";
  const resultPath=base+"result";
  const fixture=base+"fixture";
  const inventory=items.map(x=>({path:base+x.key,video:x.mime==="video/mp4"}));
  // Values are generated from a fixed filename pattern; no project HTML or JS
  // is injected. The iframe runs with exactly allow-scripts, no same-origin.
  const fixtureHtml=`<!doctype html><meta charset="utf-8"><style>img,video{display:block;width:240px;height:140px;object-fit:contain}</style><body><script>
  (async()=>{
    const report={opaque:false,images:0,videos:0,played:0};
    const deadline=(work)=>new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('timeout')),16000);Promise.resolve(work).then(v=>{clearTimeout(t);resolve(v)},e=>{clearTimeout(t);reject(e)})});
    try {
      let blocked=false;try{void parent.document.body}catch{blocked=true}
      report.opaque=blocked&&self.origin==='null';
      for(const item of ${JSON.stringify(inventory)}){
        if(!item.video){const img=document.createElement('img');document.body.append(img);img.src=item.path;await deadline(img.decode());if(!img.naturalWidth||!img.naturalHeight||!img.getBoundingClientRect().width)throw Error('image');report.images++;continue}
        const v=document.createElement('video');v.muted=true;v.defaultMuted=true;v.playsInline=true;v.preload='auto';document.body.append(v);v.src=item.path;
        await deadline(v.play());if(!v.videoWidth||!v.videoHeight||!v.getBoundingClientRect().width)throw Error('video');report.videos++;
        await deadline(new Promise((resolve,reject)=>{const started=performance.now();const poll=()=>{if(v.error)return reject(Error('media'));const frames=v.getVideoPlaybackQuality?.().totalVideoFrames??0;if(v.currentTime>=0.25&&frames>0)return resolve();if(performance.now()-started>12000)return reject(Error('no_frame'));setTimeout(poll,50)};poll()}));
        report.played++;v.pause();
      }
    }catch{}finally{parent.postMessage({kind:'native-media-probe',token:${JSON.stringify(token)},report},'*')}
  })();</script>`;
  const parentHtml=`<!doctype html><meta charset="utf-8"><body><script>
  const frame=document.createElement('iframe');frame.setAttribute('sandbox','allow-scripts');frame.style='width:900px;height:900px';
  addEventListener('message',event=>{if(event.source!==frame.contentWindow||event.origin!=='null'||event.data?.kind!=='native-media-probe'||event.data.token!==${JSON.stringify(token)})return;fetch(${JSON.stringify(resultPath)},{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(event.data.report)}).catch(()=>{})});
  frame.src=${JSON.stringify(fixture)};document.body.append(frame);
  </script>`;
  const profile=await mkdtemp(join(tmpdir(),"zoebuild-native-media-chrome-"));
  let child:ReturnType<typeof spawn>|undefined;
  let exited:Promise<unknown>|undefined;
  let settle!:(result:ProbeResult)=>void;
  let fail!:(error:Error)=>void;
  const result=new Promise<ProbeResult>((resolve,reject)=>{settle=resolve;fail=reject});
  // Install a rejection handler before launching processes; the awaited result
  // below still rejects on the original promise.
  void result.catch(()=>{});
  let origin="";
  const lookup=new Map(items.map(x=>[base+x.key,x.value]));
  const hits=new Set<string>();
  const server=createServer(async(req,res)=>{
    try{
      const url=req.url??"";
      if(req.headers.host!==origin.slice("http://".length)){res.writeHead(403).end();return}
      if(req.method==="GET"&&url===parent){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end(parentHtml);return}
      if(req.method==="POST"&&url===resultPath&&req.headers.origin===origin){
        const chunks:Buffer[]=[];let n=0;
        for await(const chunk of req){const b=Buffer.from(chunk);n+=b.length;if(n>1024){res.writeHead(413).end();return}chunks.push(b)}
        const v=JSON.parse(Buffer.concat(chunks).toString("utf8")) as ProbeResult;
        const complete=v.opaque===true&&v.images===items.length-videos&&v.videos===videos&&v.played===videos&&hits.size===items.length;
        if(!complete)console.log(JSON.stringify({browserProbePartial:true,opaque:v.opaque===true,images:Number.isInteger(v.images)?v.images:null,videos:Number.isInteger(v.videos)?v.videos:null,played:Number.isInteger(v.played)?v.played:null,servedNativeMedia:hits.size}));
        requireProbe(complete,"BROWSER_MEDIA_PLAYBACK_OR_SANDBOX_FAILED");
        res.writeHead(204).end();settle(v);return;
      }
      const method=req.method;
      if(method!=="GET"&&method!=="HEAD"){res.writeHead(405).end();return}
      const source=url===fixture?{status:200,headers:{"content-type":"text/html; charset=utf-8"},bodyBase64:Buffer.from(fixtureHtml).toString("base64")}:lookup.get(url);
      if(!source){res.writeHead(404).end();return}
      const response=prepareDevelopmentPreviewBrowserResponse(source,base,method);
      const bytes=Buffer.from(await response.arrayBuffer());
      if(method==="GET"&&lookup.has(url))hits.add(url);
      res.writeHead(response.status,{...Object.fromEntries(response.headers.entries()),"content-length":String(bytes.length)}).end(bytes);
    }catch{if(!res.headersSent)res.writeHead(500);res.end();fail(Error("BROWSER_PROBE_RESPONSE_FAILED"))}
  });
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    await new Promise<void>((resolve,reject)=>{server.once("error",reject);server.listen(0,"127.0.0.1",resolve)});
    const address=server.address();requireProbe(address&&typeof address!=="string","BROWSER_PROBE_BIND_FAILED");
    origin=`http://127.0.0.1:${address.port}`;
    child=spawn(CHROME,["--headless=new",`--user-data-dir=${profile}`,"--no-first-run","--no-default-browser-check","--disable-background-networking","--no-proxy-server","--disable-component-update","--disable-sync","--disable-extensions","--window-size=1000,1000",origin+parent],{stdio:"ignore"});
    exited=new Promise(resolve=>{child!.once("close",resolve);child!.once("error",()=>resolve(null))});
    child.once("error",()=>fail(Error("BROWSER_PROBE_CHROME_START_FAILED")));
    child.once("close",()=>fail(Error("BROWSER_PROBE_CHROME_EXITED")));
    timer=setTimeout(()=>{console.log("BROWSER_PROBE_TIMEOUT_MEDIA_SERVED="+hits.size);fail(Error("BROWSER_PROBE_TIMEOUT"))},90000);
    const measured=await result;
    console.log(JSON.stringify({opaqueOrigin:measured.opaque,decodedImages:measured.images,decodedVideos:measured.videos,playedVideos:measured.played,servedNativeMedia: hits.size}));
    console.log("NATIVE_MEDIA_CHROME_SANDBOX_PLAYBACK=PASS");
  }finally{
    if(timer)clearTimeout(timer);
    if(child&&child.exitCode===null&&child.signalCode===null){child.kill("SIGTERM");const forced=setTimeout(()=>child?.kill("SIGKILL"),5000);try{await exited}finally{clearTimeout(forced)}}
    server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));
    await rm(profile,{recursive:true,force:true,maxRetries:3,retryDelay:200});
  }
}
