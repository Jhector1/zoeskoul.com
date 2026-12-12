"use client";

import {useRef,useState} from "react";
import styles from "./ZoeChatGeneratedImage.module.css";

/** The same owner-authorized image route serves the inline and enlarged views. */
export default function ZoeChatGeneratedImage({previewPath,origin="generated"}:{previewPath:string;origin?:"generated"|"uploaded"}) {
  const imageLabel=origin==="uploaded"?"Uploaded image":"Generated image";
  const projectImageLabel=origin==="uploaded"?"Uploaded project image":"Generated project image";
  const dialog=useRef<HTMLDialogElement>(null);
  const [opened,setOpened]=useState(false);
  const [failed,setFailed]=useState(false);
  const [largeFailed,setLargeFailed]=useState(false);
  const open=()=>{
    const element=dialog.current;
    if(!element||element.open)return;
    element.showModal();
    setLargeFailed(false);
    setOpened(true);
  };
  return <div className={styles.container}>
    {failed?<div className={styles.unavailable} role="status">
      Image preview unavailable. <button type="button" onClick={()=>setFailed(false)}>Retry preview</button>
    </div>:<button type="button" className={styles.thumbnail} onClick={open} aria-label={`Open ${imageLabel.toLowerCase()} in full-size viewer`} title={`Open ${imageLabel.toLowerCase()}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={previewPath} alt={projectImageLabel} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
      <span className={styles.expand} aria-hidden="true">↗</span>
    </button>}
    <dialog ref={dialog} className={styles.dialog} aria-label={`${imageLabel} viewer`}
      onClose={()=>setOpened(false)} onClick={event=>{if(event.target===event.currentTarget)event.currentTarget.close();}}>
      <div className={styles.viewer}>
        <div className={styles.toolbar}>
          <span>{imageLabel}</span>
          <a href={previewPath} download style={{color:"inherit"}}>Download</a>
          <button type="button" onClick={()=>dialog.current?.close()} aria-label="Close image viewer">×</button>
        </div>
        {opened&&(largeFailed?<p role="status" className={styles.unavailable}>Full-size image unavailable. Close and reopen to retry.</p>:
          /* eslint-disable-next-line @next/next/no-img-element */
          <img className={styles.fullImage} src={previewPath} alt={`${projectImageLabel}, enlarged`} decoding="async" onError={()=>setLargeFailed(true)}/>)}
      </div>
    </dialog>
  </div>;
}
