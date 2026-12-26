"use client";
import {useEffect,useRef,useState} from "react";
import {subscribeEditorThumbnail} from "./editorMediaThumbnailRequest";
import {ZoeFileGlyph} from "./ZoeFileAction";
import styles from "./ProjectMediaLibrary.module.css";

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
    let objectUrl:string|undefined;
    const unsubscribe=subscribeEditorThumbnail(src,blob=>{
      objectUrl=URL.createObjectURL(blob);setUrl(objectUrl);
    });
    return ()=>{unsubscribe();if(objectUrl)URL.revokeObjectURL(objectUrl);};
  },[src,visible]);
  return <span ref={ref} className={compact?styles.thumbnailSlot:styles.thumbnailSlotLarge}>{visible&&url?<img src={url} className={compact?styles.smallThumbnail:styles.thumbnail} decoding="async" alt={alt} draggable={false} onError={()=>setUrl(null)}/>:<ZoeFileGlyph name="image"/>}</span>;
}
