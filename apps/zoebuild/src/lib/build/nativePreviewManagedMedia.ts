import "server-only";
import {detachedNativeAvMime,ZOEBUILD_PREVIEW_TRANSPORT_LIMITS} from "@zoeskoul/build-executor-contracts";
import {prisma} from "@zoeskoul/platform-server/prisma";
import type {ManagedBinaryBinding,ManagedBinaryScope} from "./managedBinaryRevision";
import {readManagedBinaryRevisionInTransaction} from "./readManagedBinaryRevisionInTransaction";
import {resolveSourceMediaAsset} from "./readSourceMediaAsset";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {createZoeBuildManagedBinaryChunkReader} from "./cloudflareR2MediaServer";
import {verifiedSourceMediaResponse} from "./verifiedSourceMediaStream";
import type {ZoeBuildRequestBudget} from "./zoebuildRequestBudget";
import type {NativeApplicationFetchResult} from "./reactPreviewRunnerClient";

export type NativePreviewManagedMedia=Readonly<{scope:ManagedBinaryScope;binding:ManagedBinaryBinding;fileName:string}>;

/** Only a committed native public AV node whose full body exceeds the private
 * Runner frame budget is eligible. No URL or object key from the caller can
 * select storage, and historical/inline/unbound bytes are not a fallback. */
export async function resolveLargeNativePreviewMedia(scope:ManagedBinaryScope,sourceVersion:number,publicPath:string):Promise<NativePreviewManagedMedia|null>{
  const mime=detachedNativeAvMime(publicPath);
  if(!mime||sourceVersion<1)return null;
  const record=await prisma.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion}),{isolationLevel:"RepeatableRead"});
  if(record?.kind!=="managed")return null;
  const binding=record.revision.bindings.find(item=>item.path===publicPath&&item.mimeType===mime);
  if(!binding||binding.byteLength<=ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseBytes)return null;
  const selected=resolveSourceMediaAsset({scope,record,sourceVersion,nodeId:binding.nodeId});
  if(selected?.kind!=="managed"||selected.binding.path!==publicPath||selected.mimeType!==mime)return null;
  return {scope,binding:selected.binding,fileName:selected.fileName};
}

/** Keep native runtime routing authoritative: only a live matching static AV
 * HEAD may enable delivery. A redirect, mutation cookie, error, or different
 * representation remains on the original native application path. */
export function matchesNativePreviewMediaHead(media:NativePreviewManagedMedia,head:NativeApplicationFetchResult):boolean{
  return head.status===200&&head.bodyBase64===""&&head.setCookies.length===0&&
    !head.headers.location&&head.headers["content-type"]?.toLowerCase()===media.binding.mimeType&&
    head.headers["content-length"]===String(media.binding.byteLength);
}

export async function streamNativePreviewManagedMedia(request:Request,media:NativePreviewManagedMedia,requestId:string,budget?:ZoeBuildRequestBudget):Promise<Response>{
  const admit=()=>requirePrivateMediaReadBudget(media.scope.ownerId,media.scope.buildProjectId);
  if(budget)await budget.wait(admit);else await admit();
  const response=await verifiedSourceMediaResponse(request,{byteLength:media.binding.byteLength,mimeType:media.binding.mimeType,
    filenameStem:"source-media",requestId,sourceFile:{name:media.fileName,download:false}},media.scope,media.binding,
    (key,signal)=>createZoeBuildManagedBinaryChunkReader().readChunks(key,signal),budget?.signal);
  response.headers.set("Referrer-Policy","same-origin");
  response.headers.set("Cross-Origin-Resource-Policy","same-origin");
  return response;
}
