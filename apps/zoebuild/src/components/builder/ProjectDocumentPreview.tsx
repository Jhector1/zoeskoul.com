"use client";
import {useEffect,useState} from "react";
import {ZOE_DOCUMENT_MIME} from "@/lib/build/zoeDocumentFormat";
import {ZoeFileGlyph} from "./ZoeFileAction";
import ProjectPreviewLoading from "./ProjectPreviewLoading";
import styles from "./ProjectMediaLibrary.module.css";

export function canPreviewProjectDocument(mimeType:string){
  return mimeType===ZOE_DOCUMENT_MIME.pdf||mimeType===ZOE_DOCUMENT_MIME.docx;
}
type Preview={state:"loading"|"unavailable"|"no-text"}|{state:"text";text:string;truncated:boolean};

/** Shared by generated chat attachments and normal uploaded files.
 * Render extracted text, never active HTML/Office/PDF in the editor origin. */
export default function ProjectDocumentPreview(props:{previewPath:string;mimeType:string}){
  return props.mimeType===ZOE_DOCUMENT_MIME.pdf?<PdfPreview key={props.previewPath} previewPath={props.previewPath}/>:<DocumentTextPreview {...props}/>;
}
function PdfPreview({previewPath}:{previewPath:string}){
  const [page,setPage]=useState(1);
  const [status,setStatus]=useState<"loading"|"ready"|"unavailable">("loading");
  const [text,setText]=useState(false);
  if(text)return <><button type="button" className={styles.button} onClick={()=>{setStatus("loading");setText(false);}}>Page preview</button><DocumentTextPreview previewPath={previewPath} mimeType={ZOE_DOCUMENT_MIME.pdf}/></>;
  const move=(next:number)=>{setStatus("loading");setPage(next);};
  return <div className={styles.documentTextPreview}>
    <div className={styles.pdfNavigation}>
      <button type="button" className={styles.button} disabled={page===1||status==="loading"} onClick={()=>move(page-1)}>Previous</button>
      <span role="status">Page {page} {status==="loading"?"· Loading…":""}</span>
      <button type="button" className={styles.button} disabled={page===40||status!=="ready"} onClick={()=>move(page+1)}>Next</button>
      <button type="button" className={styles.button} onClick={()=>setText(true)}>Text view</button>
    </div>
    <ProjectPreviewLoading pending={status==="loading"} label="Loading PDF page…"/>
    {status==="unavailable"?<p className={styles.note} role="status">There may be no further page, or the preview is unavailable. Download the original for the complete PDF.</p>:null}
    <div className={styles.pdfPage} hidden={status==="unavailable"}>
      <img key={page} className={status==="loading"?styles.previewPendingImage:undefined} src={previewPath+"/document-preview?page="+page} alt={"PDF page "+page} onLoad={()=>setStatus("ready")} onError={()=>setStatus("unavailable")}/>
    </div>
    <p className={styles.note}>Preview up to 40 pages. Download for the complete PDF.</p>
  </div>;
}
function DocumentTextPreview({previewPath,mimeType}:{previewPath:string;mimeType:string}){
  const supported=canPreviewProjectDocument(mimeType);
  const [preview,setPreview]=useState<Preview>({state:"loading"});
  useEffect(()=>{
    if(!supported)return;
    const controller=new AbortController();
    setPreview({state:"loading"});
    void fetch(previewPath+"/document-preview",{cache:"no-store",signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error("preview");
      const data=await r.json();
      if(controller.signal.aborted)return;
      if(data.state==="text"&&typeof data.text==="string"&&typeof data.truncated==="boolean")setPreview({state:"text",text:data.text,truncated:data.truncated});
      else setPreview({state:data.state==="no-text"?"no-text":"unavailable"});
    }).catch(()=>{if(!controller.signal.aborted)setPreview({state:"unavailable"});});
    return ()=>controller.abort();
  },[previewPath,supported]);
  if(!supported)return <p className={styles.documentPreview}><ZoeFileGlyph name="file"/> Download the original file to open it.</p>;
  if(preview.state==="loading")return <ProjectPreviewLoading pending label="Loading document…"/>;
  if(preview.state!=="text")return <p role="status" className={styles.documentPreview}>{preview.state==="no-text"?"No selectable text was found.":"Document preview is unavailable."} Download the original to view it.</p>;
  return <div className={styles.documentTextPreview}>
    <p className={styles.note}>Text preview · {preview.truncated?"Partial document · ":""}Download for original formatting.</p>
    <article className={styles.documentText} aria-label="Document text">{preview.text}</article>
  </div>;
}
