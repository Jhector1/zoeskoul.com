"use client";
import {useEffect,useRef,useState} from "react";
import ZoeProjectPopup from "./ZoeProjectPopup";
import {BOUNDED_ORIGINAL_BYTES} from "@/lib/build/originalMultipartPolicy";
import {privateMediaPath,uploadPrivateProjectAsset,projectImageUploadMime,projectUploadKind,isOriginalOnlyImage,ZOE_IMAGE_ATTACHMENT_TYPES,type PrivateProjectMedia} from "./projectMediaClient";
import {changeProjectFileOrganization} from "./projectFileOrganizationClient";
import {isProjectAssetNameForMime,projectAssetDefaultName} from "@/lib/build/projectFileOrganizationContract";
import {ImageReplacementRequestError,listReplacementCandidates,listReplacementActivity,submitImageReplacement,readImageReplacementStatus,replacementMessage,ZOE_MEDIA_REPLACEMENT_SAVED,type ReplacementSelection,type ReplacementPage} from "./projectImageReplacementClient";
import {replacementMediaKind,type ImageReplacementCommand,type ImageReplacementStatus} from "@/lib/build/managedImageReplacementCommand";
import {ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";
import styles from "./ProjectMediaLibrary.module.css";
import {EditorMediaThumbnail,editorThumbnailPath} from "./EditorMediaThumbnail";
const pending=(s:ImageReplacementStatus)=>s.state==="queued"||s.state==="running";
function notify(projectId:string,s:ImageReplacementStatus){
 if(s.state!=="succeeded")return;
 window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
 window.dispatchEvent(new CustomEvent(ZOE_MEDIA_REPLACEMENT_SAVED,{detail:{buildProjectId:projectId,sourceVersion:s.sourceVersion}}));
}
/** Same picker, admission and status for Manage and Code. All bytes pass
 * through the existing private uploader; the command itself is IDs only. */
export default function ProjectImageReplacementPopup({projectId,selection,onDismiss,blocked=false,libraryAsset,libraryMultipart=false,onLibrarySaved}:{projectId:string;selection:ReplacementSelection;onDismiss:()=>void;blocked?:boolean;libraryAsset?:PrivateProjectMedia;libraryMultipart?:boolean;onLibrarySaved?:(message:string)=>void}){
 const [page,setPage]=useState<ReplacementPage|null>(null),[selected,setSelected]=useState<{id:string;name:string}|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null),[operation,setOperation]=useState<ImageReplacementStatus|null>(null);
 const [command,setCommand]=useState<ImageReplacementCommand|null>(null);
 const [choicesEpoch,setChoicesEpoch]=useState(0);
 const requestRef=useRef<AbortController|null>(null);
 const selectionRef=useRef(selection);
 const [libraryOnly,setLibraryOnly]=useState(Boolean(libraryAsset&&isOriginalOnlyImage(libraryAsset)));
 const [linkedUnavailable,setLinkedUnavailable]=useState(libraryOnly);
 const [libraryFile,setLibraryFile]=useState<File|null>(null);
 const switchToLibrary=()=>{setError(null);setSelected(null);setPage(null);setLibraryOnly(true);};
 useEffect(()=>{
  if(libraryOnly){requestRef.current=null;setBusy(false);return ()=>requestRef.current?.abort();}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  void listReplacementCandidates(projectId,selectionRef.current,null,c.signal).then(p=>{if(!c.signal.aborted)setPage(p);},e=>{if(c.signal.aborted)return;if(libraryAsset?.kind==="image"&&e instanceof ImageReplacementRequestError&&e.code==="MANAGED_REPLACEMENT_LINKS_UNAVAILABLE"){setLinkedUnavailable(true);switchToLibrary();return;}setError(e instanceof Error?e.message:"Unable to list replacement assets.");}).finally(()=>{if(!c.signal.aborted){setBusy(false);if(requestRef.current===c)requestRef.current=null;}});
  return ()=>{c.abort();requestRef.current?.abort();};
 },[projectId,libraryOnly,choicesEpoch]);
 useEffect(()=>{
  if(!operation||!pending(operation))return;
  const c=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
  const poll=async()=>{try{
   const next=await readImageReplacementStatus(projectId,operation.operationId,c.signal);if(c.signal.aborted)return;
   setError(null);setOperation(next);if(!pending(next)){notify(projectId,next);return;}
  }catch{if(!c.signal.aborted)setError("Status temporarily unavailable. The server retains the replacement request.");}
  if(!c.signal.aborted)timer=setTimeout(()=>void poll(),5000);};
  timer=setTimeout(()=>void poll(),3000);
  return ()=>{c.abort();if(timer)clearTimeout(timer);};
 // The operation ID and terminal state, not a new pending snapshot, own polling.
 },[projectId,operation?.operationId,operation?.state]);
 const more=async()=>{if(!page?.nextCursor||busy||command)return;
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const next=await listReplacementCandidates(projectId,{sourceAssetId:page.sourceAssetId,baseVersion:page.baseVersion},page.nextCursor,c.signal);if(c.signal.aborted)return;if(next.baseVersion!==page.baseVersion||next.sourceAssetId!==page.sourceAssetId)throw Error("The saved source changed. Reopen Replace.");setPage({...page,items:[...page.items,...next.items.filter(r=>!page.items.some(old=>old.id===r.id))],nextCursor:next.nextCursor});}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Unable to load more assets.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 const upload=async(file:File|undefined)=>{if(!file||!page||busy||command||blocked)return;if(file.size>BOUNDED_ORIGINAL_BYTES){setError("This original can be stored in Manage, but exceeds the current replacement processing envelope. Choose a smaller asset for replacement.");return;}if(!isProjectAssetNameForMime(file.name,page.mimeType)){setError("Choose an asset in the same format as the original.");return;}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const asset=await uploadPrivateProjectAsset(projectId,file,c.signal);if(c.signal.aborted)return;window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));if(asset.kind!==replacementMediaKind(page.mimeType)||asset.id===page.sourceAssetId||asset.trashedAt||asset.mimeType!==page.mimeType)throw Error("Choose a different active asset in the same format.");setSelected({id:asset.id,name:file.name});}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Upload could not be confirmed.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 const replaceLibrary=async()=>{
  if(!libraryAsset||libraryAsset.kind!=="image"||!libraryAsset.organization||!libraryFile||busy||blocked||requestRef.current)return;
  if(projectUploadKind(libraryFile)!=="image"||!projectImageUploadMime(libraryFile)){setError("Choose a PNG, JPEG or WebP image.");return;}
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{
   const sourceExpected=libraryAsset.organization;
   const asset=await uploadPrivateProjectAsset(projectId,libraryFile,c.signal,fetch,sourceExpected.folderId??undefined,undefined,libraryMultipart);
   if(c.signal.aborted)return;
   window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
   if(asset.kind!=="image"||!asset.organization||asset.trashedAt||asset.organization.folderId!==sourceExpected.folderId)throw Error("The replacement is not an active image in this folder. Restore or move it here first.");
   if(asset.id===libraryAsset.id){onLibrarySaved?.("This image is already saved. No changes needed.");onDismiss();return;}
   await changeProjectFileOrganization(projectId,{action:"replaceLibraryImage",sourceAssetId:libraryAsset.id,replacementAssetId:asset.id,sourceExpected,replacementExpected:asset.organization},c.signal);
   if(c.signal.aborted)return;
   window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));
   onLibrarySaved?.("Image replaced. Previous image moved to Trash.");onDismiss();
  }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Replacement could not be confirmed. Refresh before retrying.");}
  finally{if(!c.signal.aborted){setBusy(false);if(requestRef.current===c)requestRef.current=null;}}
 };
 const submit=async()=>{if(!page||!selected||busy||operation||blocked)return;
  // Retain the operation identity across an ambiguous POST response.
  const next=command??{operationId:crypto.randomUUID(),baseVersion:page.baseVersion,sourceAssetId:page.sourceAssetId,replacementAssetId:selected.id};setCommand(next);
  const c=new AbortController();requestRef.current=c;setBusy(true);setError(null);
  try{const status=await submitImageReplacement(projectId,next,c.signal);if(c.signal.aborted)return;setOperation(status);notify(projectId,status);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId:projectId}}));}catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Admission could not be confirmed. Retry this same request.");}finally{if(!c.signal.aborted){setBusy(false);requestRef.current=null;}}};
 if(libraryOnly&&libraryAsset)return <ZoeProjectPopup open title="Replace image" onDismiss={onDismiss} busy={busy}>
  <div className={styles.popupBody}>
   <p>Replace <strong>{libraryAsset.organization?.displayName??projectAssetDefaultName(libraryAsset)}</strong> in Files.</p>
   <p className={styles.note}>The previous image moves to Trash. Saved source and published websites are unchanged. A different format keeps the name with the matching extension.</p>
   {!linkedUnavailable?<button type="button" className={styles.button} disabled={busy||blocked} onClick={()=>{setLibraryFile(null);setError(null);setLibraryOnly(false);}}>Replace in application instead</button>:null}
   <label className={styles.fieldLabel}>Choose new image<input type="file" accept={ZOE_IMAGE_ATTACHMENT_TYPES.join(",")} disabled={busy||blocked} onChange={event=>{setLibraryFile(event.target.files?.[0]??null);setError(null);}}/></label>
   {libraryFile?<p className={styles.note}>Selected: {libraryFile.name}</p>:null}
   {error?<p role="alert" className={styles.error}>{error}</p>:null}
   <div className={styles.popupFooter}><button type="button" className={styles.button} disabled={busy} onClick={onDismiss}>Cancel</button><button type="button" className={styles.primaryButton} disabled={busy||blocked||!libraryFile} onClick={()=>void replaceLibrary()}>{busy?"Replacing…":"Replace file"}</button></div>
  </div>
 </ZoeProjectPopup>;
 return <ZoeProjectPopup open title="Replace asset" onDismiss={onDismiss} busy={busy} wide>
  <div className={styles.popupBody}>
   {libraryAsset?.kind==="image"&&!busy&&!command&&!operation?<button type="button" className={styles.button} disabled={blocked} onClick={switchToLibrary}>Replace library file only</button>:null}
   {page?<><p>Replace <strong>{page.sourceName}</strong> in saved source version {page.baseVersion}.</p><p className={styles.note}>All verified references to this original will change together. The previous asset and published site are retained. The replacement will be saved only after verification.</p></>:null}
   {!operation&&page&&!command?<>
    <div className={styles.grid}>{page.items.map(item=><button key={item.id} type="button" className={styles.button} aria-pressed={selected?.id===item.id} disabled={busy||blocked} onClick={()=>setSelected(item)}>{replacementMediaKind(page.mimeType)==="image"?<EditorMediaThumbnail src={editorThumbnailPath(projectId,{assetId:item.id})} alt=""/>:null}<span className={styles.cardLabel} title={item.name}>{item.name}</span></button>)}</div>
    {!page.items.length?<p className={styles.note}>No compatible existing assets on this page.</p>:null}
    {page.nextCursor?<button type="button" className={styles.button} disabled={busy} onClick={()=>void more()}>Load more</button>:null}
    {page.canUpload?<label className={styles.fieldLabel}>Or upload a new asset<input type="file" accept={page.mimeType} disabled={busy||blocked} onChange={e=>{const file=e.target.files?.[0];e.target.value="";void upload(file);}}/></label>:null}
   </>:null}
   {selected&&!operation?<p>Selected: <strong>{selected.name}</strong></p>:null}
   {operation?<p role="status">{operation.state==="succeeded"?`Replacement saved as source version ${operation.sourceVersion}.` : operation.state==="failed"||operation.state==="canceled"?replacementMessage(operation.code):operation.state==="queued"?"Replacement queued. You can close this dialog.":"Verifying replacement. You can close this dialog."}</p>:null}
   {error?<p role="alert" className={styles.error}>{error}</p>:null}
   {libraryAsset&&operation?.state==="failed"&&operation.code==="MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED"?<button type="button" className={styles.button} disabled={busy||blocked} onClick={()=>{setOperation(null);setCommand(null);setPage(null);setSelected(null);setError(null);setChoicesEpoch(n=>n+1);}}>Refresh current replacement choices</button>:null}
   {blocked&&!operation?<p role="status">Finish or save current editor work before submitting the replacement.</p>:null}
   <div className={styles.popupFooter}><button type="button" className={styles.button} disabled={busy} onClick={onDismiss}>{operation?"Close":"Cancel"}</button>{!operation?<button type="button" className={styles.primaryButton} disabled={!selected||busy||blocked} onClick={()=>void submit()}>{busy?"Working…":command?"Retry same request":"Replace"}</button>:null}</div>
  </div>
 </ZoeProjectPopup>;
}
/** Durable activity is available even after closing the popup or refreshing.
 * It observes commands, never dispatches them. */
