"use client";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application/project-file-types";
import {thumbnailRetryDelay} from "../../lib/build/projectThumbnailRetry";

// A single browser fetch lane: no parallel original-sized allocations or
// request burst on a long gallery. Unmounted/offscreen jobs are cancellable.
let thumbnailTail:Promise<unknown>=Promise.resolve();
function schedule(task:()=>Promise<void>){const result=thumbnailTail.then(task);thumbnailTail=result.catch(()=>undefined);return result;}
type Listener=(blob:Blob)=>void;
const requests=new Map<string,{listeners:Set<Listener>;cancel:()=>void}>();
// Share only in-flight work. Each visible consumer owns its own object URL.
// A backoff timer never occupies the serial decode/fetch lane.
export function subscribeEditorThumbnail(src:string,listener:Listener){
  let entry=requests.get(src);
  if(!entry){
    const listeners=new Set<Listener>();
    let attempt=0,timer:number|undefined,active:AbortController|undefined;
    const current={listeners,cancel:()=>{window.clearTimeout(timer);active?.abort();}};
    entry=current;
    requests.set(src,current);
    const run=()=>void schedule(async()=>{
      if(!listeners.size)return;
      attempt++;
      const controller=active=new AbortController();
      const timeout=window.setTimeout(()=>controller.abort(),35_000);
      let retry:number|null=null;
      try{
        const response=await fetch(src,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(!response.ok){retry=thumbnailRetryDelay(attempt,response.status);await response.body?.cancel();return;}
        const size=Number(response.headers.get("content-length"));
        if(response.headers.get("content-type")?.split(";")[0]!=="image/webp"||!Number.isSafeInteger(size)||size<1||size>ZOEBUILD_MEDIA_LIMITS.thumbnailOutputBytes){await response.body?.cancel();return;}
        if(!response.body)return;
        const reader=response.body.getReader();const bytes=new Uint8Array(size);let offset=0;
        try{for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size){await reader.cancel();return;}bytes.set(value,offset);offset+=value.length;}}
        finally{reader.releaseLock();}
        if(controller.signal.aborted||offset!==size)return;
        const blob=new Blob([bytes],{type:"image/webp"});
        for(const notify of listeners)notify(blob);
      }catch{retry=thumbnailRetryDelay(attempt,null);}
      finally{
        window.clearTimeout(timeout);
        if(listeners.size&&retry!==null)timer=window.setTimeout(run,retry);
        else if(requests.get(src)===current)requests.delete(src);
      }
    });
    run();
  }
  const subscribed=entry;
  subscribed.listeners.add(listener);
  return ()=>{
    subscribed.listeners.delete(listener);
    if(!subscribed.listeners.size&&requests.get(src)===subscribed){
      requests.delete(src);subscribed.cancel();
    }
  };
}
