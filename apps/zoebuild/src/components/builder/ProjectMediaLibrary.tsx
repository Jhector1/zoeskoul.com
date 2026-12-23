"use client";

import type {ApplicationAssetFolder,ApplicationAssetMutation,ApplicationAssetSelection,ApplyApplicationAssetMutation} from "@/lib/build/applicationAssetMutation";
import {sourceMediaUrls,supportsSourceMediaDelivery} from "@/lib/build/sourceMediaDelivery";
import {requestSavedSourceDownload} from "@/lib/build/requestSavedSourceDownload";
import BinaryFileViewer from "@zoeskoul/learner-workspace/fullide/panes/BinaryFileViewer";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";

import {useCallback,useEffect,useRef,useState,type DragEvent} from "react";
import {createPortal} from "react-dom";
import {canCancelPendingProjectUpload,cancelMultipartProjectOriginal,purgeCompletedProjectOriginal,listPendingProjectUploads,type PendingProjectUpload,type ProjectUploadProgress} from "./projectMultipartClient";
import {privateMediaPath,readPrivateProjectMediaPage,uploadPrivateProjectAsset,projectUploadKind,isOriginalOnlyImage,PROJECT_UPLOAD_ACCEPT,ZOE_IMAGE_ATTACHMENT_TYPES,type PrivateProjectMedia} from "./projectMediaClient";
import ShopifyMediaLibrary from "./ShopifyMediaLibrary";
import {listProjectFolders,changeProjectFileOrganization} from "./projectFileOrganizationClient";
import {isProjectFolderName,isProjectAssetNameForMime,projectAssetDefaultName,type ProjectFileFolder,type TrashedProjectFileFolder,type FileOrganization,type FileOrganizationCommand,type SourceBackedFileInventory} from "@/lib/build/projectFileOrganizationContract";
import {SHOPIFY_PUBLISH_SHOP} from "@/lib/commerce/shopifyFilePublishContract";
import styles from "./ProjectMediaLibrary.module.css";
import {ZoeFileAction,ZoeFileDownload,ZoeFileGlyph} from "./ZoeFileAction";
import ZoeProjectPopup from "./ZoeProjectPopup";
import ProjectDocumentPreview,{canPreviewProjectDocument} from "./ProjectDocumentPreview";
import ProjectImageViewer from "./ProjectImageViewer";
import {supportsOriginalMediaReplacement} from "@/lib/build/managedImageReplacementCommand";
import ProjectImageReplacementPopup,{ProjectImageReplacementActivity} from "./ProjectImageReplacementPopup";
import ProjectFileFolderPicker from "./ProjectFileFolderPicker";
import {formatNativeStorageBytes} from "@/lib/billing/nativeStorageDisplay";
import {EditorMediaThumbnail,editorThumbnailPath} from "./EditorMediaThumbnail";
import {editorMediaPage} from "./editorMediaPage";
import {ZOE_MEDIA_IMPORT,ZOE_MEDIA_UPDATED} from "./useZoeProjectMediaExplorer";

/** Grid rows never decode or embed full-resolution originals. Existing ready
 * variants take precedence over the bounded disposable derivative endpoint. */
function ProjectImageThumbnail({asset,buildProjectId,compact=false}:{asset:PrivateProjectMedia;buildProjectId:string;compact?:boolean}){
  return <EditorMediaThumbnail src={asset.thumbnailPath??editorThumbnailPath(buildProjectId,{assetId:asset.id})} compact={compact} alt={compact?"":asset.altText??"Project image"}/>;
}

function MediaPageNavigation({label,page,onPage,disabled=false}:{label:string;page:ReturnType<typeof editorMediaPage>;onPage:(page:number)=>void;disabled?:boolean}){
 if(page.pages<=1)return null;
 return <nav className={styles.toolbar} aria-label={`${label} pages`}><button type="button" className={styles.button} disabled={disabled||page.page===0} onClick={()=>onPage(page.page-1)}>Previous</button><span className={styles.cardMeta} aria-live="polite">{page.start}–{page.end} of {page.total} loaded</span><button type="button" className={styles.button} disabled={disabled||page.page+1===page.pages} onClick={()=>onPage(page.page+1)}>Next</button></nav>;
}

