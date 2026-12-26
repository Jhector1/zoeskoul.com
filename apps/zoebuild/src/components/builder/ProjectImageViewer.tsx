"use client";

import {useState} from "react";
import ZoeProjectPopup from "./ZoeProjectPopup";
import ProjectPreviewLoading from "./ProjectPreviewLoading";
import styles from "./ProjectMediaLibrary.module.css";

type Props={open:boolean;title:string;previewPath:string;altText?:string|null;details?:string;onDismiss:()=>void};
/** The one enlarged image viewer for retained files, chat and local attachments. */
export default function ProjectImageViewer(props:Props){
 return props.open?<ImageViewerBody key={props.previewPath} {...props}/>:null;
}
function ImageViewerBody({title,previewPath,altText,details,onDismiss}:Props){
 const [failed,setFailed]=useState(false);
 const [loaded,setLoaded]=useState(false);
 const downloadPath=previewPath.startsWith("blob:")?previewPath:`${previewPath}?download=1`;
 return <ZoeProjectPopup open title={title} onDismiss={onDismiss} wide>
   <div className={styles.popupBody}>
     <ProjectPreviewLoading pending={!loaded&&!failed} label="Loading image…"/>
     {failed?<p className={styles.error} role="alert">Preview unavailable. You can try downloading the original.</p>:<img className={`${styles.dialogImage} ${loaded?"":styles.previewPendingImage}`} src={previewPath} alt={altText??title} decoding="async" onLoad={()=>setLoaded(true)} onError={()=>setFailed(true)}/>}
     <div className={styles.popupFooter}>{details?<span className={styles.note}>{details}</span>:null}<a className={styles.button} href={downloadPath} download>Download</a></div>
   </div>
 </ZoeProjectPopup>;
}
