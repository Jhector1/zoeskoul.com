"use client";

import {useCallback,useEffect,useLayoutEffect,useRef,useState} from "react";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {privateMediaPath,readPrivateMediaPage,type PrivateProjectImage} from "./projectMediaClient";
import {hasRetiredPrivateMediaProjection} from "./projectMediaWorkspace";
import {copyPrivatePngIntoApplication,MAX_APPLICATION_IMAGE_BYTES} from "./projectMediaApplicationImport";
import {BUILD_SOURCE_WORKSPACE_POLICY,replaceSelectedApplicationTextFile} from "@/lib/build/buildWorkspaceMutation";

export const ZOE_MEDIA_UPDATED = "zoebuild:project-media-updated";
export const ZOE_MEDIA_IMPORT = "zoebuild:project-media-use-in-application";
const MAX_LIST_PAGES=25;

function encodeBase64(bytes:Uint8Array):string {
  let text="";
  for(let p=0;p<bytes.length;p+=8192)text+=String.fromCharCode(...bytes.subarray(p,p+8192));
  return btoa(text);
}

type WorkspaceChange=(workspace:WorkspaceStateV2|null,meta?:{origin?:"user"|"sync"|"programmatic"})=>void;

/** Code is canonical application source only. Private media stays in chat/library.
 * Only an explicit import may publish a real application workspace replacement. */
