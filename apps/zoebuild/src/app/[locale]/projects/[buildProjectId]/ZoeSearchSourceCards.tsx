"use client";
import {useState} from "react";
import type {ZoeSearchSourceCard} from "@/lib/build/zoeSearchSourceCards";
import {ZOE_SOURCE_THUMBNAIL_LIMIT} from "@/lib/build/zoeSearchSourceCards";
import styles from "./ZoeAssistantMessage.module.css";
function SourceThumbnail({src,onSettled}:{src?:string;onSettled:()=>void}){
 const [failed,setFailed]=useState(false);
 return <span className={styles.sourceThumbnail} aria-hidden="true">
  <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c-5 5-5 13 0 18m0-18c5 5 5 13 0 18"/></svg>
  {src&&!failed?<img src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onLoad={onSettled} onError={()=>{setFailed(true);onSettled();}}/>:null}
 </span>;
}
export default function ZoeSearchSourceCards({sources,projectId,turnId}:{sources:readonly ZoeSearchSourceCard[];projectId?:string;turnId?:string}){
 const [settled,setSettled]=useState<ReadonlySet<number>>(()=>new Set());
 const admission=Math.min(ZOE_SOURCE_THUMBNAIL_LIMIT,2+settled.size);
 return <section className={styles.sourceCards} aria-label="Web sources">
  <h4>Sources <span>{sources.length}</span></h4>
  <div className={styles.sourceList}>{sources.map(source=>{
   const src=projectId&&turnId&&source.number<=admission?`/api/build/projects/${encodeURIComponent(projectId)}/assistant/source-thumbnail/${encodeURIComponent(turnId)}/${source.number}`:undefined;
   return <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className={styles.sourceCard} title={source.title}>
    <SourceThumbnail key={src??source.url} src={src} onSettled={()=>setSettled(previous=>previous.has(source.number)?previous:new Set([...previous,source.number]))}/><span className={styles.sourceDetails}><span className={styles.sourceHost}>{source.hostname}</span><span className={styles.sourceTitle}>{source.title}</span></span>
    <span className={styles.sourceNumber} aria-label={`Source ${source.number}`}>{source.number}</span>
   </a>;
  })}</div>
 </section>;
}
