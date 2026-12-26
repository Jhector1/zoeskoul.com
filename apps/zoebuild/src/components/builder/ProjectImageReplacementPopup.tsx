"use client";
import {useEffect,useRef,useState} from "react";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {createReplacementReadPoll} from "@/lib/build/projectImageReplacementPolling";
import ZoeProjectPopup from "./ZoeProjectPopup";
import {BOUNDED_ORIGINAL_BYTES} from "@/lib/build/originalMultipartPolicy";
import {privateMediaPath,uploadPrivateProjectAsset,projectImageUploadMime,projectUploadKind,ZOE_IMAGE_ATTACHMENT_TYPES,type PrivateProjectMedia} from "./projectMediaClient";
import {changeProjectFileOrganization} from "./projectFileOrganizationClient";
import {isProjectAssetNameForMime,projectAssetDefaultName} from "@/lib/build/projectFileOrganizationContract";
import {replacementNotifications,listReplacementCandidates,listReplacementActivity,submitImageReplacement,readImageReplacementStatus,replacementMessage,ZOE_MEDIA_REPLACEMENT_SAVED,type ReplacementSelection,type ReplacementPage} from "./projectImageReplacementClient";
import {replacementMediaKind,type ImageReplacementCommand,type ImageReplacementStatus} from "@/lib/build/managedImageReplacementCommand";
import {ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";
import styles from "./ProjectMediaLibrary.module.css";
import {EditorMediaThumbnail,editorThumbnailPath} from "./EditorMediaThumbnail";
const pending=(s:ImageReplacementStatus)=>s.state==="queued"||s.state==="running";
const isNewSuccess=replacementNotifications();
function notify(projectId:string,s:ImageReplacementStatus){
 if(!isNewSuccess(projectId,s))return;
 window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
 window.dispatchEvent(new CustomEvent(ZOE_MEDIA_REPLACEMENT_SAVED,{detail:{buildProjectId:projectId,sourceVersion:s.sourceVersion}}));
}
/** Same picker, admission and status for Manage and Code. All bytes pass
 * through the existing private uploader; the command itself is IDs only. */
export default function ProjectImageReplacementPopup({projectId,selection,onDismiss,blocked=false,libraryAsset,libraryMultipart=false,onLibrarySaved}:{projectId:string;selection:ReplacementSelection;onDismiss:()=>void;blocked?:boolean;libraryAsset?:PrivateProjectMedia;libraryMultipart?:boolean;onLibrarySaved?:(message:string)=>void}){
 const [page,setPage]=useState<ReplacementPage|null>(null),[selected,setSelected]=useState<{id:string;name:string}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[operation,setOperation]=useState<ImageReplacementStatus|null>(null);
 const [command,setCommand]=useState<ImageReplacementCommand|null>(null);
 const [filter,setFilter]=useState("");
 const [choicesEpoch,setChoicesEpoch]=useState(0);
 const matches=page?.items.filter(item=>item.name.toLowerCase().includes(filter.trim().toLowerCase()))??[];
 const statusWake=useRef<(()=>void)|null>(null);
 const requestRef=useRef<AbortController|null>(null);
 const selectionRef=useRef(selection);
 const libraryOnly=Boolean(libraryAsset);
 const [libraryFile,setLibraryFile]=useState<File|null>(null);
 useEffect(()=>{
  if(libraryOnly){requestRef.current=null;setBusy(false);return ()=>requestRef.current?.abort();}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  void listReplacementCandidates(projectId,selectionRef.current,null,c.signal).then(p=>{if(!c.signal.aborted)setPage(p);},e=>{if(c.signal.aborted)return;setError(e instanceof Error?e.message:"Unable to list replacement assets.");}).finally(()=>{if(!c.signal.aborted){setBusy(false);if(requestRef.current===c)requestRef.current=null;}});
  return ()=>{c.abort();requestRef.current?.abort();};
 },[projectId,libraryOnly,choicesEpoch]);
 useEffect(()=>{
  if(!operation||!pending(operation))return;
  const poll=createReplacementReadPoll({visible:()=>document.visibilityState==="visible",onFailure:()=>setError("Status temporarily unavailable. The server retains the replacement request."),
   read:async signal=>{const next=await readImageReplacementStatus(projectId,operation.operationId,signal);if(signal.aborted)return null;
    setError(null);setOperation(next);if(!pending(next)){notify(projectId,next);return null;}return timing.replacementRead.activeStatusMs;}});
  const wake=()=>poll.wake(true),visibility=()=>poll.visibilityChanged();statusWake.current=wake;
  document.addEventListener("visibilitychange",visibility);window.addEventListener("online",wake);window.addEventListener("focus",wake);
  poll.start(timing.replacementRead.initialStatusMs);
  return ()=>{poll.dispose();if(statusWake.current===wake)statusWake.current=null;document.removeEventListener("visibilitychange",visibility);window.removeEventListener("online",wake);window.removeEventListener("focus",wake);};
 // The operation ID and terminal state, not a new pending snapshot, own polling.
 },[projectId,operation?.operationId,operation?.state]);
 const more=async()=>{if(!page?.nextCursor||busy||command)return;
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const next=await listReplacementCandidates(projectId,{sourceAssetId:page.sourceAssetId,baseVersion:page.baseVersion},page.nextCursor,c.signal);if(c.signal.aborted)return;if(next.baseVersion!==page.baseVersion||next.sourceAssetId!==page.sourceAssetId)throw Error("The saved source changed. Reopen Replace.");setPage({...page,items:[...page.items,...next.items.filter(r=>!page.items.some(old=>old.id===r.id))],nextCursor:next.nextCursor});}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Unable to load more assets.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 const upload=async(file:File|undefined)=>{if(!file||!page||busy||command||blocked)return;if(file.size>BOUNDED_ORIGINAL_BYTES){setError("This original can be stored in Manage, but exceeds the current replacement processing envelope. Choose a smaller asset for replacement.");return;}if(!isProjectAssetNameForMime(file.name,page.mimeType)){setError("Choose an asset in the same format as the original.");return;}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const start=performance.now();const asset=await uploadPrivateProjectAsset(projectId,file,c.signal);performance.measure("zoebuild.replacement.upload",{start});if(c.signal.aborted)return;window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));if(asset.kind!==replacementMediaKind(page.mimeType)||asset.id===page.sourceAssetId||asset.trashedAt||asset.mimeType!==page.mimeType)throw Error("Choose a different active asset in the same format.");setSelected({id:asset.id,name:file.name});}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Upload could not be confirmed.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 const replaceLibrary=async()=>{
  if(!libraryAsset||!libraryAsset.organization||!libraryFile||busy||blocked||requestRef.current)return;
  if(projectUploadKind(libraryFile)!==libraryAsset.kind||(libraryAsset.kind==="image"?!projectImageUploadMime(libraryFile):!isProjectAssetNameForMime(libraryFile.name,libraryAsset.mimeType))){setError("Choose a supported replacement of the same file type.");return;}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{
   const sourceExpected=libraryAsset.organization;
   const asset=await uploadPrivateProjectAsset(projectId,libraryFile,c.signal,fetch,sourceExpected.folderId??undefined,undefined,libraryMultipart);
   if(c.signal.aborted)return;
   window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
   if(asset.kind!==libraryAsset.kind||(libraryAsset.kind!=="image"&&asset.mimeType!==libraryAsset.mimeType)||!asset.organization||asset.trashedAt||asset.organization.folderId!==sourceExpected.folderId)throw Error("The replacement is not an active file in this folder. Restore or move it here first.");
   if(asset.id===libraryAsset.id){onLibrarySaved?.("This file is already saved. No changes needed.");onDismiss();return;}
   await changeProjectFileOrganization(projectId,{action:libraryAsset.kind==="image"?"replaceLibraryImage":"replaceLibraryAsset",sourceAssetId:libraryAsset.id,replacementAssetId:asset.id,sourceExpected,replacementExpected:asset.organization},c.signal);
   if(c.signal.aborted)return;
   window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
   onLibrarySaved?.("File replaced. Previous file moved to Trash.");onDismiss();
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Replacement could not be confirmed. Refresh before retrying.");}
  finally{if(!c.signal.aborted){setBusy(false);if(requestRef.current===c)requestRef.current=null;}}
 };
 const submit=async()=>{if(!page||!selected||busy||operation||blocked||requestRef.current)return;
  // Retain the operation identity across an ambiguous POST response.
  const next=command??{operationId:crypto.randomUUID(),baseVersion:page.baseVersion,sourceAssetId:page.sourceAssetId,replacementAssetId:selected.id};setCommand(next);
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const status=await submitImageReplacement(projectId,next,c.signal);if(c.signal.aborted)return;setOperation(status);if(status.state==="succeeded")notify(projectId,status);else window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Admission could not be confirmed. Retry this same request.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 if(libraryOnly&&libraryAsset)return <ZoeProjectPopup open title="Replace file" onDismiss={onDismiss} busy={busy}>
  <div className={styles.popupBody}>
   <p>Replace <strong>{libraryAsset.organization?.displayName??projectAssetDefaultName(libraryAsset)}</strong> in Files.</p>
   <p className={styles.note}>The previous file moves to Trash. Saved source and published websites are unchanged. Images can use a different supported format.</p>
   <label className={styles.fieldLabel}>Choose replacement<input type="file" accept={libraryAsset.kind==="image"?ZOE_IMAGE_ATTACHMENT_TYPES.join(","):libraryAsset.mimeType} disabled={busy||blocked} onChange={event=>{setLibraryFile(event.target.files?.[0]??null);setError(null);}}/></label>
   {libraryFile?<p role="status">New file <strong>{libraryFile.name}</strong> · {Math.ceil(libraryFile.size/1024)} KiB</p>:null}
   {busy?<p role="status">Uploading and confirming the replacement…</p>:null}
   {error?<p role="alert" className={styles.error}>{error}</p>:null}
   <div className={styles.popupFooter}><button type="button" className={styles.button} disabled={busy} onClick={onDismiss}>Cancel</button><button type="button" className={styles.primaryButton} disabled={busy||blocked||!libraryFile} onClick={()=>void replaceLibrary()}>{busy?"Replacing…":"Replace file"}</button></div>
  </div>
 </ZoeProjectPopup>;
 return <ZoeProjectPopup open title="Replace asset" onDismiss={onDismiss} busy={busy} wide>
  <div className={styles.popupBody}>
   {!page&&busy?<p role="status">Checking saved references and compatible files…</p>:null}
   {!page&&error&&!busy?<button type="button" className={styles.button} onClick={()=>setChoicesEpoch(n=>n+1)}>Retry loading files</button>:null}
   {page?<><div className={styles.comparison}>
     <div><span>Current · revision {page.baseVersion}</span><strong>{page.sourceName}</strong></div>
     <div aria-live="polite"><span>Replacement · {page.mimeType}</span><strong>{selected?.name??"Choose a file"}</strong></div>
   </div><p className={styles.note}>All verified references to this original will change together. The previous asset and published site are retained. The replacement will be saved only after verification.</p></>:null}
   {!operation&&page&&!command?<>
    {page.canUpload?<label className={styles.fieldLabel}>Upload a {page.mimeType} file<input type="file" accept={page.mimeType} disabled={busy||blocked} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file);}}/></label>:null}
    {page.items.length>0?<label className={styles.fieldLabel}>Compatible files<input type="search" placeholder="Filter loaded files" value={filter} onChange={e=>setFilter(e.target.value)}/></label>:null}
    {busy?<p role="status">Preparing files…</p>:null}
    <div className={styles.grid}>{matches.map(item=><button key={item.id} type="button" className={styles.button} aria-pressed={selected?.id===item.id} disabled={busy||blocked} onClick={()=>setSelected(item)}>{replacementMediaKind(page.mimeType)==="image"?<EditorMediaThumbnail src={editorThumbnailPath(projectId,{assetId:item.id})} alt=""/>:null}<span className={styles.cardLabel} title={item.name}>{item.name}</span></button>)}</div>
    {!matches.length?<p className={styles.note}>{filter?"No loaded files match this filter.":"No compatible existing assets on this page."}</p>:null}
    {page.nextCursor?<button type="button" className={styles.button} disabled={busy} onClick={()=>void more()}>Load more</button>:null}
   </>:null}
   {operation?<p role="status">{operation.state==="succeeded"?`Replacement saved as source version ${operation.sourceVersion}.` : operation.state==="failed"||operation.state==="canceled"?replacementMessage(operation.code):operation.state==="queued"?(operation.code?"Verification will retry automatically. You can close this dialog.":"Replacement queued. You can close this dialog."):"Verifying replacement. You can close this dialog."}</p>:null}
   {error?<p role="alert" className={styles.error}>{error}</p>:null}
   {error&&operation&&pending(operation)?<button type="button" className={styles.button} onClick={()=>statusWake.current?.()}>Refresh replacement status</button>:null}
   {operation?.state==="failed"&&operation.code==="MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED"&&"sourceAssetId" in selection?<button type="button" className={styles.button} disabled={busy||blocked} onClick={()=>{selectionRef.current={sourceAssetId:operation.sourceAssetId};setOperation(null);setCommand(null);setFilter("");setPage(null);setSelected(null);setError(null);setChoicesEpoch(n=>n+1);}}>Refresh current replacement choices</button>:null}
   {blocked&&!operation?<p role="status">Finish or save current editor work before submitting the replacement.</p>:null}
   <div className={styles.popupFooter}><button type="button" className={styles.button} disabled={busy} onClick={onDismiss}>{operation?"Close":"Cancel"}</button>{!operation?<button type="button" className={styles.primaryButton} disabled={!selected||busy||blocked} onClick={()=>void submit()}>{busy?"Working…":command?"Retry same request":"Verify & replace"}</button>:null}</div>
  </div>
 </ZoeProjectPopup>;
}
/** Durable activity is available even after closing the popup or refreshing.
 * It observes commands, never dispatches them. */
