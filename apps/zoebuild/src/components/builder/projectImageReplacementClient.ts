import {replacementMediaKind,IMAGE_REPLACEMENT_ASSET,isReplacementOperationId,type ImageReplacementCommand,type ImageReplacementStatus} from "@/lib/build/managedImageReplacementCommand";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {replacementRetryAfter} from "@/lib/build/projectImageReplacementPolling";
import {privateMediaPath} from "./projectMediaClient";
export const ZOE_MEDIA_REPLACEMENT_SAVED="zoebuild:managed-image-replacement-saved";
export type ReplacementSelection={sourceAssetId:string;baseVersion?:number}|{nodeId:string;baseVersion:number};
export type ReplacementPage=Readonly<{baseVersion:number;sourceAssetId:string;sourceName:string;mimeType:string;canUpload:boolean;items:readonly Readonly<{id:string;name:string}>[];nextCursor:string|null}>;
const record=(v:unknown):Record<string,unknown>|null=>v&&typeof v==="object"&&!Array.isArray(v)?v as Record<string,unknown>:null;
const asset=(v:unknown):v is string=>typeof v==="string"&&IMAGE_REPLACEMENT_ASSET.test(v);
const name=(v:unknown,max=240):v is string=>typeof v==="string"&&v.length>0&&v.length<=max&&!/[\x00-\x1f]/.test(v);
const version=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=1&&v<2147483647;
export function readReplacementPage(value:unknown):ReplacementPage{
 const v=record(value);
 if(!v||v.ok!==true||!version(v.baseVersion)||!asset(v.sourceAssetId)||!name(v.sourceName,1024)||typeof v.mimeType!=="string"||!replacementMediaKind(v.mimeType)||typeof v.canUpload!=="boolean"||!Array.isArray(v.items)||v.items.length>40||(v.nextCursor!==null&&!asset(v.nextCursor)))throw Error("Replacement choices could not be verified.");
 const seen=new Set<string>();const items=v.items.map((entry:unknown)=>{const r=record(entry);if(!r||!asset(r.id)||r.id===v.sourceAssetId||seen.has(r.id)||!name(r.name))throw Error("Replacement choices could not be verified.");seen.add(r.id);return {id:r.id,name:r.name};});
 return {baseVersion:v.baseVersion,sourceAssetId:v.sourceAssetId,sourceName:v.sourceName,mimeType:v.mimeType,canUpload:v.canUpload,items,nextCursor:v.nextCursor};
}
export function readReplacementStatus(value:unknown):ImageReplacementStatus{
 const v=record(value);
 if(!v||!isReplacementOperationId(v.operationId)||!asset(v.sourceAssetId)||!asset(v.replacementAssetId)||v.sourceAssetId===v.replacementAssetId||!version(v.baseVersion)||!(v.state==="queued"||v.state==="running"||v.state==="succeeded"||v.state==="failed"||v.state==="canceled")||(v.code!==null&&(typeof v.code!=="string"||!/^MANAGED_[A-Z0-9_]+$/.test(v.code)))||(v.state==="succeeded"?v.sourceVersion!==v.baseVersion+1:v.sourceVersion!==null))throw Error("Replacement status could not be verified.");
 return {operationId:v.operationId,sourceAssetId:v.sourceAssetId,replacementAssetId:v.replacementAssetId,baseVersion:v.baseVersion,state:v.state,code:v.code,sourceVersion:v.state==="succeeded"?v.baseVersion+1:null};
}
export function replacementMessage(code:unknown):string{
 if(typeof code==="string"&&code.startsWith("MANAGED_REPLACEMENT_VERIFY_")){
  if(code.includes("HEALTH_ENDPOINT"))return "The application health check failed. The previous file is still in use.";
  if(code.includes("LIMIT")||code.includes("BUSY"))return "Verification capacity is full. Retry later with the file already in Files.";
  return "Application verification could not finish. Your previous file is unchanged. You can reuse the upload in Files.";
 }
 switch(code){
 case "MANAGED_REPLACEMENT_STORAGE_MEASUREMENT_REQUIRED":return "Storage usage could not be verified. Retry later with the same files.";
 case "MANAGED_REPLACEMENT_READ_UNAVAILABLE":return "Storage could not confirm the selected files. Retry with the same files.";
 case "MANAGED_REPLACEMENT_STORAGE_CAPACITY_REQUIRED":return "Free some storage before retrying. Your previous file is still in use.";
 case "MANAGED_REPLACEMENT_ALREADY_PENDING":return "This replacement is already being verified. Follow its status in Code instead of submitting again.";
 case "MANAGED_REPLACEMENT_LINKS_UNAVAILABLE":return "This asset has no eligible verified source link. No source files were changed.";
 case "MANAGED_REPLACEMENT_PROMOTION_BASE_CHANGED":return "A newer source version is available. Reopen Replace after synchronization.";
 case "MANAGED_REPLACEMENT_MANIFEST_INTEGRITY_FAILED":case "MANAGED_DB_MANIFEST_INTEGRITY_FAILED":return "The saved media manifest could not be verified. No replacement was committed. Contact support.";
 case "MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED":case "MANAGED_REPLACEMENT_ORGANIZATION_CHANGED":case "MANAGED_REPLACEMENT_JOURNAL_CONFLICT":return "The selected files changed. Reopen Replace to review the current files.";
 case "MANAGED_REPLACEMENT_PROCESSING_LIMIT":return "This original exceeds the current replacement processing envelope. It remains available in Manage.";
 case "MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE":return "The required optimized image variants could not be prepared. The original application is unchanged.";
 case "MANAGED_REPLACEMENT_VERIFICATION_REJECTED":return "The replacement did not pass application verification. The saved application is unchanged.";
 case "MANAGED_REPLACEMENT_NOT_ACTIVATED":return "Verified replacement is not available yet.";
 default:return "Replacement could not be confirmed. The saved application is unchanged unless the durable status reports a successful revision.";
 }
}
export class ImageReplacementRequestError extends Error{
 constructor(readonly code:unknown,readonly status?:number,readonly retryAfterMs?:number|null){super(replacementMessage(code));}
}
const endpoint=(projectId:string)=>`${privateMediaPath(projectId)}/replacement`;
async function request(projectId:string,query:URLSearchParams,signal:AbortSignal,transport:typeof fetch,command?:ImageReplacementCommand){
 const requestSignal=command?signal:AbortSignal.any([signal,AbortSignal.timeout(timing.replacementRead.requestMs)]);
 const response=await transport(endpoint(projectId)+(query.size?`?${query}`:""),{method:command?"POST":"GET",credentials:"same-origin",cache:"no-store",signal:requestSignal,...(command?{headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}:{})});
 const payload=record(await response.json().catch(()=>null));
 if(requestSignal.aborted)throw requestSignal.reason;
 if(!response.ok||payload?.ok!==true)throw new ImageReplacementRequestError(payload?.code,response.status,replacementRetryAfter(response.headers.get("Retry-After")));return payload;
}
export async function listReplacementCandidates(projectId:string,selection:ReplacementSelection,cursor:string|null,signal:AbortSignal,transport:typeof fetch=fetch){
 const params=new URLSearchParams();if("sourceAssetId" in selection)params.set("sourceAssetId",selection.sourceAssetId);else params.set("nodeId",selection.nodeId);if(selection.baseVersion!==undefined)params.set("baseVersion",String(selection.baseVersion));if(cursor)params.set("cursor",cursor);
 return readReplacementPage(await request(projectId,params,signal,transport));
}
export async function submitImageReplacement(projectId:string,command:ImageReplacementCommand,signal:AbortSignal,transport:typeof fetch=fetch){
 const s=readReplacementStatus((await request(projectId,new URLSearchParams(),signal,transport,command)).operation);
 if(s.operationId!==command.operationId||s.baseVersion!==command.baseVersion||s.sourceAssetId!==command.sourceAssetId||s.replacementAssetId!==command.replacementAssetId)throw Error("Replacement status could not be verified.");return s;
}
export async function readImageReplacementStatus(projectId:string,operationId:string,signal:AbortSignal,transport:typeof fetch=fetch){
 const s=readReplacementStatus((await request(projectId,new URLSearchParams({operationId}),signal,transport)).operation);if(s.operationId!==operationId)throw Error("Replacement status could not be verified.");return s;
}
export async function listReplacementActivity(projectId:string,signal:AbortSignal,transport:typeof fetch=fetch){
 const p=await request(projectId,new URLSearchParams(),signal,transport);if(!Array.isArray(p.operations)||p.operations.length>20)throw Error("Replacement activity could not be verified.");return p.operations.map(readReplacementStatus);
}

/** Only a new durable revision may wake the editor. Popup and Code share the
 * same per-tab high-water mark. Historical rows remain available in activity. */
export function replacementNotifications(){
  const latest=new Map<string,number>();
  return (projectId:string,row:ImageReplacementStatus)=>{
    if(row.state!=="succeeded"||!row.sourceVersion||row.sourceVersion<=(latest.get(projectId)??0))return false;
    latest.set(projectId,row.sourceVersion);
    if(latest.size>64)latest.delete(latest.keys().next().value!);
    return true;
  };
}