export function ProjectImageReplacementActivity({projectId}:{projectId:string}){
 const [rows,setRows]=useState<readonly ImageReplacementStatus[]>([]),[unavailable,setUnavailable]=useState(false);
 useEffect(()=>{
  const c=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;let reading=false;const notified=new Set<string>();
  const refresh=async()=>{if(c.signal.aborted||reading)return;reading=true;try{const next=await listReplacementActivity(projectId,c.signal);if(c.signal.aborted)return;setRows(next);setUnavailable(false);const fresh=next.filter(row=>row.state==="succeeded"&&!notified.has(row.operationId));for(const row of fresh)notified.add(row.operationId);if(fresh.length)notify(projectId,fresh.reduce((a,b)=>(a.sourceVersion??0)>(b.sourceVersion??0)?a:b));}catch{if(!c.signal.aborted)setUnavailable(true);}finally{reading=false;if(!c.signal.aborted)timer=setTimeout(()=>void refresh(),10000);}};
  const event=(e:Event)=>{if(e instanceof CustomEvent&&e.detail?.buildProjectId===projectId){if(timer)clearTimeout(timer);void refresh();}};
  window.addEventListener(ZOE_MEDIA_UPDATED,event);void refresh();return ()=>{c.abort();if(timer)clearTimeout(timer);window.removeEventListener(ZOE_MEDIA_UPDATED,event);};
 },[projectId]);
 if(!rows.length&&!unavailable)return null;
 return <div className={styles.popupBody} aria-label="Image replacement activity">{unavailable?<p className={styles.note}>Replacement activity temporarily unavailable.</p>:null}{rows.slice(0,5).map(row=><p className={styles.note} key={row.operationId}>{row.state==="succeeded"?`Image replaced · Version ${row.sourceVersion}`:row.state==="failed"||row.state==="canceled"?replacementMessage(row.code):row.state==="queued"?"Image replacement queued":"Image replacement verifying"}</p>)}</div>;
}
