"use client";
import {useEffect,useState} from "react";
import ZoeProjectPopup from "./ZoeProjectPopup";
import ProjectDocumentPreview,{canPreviewProjectDocument} from "./ProjectDocumentPreview";
import {ZoeFileGlyph,ZoeFileDownload} from "./ZoeFileAction";
import {ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";
import styles from "./ProjectMediaLibrary.module.css";

export default function ZoeGeneratedDocumentCard({projectId,name,mimeType,previewPath}:{projectId:string;name:string;mimeType:string;previewPath:string}){
  const [open,setOpen]=useState(false);
  useEffect(()=>{window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));},[projectId,previewPath]);
  const download=previewPath+"?download=1";
  return <>
    <div className={styles.generatedDocumentCard}>
      <ZoeFileGlyph name="file"/>
      <button type="button" className={styles.generatedDocumentName} onClick={()=>setOpen(true)} aria-label={"Open "+name}>{name}</button>
      <ZoeFileDownload href={download} label={"Download "+name}/>
    </div>
    {open?<ZoeProjectPopup open title={name} wide={canPreviewProjectDocument(mimeType)} onDismiss={()=>setOpen(false)}>
      <div className={styles.popupBody}><ProjectDocumentPreview previewPath={previewPath} mimeType={mimeType}/>
        <div className={styles.popupFooter}><a className={styles.button} href={download} download>Download</a></div>
      </div>
    </ZoeProjectPopup>:null}
  </>;
}