export function ProjectImageReplacementActivity({projectId,sourceVersion}:{projectId:string;sourceVersion:number}){
 const [rows,setRows]=useState<readonly ImageReplacementStatus[]>([]),[unavailable,setUnavailable]=useState(false);
 const activityWake=useRef<(()=>void)|null>(null);
 useEffect(()=>{
  let baseline=sourceVersion;setRows([]);setUnavailable(false);
  const poll=createReplacementReadPoll({visible:()=>document.visibilityState==="visible",onFailure:()=>setUnavailable(true),
   read:async signal=>{const next=await listReplacementActivity(projectId,signal);if(signal.aborted)return null;
    setRows(next);setUnavailable(false);
    const newest=next.reduce<ImageReplacementStatus|null>((best,row)=>
      row.state==="succeeded"&&(row.sourceVersion??0)>(best?.sourceVersion??baseline)?row:best,null);
    if(newest?.sourceVersion){baseline=newest.sourceVersion;notify(projectId,newest);}
    return next.some(pending)?timing.replacementRead.activityMs:timing.replacementRead.idleActivityMs;}});
  const wake=()=>poll.wake(true),visibility=()=>poll.visibilityChanged();activityWake.current=wake;
  const event=(e:Event)=>{if(e instanceof CustomEvent&&e.detail?.buildProjectId===projectId)poll.wake();};
  window.addEventListener(ZOE_MEDIA_UPDATED,event);document.addEventListener("visibilitychange",visibility);window.addEventListener("online",wake);window.addEventListener("focus",wake);
  poll.start();return ()=>{poll.dispose();if(activityWake.current===wake)activityWake.current=null;window.removeEventListener(ZOE_MEDIA_UPDATED,event);document.removeEventListener("visibilitychange",visibility);window.removeEventListener("online",wake);window.removeEventListener("focus",wake);};
 },[projectId,sourceVersion]);
 if(!rows.length&&!unavailable)return null;
 return <div className={styles.popupBody} aria-label="File replacement activity">{unavailable?<p className={styles.note}>Replacement activity temporarily unavailable. <button type="button" className={styles.button} onClick={()=>activityWake.current?.()}>Refresh</button></p>:null}{rows.filter(pending).slice(0,5).map(row=><p className={styles.note} key={row.operationId}>{row.state==="queued"?"File replacement queued":"Verifying file replacement"}</p>)}
 {rows.some(row=>!pending(row))?<details><summary>Recent replacements</summary>{rows.filter(row=>!pending(row)).slice(0,5).map(row=><p className={styles.note} key={row.operationId}>{row.state==="succeeded"?`File replaced · Version ${row.sourceVersion}`:row.state==="failed"||row.state==="canceled"?replacementMessage(row.code):row.state==="queued"?"File replacement queued":"Verifying file replacement"}</p>)}</details>:null}</div>;
}
