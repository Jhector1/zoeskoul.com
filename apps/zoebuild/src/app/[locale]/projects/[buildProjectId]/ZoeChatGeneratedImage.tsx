"use client";

import {useState} from "react";
import ProjectImageViewer from "@/components/builder/ProjectImageViewer";
import styles from "./ZoeChatGeneratedImage.module.css";

/** The same owner-authorized image route serves the inline and enlarged views. */
export default function ZoeChatGeneratedImage({previewPath,origin="generated"}:{previewPath:string;origin?:"generated"|"uploaded"}) {
  const imageLabel=origin==="uploaded"?"Uploaded image":"Generated image";
  const projectImageLabel=origin==="uploaded"?"Uploaded project image":"Generated project image";
  const [opened,setOpened]=useState(false);
  const [failed,setFailed]=useState(false);
  const open=()=>setOpened(true);
  return <div className={styles.container}>
    {failed?<div className={styles.unavailable} role="status">
      Image preview unavailable. <button type="button" onClick={()=>setFailed(false)}>Retry preview</button>
    </div>:<button type="button" className={styles.thumbnail} onClick={open} aria-label={`Open ${imageLabel.toLowerCase()} in full-size viewer`} title={`Open ${imageLabel.toLowerCase()}`}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={previewPath} alt={projectImageLabel} loading="lazy" decoding="async" onError={()=>setFailed(true)}/>
      <span className={styles.expand} aria-hidden="true">↗</span>
    </button>}
    <ProjectImageViewer open={opened} title={imageLabel} previewPath={previewPath} altText={projectImageLabel} onDismiss={()=>setOpened(false)}/>
  </div>;
}