/** Project-owned images, shared by Code and ZoeAI chat. Never injects an R2/public URL. */
type Props={buildProjectId:string;context:"code"|"chat"|"manage";replacementBlocked?:boolean;sourceVersion?:number;sourceActionsReady?:boolean;applicationFolders?:readonly ApplicationAssetFolder[];onApplicationAssetMutation?:ApplyApplicationAssetMutation;onOpenSourceFile?:(nodeId:string)=>void};
export default function ProjectMediaLibrary(props:Props){return <ProjectMediaLibraryBody key={props.buildProjectId} {...props}/>;}
function ProjectMediaLibraryBody({buildProjectId,context,replacementBlocked=false,sourceVersion,sourceActionsReady=false,applicationFolders=[],onApplicationAssetMutation,onOpenSourceFile}:Props) {
  const inline=context==="manage";
  const [open,setOpen]=useState(inline);
  const [replacementAsset,setReplacementAsset]=useState<PrivateProjectMedia|null>(null);
  const [sourceReplacement,setSourceReplacement]=useState<{nodeId:string;baseVersion:number}|null>(null);
  const [query,setQuery]=useState("");
  const [selectedIds,setSelectedIds]=useState<ReadonlySet<string>>(()=>new Set());
  const clearSelection=()=>setSelectedIds(new Set());
  const toggleSelected=(id:string)=>setSelectedIds(previous=>{const next=new Set(previous);if(next.has(id))next.delete(id);else next.add(id);return next;});
  const [trash,setTrash]=useState(false);
  const [folderDestinationOpen,setFolderDestinationOpen]=useState(false);
  const [trail,setTrail]=useState<readonly ProjectFileFolder[]>([]);
  const parentId=trail.at(-1)?.id??"";
  const [folders,setFolders]=useState<readonly (ProjectFileFolder|TrashedProjectFileFolder)[]>([]);
  const [folderCursor,setFolderCursor]=useState<string|null>(null);
  const [folderBusy,setFolderBusy]=useState(false);
  const [fileDialog,setFileDialog]=useState<
    | {type:"newFolder";name:string}
    | {type:"renameFolder";folder:ProjectFileFolder;name:string}
    | {type:"renameFile";asset:PrivateProjectMedia;name:string}
    | {type:"move";asset:PrivateProjectMedia;expected:FileOrganization}
    | {type:"bulkMove";assets:readonly PrivateProjectMedia[];folders:readonly ProjectFileFolder[];sourceFolderId:string|null}
    | {type:"bulkTrash";assets:readonly PrivateProjectMedia[];folders:readonly ProjectFileFolder[]}
    | {type:"preview";asset:PrivateProjectMedia}
    | {type:"trash";asset:PrivateProjectMedia;expected:FileOrganization}
    | {type:"purge";asset:PrivateProjectMedia}
    | {type:"deleteFolder";folder:ProjectFileFolder}
    | null>(null);
  const [previewFailed,setPreviewFailed]=useState(false);
  const dragging=useRef<{id:string;expected:FileOrganization}|null>(null);
  const [dropTarget,setDropTarget]=useState<string|null>(null);
  const [dialogError,setDialogError]=useState<string|null>(null);
  const dismissFileDialog=()=>{if(!organizationControl.current){setFileDialog(null);setDialogError(null);}};
  const [organizing,setOrganizing]=useState(false);
  const organizationControl=useRef<AbortController|null>(null);
  const folderEpoch=useRef(0);
  const label=(asset:PrivateProjectMedia)=>asset.organization?.displayName??projectAssetDefaultName(asset);
  const [kind,setKind]=useState<"all"|"image"|"video"|"file">("all");
  const [items,setItems]=useState<readonly PrivateProjectMedia[]>([]);
  const [sourceFiles,setSourceFiles]=useState<SourceBackedFileInventory|null>(null);
  const [sourcePage,setSourcePage]=useState(0);
  const [libraryPage,setLibraryPage]=useState(0);
  const [foldersPage,setFoldersPage]=useState(0);
  const [sourceSelected,setSourceSelected]=useState<ReadonlySet<string>>(()=>new Set());
  const [applicationFolder,setApplicationFolder]=useState<string>("");
  const [applicationDialog,setApplicationDialog]=useState<{action:"move"|"delete"|"rename"|"createFolder";version:number;files:readonly ApplicationAssetSelection[];folderId:string;name:string}|null>(null);
  const [applicationBusy,setApplicationBusy]=useState(false);
  const applicationBusyRef=useRef(false);
  const applicationDrag=useRef<{version:number;files:readonly ApplicationAssetSelection[]}|null>(null);
  const [sourcePreview,setSourcePreview]=useState<{nodeId:string;version:number}|null>(null);
  useEffect(()=>{setSourceSelected(new Set());setSourcePreview(null);setSourcePage(0);},[sourceFiles,query,kind,sourceVersion,parentId,trash,applicationFolder]);
  useEffect(()=>{setLibraryPage(0);setFoldersPage(0);},[query,kind,parentId,trash,sourceVersion,open]);
  const [tab,setTab]=useState<"project"|"shopify">("project");
  const [publishAsset,setPublishAsset]=useState<string|null>(null);
  const [publishShop,setPublishShop]=useState("");
  const [publishConfirmed,setPublishConfirmed]=useState(false);
  const [publishing,setPublishing]=useState(false);
  const [nextCursor,setNextCursor]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [uploading,setUploading]=useState(false);
  const [uploadProgress,setUploadProgress]=useState<ProjectUploadProgress|null>(null);
  const [uploadName,setUploadName]=useState<string|null>(null);
  const [uploadNotice,setUploadNotice]=useState<{kind:"success"|"error"|"paused";message:string}|null>(null);
  useEffect(()=>{if(uploading||uploadNotice?.kind!=="success")return;const timer=window.setTimeout(()=>{setUploadNotice(null);setUploadName(null);},6000);return ()=>window.clearTimeout(timer);},[uploading,uploadNotice]);
  const [multipartAvailable,setMultipartAvailable]=useState<boolean|null>(null);
  const [pendingUploads,setPendingUploads]=useState<readonly PendingProjectUpload[]>([]);
  const [pendingCursor,setPendingCursor]=useState<string|null>(null);
  const [pendingError,setPendingError]=useState<string|null>(null);
  const [pendingBusy,setPendingBusy]=useState(false);
  const [pendingCancel,setPendingCancel]=useState<PendingProjectUpload|null>(null);
  const pendingEpoch=useRef(0);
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
      if(replace){setSourceFiles(page.sourceFiles??null);setSourcePage(0);}
    } catch(e) {
      if(requestEpoch.current===epoch)setError(e instanceof Error?e.message:"Unable to list project media.");
    } finally {if(requestEpoch.current===epoch)setBusy(false);}
  },[buildProjectId,inline,parentId,trash]);

  const loadPending=useCallback(async(cursor:string|null)=>{
    if(!inline)return;
    const epoch=++pendingEpoch.current;setPendingBusy(true);setPendingError(null);
    try{
      const page=await listPendingProjectUploads(privateMediaPath(buildProjectId),cursor);
      if(pendingEpoch.current!==epoch)return;
      setMultipartAvailable(page!==null);
      setPendingUploads(previous=>cursor&&page?[...previous,...page.sessions.filter(row=>!previous.some(old=>old.assetId===row.assetId))]:page?.sessions??[]);
      setPendingCursor(page?.nextCursor??null);
    }catch(e){if(pendingEpoch.current===epoch){setMultipartAvailable(null);setPendingError(e instanceof Error?e.message:"Pending uploads are unavailable.");}}
    finally{if(pendingEpoch.current===epoch)setPendingBusy(false);}
  },[buildProjectId,inline]);
  useEffect(()=>{
    if(!inline||!open)return;
    void loadPending(null);
    const refresh=(event:Event)=>{if(event instanceof CustomEvent&&event.detail?.buildProjectId===buildProjectId)void loadPending(null);};
    window.addEventListener(ZOE_MEDIA_UPDATED,refresh);
    return ()=>{pendingEpoch.current++;window.removeEventListener(ZOE_MEDIA_UPDATED,refresh);};
  },[buildProjectId,inline,open,loadPending]);
  useEffect(()=>{
    if(!inline||!open||uploading||!pendingUploads.some(row=>row.phase==="canceling"||row.phase==="rejected"||row.phase==="purging"||row.phase==="completing"||row.phase==="verified"))return;
    const timer=window.setTimeout(()=>{window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));},5000);
    return ()=>window.clearTimeout(timer);
  },[inline,open,uploading,pendingUploads,buildProjectId]);
  const cancelPending=async(row:PendingProjectUpload)=>{
    if(uploadControl.current||organizing||!canCancelPendingProjectUpload(row.phase))return;
    const controller=new AbortController();uploadControl.current=controller;setUploading(true);setError(null);setStatus(null);setUploadName(row.name);setUploadProgress(null);setUploadNotice({kind:"paused",message:"Canceling upload…"});
    try{
      const phase=await cancelMultipartProjectOriginal(privateMediaPath(buildProjectId),row.assetId,fetch,controller.signal);
      if(controller.signal.aborted)return;
      setUploadNotice({kind:"paused",message:phase==="canceled"?"Upload canceled. Reserved storage released.":"Cancellation requested. Storage remains reserved until verified cleanup."});
      setPendingCancel(null);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    }catch(e){if(!controller.signal.aborted){setPendingCancel(null);setUploadNotice({kind:"error",message:e instanceof Error?e.message:"Cancellation not confirmed."});}}
    finally{if(uploadControl.current===controller){uploadControl.current=null;setUploading(false);void loadPending(null);}}
  };
  const loadFolders=useCallback(async(cursor:string|null,replace:boolean)=>{
    if(!inline)return;
    const epoch=++folderEpoch.current;setFolderBusy(true);
    try{const page=await listProjectFolders(buildProjectId,parentId,cursor,undefined,fetch,trash);if(folderEpoch.current!==epoch)return;setFolders(previous=>replace?page.folders:[...previous,...page.folders.filter(f=>!previous.some(old=>old.id===f.id))]);setFolderCursor(page.nextCursor);}
    catch(e){if(folderEpoch.current===epoch)setError(e instanceof Error?e.message:"Unable to list folders.");}
    finally{if(folderEpoch.current===epoch)setFolderBusy(false);}
  },[buildProjectId,inline,parentId,trash]);
  useEffect(()=>{
    if(!inline)return;setFolders([]);setFolderCursor(null);void loadFolders(null,true);
    return ()=>{folderEpoch.current++;};
  },[inline,loadFolders]);

  const navigate=(next:readonly ProjectFileFolder[])=>{if(organizing)return;requestEpoch.current++;folderEpoch.current++;setItems([]);setFolders([]);setNextCursor(null);setFolderCursor(null);setQuery("");clearSelection();setFileDialog(null);setDialogError(null);setTrash(false);setTrail(next);};
  const toggleTrash=()=>{if(organizing)return;requestEpoch.current++;folderEpoch.current++;setItems([]);setFolders([]);setNextCursor(null);setFolderCursor(null);setTrail([]);setFolderBusy(false);setFileDialog(null);setDialogError(null);setQuery("");clearSelection();setTrash(!trash);};
  const purgeAsset=async(asset:PrivateProjectMedia)=>{
    if(organizationControl.current||!asset.trashedAt)return;
    const controller=new AbortController();organizationControl.current=controller;setOrganizing(true);setDialogError(null);setStatus(null);
    try{const phase=await purgeCompletedProjectOriginal(privateMediaPath(buildProjectId),asset.id,asset.trashedAt,fetch,controller.signal);if(controller.signal.aborted)return;
      setStatus(phase==="purged"?"File permanently deleted. Storage released.":"Permanent deletion requested. Storage remains used until verified cleanup.");setFileDialog(null);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    }catch(e){if(!controller.signal.aborted)setDialogError(e instanceof Error?e.message:"Permanent deletion was not confirmed.");}
    finally{if(organizationControl.current===controller){organizationControl.current=null;setOrganizing(false);}}
  };
  const mutateOrganization=async(command:FileOrganizationCommand|FileOrganizationCommand[])=>{
    if(organizationControl.current)return;
    const controller=new AbortController();organizationControl.current=controller;setOrganizing(true);setStatus(null);setError(null);setDialogError(null);
    let completed=0;
    const commands=Array.isArray(command)?command:[command];
    try{for(const command of commands){await changeProjectFileOrganization(buildProjectId,command,controller.signal);completed++;}if(controller.signal.aborted)return;
      const first=commands[0]!;
      setStatus(commands.length>1?`${completed} items updated.`:first.action==="moveSelection"?`${first.folders.length+first.assets.length} items moved.`:(first.action==="trashAsset"||first.action==="trashSelection")?"Moved to trash. Stored bytes and existing application references are retained.":(first.action==="restoreAsset"||first.action==="restoreFolder")?"Restored to its original location.":first.action==="deleteEmptyFolder"?"Empty folder removed.":"File organization saved.");setFileDialog(null);setDialogError(null);clearSelection();
      void loadFolders(null,true);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    }catch(e){if(!controller.signal.aborted){const message=e instanceof Error?e.message:"File operation could not be confirmed.";if(commands.length>1){setFileDialog(null);clearSelection();setStatus(`${completed} of ${commands.length} files updated. ${message} Review remaining files before retrying.`);void loadFolders(null,true);window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));}
      else if(fileDialog)setDialogError(message);else setError(message);}}
    finally{if(organizationControl.current===controller)organizationControl.current=null;if(!controller.signal.aborted)setOrganizing(false);}
  };

  const clearDrag=()=>{dragging.current=null;setDropTarget(null);};
  const canDrop=(folderId:string|null)=>inline&&!trash&&!uploading&&!organizing&&!organizationControl.current&&!!dragging.current&&dragging.current.expected.folderId!==folderId;
  const dragOver=(event:DragEvent,folderId:string|null)=>{if(!canDrop(folderId))return;event.preventDefault();event.dataTransfer.dropEffect="move";setDropTarget(folderId??"");};
  const drop=(event:DragEvent,folderId:string|null)=>{if(!canDrop(folderId))return;event.preventDefault();event.stopPropagation();const source=dragging.current;clearDrag();if(source)void mutateOrganization({action:"organizeAsset",assetId:source.id,expected:source.expected,next:{...source.expected,folderId}});};
  useEffect(()=>{
    if(!open){requestEpoch.current++;return;}
    setItems([]);setSourceFiles(null);setSourcePage(0);setNextCursor(null);setStatus(null);
    void load(null,true);
    const refresh=(event:Event)=>{if(event instanceof CustomEvent&&event.detail?.buildProjectId===buildProjectId)void load(null,true);};
    window.addEventListener(ZOE_MEDIA_UPDATED,refresh);
    return ()=>{requestEpoch.current++;window.removeEventListener(ZOE_MEDIA_UPDATED,refresh);};
  },[open,buildProjectId,load,sourceVersion]);

  const upload=async (file:File|undefined)=>{
    if(!file)return;
    setStatus(null);setError(null);
    if(uploadControl.current||organizing||trash)return;
    if(inline&&multipartAvailable===null){setError("Upload availability is not confirmed. Refresh pending uploads.");return;}
    const uploadKind=projectUploadKind(file);
    if(!uploadKind||(!inline&&uploadKind!=="image")){
      setError(inline?"Choose a supported image, video, audio, font, icon or document.":"Choose a PNG, JPEG or WebP image.");return;
    }
    const controller=new AbortController();uploadControl.current=controller;
    setUploading(true);setUploadProgress(null);setUploadName(file.name);setUploadNotice(null);
    try {
      const asset=await uploadPrivateProjectAsset(buildProjectId,file,controller.signal,fetch,parentId||undefined,setUploadProgress,inline&&multipartAvailable===true);
      if(controller.signal.aborted)return;
      setUploadNotice({kind:asset.trashedAt?"paused":"success",message:asset.trashedAt?"Identical upload already exists in Trash. Restore it there to reuse it.":inline&&asset.organization&&asset.organization.folderId!==(parentId||null)?"Identical upload already exists in another folder. Its current location was preserved.":parentId?"File saved in this folder.":"File uploaded"});
      window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));
    } catch(e){if(!controller.signal.aborted)setUploadNotice({kind:"error",message:e instanceof Error?e.message:"File upload failed."});}
    finally {if(uploadControl.current===controller){uploadControl.current=null;setUploading(false);setUploadProgress(null);if(fileRef.current)fileRef.current.value="";void loadPending(null);}}
  };

  const publish=async()=>{
    if(!publishAsset||publishing||!publishConfirmed||!SHOPIFY_PUBLISH_SHOP.test(publishShop))return;
    setPublishing(true);setPublishConfirmed(false);setError(null);setStatus(null);
    try{const response=await fetch(`/api/build/projects/${encodeURIComponent(buildProjectId)}/commerce/providers/shopify/connection`,{method:"PATCH",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({method:"files.publish",shop:publishShop,confirmed:true,input:{assetId:publishAsset}})});const payload=await response.json();if(!response.ok||payload?.ok!==true){setError(payload?.code==="SHOPIFY_CONTENT_SCOPE_REQUIRED"?"Reconnect Shopify with Files publishing access.":`Upload not confirmed. Inspect Shopify Files before trying again; an earlier request may have completed.${typeof payload?.filename==="string"?` Search: ${payload.filename}`:""}${typeof payload?.operationId==="string"?` Receipt: ${payload.operationId}`:""}`);return;}setStatus(`Shopify file: ${payload.result.id} (${payload.result.status}). Search: ${payload.result.filename}. ${payload.replayed===true?"Previous receipt; check current status in Files.":"Check Files for readiness."} Receipt: ${payload.operationId}. Original retained privately.`);setPublishAsset(null);}
    catch{setError("Upload outcome unknown. Inspect Shopify Files before trying again.");}finally{setPublishing(false);}
  };
  const visibleSourceFiles=inline&&!trash&&!parentId?(sourceFiles?.files??[]).filter(file=>{
    const fileKind=file.mimeType.startsWith("image/")?"image":file.mimeType.startsWith("video/")?"video":"file";
    return (!applicationFolder||file.path.slice(0,file.path.lastIndexOf("/"))===applicationFolder)&&(kind==="all"||kind===fileKind)&&`${file.path} ${file.mimeType}`.toLowerCase().includes(query.trim().toLowerCase());
  }):[];
  const loadedSourceFiles=visibleSourceFiles;
  const sourceRows=editorMediaPage(loadedSourceFiles,sourcePage);
  const sourceSnapshotReady=sourceActionsReady&&!!sourceFiles&&sourceFiles.sourceVersion===sourceVersion;
  const sourceSelection=loadedSourceFiles.filter(file=>sourceSelected.has(file.nodeId));
  const sourceAllSelected=loadedSourceFiles.length>0&&sourceSelection.length===loadedSourceFiles.length;
  const applicationReady=sourceSnapshotReady&&!replacementBlocked&&!busy&&!uploading&&!organizing&&!applicationBusy&&!!onApplicationAssetMutation;
  const sourceSelectionMutable=sourceSelection.length>0&&sourceSelection.every(file=>file.path.startsWith("public/"));
  const openApplicationDialog=(action:"move"|"delete"|"rename"|"createFolder",files:readonly ApplicationAssetSelection[],folderId="")=>{
    if(!applicationReady||!sourceFiles)return;
    setApplicationDialog({action,files,version:sourceFiles.sourceVersion,folderId:folderId||applicationFolders.find(folder=>folder.path===applicationFolder)?.nodeId||applicationFolders[0]?.nodeId||"",name:action==="rename"?files[0]?.path.split("/").at(-1)??"":""});
  };
  const submitApplicationDialog=async()=>{
    const dialog=applicationDialog;
    if(!dialog||!applicationReady||!onApplicationAssetMutation||sourceFiles?.sourceVersion!==dialog.version||applicationBusyRef.current)return;
    const folder=applicationFolders.find(item=>item.nodeId===dialog.folderId);
    let command:ApplicationAssetMutation;
    if(dialog.action==="move"||dialog.action==="createFolder"){
      if(!folder){setError("Select an application folder.");return;}
      command=dialog.action==="move"?{action:"move",folder,files:dialog.files}:{action:"createFolder",folder,name:dialog.name.trim()};
    }else command=dialog.action==="rename"?{action:"rename",files:dialog.files,name:dialog.name.trim()}:{action:"delete",files:dialog.files};
    applicationBusyRef.current=true;setApplicationBusy(true);setError(null);setStatus(null);
    try{
      const saved=await onApplicationAssetMutation(dialog.version,command);
      setApplicationDialog(null);
      if(saved){setSourceSelected(new Set());setStatus("Application source saved. Earlier revisions retain their original files.");}
      else setError("Application changes were not confirmed. Open Code to inspect and save your preserved draft.");
    }catch(e){setApplicationDialog(null);setError(e instanceof Error?e.message:"Application operation failed.");}
    finally{applicationBusyRef.current=false;setApplicationBusy(false);}
  };
  const downloadSourceFiles=(files:readonly SourceBackedFileInventory["files"][number][])=>{
    try{
      if(!sourceSnapshotReady||!sourceFiles||!files.length)throw Error("Saved application source changed. Reload Code before downloading.");
      requestSavedSourceDownload(buildProjectId,sourceFiles.sourceVersion,{kind:"assets",nodeIds:files.map(file=>file.nodeId)});
    }catch(e){setError(e instanceof Error?e.message:"Source download failed.");}
  };
  const previewSourceFile=sourceSnapshotReady&&sourcePreview?.version===sourceFiles?.sourceVersion?sourceFiles?.files.find(file=>file.nodeId===sourcePreview?.nodeId):undefined;
  const visible=items.filter(asset=>(inline||!isOriginalOnlyImage(asset))&&(kind==="all"||asset.kind===kind)&&`${inline?label(asset):asset.kind==="file"?asset.originalFileName:asset.altText??""} ${asset.altText??""} ${asset.id} ${asset.origin} ${asset.mimeType}`.toLowerCase().includes(query.trim().toLowerCase()));
  const visibleFolders=inline?folders.filter(folder=>folder.name.toLowerCase().includes(query.trim().toLowerCase())):[];
  const libraryRows=editorMediaPage(visible,libraryPage),folderRows=editorMediaPage(visibleFolders,foldersPage);
  const selectableIds=[...visibleFolders.map(folder=>folder.id),...visible.filter(asset=>!!asset.organization).map(asset=>asset.id)];
  const selectedAssets=visible.filter(asset=>selectedIds.has(asset.id)&&!!asset.organization);
  const selectedFolders=visibleFolders.filter(folder=>selectedIds.has(folder.id));
  const selectedCount=selectedAssets.length+selectedFolders.length;
  const allSelected=selectableIds.length>0&&selectableIds.every(id=>selectedIds.has(id));
  const selectedFile=selectedAssets.length===1&&!selectedFolders.length?selectedAssets[0]:null;
  const selectedFolder=selectedFolders.length===1&&!selectedAssets.length?selectedFolders[0]:null;
  const selectionBusy=organizing||uploading||busy||folderBusy;
  const openDialog=(dialog:NonNullable<typeof fileDialog>)=>{setDialogError(null);setFileDialog(dialog);};
  const uploadToast=uploadName&&(uploading||uploadNotice)?<aside className={styles.uploadToast} aria-label="File upload notification" data-state={uploadNotice?.kind??"active"}>
          <div className={styles.uploadToastHeader}>
            <span className={styles.uploadToastIcon}><ZoeFileGlyph name={uploadNotice?.kind==="success"?"check":uploadNotice?.kind==="error"?"close":"upload"}/></span>
            <div className={styles.uploadToastText}><strong role={uploadNotice?.kind==="error"?"alert":"status"}>{uploadNotice?uploadNotice.message:uploadProgress?.phase==="hashing"?"Preparing upload…":uploadProgress?.phase==="verifying"?"Finishing upload…":uploadProgress?.phase==="rejected"?"Upload rejected":uploadProgress?.phase==="canceling"?"Canceling upload…":"Uploading…"}</strong><span title={uploadName}>{uploadName}</span></div>
            {!uploading?<ZoeFileAction label="Dismiss upload notification" icon="close" onClick={()=>{setUploadNotice(null);setUploadName(null);}}/>:null}
          </div>
          {uploading&&!uploadNotice?<><progress aria-label="File upload progress" {...(uploadProgress?.phase==="uploading"?{max:uploadProgress.total,value:uploadProgress.bytes}:{})}/><div className={styles.uploadToastActions}>
            <ZoeFileAction label="Pause upload" icon="close" onClick={()=>{uploadControl.current?.abort();setUploadNotice({kind:"paused",message:"Upload paused. Resume the same file in its original folder. Server finishing may continue."});}}>Pause</ZoeFileAction>
            {uploadProgress?.canCancel&&uploadProgress.assetId?<ZoeFileAction label="Cancel upload" icon="trash" danger onClick={()=>{
              const assetId=uploadProgress.assetId!;uploadControl.current?.abort();
              const cancel=new AbortController();uploadControl.current=cancel;setUploadProgress(null);setUploadNotice({kind:"paused",message:"Canceling upload…"});
              void cancelMultipartProjectOriginal(privateMediaPath(buildProjectId),assetId,fetch,cancel.signal).then(phase=>{if(cancel.signal.aborted)return;setUploadNotice({kind:"paused",message:phase==="canceled"?"Upload canceled. Reserved storage released.":"Cancellation requested. Storage remains reserved until cleanup."});window.dispatchEvent(new CustomEvent(ZOE_MEDIA_UPDATED,{detail:{buildProjectId}}));},e=>{if(!cancel.signal.aborted)setUploadNotice({kind:"error",message:e instanceof Error?e.message:"Cancellation not confirmed."});}).finally(()=>{if(uploadControl.current===cancel){uploadControl.current=null;setUploading(false);if(fileRef.current)fileRef.current.value="";void loadPending(null);}});
            }}>Cancel</ZoeFileAction>:null}
          </div></>:null}
        </aside>:null;
  const content=<>
      {!inline?<div className={styles.toolbar} aria-label="Media source"><button type="button" className={styles.button} aria-pressed={tab==="project"} disabled={publishing} onClick={()=>setTab("project")}>Project media</button><button type="button" className={styles.button} aria-pressed={tab==="shopify"} disabled={publishing} onClick={()=>setTab("shopify")}>Shopify Files</button></div>:null}
      {tab==="shopify"?<ShopifyMediaLibrary key={buildProjectId} buildProjectId={buildProjectId}/>:<section className={inline?styles.inlinePanel:styles.panel} aria-label="Media saved to this project">
        <p className={styles.note}>{inline?"Private files. Files in Trash still use account storage.":"View private media, or explicitly copy a PNG into the application. Use in app requires Save before preview updates; originals remain private in R2."}</p>
        <div className={styles.toolbar}>
          <input type="file" accept={inline?PROJECT_UPLOAD_ACCEPT:ZOE_IMAGE_ATTACHMENT_TYPES.join(",")} ref={fileRef} className={styles.input}
            aria-label={inline?"Choose project file":"Choose project image"} onChange={event=>{void upload(event.target.files?.[0]);}} />
          {inline?<>
            <ZoeFileAction label="Upload files" icon="upload" disabled={uploading||organizing||trash||multipartAvailable===null} onClick={()=>fileRef.current?.click()}>Upload</ZoeFileAction>
            <ZoeFileAction label="New folder" icon="newFolder" disabled={organizing||uploading||trash} onClick={()=>{setDialogError(null);setFolderDestinationOpen(true);}}>New folder</ZoeFileAction>
            <span className={styles.toolbarSpacer}/>
            <ZoeFileAction label={trash?"Back to files":"Trash"} icon={trash?"folder":"trash"} aria-pressed={trash} disabled={organizing} onClick={toggleTrash}/>
            <ZoeFileAction label="Refresh files" icon="refresh" disabled={busy||organizing||folderBusy} onClick={()=>{void load(null,true);void loadFolders(null,true);void loadPending(null);}}/>
          </>:<>
            <button type="button" className={styles.button} disabled={uploading} onClick={()=>fileRef.current?.click()}>{uploading?"Uploading…":"Upload image"}</button>
            <button type="button" className={styles.button} disabled={busy||uploading} onClick={()=>void load(null,true)}>Refresh</button>
          </>}
        </div>
        {inline&&typeof document!=="undefined"?createPortal(uploadToast,document.body):uploadToast}
        {inline&&!uploading&&(pendingUploads.length>0||pendingError)?<section aria-label="Pending uploads">
          <div className={styles.toolbar}><span>Pending uploads</span><span className={styles.toolbarSpacer}/><ZoeFileAction label="Refresh pending uploads" icon="refresh" disabled={pendingBusy} onClick={()=>void loadPending(null)}/></div>
          {pendingError?<p className={styles.error} role="alert">{pendingError}</p>:null}
          {pendingUploads.map(row=><div className={styles.fileRow} key={row.assetId}>
            <div className={styles.fileInfo}><span className={styles.cardLabel} title={row.name}>{row.name}</span><span className={styles.cardMeta}>{row.phase==="purging"?"Permanent deletion pending — storage retained":row.phase==="starting"?"Reconciling initialization":row.phase==="canceling"?"Awaiting verified cleanup":row.phase==="rejected"?"Verification rejected":row.phase==="completing"||row.phase==="verified"?"Server verification":"Paused or uploading"} · {formatNativeStorageBytes(String(row.receivedBytes))} / {formatNativeStorageBytes(String(row.byteLength))}{row.folderId===(parentId||null)?" · This folder":" · Another folder"}</span></div>
            <div className={styles.rowActions}>{canCancelPendingProjectUpload(row.phase)?<ZoeFileAction label={`Cancel upload ${row.name}`} icon="trash" danger disabled={organizing||pendingBusy} onClick={()=>setPendingCancel(row)}>Cancel upload</ZoeFileAction>:null}</div>
          </div>)}
          <p className={styles.note}>Select the same local file in its original folder to resume. Pending uploads retain reserved storage; completed files awaiting deletion retain used storage until verified cleanup.</p>
          {pendingCursor?<button type="button" className={styles.button} disabled={pendingBusy} onClick={()=>void loadPending(pendingCursor)}>More pending uploads</button>:null}
        </section>:null}
        {pendingCancel?<ZoeProjectPopup open title="Cancel pending upload" onDismiss={()=>{if(!uploading)setPendingCancel(null);}} busy={uploading}>
          <div className={styles.popupBody}><p>Cancel “{pendingCancel.name}”? Uploaded parts will be discarded. Reserved storage is released only after verified cleanup.</p><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={uploading} onClick={()=>setPendingCancel(null)}>Keep upload</button><button type="button" className={styles.primaryButton} disabled={uploading} onClick={()=>void cancelPending(pendingCancel)}>{uploading?"Requesting…":"Cancel upload"}</button></div></div>
        </ZoeProjectPopup>:null}
        {inline&&!trash?<nav className={styles.breadcrumbs} aria-label="File folders"><button type="button" disabled={organizing||parentId===""} onClick={()=>navigate([])}>Root</button>{trail.map((folder,i)=><span key={folder.id}><ZoeFileGlyph name="chevron"/><button type="button" disabled={organizing||i===trail.length-1} onClick={()=>navigate(trail.slice(0,i+1))}>{folder.name}</button></span>)}</nav>:null}
        {inline&&trash?<p className={styles.note}>Trash — files still count toward storage and remain available to existing saved applications. Restore returns a file to its original folder.</p>:null}
        {inline?<div className={styles.filterRow}><input className={styles.search} aria-label="Search loaded files" placeholder="Search loaded files" value={query} onChange={e=>{clearSelection();setQuery(e.target.value);}}/><select className={styles.search} aria-label="File type" value={kind} onChange={e=>{const value=e.target.value;if(value==="all"||value==="image"||value==="video"||value==="file"){clearSelection();setKind(value);}}}><option value="all">All files</option><option value="image">Images</option><option value="video">Videos</option><option value="file">Documents & other files</option></select></div>:null}
        {inline&&(selectableIds.length>0||visibleFolders.length>0)?<div className={styles.selectionToolbar} role="group" aria-label="File selection actions">
          <input type="checkbox" className={styles.selectionCheck} aria-label="Select all loaded files and folders" checked={allSelected} ref={node=>{if(node)node.indeterminate=!allSelected&&selectedCount>0;}} disabled={selectionBusy||!selectableIds.length} onChange={event=>setSelectedIds(event.target.checked?new Set(selectableIds):new Set())}/>
          <span className={styles.selectionCount} aria-live="polite">{selectedCount?`${selectedCount} selected`:"Select files and folders"}</span>
          {selectedCount>0&&!trash?<ZoeFileAction label="Move selected files and folders" icon="move" disabled={selectionBusy||selectedCount>200} onClick={()=>openDialog({type:"bulkMove",assets:selectedAssets,folders:selectedFolders,sourceFolderId:parentId||null})}>Move to</ZoeFileAction>:null}
          {selectedCount>0&&!trash?<ZoeFileAction label="Move selected files and folders to trash" icon="trash" danger disabled={selectionBusy||selectedCount>200} onClick={()=>openDialog({type:"bulkTrash",assets:selectedAssets,folders:selectedFolders})}>Trash</ZoeFileAction>:null}
          {selectedCount>0&&trash?<ZoeFileAction label="Restore selected items" icon="restore" disabled={selectionBusy||selectedAssets.some(asset=>!asset.trashedAt)||selectedFolders.some(folder=>!("trashedAt" in folder))} onClick={()=>void mutateOrganization([...selectedFolders.flatMap(folder=>"trashedAt" in folder?[{action:"restoreFolder" as const,expected:{id:folder.id,name:folder.name,parentId:folder.parentId},trashedAt:folder.trashedAt}]:[]),...selectedAssets.map(asset=>({action:"restoreAsset" as const,assetId:asset.id,expected:asset.organization!,trashedAt:asset.trashedAt!}))])}>Restore</ZoeFileAction>:null}
          {selectedFile?<><ZoeFileDownload href={`${selectedFile.previewPath}?download=1`} label={`Download ${label(selectedFile)}`}/>{!trash?<ZoeFileAction label="Rename selected file" icon="rename" disabled={selectionBusy} onClick={()=>openDialog({type:"renameFile",asset:selectedFile,name:label(selectedFile)})}>Rename</ZoeFileAction>:multipartAvailable&&selectedFile.origin==="uploaded"?<ZoeFileAction label="Permanently delete selected file" icon="trash" danger disabled={selectionBusy} onClick={()=>{setDialogError(null);setFileDialog({type:"purge",asset:selectedFile});}}>Delete permanently</ZoeFileAction>:null}</>:null}
          {selectedFolder&&!trash?<><ZoeFileAction label="Rename selected folder" icon="rename" disabled={selectionBusy} onClick={()=>openDialog({type:"renameFolder",folder:selectedFolder,name:selectedFolder.name})}>Rename</ZoeFileAction><ZoeFileAction label="Delete selected empty folder" icon="trash" danger disabled={selectionBusy} onClick={()=>openDialog({type:"deleteFolder",folder:selectedFolder})}>Delete</ZoeFileAction></>:null}
          {!trash&&(selectedFolders.length>0||selectedAssets.length>1)?<form action={`${privateMediaPath(buildProjectId)}/archive`} method="POST" target="_blank" rel="noopener" className={styles.archiveForm}>
            <input type="hidden" name="selection" value={JSON.stringify({folderIds:selectedFolders.map(folder=>folder.id),assetIds:selectedAssets.map(asset=>asset.id)})}/>
            <ZoeFileAction label="Download selected items as ZIP" icon="download" disabled={selectionBusy||selectedCount>200} onClick={event=>event.currentTarget.form?.requestSubmit()}>Download ZIP</ZoeFileAction>
          </form>:null}
          {selectedCount>0?<><span className={styles.toolbarSpacer}/><ZoeFileAction label="Clear selection" icon="close" disabled={selectionBusy} onClick={clearSelection}/></>:null}
        </div>:null}
        {inline? <>
          {folderRows.items.map(folder=><div key={folder.id} className={`${styles.fileRow} ${styles.selectableRow} ${selectedIds.has(folder.id)?styles.selectedRow:""} ${dropTarget===folder.id?styles.dropTarget:""}`} onDragOver={event=>dragOver(event,folder.id)} onDragLeave={event=>{if(!(event.relatedTarget instanceof Node)||!event.currentTarget.contains(event.relatedTarget))setDropTarget(null);}} onDrop={event=>drop(event,folder.id)}>
            <input type="checkbox" className={styles.selectionCheck} aria-label={`Select folder ${folder.name}`} checked={selectedIds.has(folder.id)} disabled={selectionBusy} onChange={()=>toggleSelected(folder.id)}/>
            <button type="button" className={styles.fileOpen} disabled={organizing||trash} onClick={()=>navigate([...trail,folder])}><span className={styles.fileThumb}><ZoeFileGlyph name="folder"/></span><span className={styles.fileInfo}><span className={styles.cardLabel} title={folder.name}>{folder.name}</span><span className={styles.cardMeta}>{trash?"Trashed folder · restore to open":"Folder"}</span></span></button>
            <span aria-hidden="true"/>
          </div>)}
          <MediaPageNavigation label="Folders" page={folderRows} onPage={setFoldersPage} disabled={organizing||folderBusy}/>
          {folderBusy?<p className={styles.note}>Loading folders…</p>:null}{folderCursor?<button type="button" className={styles.button} disabled={folderBusy||organizing} onClick={()=>void loadFolders(folderCursor,false)}>More folders</button>:null}
        </>:null}
        {status?<p className={styles.status} role="status">{status}</p>:null}
        {error?<p className={styles.error} role="alert">{error}</p>:null}
        {busy&&items.length===0?<p className={styles.status} role="status">Loading media…</p>:null}
        {!busy&&!folderBusy&&items.length===0&&folders.length===0&&!sourceFiles?.files.length&&!error?<p className={styles.note}>{inline?(trash?"Trash is empty.":"No files or folders in this location."):"No media saved to this project yet."}</p>:null}
        {inline&&!trash&&!parentId&&sourceFiles&&(sourceFiles.files.length>0||applicationFolders.length>0)?<section aria-label="Saved application assets" className={styles.sourceSection}>
          <div className={styles.toolbar}><strong>Application assets</strong><span className={styles.cardMeta}>Source v{sourceFiles.sourceVersion} · {sourceFiles.files.length} files</span></div>
          <p className={styles.note}>Manage saved application paths here. Private library folders and source folders are separate. Moving, renaming or deleting an application asset can break existing website references.</p>
          {applicationFolders.length>0?<div className={styles.toolbar}>
            <label className={styles.fieldLabel}>Application folder <select className={styles.search} value={applicationFolder} onChange={e=>setApplicationFolder(e.target.value)}><option value="">All application assets</option>{applicationFolders.map(folder=><option key={folder.nodeId} value={folder.path}>{folder.path}</option>)}</select></label>
          </div>:null}
          {applicationFolders.length>0?<div className={styles.fileList} aria-label="Application folders">{applicationFolders.filter(folder=>applicationFolder?folder.path===applicationFolder||folder.path.slice(0,folder.path.lastIndexOf("/"))===applicationFolder:folder.path==="public"||folder.path.split("/").length===2).slice(0,40).map(folder=><div key={folder.nodeId} className={styles.fileRow}
            onDragOver={e=>{if(applicationReady&&applicationDrag.current?.version===sourceFiles.sourceVersion){e.preventDefault();e.dataTransfer.dropEffect="move";}}}
            onDrop={e=>{const drag=applicationDrag.current;applicationDrag.current=null;if(!applicationReady||drag?.version!==sourceFiles.sourceVersion)return;e.preventDefault();e.stopPropagation();openApplicationDialog("move",drag.files,folder.nodeId);}}>
            <button type="button" className={styles.fileOpen} onClick={()=>setApplicationFolder(folder.path)}><ZoeFileGlyph name="folder"/><span className={styles.cardLabel}>{folder.path}</span></button>
          </div>)}</div>:null}
          {!sourceSnapshotReady?<p className={styles.note}>Save or reload the current source to preview and download these files.</p>:null}
          {loadedSourceFiles.length>0?<div className={styles.selectionToolbar} role="group" aria-label="Application asset selection actions">
            <input type="checkbox" className={styles.selectionCheck} aria-label="Select all loaded application assets" checked={sourceAllSelected} ref={node=>{if(node)node.indeterminate=!sourceAllSelected&&sourceSelection.length>0;}} onChange={e=>setSourceSelected(e.target.checked?new Set(loadedSourceFiles.map(file=>file.nodeId)):new Set())}/>
            <span className={styles.selectionCount} aria-live="polite">{sourceSelection.length?`${sourceSelection.length} selected`:"Select application assets"}</span>
            {sourceSelection.length>0?<ZoeFileAction label="Download selected application assets" icon="download" disabled={!sourceSnapshotReady||busy} onClick={()=>downloadSourceFiles(sourceSelection)}>{sourceSelection.length===1?"Download":"Download ZIP"}</ZoeFileAction>:null}
            {sourceSelectionMutable?<><ZoeFileAction label="Move selected application assets" icon="move" disabled={!applicationReady||!applicationFolders.length} onClick={()=>openApplicationDialog("move",sourceSelection)}>Move to</ZoeFileAction><ZoeFileAction label="Delete selected application assets" icon="trash" danger disabled={!applicationReady} onClick={()=>openApplicationDialog("delete",sourceSelection)}>Delete</ZoeFileAction>{sourceSelection.length===1?<ZoeFileAction label="Rename selected application asset" icon="rename" disabled={!applicationReady} onClick={()=>openApplicationDialog("rename",sourceSelection)}>Rename</ZoeFileAction>:null}</>:null}
            {sourceSelection.length===1&&onOpenSourceFile?<ZoeFileAction label="Open selected application asset in Code" icon="file" disabled={!sourceSnapshotReady} onClick={()=>onOpenSourceFile(sourceSelection[0]!.nodeId)}>Open in Code</ZoeFileAction>:null}
            {sourceSelection.length>0?<ZoeFileAction label="Clear application asset selection" icon="close" onClick={()=>setSourceSelected(new Set())}/>:null}
          </div>:null}
          <div className={styles.fileList}>{sourceRows.items.map(file=>{
            const binary=sourceSnapshotReady;
            const canPreview=binary&&supportsSourceMediaDelivery(file.path.split("/").at(-1)!,file.mimeType);
            return <div key={file.nodeId} className={`${styles.fileRow} ${styles.selectableRow} ${sourceSelected.has(file.nodeId)?styles.selectedRow:""}`}
              draggable={applicationReady&&file.path.startsWith("public/")}
              onDragStart={e=>{if(!applicationReady||!file.path.startsWith("public/")){e.preventDefault();return;}const files=sourceSelected.has(file.nodeId)&&sourceSelectionMutable?sourceSelection:[file];applicationDrag.current={version:sourceFiles.sourceVersion,files};e.dataTransfer.effectAllowed="move";e.dataTransfer.setData("application/x-zoebuild-source-file",file.nodeId);}}
              onDragEnd={()=>{applicationDrag.current=null;}}>
              <input type="checkbox" className={styles.selectionCheck} aria-label={`Select application asset ${file.path}`} checked={sourceSelected.has(file.nodeId)} onChange={()=>setSourceSelected(previous=>{const next=new Set(previous);if(next.has(file.nodeId))next.delete(file.nodeId);else next.add(file.nodeId);return next;})}/>
              <button type="button" className={styles.fileOpen} disabled={!canPreview} aria-label={`Preview ${file.path}`} onClick={()=>setSourcePreview({nodeId:file.nodeId,version:sourceFiles.sourceVersion})}>
                <span className={styles.fileThumb}>{/^image\/(?:png|jpeg|webp|avif)$/.test(file.mimeType)?<EditorMediaThumbnail src={editorThumbnailPath(buildProjectId,{sourceVersion:sourceFiles.sourceVersion,nodeId:file.nodeId})} compact/>:<ZoeFileGlyph name={file.mimeType.startsWith("video/")?"video":file.mimeType.startsWith("image/")?"image":"file"}/>}</span>
                <span className={styles.fileInfo}><span className={styles.cardLabel} title={file.path}>{file.path}</span><span className={styles.cardMeta}>{file.mimeType} · {formatNativeStorageBytes(String(file.byteLength))}</span></span>
              </button>
              <div className={`${styles.rowActions} ${styles.hoverActions}`}>
                {file.path.startsWith("public/")?<><ZoeFileAction label={`Move ${file.path}`} icon="move" disabled={!applicationReady||!applicationFolders.length} onClick={()=>openApplicationDialog("move",[file])}/><ZoeFileAction label={`Delete ${file.path}`} icon="trash" danger disabled={!applicationReady} onClick={()=>openApplicationDialog("delete",[file])}/></>:null}
                <ZoeFileAction label={`Download ${file.path}`} icon="download" disabled={!binary} onClick={()=>downloadSourceFiles([file])}/>
                {onOpenSourceFile?<ZoeFileAction label={`Open ${file.path} in Code`} tip="Open in Code" icon="file" disabled={!binary} onClick={()=>onOpenSourceFile(file.nodeId)}/>:null}
                {file.path.startsWith("public/")&&supportsOriginalMediaReplacement(file.mimeType)?<ZoeFileAction label={`Replace ${file.path}`} tip="Replace asset in application" icon="replace" disabled={!sourceSnapshotReady||!binary||organizing||uploading||replacementBlocked} onClick={()=>setSourceReplacement({nodeId:file.nodeId,baseVersion:sourceFiles.sourceVersion})}/>:null}
              </div>
            </div>;
          })}</div>
          <MediaPageNavigation label="Application assets" page={sourceRows} onPage={setSourcePage} disabled={organizing||busy}/>
        </section>:null}
        {visible.length===0&&items.length>0?<p className={styles.note}>No matching files on loaded pages.</p>:null}
        {visible.length>0?<div className={inline?styles.fileList:styles.grid}>
          {libraryRows.items.map(asset=><div key={asset.id} className={inline?`${styles.fileRow} ${styles.selectableRow} ${selectedIds.has(asset.id)?styles.selectedRow:""}`:styles.card} draggable={inline&&!trash&&!organizing&&!uploading&&!!asset.organization} onDragStart={event=>{if(!inline||trash||organizing||uploading||!asset.organization){event.preventDefault();return;}dragging.current={id:asset.id,expected:asset.organization};event.dataTransfer.effectAllowed="move";event.dataTransfer.setData("application/x-zoebuild-project-file",asset.id);}} onDragEnd={clearDrag}>
            {inline?<>
              <input type="checkbox" className={styles.selectionCheck} aria-label={`Select ${label(asset)}`} checked={selectedIds.has(asset.id)} disabled={selectionBusy||!asset.organization} onChange={()=>toggleSelected(asset.id)}/>
              <button type="button" className={styles.fileOpen} disabled={organizing} aria-label={`Open ${label(asset)}`} onClick={()=>{setPreviewFailed(false);setDialogError(null);setFileDialog({type:"preview",asset});}}>
                <span className={styles.fileThumb}>{asset.kind==="image"?<ProjectImageThumbnail asset={asset} buildProjectId={buildProjectId} compact/>:<ZoeFileGlyph name={asset.kind==="file"?"file":asset.kind}/>}</span>
                <span className={styles.fileInfo}><span className={styles.cardLabel} title={label(asset)}>{label(asset)}</span><span className={styles.cardMeta}>{asset.origin} · {formatNativeStorageBytes(String(asset.byteLength))}{isOriginalOnlyImage(asset)?" · Original file":null}</span></span>
              </button>
              <div className={`${styles.rowActions} ${styles.hoverActions}`}>
                <ZoeFileDownload href={`${asset.previewPath}?download=1`} label={`Download ${label(asset)}`}/>
                {!trash&&(asset.kind==="image"||asset.kind==="video"||supportsOriginalMediaReplacement(asset.mimeType))&&asset.organization?<ZoeFileAction label={`Replace ${label(asset)}`} tip="Replace asset" icon="replace" disabled={organizing||uploading||replacementBlocked} onClick={()=>setReplacementAsset(asset)}/>:null}
              </div>
            </>:<>
              <a className={styles.button} href={asset.previewPath} target="_blank" rel="noopener noreferrer" aria-label={asset.kind==="file"?`Download ${asset.originalFileName}`:`Open private ${asset.kind} ${asset.id.slice(-8)}`}>
                {asset.kind==="image"?<ProjectImageThumbnail asset={asset} buildProjectId={buildProjectId}/>:<span className={styles.placeholder} aria-hidden="true">▧</span>}
                <span className={styles.cardLabel} title={asset.id}>{asset.kind==="file"?asset.originalFileName:asset.altText||asset.id.slice(-12)}</span><span className={styles.cardMeta}>{asset.origin} · {Math.ceil(asset.byteLength/1024)} KB</span>
              </a>
              {asset.kind==="video"?<span className={styles.cardMeta}>{asset.origin==="uploaded"?"Uploaded video":"Generated video"}</span>:null}
            </>}
            {!inline&&asset.kind!=="file"&&asset.mimeType!=="image/avif"?<button type="button" className={styles.button} disabled={publishing} onClick={()=>{setPublishAsset(asset.id);setPublishConfirmed(false);setPublishShop("");setStatus(null);setError(null);}}>Publish to Shopify</button>:null}
            {!inline&&asset.kind==="image"&&asset.mimeType==="image/png" && asset.byteLength<=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes ? <div className={styles.toolbar}>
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
        <MediaPageNavigation label="Private files" page={libraryRows} onPage={setLibraryPage} disabled={organizing||busy}/>
        {nextCursor?<button type="button" className={styles.button} disabled={busy}
          onClick={()=>void load(nextCursor,false)}>{busy?"Loading…":"Load more files"}</button>:null}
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
  const popupTitle=fileDialog?.type==="preview"?label(fileDialog.asset):fileDialog?.type==="bulkMove"?"Move files and folders":fileDialog?.type==="bulkTrash"?"Move to trash":fileDialog?.type==="move"?"Move file":fileDialog?.type==="newFolder"?"New folder":fileDialog?.type==="renameFolder"?"Rename folder":fileDialog?.type==="renameFile"?"Rename file":fileDialog?.type==="trash"?"Move to trash":fileDialog?.type==="purge"?"Permanently delete file":"Delete empty folder";
  function closeLibrary(){setOpen(false);setPublishAsset(null);setPublishConfirmed(false);}
  return <div className={styles.root} data-zoebuild-project-media={context}>
    {inline?<>{content}
      <ProjectImageReplacementActivity projectId={buildProjectId}/>
      {folderDestinationOpen?<ZoeProjectPopup open title="New folder" onDismiss={()=>setFolderDestinationOpen(false)}>
        <div className={styles.popupBody}>
          <p>Choose where to create the folder.</p>
          <button type="button" className={styles.button} disabled={organizing||uploading||trash} onClick={()=>{setFolderDestinationOpen(false);setFileDialog({type:"newFolder",name:""});}}>Private files · {trail.length?trail.map(folder=>folder.name).join(" / "):"Root"}</button>
          <p className={styles.note}>Organizes private uploads; does not change website paths.</p>
          <button type="button" className={styles.button} disabled={!applicationReady||!applicationFolders.length||trash||!!parentId} onClick={()=>{setFolderDestinationOpen(false);openApplicationDialog("createFolder",[]);}}>Application assets · {applicationFolder||"public/"}</button>
          <p className={styles.note}>Creates a folder in saved application source. Return to private Root and finish editor changes if unavailable.</p>
        </div>
      </ZoeProjectPopup>:null}
      {applicationDialog?<ZoeProjectPopup open title={applicationDialog.action==="move"?"Move application assets":applicationDialog.action==="delete"?"Delete application assets":applicationDialog.action==="rename"?"Rename application asset":"Create application folder"} busy={applicationBusy} onDismiss={()=>{if(!applicationBusyRef.current)setApplicationDialog(null);}}>
        <form className={styles.popupBody} onSubmit={e=>{e.preventDefault();void submitApplicationDialog();}}>
          {applicationDialog.action!=="createFolder"?<p>{applicationDialog.files.length} selected file(s). Existing references may need updating. Previous revisions are retained.</p>:null}
          {applicationDialog.action==="move"||applicationDialog.action==="createFolder"?<label className={styles.fieldLabel}>Destination folder<select className={styles.search} value={applicationDialog.folderId} disabled={applicationBusy} onChange={e=>setApplicationDialog({...applicationDialog,folderId:e.target.value})}>{applicationFolders.map(folder=><option key={folder.nodeId} value={folder.nodeId}>{folder.path}</option>)}</select></label>:null}
          {applicationDialog.action==="rename"||applicationDialog.action==="createFolder"?<label className={styles.fieldLabel}>Name<input className={styles.search} value={applicationDialog.name} maxLength={240} disabled={applicationBusy} onChange={e=>setApplicationDialog({...applicationDialog,name:e.target.value})}/></label>:null}
          <div className={styles.popupFooter}><button type="button" className={styles.button} disabled={applicationBusy} onClick={()=>setApplicationDialog(null)}>Cancel</button><button type="submit" className={styles.primaryButton} disabled={!applicationReady||applicationDialog.version!==sourceFiles?.sourceVersion||((applicationDialog.action==="rename"||applicationDialog.action==="createFolder")&&!applicationDialog.name.trim())}>{applicationBusy?"Saving…":"Confirm and save"}</button></div>
        </form>
      </ZoeProjectPopup>:null}
      {sourcePreview&&previewSourceFile?<ZoeProjectPopup open wide title={previewSourceFile.path} onDismiss={()=>setSourcePreview(null)}><div className={styles.sourcePreviewSurface}><BinaryFileViewer fileName={previewSourceFile.path.split("/").at(-1)!} binary={{mimeType:previewSourceFile.mimeType,sizeBytes:previewSourceFile.byteLength}} delivery={sourceMediaUrls(buildProjectId,sourcePreview.version,previewSourceFile.nodeId)}/></div></ZoeProjectPopup>:null}
      {sourceReplacement?<ProjectImageReplacementPopup key={sourceReplacement.nodeId} projectId={buildProjectId} selection={sourceReplacement} blocked={replacementBlocked||sourceVersion!==sourceReplacement.baseVersion} onDismiss={()=>setSourceReplacement(null)}/>:null}
      {replacementAsset?<ProjectImageReplacementPopup key={replacementAsset.id} projectId={buildProjectId} selection={{sourceAssetId:replacementAsset.id}} libraryAsset={replacementAsset} libraryMultipart={multipartAvailable===true} blocked={replacementBlocked} onLibrarySaved={message=>{setUploadName(label(replacementAsset));setUploadNotice({kind:"success",message});clearSelection();}} onDismiss={()=>setReplacementAsset(null)}/>:null}
      {fileDialog?.type==="preview"&&fileDialog.asset.kind==="image"&&!isOriginalOnlyImage(fileDialog.asset)?<ProjectImageViewer open title={popupTitle} previewPath={fileDialog.asset.previewPath} altText={fileDialog.asset.altText} details={`${fileDialog.asset.mimeType} · ${formatNativeStorageBytes(String(fileDialog.asset.byteLength))}`} onDismiss={dismissFileDialog}/>:null}
      {fileDialog&&!(fileDialog.type==="preview"&&fileDialog.asset.kind==="image"&&!isOriginalOnlyImage(fileDialog.asset))?<ZoeProjectPopup open title={popupTitle} onDismiss={dismissFileDialog} busy={organizing} wide={fileDialog.type==="preview"&&(fileDialog.asset.kind!=="file"||canPreviewProjectDocument(fileDialog.asset.mimeType))}>
        {fileDialog.type==="preview"?<div className={styles.popupBody}>
          {fileDialog.asset.kind==="video"&&!previewFailed?<video className={styles.dialogImage} src={fileDialog.asset.previewPath} controls playsInline preload="metadata" onError={()=>setPreviewFailed(true)}/>:null}
          {previewFailed?<p className={styles.error} role="alert">Preview unavailable. You can try downloading the original.</p>:null}
          {isOriginalOnlyImage(fileDialog.asset)?<><p className={styles.note}>Full-resolution original retained. Website optimization uses a separate derivative; download for full resolution.</p>{fileDialog.asset.thumbnailPath?<img src={fileDialog.asset.thumbnailPath} className={styles.dialogImage} alt={fileDialog.asset.altText??"Image preview"}/>:null}</>:null}
          {fileDialog.asset.kind==="file"?<ProjectDocumentPreview key={fileDialog.asset.id} previewPath={fileDialog.asset.previewPath} mimeType={fileDialog.asset.mimeType}/>:null}
          <div className={styles.popupFooter}><span className={styles.note}>{fileDialog.asset.mimeType} · {formatNativeStorageBytes(String(fileDialog.asset.byteLength))}</span><a className={styles.button} href={`${fileDialog.asset.previewPath}?download=1`} download>Download</a></div>
        </div>:null}
        {renameDialog?<form className={styles.popupBody} onSubmit={event=>{event.preventDefault();submitName();}}><label className={styles.fieldLabel}>{renameDialog.type==="renameFile"?"File name":"Folder name"}<input data-popup-initial-focus className={styles.search} maxLength={renameDialog.type==="renameFile"?240:80} value={renameDialog.name} disabled={organizing} onChange={event=>setFileDialog({...renameDialog,name:event.target.value})}/></label><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={organizing} onClick={dismissFileDialog}>Cancel</button><button type="submit" className={styles.primaryButton} disabled={organizing||!validName}>{organizing?"Saving…":renameDialog.type==="newFolder"?"Create folder":"Save name"}</button></div></form>:null}
        {fileDialog.type==="move"?<><p className={styles.moveName} title={label(fileDialog.asset)}>{label(fileDialog.asset)}</p><ProjectFileFolderPicker projectId={buildProjectId} sourceFolderId={fileDialog.expected.folderId} busy={organizing} onCancel={dismissFileDialog} onMove={folderId=>void mutateOrganization({action:"organizeAsset",assetId:fileDialog.asset.id,expected:fileDialog.expected,next:{...fileDialog.expected,folderId}})}/></>:null}
        {fileDialog.type==="bulkMove"?<><p className={styles.note}>{fileDialog.assets.length} files · {fileDialog.folders.length} folders</p><ProjectFileFolderPicker projectId={buildProjectId} sourceFolderId={fileDialog.sourceFolderId} excludedFolderIds={fileDialog.folders.map(folder=>folder.id)} busy={organizing} onCancel={dismissFileDialog} onMove={folderId=>void mutateOrganization({action:"moveSelection",parentId:folderId??"",folders:fileDialog.folders,assets:fileDialog.assets.map(asset=>({assetId:asset.id,expected:asset.organization!}))})}/></>:null}
        {fileDialog.type==="bulkTrash"?<div className={styles.popupBody}><p>Move {fileDialog.assets.length} files and {fileDialog.folders.length} folders to Trash? All active descendants move together. Existing application references and storage usage are preserved.</p><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={organizing} onClick={dismissFileDialog}>Cancel</button><button type="button" className={styles.primaryButton} disabled={organizing} onClick={()=>void mutateOrganization({action:"trashSelection",folders:fileDialog.folders.map(({id,parentId,name})=>({id,parentId,name})),assets:fileDialog.assets.map(asset=>({assetId:asset.id,expected:asset.organization!}))})}>{organizing?"Saving…":"Move to trash"}</button></div></div>:null}
        {fileDialog.type==="purge"?<div className={styles.popupBody}><p>Permanently delete “{label(fileDialog.asset)}”? This cannot be undone. Only unused, verified multipart originals are eligible. Files with retained or uncertain references remain protected. New project edits may be paused until storage cleanup is verified.</p><div className={styles.popupFooter}><button type="button" className={styles.button} disabled={organizing} onClick={dismissFileDialog}>Keep file</button><button type="button" className={styles.primaryButton} disabled={organizing} onClick={()=>void purgeAsset(fileDialog.asset)}>{organizing?"Requesting…":"Delete permanently"}</button></div></div>:null}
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
