import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {resolveWorkspaceFileCapability} from "@zoeskoul/code-contracts";
import {detachedNativeAvMime,trustedInlineBinaryMime} from "@zoeskoul/build-executor-contracts";
import {createWorkspacePathResolver} from "@zoeskoul/learner-workspace/ide/fsTree";

/** Generic viewer support comes from the shared file capability registry. */
export function supportsSourceMediaDelivery(fileName:string,mimeType:string):boolean {
  const capability=resolveWorkspaceFileCapability(fileName);
  return (detachedNativeAvMime(`public/${fileName}`)??trustedInlineBinaryMime(`public/${fileName}`))===mimeType&&capability?.storage==="binary"&&capability.mimeType===mimeType&&["image","pdf","audio","video","font"].includes(capability.viewer);
}
export function sourceMediaUrls(projectId:string,sourceVersion:number,nodeId:string){
  const query=new URLSearchParams({sourceVersion:String(sourceVersion),nodeId});
  const previewUrl=`/api/build/projects/${encodeURIComponent(projectId)}/media/source?${query}`;
  return {previewUrl,downloadUrl:`${previewUrl}&download=1`};
}
export function parseSourceMediaSelection(url:string):{sourceVersion:number;nodeId:string;download:boolean}|null {
  const q=new URL(url).searchParams;
  if([...q.keys()].some(k=>!["sourceVersion","nodeId","download"].includes(k))||q.getAll("sourceVersion").length!==1||q.getAll("nodeId").length!==1||q.getAll("download").length>1)return null;
  const raw=q.get("sourceVersion"),nodeId=q.get("nodeId"),download=q.get("download");
  if(!raw||!(/^[1-9][0-9]*$/).test(raw)||!Number.isSafeInteger(Number(raw))||!nodeId||nodeId.length>128||/[\x00-\x1f\x7f]/.test(nodeId)||(download!==null&&download!=="1"))return null;
  return {sourceVersion:Number(raw),nodeId,download:download==="1"};
}
/** A browser may only select the acknowledged bytes of this exact file. */
export function savedSourceMediaUrls(projectId:string,sourceVersion:number,file:Extract<WorkspaceStateV2["nodes"][number],{kind:"file"}>,base:WorkspaceStateV2,references?:WorkspaceBinaryReferences){
  const previous=base.nodes.find(node=>node.id===file.id);
  const a=file.binary,b=previous?.kind==="file"?previous.binary:undefined;
  const reference=references?.get(file.id);
  if(!a&&reference){
    if(sourceVersion<1||previous?.kind!=="file"||previous.binary||previous.content!==""||file.content!==""||!supportsSourceMediaDelivery(file.name,reference.mimeType))return undefined;
    const path=createWorkspacePathResolver(base.nodes)(file.id);
    return path&&(detachedNativeAvMime(path)??trustedInlineBinaryMime(path))===reference.mimeType?sourceMediaUrls(projectId,sourceVersion,file.id):undefined;
  }
  if(sourceVersion<1||!a||!b||!supportsSourceMediaDelivery(file.name,a.mimeType)||previous?.name!==file.name||previous?.parentId!==file.parentId||a.encoding!==b.encoding||a.mimeType!==b.mimeType||a.sizeBytes!==b.sizeBytes||a.checksum!==b.checksum||a.data!==b.data)return undefined;
  const path=createWorkspacePathResolver(base.nodes)(file.id);
  if(!path||(detachedNativeAvMime(path)??trustedInlineBinaryMime(path))!==a.mimeType)return undefined;
  return sourceMediaUrls(projectId,sourceVersion,file.id);
}
