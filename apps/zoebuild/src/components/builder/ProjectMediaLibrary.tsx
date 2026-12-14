"use client";

import {useCallback,useEffect,useRef,useState} from "react";
import {privateMediaPath,readPrivateProjectMediaPage,uploadPrivateProjectAsset,projectUploadKind,PROJECT_UPLOAD_ACCEPT,ZOE_IMAGE_ATTACHMENT_TYPES,type PrivateProjectMedia} from "./projectMediaClient";
import ShopifyMediaLibrary from "./ShopifyMediaLibrary";
import {listProjectFolders,changeProjectFileOrganization} from "./projectFileOrganizationClient";
import {isProjectFolderName,isProjectAssetNameForMime,projectAssetDefaultName,type ProjectFileFolder,type FileOrganization,type FileOrganizationCommand} from "@/lib/build/projectFileOrganizationContract";
import {SHOPIFY_PUBLISH_SHOP} from "@/lib/commerce/shopifyFilePublishContract";
import styles from "./ProjectMediaLibrary.module.css";
import {ZoeFileAction,ZoeFileDownload,ZoeFileGlyph} from "./ZoeFileAction";
import ZoeProjectPopup from "./ZoeProjectPopup";
import ProjectFileFolderPicker from "./ProjectFileFolderPicker";
import {formatNativeStorageBytes} from "@/lib/billing/nativeStorageDisplay";
import {ZOE_MEDIA_IMPORT,ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";

const SMALL_PREVIEW_BYTES=256*1024;

/** Project-owned images, shared by Code and ZoeAI chat. Never injects an R2/public URL. */
type Props={buildProjectId:string;context:"code"|"chat"|"manage"};
export default function ProjectMediaLibrary(props:Props){return <ProjectMediaLibraryBody key={props.buildProjectId} {...props}/>;}
function ProjectMediaLibraryBody({buildProjectId,context}:Props) {
  const inline=context==="manage";
  const [open,setOpen]=useState(inline);
  const [query,setQuery]=useState("");
  const [trash,setTrash]=useState(false);
  const [trail,setTrail]=useState<readonly ProjectFileFolder[]>([]);
  const parentId=trail.at(-1)?.id??"";
  const [folders,setFolders]=useState<readonly ProjectFileFolder[]>([]);
  const [folderCursor,setFolderCursor]=useState<string|null>(null);
  const [folderBusy,setFolderBusy]=useState(false);
  const [fileDialog,setFileDialog]=useState<
    | {type:"newFolder";name:string}
    | {type:"renameFolder";folder:ProjectFileFolder;name:string}
    | {type:"renameFile";asset:PrivateProjectMedia;name:string}
    | {type:"move";asset:PrivateProjectMedia;expected:FileOrganization}
    | {type:"preview";asset:PrivateProjectMedia}
    | {type:"trash";asset:PrivateProjectMedia;expected:FileOrganization}
    | {type:"deleteFolder";folder:ProjectFileFolder}
    | null>(null);
  const [previewFailed,setPreviewFailed]=useState(false);
  const [dialogError,setDialogError]=useState<string|null>(null);
  const dismissFileDialog=()=>{if(!organizationControl.current){setFileDialog(null);setDialogError(null);}};
  const [organizing,setOrganizing]=useState(false);
  const organizationControl=useRef<AbortController|null>(null);
  const folderEpoch=useRef(0);
  const label=(asset:PrivateProjectMedia)=>asset.organization?.displayName??projectAssetDefaultName(asset);
  const [kind,setKind]=useState<"all"|"image"|"video"|"file">("all");
  const [items,setItems]=useState<readonly PrivateProjectMedia[]>([]);
  const [tab,setTab]=useState<"project"|"shopify">("project");
  const [publishAsset,setPublishAsset]=useState<string|null>(null);
  const [publishShop,setPublishShop]=useState("");
  const [publishConfirmed,setPublishConfirmed]=useState(false);
  const [publishing,setPublishing]=useState(false);
  const [nextCursor,setNextCursor]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [status,setStatus]=useState<string|null>(null);
  const fileRef=useRef<HTMLInputElement>(null);
  const requestEpoch=useRef(0);
  const uploadControl=useRef<AbortController|null>(null);
  useEffect(()=>()=>{uploadControl.current?.abort();organizationControl.current?.abort();},[]);

  const load=useCallback(async (cursor:string|null,replace:boolean)=>{
    const epoch=++requestEpoch.current;
    setBusy(true);setError(null);
    try {
      const search=new URLSearchParams();if(inline){search.set("kind","all");if(trash)search.set("trash","1");else search.set("folder",parentId);}if(cursor)search.set("cursor",cursor);
      const endpoint=privateMediaPath(buildProjectId)+(search.size?`?${search}`:"");
      const response=await fetch(endpoint,{method:"GET",credentials:"same-origin",cache:"no-store"});
      if(!response.ok)throw new Error(response.status===401?"Sign in again to view project media.":"Project media is temporarily unavailable.");
      const page=readPrivateProjectMediaPage(await response.json(),buildProjectId);
      if(inline&&page.items.some(item=>!item.organization||Boolean(item.trashedAt)!==trash||(!trash&&item.organization.folderId!==(parentId||null))))throw Error("Folder changed. Refresh to continue.");
      if(requestEpoch.current!==epoch)return;
      setItems(previous=>replace?page.items:[...previous,...page.items.filter(i=>!previous.some(old=>old.id===i.id))]);
      setNextCursor(page.nextCursor);
    } catch(e) {
      if(requestEpoch.current===epoch)setError(e instanceof Error?e.message:"Unable to list project media.");
    } finally {if(requestEpoch.current===epoch)setBusy(false);}
  },[buildProjectId,inline,parentId,trash]);

  const loadFolders=useCallback(async(cursor:string|null,replace:boolean)=>{
    if(!inline||trash)return;
    const epoch=++folderEpoch.current;setFolderBusy(true);
    try{const page=await listProjectFolders(buildProjectId,parentId,cursor);if(folderEpoch.current!==epoch)return;setFolders(previous=>replace?page.folders:[...previous,...page.folders.filter(f=>!previous.some(old=>old.id===f.id))]);setFolderCursor(page.nextCursor);}
    catch(e){if(folderEpoch.current===epoch)setError(e instanceof Error?e.message:"Unable to list folders.");}
    finally{if(folderEpoch.current===epoch)setFolderBusy(false);}
  },[buildProjectId,inline,parentId,trash]);
  useEffect(()=>{
    if(!inline)return;setFolders([]);setFolderCursor(null);void loadFolders(null,true);
    return ()=>{folderEpoch.current++;};
  },[inline,loadFolders]);

  const navigate=(next:readonly ProjectFileFolder[])=>{if(organizing||uploading)return;requestEpoch.current++;folderEpoch.current++;setItems([]);setFolders([]);setNextCursor(null);setFolderCursor(null);setQuery("");setFileDialog(null);setDialogError(null);setTrash(false);setTrail(next);};
  const toggleTrash=()=>{if(organizing||uploading)return;requestEpoch.current++;folderEpoch.current++;setItems([]);setFolders([]);setNextCursor(null);setFolderCursor(null);setTrail([]);setFolderBusy(false);setFileDialog(null);setDialogError(null);setQuery("");setTrash(!trash);};
  const mutateOrganization=async(command:FileOrganizationCommand)=>{
    if(organizationControl.current)return;
    const controller=new AbortController();organizationControl.current=controller;setOrganizing(true);setStatus(null);setError(null);setDialogError(null);
    try{await changeProjectFileOrganization(buildProjectId,command,controller.signal);if(controller.signal.aborted)return;
      setStatus(command.action==="trashAsset"?"Moved to trash. Stored bytes and existing application references are retained.":command.action==="restoreAsset"?"File restored to its folder.":command.action==="deleteEmptyFolder"?"Empty folder removed.":"File organization saved.");setFileDialog(null);setDialogError(null);
      void loadFolders(null,true);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    }catch(e){if(!controller.signal.aborted){const message=e instanceof Error?e.message:"File operation could not be confirmed.";if(fileDialog)setDialogError(message);else setError(message);}}
    finally{if(organizationControl.current===controller)organizationControl.current=null;if(!controller.signal.aborted)setOrganizing(false);}
  };

  useEffect(()=>{
    if(!open){requestEpoch.current++;return;}
    setItems([]);setNextCursor(null);setStatus(null);
    void load(null,true);
    const refresh=(event:Event)=>{if(event instanceof CustomEvent&&event.detail?.buildProjectId===buildProjectId)void load(null,true);};
    window.addEventListener(ZOE_MEDIA_UPDATED,refresh);
    return ()=>{requestEpoch.current++;window.removeEventListener(ZOE_MEDIA_UPDATED,refresh);};
  },[open,buildProjectId,load]);

  const upload=async (file:File|undefined)=>{
    if(!file)return;
    setStatus(null);setError(null);
    if(uploadControl.current||organizing||trash)return;
    const uploadKind=projectUploadKind(file);
    if(!uploadKind||(!inline&&uploadKind!=="image")){
      setError(inline?"Choose a supported image, short MP4 video or document up to 20 MiB.":"Choose a PNG, JPEG or WebP image up to 20 MiB.");return;
    }
    const controller=new AbortController();uploadControl.current=controller;
    setUploading(true);
    try {
      const asset=await uploadPrivateProjectAsset(buildProjectId,file,controller.signal,fetch,parentId||undefined);
      setStatus(asset.trashedAt?"Identical upload already exists in Trash. Restore it there to reuse it.":parentId&&asset.organization?.folderId!==parentId?"Identical upload already exists in another folder. Its current location was preserved.":parentId?"File saved in this folder.":"File saved privately or an identical upload reused. Previously organized files retain their current location.");
      window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    } catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"File upload failed.");}
    finally {if(uploadControl.current===controller)uploadControl.current=null;if(!controller.signal.aborted)setUploading(false);if(fileRef.current)fileRef.current.value="";}
  };

  const publish=async()=>{
    if(!publishAsset||publishing||!publishConfirmed||!SHOPIFY_PUBLISH_SHOP.test(publishShop))return;
    setPublishing(true);setPublishConfirmed(false);setError(null);setStatus(null);
    try{const response=await fetch(`/api/build/projects/${encodeURIComponent(buildProjectId)}/commerce/providers/shopify/connection`,{method:"PATCH",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({method:"files.publish",shop:publishShop,confirmed:true,input:{assetId:publishAsset}})});const payload=await response.json();if(!response.ok||payload?.ok!==true){setError(payload?.code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?"Reconnect Shopify with Files publishing access.":`Upload not confirmed. Inspect Shopify Files before trying again; an earlier request may have completed.${typeof payload?.filename==="string"?` Search: ${payload.filename}`:""}${typeof payload?.operationId==="string"?` Receipt: ${payload.operationId}`:""}`);return;}setStatus(`Shopify file: ${payload.result.id} (${payload.result.status}). Search: ${payload.result.filename}. ${payload.replayed===true?"Previous receipt; check current status in Files.":"Check Files for readiness."} Receipt: ${payload.operationId}. Original retained privately.`);setPublishAsset(null);}
    catch{setError("Upload outcome unknown. Inspect Shopify Files before trying again.");}finally{setPublishing(false);}
  };
  const visible=items.filter(asset=>(kind==="all"||asset.kind===kind)&&`${inline?label(asset):asset.kind==="file"?asset.originalFileName:asset.altText??""} ${asset.altText??""} ${asset.id} ${asset.origin} ${asset.mimeType}`.toLowerCase().includes(query.trim().toLowerCase()));
  const content=<>
      {!inline?<div className={styles.toolbar} aria-label="Media source"><button type="button" className={styles.button} aria-pressed={tab==="project"} disabled={publishing} onClick={()=>setTab("project")}>Project media</button><button type="button" className={styles.button} aria-pressed={tab==="shopify"} disabled={publishing} onClick={()=>setTab("shopify")}>Shopify Files</button></div>:null}
      {tab==="shopify"?<ShopifyMediaLibrary key={buildProjectId} buildProjectId={buildProjectId}/>:<section className={inline?styles.inlinePanel:styles.panel} aria-label="Media saved to this project">
        <p className={styles.note}>{inline?"Private files · MP4 up to 11 seconds. Trash retains stored bytes and application references.":"View private media, or explicitly copy a PNG into the application. Use in app requires Save before preview updates; originals remain private in R2."}</p>
        <div className={styles.toolbar}>
          <input type="file" accept={inline?PROJECT_UPLOAD_ACCEPT:ZOE_IMAGE_ATTACHMENT_TYPES.join(",")} ref={fileRef} className={styles.input}
            aria-label={inline?"Choose project file":"Choose project image"} onChange={event=>{void upload(event.target.files?.[0]);}} />
          {inline?<>
            <ZoeFileAction label="Upload files" icon="upload" disabled={uploading||organizing||trash} onClick={()=>fileRef.current?.click()}>{uploading?"Uploading…":"Upload"}</ZoeFileAction>
            <ZoeFileAction label="New folder" icon="newFolder" disabled={organizing||uploading||trash} onClick={()=>{setDialogError(null);setFileDialog({type:"newFolder",name:""});}}/>
            <span className={styles.toolbarSpacer}/>
            <ZoeFileAction label={trash?"Back to files":"Trash"} icon={trash?"folder":"trash"} aria-pressed={trash} disabled={uploading||organizing} onClick={toggleTrash}/>
            <ZoeFileAction label="Refresh files" icon="refresh" disabled={busy||uploading||organizing||folderBusy} onClick={()=>{void load(null,true);void loadFolders(null,true);}}/>
          </>:<>
            <button type="button" className={styles.button} disabled={uploading} onClick={()=>fileRef.current?.click()}>{uploading?"Uploading…":"Upload image"}</button>
            <button type="button" className={styles.button} disabled={busy||uploading} onClick={()=>void load(null,true)}>Refresh</button>
          </>}
        </div>
        {inline&&!trash?<nav className={styles.breadcrumbs} aria-label="File folders"><button type="button" disabled={organizing||uploading||parentId===""} onClick={()=>navigate([])}>Root</button>{trail.map((folder,i)=><span key={folder.id}><ZoeFileGlyph name="chevron"/><button type="button" disabled={organizing||uploading||i===trail.length-1} onClick={()=>navigate(trail.slice(0,i+1))}>{folder.name}</button></span>)}</nav>:null}
        {inline&&trash?<p className={styles.note}>Trash — files still count toward storage and remain available to existing saved applications. Restore returns a file to its original folder.</p>:null}
        {inline?<div className={styles.filterRow}><input className={styles.search} aria-label="Search loaded files" placeholder="Search loaded files" value={query} onChange={e=>setQuery(e.target.value)}/><select className={styles.search} aria-label="File type" value={kind} onChange={e=>{const value=e.target.value;if(value==="all"||value==="image"||value==="video"||value==="file")setKind(value);}}><option value="all">All files</option><option value="image">Images</option><option value="video">Videos</option><option value="file">Documents & other files</option></select></div>:null}
        {inline&&!trash? <>
          {folders.filter(folder=>folder.name.toLowerCase().includes(query.trim().toLowerCase())).map(folder=><div key={folder.id} className={styles.fileRow}>
            <button type="button" className={styles.fileOpen} disabled={organizing||uploading} onClick={()=>navigate([...trail,folder])}><span className={styles.fileThumb}><ZoeFileGlyph name="folder"/></span><span className={styles.fileInfo}><span className={styles.cardLabel} title={folder.name}>{folder.name}</span><span className={styles.cardMeta}>Folder</span></span></button>
            <div className={styles.rowActions}><ZoeFileAction label={`Rename folder ${folder.name}`} tip="Rename folder" icon="rename" disabled={organizing||uploading} onClick={()=>{setDialogError(null);setFileDialog({type:"renameFolder",folder,name:folder.name});}}/><ZoeFileAction label={`Delete empty folder ${folder.name}`} tip="Delete empty folder" icon="trash" danger disabled={organizing||uploading} onClick={()=>{setDialogError(null);setFileDialog({type:"deleteFolder",folder});}}/></div>
          </div>)}
          {folderBusy?<p className={styles.note}>Loading folders…</p>:null}{folderCursor?<button type="button" className={styles.button} disabled={folderBusy||organizing} onClick={()=>void loadFolders(folderCursor,false)}>More folders</button>:null}
        </>:null}
        {status?<p className={styles.status} role="status">{status}</p>:null}
        {error?<p className={styles.error} role="alert">{error}</p>:null}
        {busy&&items.length===0?<p className={styles.status} role="status">Loading media…</p>:null}
        {!busy&&!folderBusy&&items.length===0&&folders.length===0&&!error?<p className={styles.note}>{inline?(trash?"Trash is empty.":"No files or folders in this location."):"No media saved to this project yet."}</p>:null}
        {visible.length===0&&items.length>0?<p className={styles.note}>No matching files on loaded pages.</p>:null}
        {visible.length>0?<div className={inline?styles.fileList:styles.grid}>
          {visible.map(asset=><div key={asset.id} className={inline?styles.fileRow:styles.card}>
            {inline?<>
              <button type="button" className={styles.fileOpen} disabled={organizing||uploading} aria-label={`Open ${label(asset)}`} onClick={()=>{setPreviewFailed(false);setDialogError(null);setFileDialog({type:"preview",asset});}}>
                <span className={styles.fileThumb}>{asset.kind==="image"&&asset.byteLength<=SMALL_PREVIEW_BYTES?<img className={styles.smallThumbnail} src={asset.previewPath} alt="" loading="lazy"/>:<ZoeFileGlyph name={asset.kind==="file"?"file":asset.kind}/>}</span>
                <span className={styles.fileInfo}><span className={styles.cardLabel} title={label(asset)}>{label(asset)}</span><span className={styles.cardMeta}>{asset.origin} · {formatNativeStorageBytes(String(asset.byteLength))}</span></span>
              </button>
              <div className={styles.rowActions}>
                <ZoeFileDownload href={`${asset.previewPath}?download=1`} label={`Download ${label(asset)}`}/>
                {trash?<ZoeFileAction label={`Restore ${label(asset)}`} tip="Restore" icon="restore" disabled={!asset.organization||!asset.trashedAt||organizing||uploading} onClick={()=>{if(asset.organization&&asset.trashedAt)void mutateOrganization({action:"restoreAsset",assetId:asset.id,expected:asset.organization,trashedAt:asset.trashedAt});}}/>:<>
                  <ZoeFileAction label={`Rename ${label(asset)}`} tip="Rename" icon="rename" disabled={!asset.organization||organizing||uploading} onClick={()=>{setDialogError(null);setFileDialog({type:"renameFile",asset,name:label(asset)});}}/>
                  <ZoeFileAction label={`Move ${label(asset)}`} tip="Move" icon="move" disabled={!asset.organization||organizing||uploading} onClick={()=>{if(asset.organization){setDialogError(null);setFileDialog({type:"move",asset,expected:asset.organization});}}}/>
                  <ZoeFileAction label={`Move ${label(asset)} to trash`} tip="Move to trash" icon="trash" danger disabled={!asset.organization||organizing||uploading} onClick={()=>{if(asset.organization){setDialogError(null);setFileDialog({type:"trash",asset,expected:asset.organization});}}}/>
                </>}
              </div>
            </>:<>
              <a className={styles.button} href={asset.previewPath} target="_blank" rel="noopener noreferrer" aria-label={asset.kind==="file"?`Download ${asset.originalFileName}`:`Open private ${asset.kind} ${asset.id.slice(-8)}`}>
                {asset.kind==="image"&&asset.byteLength<=SMALL_PREVIEW_BYTES?<img className={styles.thumbnail} src={asset.previewPath} alt={asset.altText??"Project image"} loading="lazy"/>:<span className={styles.placeholder} aria-hidden="true">▧</span>}
                <span className={styles.cardLabel} title={asset.id}>{asset.kind==="file"?asset.originalFileName:asset.altText||asset.id.slice(-12)}</span><span className={styles.cardMeta}>{asset.origin} · {Math.ceil(asset.byteLength/1024)} KB</span>
              </a>
              {asset.kind==="video"?<span className={styles.cardMeta}>{asset.origin==="uploaded"?"Uploaded video":"Generated video"}</span>:null}
            </>}
            {!inline&&asset.kind!=="file"&&asset.mimeType!=="image/avif"?<button type="button" className={styles.button} disabled={publishing} onClick={()=>{setPublishAsset(asset.id);setPublishConfirmed(false);setPublishShop("");setStatus(null);setError(null);}}>Publish to Shopify</button>:null}
            {!inline&&asset.kind==="image"&&asset.mimeType==="image/png" && asset.byteLength<=5*1024*1024 ? <div className={styles.toolbar}>
              <button type="button" className={styles.button} disabled={publishing} onClick={()=>{
                window.dispatchEvent(new CustomEvent(ZOE_MEDIA_IMPORT,{detail:{buildProjectId,assetId:asset.id,replaceSelected:false}}));
                closeLibrary();
              }}>Use in app</button>
              <button type="button" className={styles.button} disabled={publishing} onClick={()=>{
                window.dispatchEvent(new CustomEvent(ZOE_MEDIA_IMPORT,{detail:{buildProjectId,assetId:asset.id,replaceSelected:true}}));
                closeLibrary();
              }}>Replace selected app PNG</button>
            </div>:null}
          </div>)}
        </div>:null}
        {publishAsset?<div className={styles.card}><strong>Publish selected asset to Shopify Files</strong><code>{publishAsset}</code><label>Confirm actual store hostname <input value={publishShop} disabled={publishing} placeholder="your-store.myshopify.com" onChange={e=>{setPublishShop(e.target.value.trim().toLowerCase());setPublishConfirmed(false);}}/></label><label><input type="checkbox" checked={publishConfirmed} disabled={publishing} onChange={e=>setPublishConfirmed(e.target.checked)}/> I authorize copying this private media into this real Shopify store. It may become publicly accessible.</label><div className={styles.toolbar}><button type="button" className={styles.button} disabled={publishing||!publishConfirmed||!SHOPIFY_PUBLISH_SHOP.test(publishShop)} onClick={()=>void publish()}>{publishing?"Publishing…":"Publish selected asset"}</button><button type="button" className={styles.button} disabled={publishing} onClick={()=>{setPublishAsset(null);setPublishConfirmed(false);}}>Cancel</button></div></div>:null}
        {nextCursor?<button type="button" className={styles.button} disabled={busy}
          onClick={()=>void load(nextCursor,false)}>{busy?"Loading…":"Load more"}</button>:null}
      </section>}
  </>;
  const renameDialog=fileDialog?.type==="newFolder"||fileDialog?.type==="renameFolder"||fileDialog?.type==="renameFile"?fileDialog:null;
  const validName=renameDialog&&(renameDialog.type==="renameFile"?isProjectAssetNameForMime(renameDialog.name,renameDialog.asset.mimeType):isProjectFolderName(renameDialog.name));
  const submitName=()=>{if(!renameDialog||!validName)return;
    if(renameDialog.type==="newFolder")void mutateOrganization({action:"createFolder",parentId,name:renameDialog.name});
    else if(renameDialog.type==="renameFolder")void mutateOrganization({action:"renameFolder",expected:renameDialog.folder,name:renameDialog.name});
    else if(renameDialog.asset.organization)void mutateOrganization({action:"organizeAsset",assetId:renameDialog.asset.id,expected:renameDialog.asset.organization,next:{...renameDialog.asset.organization,displayName:renameDialog.name}});
  };
  const confirmDialog=fileDialog?.type==="trash"||fileDialog?.type==="deleteFolder"?fileDialog:null;
  const popupTitle=fileDialog?.type==="preview"?label(fileDialog.asset):fileDialog?.type==="move"?"Move file":fileDialog?.type==="newFolder"?"New folder":fileDialog?.type==="renameFolder"?"Rename folder":fileDialog?.type==="renameFile"?"Rename file":fileDialog?.type==="trash"?"Move to trash":"Delete empty folder";
  function closeLibrary(){setOpen(false);setPublishAsset(null);setPublishConfirmed(false);}
  return <div className={styles.root} data-zoebuild-project-media={context}>
    {inline?<>{content}
      {fileDialog?<ZoeProjectPopup open title={popupTitle} onDismiss={dismissFileDialog} busy={organizing} wide={fileDialog.type==="preview"&&fileDialog.asset.kind!=="file"}>
        {fileDialog.type==="preview"?<div className={styles.popupBody}>
          {fileDialog.asset.kind==="image"&&!previewFailed?<img className={styles.dialogImage} src={fileDialog.asset.previewPath} alt={fileDialog.asset.altText??label(fileDialog.asset)} onError={()=>setPreviewFailed(true)}/>:null}
          {fileDialog.asset.kind==="video"&&!previewFailed?<video className={styles.dialogImage} src={fileDialog.asset.previewPath} controls playsInline preload="metadata" onError={()=>setPreviewFailed(true)}/>:null}
          {previewFailed?<p className={styles.error} role="alert">Preview unavailable. You can try downloading the original.</p>:null}
          {fileDialog.asset.kind==="file"?<p className={styles.documentPreview}><ZoeFileGlyph name="file"/> Download the original document to open it securely.</p>:null}
          <div className={styles.popupFooter}><span className={styles.note}>{fileDialog.asset.mimeType} · {formatNativeStorageBytes(String(fileDialog.asset.byteLength))}</span><a className={styles.button} href={`${fileDialog.asset.previewPath}?download=1`} download>Download</a></div>
        </div>:null}
        {renameDialog?<form className={styles.popupBody} onSubmit={event=>{event.preventDefault();submitName();}}><label className={styles.fieldLabel}>{renameDialog.type==="renameFile"?"File name":"Folder name"}<input data-popup-initial-focus className={styles.search} maxLength={renameDialog.type==="renameFile"?240:80} value={renameDialog.name} disabled={organizing} onChange={event=>setFileDialog({...renameDialog,name:event.target.value})}/></label><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={organizing} onClick={dismissFileDialog}>Cancel</button><button type="submit" className={styles.primaryButton} disabled={organizing||!validName}>{organizing?"Saving…":renameDialog.type==="newFolder"?"Create folder":"Save name"}</button></div></form>:null}
        {fileDialog.type==="move"?<><p className={styles.moveName} title={label(fileDialog.asset)}>{label(fileDialog.asset)}</p><ProjectFileFolderPicker projectId={buildProjectId} sourceFolderId={fileDialog.expected.folderId} busy={organizing} onCancel={dismissFileDialog} onMove={folderId=>void mutateOrganization({action:"organizeAsset",assetId:fileDialog.asset.id,expected:fileDialog.expected,next:{...fileDialog.expected,folderId}})}/></>:null}
        {confirmDialog?<div className={styles.popupBody}><p>{confirmDialog.type==="trash"?`Move “${label(confirmDialog.asset)}” to Trash? Existing application references and storage usage are preserved.`:`Remove “${confirmDialog.folder.name}”? Only empty folders can be removed.`}</p><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={organizing} onClick={dismissFileDialog}>Cancel</button><button type="button" className={styles.button} disabled={organizing} onClick={()=>void mutateOrganization(confirmDialog.type==="trash"?{action:"trashAsset",assetId:confirmDialog.asset.id,expected:confirmDialog.expected}:{action:"deleteEmptyFolder",expected:confirmDialog.folder})}>{organizing?"Saving…":confirmDialog.type==="trash"?"Move to trash":"Delete folder"}</button></div></div>:null}
        {dialogError?<p className={styles.error} role="alert">{dialogError}</p>:null}
      </ZoeProjectPopup>:null}
    </>:<>
      <button type="button" className={styles.trigger} aria-haspopup="dialog"
        aria-label={context==="code"?"Open project image assets":"Open project images from ZoeAI chat"} onClick={()=>setOpen(true)}><span aria-hidden="true">▧</span> {context==="code"?"Assets":"Images"}</button>
      <ZoeProjectPopup open={open} title="Project media" onDismiss={closeLibrary} busy={publishing} wide>{content}</ZoeProjectPopup>
    </>}
  </div>;
}
