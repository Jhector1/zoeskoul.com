"use client";

import {useEffect,useRef,useState} from "react";
import type {ProjectFileFolder} from "@/lib/build/projectFileOrganizationContract";
import {listProjectFolders} from "./projectFileOrganizationClient";
import {ZoeFileGlyph} from "./ZoeFileAction";
import styles from "./ProjectMediaLibrary.module.css";

/** Destination navigation is independent of the underlying file list. */
export default function ProjectFileFolderPicker({projectId,sourceFolderId,busy,onCancel,onMove,excludedFolderIds=[]}:{projectId:string;sourceFolderId:string|null;excludedFolderIds?:readonly string[];busy:boolean;onCancel:()=>void;onMove:(folderId:string|null)=>void}){
  const [trail,setTrail]=useState<readonly ProjectFileFolder[]>([]);
  const parent=trail.at(-1)?.id??"";
  const [folders,setFolders]=useState<readonly ProjectFileFolder[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState<string|null>(null);
  const [reload,setReload]=useState(0);
  const request=useRef<AbortController|null>(null);
  const load=async (parentId:string,after:string|null)=>{
    request.current?.abort();const controller=new AbortController();request.current=controller;
    setLoading(true);setError(null);
    try{const page=await listProjectFolders(projectId,parentId,after,controller.signal);if(controller.signal.aborted)return;
      setFolders(previous=>after?[...previous,...page.folders.filter(folder=>!previous.some(old=>old.id===folder.id))]:page.folders);setCursor(page.nextCursor);
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"Unable to list folders.");}
    finally{if(request.current===controller){request.current=null;if(!controller.signal.aborted)setLoading(false);}}
  };
  useEffect(()=>{void load(parent,null);return ()=>request.current?.abort();},[projectId,parent,reload]);
  const navigate=(next:readonly ProjectFileFolder[])=>{request.current?.abort();setFolders([]);setCursor(null);setError(null);setLoading(true);setTrail(next);};
  return <div className={styles.popupBody}>
    <nav className={styles.breadcrumbs} aria-label="Destination folder"><button type="button" disabled={busy||!parent} onClick={()=>navigate([])}>Root</button>{trail.map((folder,i)=><span key={folder.id}><ZoeFileGlyph name="chevron"/><button type="button" disabled={busy||i===trail.length-1} onClick={()=>navigate(trail.slice(0,i+1))}>{folder.name}</button></span>)}</nav>
    <div className={styles.folderPickerList} aria-busy={loading}>
      {folders.map(folder=><button key={folder.id} type="button" className={styles.destinationFolder} disabled={busy||loading||excludedFolderIds.includes(folder.id)} onClick={()=>navigate([...trail,folder])}><ZoeFileGlyph name="folder"/><span>{folder.name}</span><ZoeFileGlyph name="chevron"/></button>)}
      {loading?<p className={styles.note} role="status">Loading folders…</p>:null}
      {!loading&&!error&&folders.length===0?<p className={styles.note}>No subfolders. You can select this location.</p>:null}
      {error?<><p className={styles.error} role="alert">{error}</p><button type="button" className={styles.button} disabled={busy||loading} onClick={()=>setReload(x=>x+1)}>Retry</button></>:null}
      {cursor&&!error?<button type="button" className={styles.button} disabled={busy||loading} onClick={()=>void load(parent,cursor)}>More folders</button>:null}
    </div>
    <div className={styles.popupFooter}><span className={styles.note}>{sourceFolderId===(parent||null)?"Current location":"Move to this folder"}</span><button type="button" className={styles.button} disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className={styles.primaryButton} disabled={busy||loading||!!error||sourceFolderId===(parent||null)} onClick={()=>onMove(parent||null)}>{busy?"Moving…":"Move here"}</button></div>
  </div>;
}
