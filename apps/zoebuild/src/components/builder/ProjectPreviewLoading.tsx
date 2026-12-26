"use client";
import {useEffect,useState} from "react";
import styles from "./ProjectMediaLibrary.module.css";

/** One status indicator for owner-authorized previews. Fast loads do not flash. */
export default function ProjectPreviewLoading({pending,label="Loading preview…"}:{pending:boolean;label?:string}){
  const [visible,setVisible]=useState(false);
  useEffect(()=>{
    setVisible(false);
    if(!pending)return;
    const timer=window.setTimeout(()=>setVisible(true),180);
    return ()=>window.clearTimeout(timer);
  },[pending]);
  if(!pending)return null;
  return <div className={styles.previewLoading} role="status" aria-live="polite" data-visible={visible}>
    <span className={styles.previewSpinner} aria-hidden="true"/><span>{label}</span>
  </div>;
}
