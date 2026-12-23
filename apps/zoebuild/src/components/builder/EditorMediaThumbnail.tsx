"use client";
import {useEffect,useRef,useState} from "react";
import {ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application/project-file-types";
import {ZoeFileGlyph} from "./ZoeFileAction";
import styles from "./ProjectMediaLibrary.module.css";

// A single browser fetch lane: no parallel original-sized allocations or
// request burst on a long gallery. Unmounted/offscreen jobs are cancellable.
let thumbnailTail:Promise<unknown>=Promise.resolve();
function schedule(task:()=>Promise<void>){const result=thumbnailTail.then(task);thumbnailTail=result.catch(()=>undefined);return result;}
export function editorThumbnailPath(projectId:string,selection:{assetId:string}|{sourceVersion:number;nodeId:string}){
  const query=new URLSearchParams("assetId" in selection?{assetId:selection.assetId}:{sourceVersion:String(selection.sourceVersion),nodeId:selection.nodeId});
  return `/api/build/projects/${encodeURIComponent(projectId)}/media/thumbnail?${query}`;
}
export function EditorMediaThumbnail({src,compact=false,alt=""}:{src:string;compact?:boolean;alt?:string}){
  const ref=useRef<HTMLSpanElement>(null);
  const [url,setUrl]=useState<string|null>(null);
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    if(typeof IntersectionObserver==="undefined"){setVisible(true);return;}
    const observer=new IntersectionObserver(entries=>setVisible(entries.some(entry=>entry.isIntersecting)),{rootMargin:"120px"});
    if(ref.current)observer.observe(ref.current);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    setUrl(null);
    if(!visible)return;
    const controller=new AbortController();let objectUrl:string|undefined;
    void schedule(async()=>{
      if(controller.signal.aborted)return;
      const timeout=window.setTimeout(()=>controller.abort(),35_000);
      try{
        const response=await fetch(src,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        const size=Number(response.headers.get("content-length"));
        if(!response.ok||response.headers.get("content-type")?.split(";")[0]!=="image/webp"||!Number.isSafeInteger(size)||size<1||size>ZOEBUILD_MEDIA_LIMITS.thumbnailOutputBytes){await response.body?.cancel();return;}
        if(!response.body)return;
        const reader=response.body.getReader();const bytes=new Uint8Array(size);let offset=0;
        try{for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size){await reader.cancel();return;}bytes.set(value,offset);offset+=value.length;}}
        finally{reader.releaseLock();}
        if(controller.signal.aborted||offset!==size)return;
        const blob=new Blob([bytes],{type:"image/webp"});
        objectUrl=URL.createObjectURL(blob);setUrl(objectUrl);
      }catch{/* A missing derivative is an icon, never a fallback to the original. */}
      finally{window.clearTimeout(timeout);}
    });
    return ()=>{controller.abort();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[src,visible]);
  return <span ref={ref} className={compact?styles.thumbnailSlot:styles.thumbnailSlotLarge}>{visible&&url?<img src={url} className={compact?styles.smallThumbnail:styles.thumbnail} decoding="async" alt={alt} draggable={false} onError={()=>setUrl(null)}/>:<ZoeFileGlyph name="image"/>}</span>;
}