export function useZoeProjectMediaExplorer(args:Readonly<{
  buildProjectId:string;
  sourceWorkspaceRef:{current:WorkspaceStateV2};
  onCanonicalWorkspaceChange:WorkspaceChange;
  binaryReferences?:import("@zoeskoul/learner-workspace/lib/ide/workspacePolicy").WorkspaceBinaryReferences;
  importRequest?:CustomEvent;
}>) {
  const {buildProjectId,sourceWorkspaceRef,onCanonicalWorkspaceChange,binaryReferences,importRequest}=args;
  const referenceMap=useRef(binaryReferences);
  useLayoutEffect(()=>{referenceMap.current=binaryReferences;},[binaryReferences]);
  const canonicalChangeRef=useRef(onCanonicalWorkspaceChange);
  useLayoutEffect(()=>{canonicalChangeRef.current=onCanonicalWorkspaceChange;},[onCanonicalWorkspaceChange]);
  const emitCanonicalChange=useCallback<WorkspaceChange>((workspace,meta)=>canonicalChangeRef.current(workspace,meta),[]);
  const [overlay,setOverlay]=useState<Readonly<{workspace:WorkspaceStateV2;revision:number}>|null>(null);
  const [status,setStatus]=useState<string|null>(null);
  const revisionRef=useRef(0);
  const pendingApplicationImportRef=useRef<AbortController|null>(null);
  const componentAliveRef=useRef(true);

  const importIntoApplication=useCallback(async(assetId:string,replaceSelected:boolean)=>{
    if(pendingApplicationImportRef.current){setStatus("An application image import is already running.");return;}
    const before=sourceWorkspaceRef.current;
    const references=referenceMap.current;
    if(hasRetiredPrivateMediaProjection(before)){setStatus("Reload Code before importing an image.");return;}
    const controller=new AbortController();
    pendingApplicationImportRef.current=controller;
    setStatus("Verifying image for application source…");
    try {
      // Resolve catalog metadata only on explicit import, never on generation or Code mount.
      let cursor:string|null=null;
      const seen=new Set<string>();
      let asset:PrivateProjectImage|undefined;
      for(let i=0;i<MAX_LIST_PAGES;i++){
        const path=privateMediaPath(buildProjectId)+(cursor?`?cursor=${encodeURIComponent(cursor)}`:"");
        const response=await fetch(path,{credentials:"same-origin",cache:"no-store",signal:controller.signal});
        if(!response.ok)throw Error("Project assets could not be listed.");
        const page=readPrivateMediaPage(await response.json(),buildProjectId);
        asset=page.items.find(item=>item.id===assetId);
        if(asset||!page.nextCursor)break;
        if(seen.has(page.nextCursor))throw Error("Invalid media pagination received.");
        seen.add(page.nextCursor);cursor=page.nextCursor;
      }
      if(!asset||asset.mimeType!=="image/png")throw Error("This PNG is not available in the current project library.");
      if(asset.byteLength>MAX_APPLICATION_IMAGE_BYTES)throw Error("Application PNG images must be 64 MiB or smaller.");
      if(!componentAliveRef.current||controller.signal.aborted)return;
      // Owner-authorized private media read; never expose an R2 key or public URL.
      const response = await fetch(privateMediaPath(buildProjectId,asset.id),{
        method:"GET",credentials:"same-origin",cache:"no-store",signal:controller.signal,
      });
      if (!response.ok || response.headers.get("content-type")?.split(";")[0].trim() !== "image/png" ||
          Number(response.headers.get("content-length")) !== asset.byteLength)
        throw Error("The private image response failed verification.");
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== asset.byteLength || bytes.length > MAX_APPLICATION_IMAGE_BYTES ||
          ![137,80,78,71,13,10,26,10].every((byte,index)=>bytes[index]===byte))
        throw Error("The PNG image bytes are invalid.");
      const hashBuffer = await crypto.subtle.digest("SHA-256",Uint8Array.from(bytes).buffer);
      const digest = Array.from(new Uint8Array(hashBuffer),byte=>byte.toString(16).padStart(2,"0")).join("");
      if (!componentAliveRef.current || controller.signal.aborted) return;
      if (sourceWorkspaceRef.current !== before || referenceMap.current!==references)
        throw Error("Source changed while loading the image. Retry without losing your edits.");
      const next = copyPrivatePngIntoApplication({source:before,binaryReferences:references,asset,base64:encodeBase64(bytes),
        checksum:`sha256:${digest}`,replaceSelected,timestamp:Date.now(),newFolderId:()=>crypto.randomUUID()});
      emitCanonicalChange(next,{origin:"user"});
      setOverlay({workspace:next,revision:++revisionRef.current});
      setStatus(replaceSelected ? "Selected app PNG replaced. Save to update the live preview."
        : "PNG added under public/images. Save to update the live preview.");
    } catch(error) {
      if (!controller.signal.aborted && componentAliveRef.current)
        setStatus(error instanceof Error?error.message:"Application image import failed.");
    } finally {
      if (pendingApplicationImportRef.current===controller)pendingApplicationImportRef.current=null;
    }
  },[buildProjectId,emitCanonicalChange,sourceWorkspaceRef]);

  const replaceTextFile=useCallback(async(file:File,nodeId:string,before:WorkspaceStateV2,stillAllowed:()=>boolean)=>{
    if(pendingApplicationImportRef.current){setStatus("Another application file operation is running.");return;}
    if(hasRetiredPrivateMediaProjection(before)||sourceWorkspaceRef.current!==before||!stillAllowed()){
      setStatus("Source or selection changed. Choose the replacement again.");return;
    }
    const controller=new AbortController();
    pendingApplicationImportRef.current=controller;
    try{
      if(file.size>BUILD_SOURCE_WORKSPACE_POLICY.maxFileContentBytes)throw Error("Replacement exceeds the source text-file size limit.");
      const bytes=new Uint8Array(await file.arrayBuffer());
      if(!componentAliveRef.current||controller.signal.aborted)return;
      if(sourceWorkspaceRef.current!==before||!stillAllowed())throw Error("Source or selection changed. Choose the replacement again.");
      const next=replaceSelectedApplicationTextFile(before,nodeId,bytes,Date.now(),binaryReferences);
      emitCanonicalChange(next,{origin:"user"});
      setOverlay({workspace:next,revision:++revisionRef.current});
      setStatus("Selected source file replaced. Save to update the live preview.");
    }catch(error){
      if(componentAliveRef.current&&!controller.signal.aborted)setStatus(error instanceof Error?error.message:"File replacement failed.");
    }finally{
      if(pendingApplicationImportRef.current===controller)pendingApplicationImportRef.current=null;
    }
  },[emitCanonicalChange,sourceWorkspaceRef,binaryReferences]);

  useEffect(()=>{
    componentAliveRef.current=true;
    return ()=>{
      componentAliveRef.current=false;
      pendingApplicationImportRef.current?.abort();
      pendingApplicationImportRef.current=null;
    };
  },[buildProjectId]);

  const consumed=useRef<CustomEvent|undefined>(undefined);
  useEffect(()=>{
    if(!importRequest||importRequest===consumed.current)return;
    const {detail}=importRequest;
    if(detail?.buildProjectId!==buildProjectId||typeof detail.assetId!=="string"||
      !/^asset_[a-f0-9]{32}$/.test(detail.assetId)||typeof detail.replaceSelected!=="boolean")return;
    // Consume once, after the StrictMode mount probe and lazy Code initialization.
    const timer=setTimeout(()=>{
      consumed.current=importRequest;
      void importIntoApplication(detail.assetId,detail.replaceSelected);
    },0);
    return ()=>clearTimeout(timer);
  },[buildProjectId,importIntoApplication,importRequest]);

  const applyApplicationDraft=useCallback((before:WorkspaceStateV2,next:WorkspaceStateV2)=>{
    if(!componentAliveRef.current||pendingApplicationImportRef.current||sourceWorkspaceRef.current!==before)
      throw Error("Another source operation is running or the saved source changed.");
    emitCanonicalChange(next,{origin:"user"});
    setOverlay({workspace:next,revision:++revisionRef.current});
  },[emitCanonicalChange,sourceWorkspaceRef]);

  const onWorkspaceChange=useCallback<WorkspaceChange>((workspace,meta)=>{
    if(!workspace)return;
    if(hasRetiredPrivateMediaProjection(workspace)){
      setStatus("Reload Code to remove retired private media entries. They are not application source.");
      return;
    }
    emitCanonicalChange(workspace,meta);
  },[emitCanonicalChange]);

  return {externalWorkspace:overlay?.workspace,externalWorkspaceRevision:overlay?.revision,onWorkspaceChange,replaceTextFile,applyApplicationDraft,status};
}
