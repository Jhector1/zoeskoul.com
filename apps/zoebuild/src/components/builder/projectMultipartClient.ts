import {digestProjectUpload,projectUploadReplayId} from "./projectUploadDigest";
import {multipartOriginalMime,MULTIPART_PART_ENVELOPE} from "@/lib/build/originalMultipartPolicy";
import {isProjectFolderId} from "@/lib/build/projectFileOrganizationContract";
export type ProjectUploadProgress=Readonly<{phase:"hashing"|"uploading"|"verifying"|"rejected"|"canceling";bytes:number;total:number;assetId?:string;canCancel?:boolean}>;
type Session={assetId:string;phase:"admitted"|"starting"|"uploading"|"completing"|"verified"|"ready"|"rejected"|"canceling";byteLength:number;partBytes:number;partCount:number;receivedParts:number[]};
function readSession(value:unknown,size:number,id?:string):Session{
 if(!value||typeof value!=="object")throw Error("Invalid upload session receipt.");
 const s=value as Session;
 if(!/^asset_[a-f0-9]{32}$/.test(s.assetId)||id!==undefined&&s.assetId!==id||!["admitted","starting","uploading","completing","verified","ready","rejected","canceling"].includes(s.phase)||s.byteLength!==size||s.partBytes!==MULTIPART_PART_ENVELOPE||s.partCount!==Math.ceil(size/s.partBytes)||!Array.isArray(s.receivedParts)||s.receivedParts.some(n=>!Number.isSafeInteger(n)||n<1||n>s.partCount)||new Set(s.receivedParts).size!==s.receivedParts.length)throw Error("Invalid upload session receipt.");
 return s;
}
async function delay(ms:number,signal:AbortSignal){
 signal.throwIfAborted();await new Promise<void>((resolve,reject)=>{const abort=()=>{clearTimeout(timer);signal.removeEventListener("abort",abort);reject(signal.reason);};const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},ms);signal.addEventListener("abort",abort,{once:true});});
}
/** Retry is explicit at the file level: selecting the same bytes/name/folder
 * recomputes the same admission identity and skips already acknowledged parts. */
export async function uploadMultipartProjectOriginal(input:{base:string;projectId:string;file:File;mimeType:string;folderId?:string;signal:AbortSignal;transport:typeof fetch;onProgress?:(progress:ProjectUploadProgress)=>void}):Promise<unknown>{
 const {base,projectId,file,mimeType,folderId,signal,transport,onProgress}=input;
 const progress=(phase:ProjectUploadProgress["phase"],bytes:number,assetId?:string,canCancel=false)=>onProgress?.({phase,bytes,total:file.size,...(assetId?{assetId,canCancel}:{})});
 progress("hashing",0);const sha256=await digestProjectUpload(file,signal,n=>progress("hashing",n));

 const command=async(action:string,assetId?:string,part?:number,body?:BodyInit,type?:string)=>{
  const query=new URLSearchParams({action,...(assetId?{assetId}:{}),...(part===undefined?{}:{part:String(part)})});
  signal.throwIfAborted();const response=await transport(`${base}/multipart?${query}`,{method:"POST",credentials:"same-origin",cache:"no-store",signal,...(body===undefined?{}:{body}),...(type?{headers:{"Content-Type":type}}:{})});
  const value=await response.json().catch(()=>null);
  if(!response.ok||value?.ok!==true){
   if(value?.code==="BUILD_MEDIA_MULTIPART_CANCELED")return value;
   if(value?.code==="MEDIA_STORAGE_CAPACITY_REQUIRED")throw Error("Not enough available account storage. Free storage or change your plan.");
   if(value?.code==="BUILD_MEDIA_MULTIPART_NOT_ACTIVATED")throw Error("Large-file upload is not activated on this deployment.");
   if(value?.code==="BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED")throw Error("Upload initialization requires reconciliation. Do not start another upload of this file.");
   throw Error("Upload not confirmed. Select the same file in this folder to resume.");
  }
  return value;
 };
 let admitted:Awaited<ReturnType<typeof command>>;
 // The server reports a released tombstone only after authoritative settlement.
 // Never create another attempt merely because a request or network failed.
 for(let attempt=0;;attempt++){
  const requestId=projectUploadReplayId(projectId,folderId??null,file.name,file.size,sha256,attempt);
  admitted=await command("admit",undefined,undefined,JSON.stringify({requestId,name:file.name,folderId:folderId??null,mimeType,byteLength:file.size,sha256}),"application/json");
  if(admitted.code!=="BUILD_MEDIA_MULTIPART_CANCELED")break;
 }
 let session=readSession(admitted.session,file.size),id=session.assetId;
 if(session.phase==="admitted"||session.phase==="starting")session=readSession((await command("start",id)).session,file.size,id);
 if(session.phase==="uploading"){
  const received=new Set(session.receivedParts);
  const partLength=(n:number)=>Math.min(session.partBytes,file.size-(n-1)*session.partBytes);
  let sent=session.receivedParts.reduce((sum,n)=>sum+partLength(n),0);progress("uploading",sent,id,true);
  for(let n=1;n<=session.partCount;n++){
   if(received.has(n))continue;
   const start=(n-1)*session.partBytes,part=file.slice(start,start+partLength(n));
   const receipt=await command("part",id,n,part,"application/octet-stream");
   if(receipt.partNumber!==n||receipt.byteLength!==part.size)throw Error("Invalid upload part receipt.");
   sent+=part.size;progress("uploading",sent,id,true);
  }
  session=readSession((await command("finish",id)).session,file.size,id);
 }
 while(true){
  if(session.phase==="canceling")throw Error("Cancellation is pending on the server. Select the same file after cleanup to upload again.");
  if(session.phase==="rejected"){
   progress("rejected",file.size,id,true);
   // Keep the operation and its explicit Cancel action visible; no destructive
   // cleanup is implied merely by a failed validation.
   await delay(5000,signal);session=readSession((await command("status",id)).session,file.size,id);continue;
  }
  if(!["completing","verified","ready"].includes(session.phase))throw Error("Upload is not ready for verification. Select the same file to resume.");
  progress("verifying",file.size,id,session.phase==="verified");
  const result=await command("status",id);session=readSession(result.session,file.size,id);
  if(session.phase==="ready"){
   if(!result.asset||result.asset.id!==id)throw Error("Invalid upload completion receipt.");return result.asset;
  }
  await delay(5000,signal);
 }
}

export async function cancelMultipartProjectOriginal(base:string,assetId:string,transport:typeof fetch=fetch,signal?:AbortSignal){
 if(!/^asset_[a-f0-9]{32}$/.test(assetId))throw Error("Invalid upload session.");
 const response=await transport(`${base}/multipart?${new URLSearchParams({action:"cancel",assetId})}`,{method:"POST",credentials:"same-origin",cache:"no-store",signal});
 const result=await response.json().catch(()=>null);
 if(!response.ok||result?.ok!==true||result.session?.assetId!==assetId||!["canceling","canceled"].includes(result.session.phase))throw Error("Cancellation not confirmed. Select the same file to inspect its current upload state.");
 return result.session.phase as "canceling"|"canceled";
}

export type PendingProjectUpload=Readonly<{assetId:string;phase:Exclude<Session["phase"],"ready">|"purging";name:string;folderId:string|null;mimeType:string;byteLength:number;receivedBytes:number}>;
export const canCancelPendingProjectUpload=(phase:PendingProjectUpload["phase"])=>["admitted","uploading","verified","rejected"].includes(phase);
export async function listPendingProjectUploads(base:string,cursor:string|null,transport:typeof fetch=fetch,signal?:AbortSignal):Promise<{sessions:PendingProjectUpload[];nextCursor:string|null}|null>{
 const query=new URLSearchParams({action:"list",...(cursor?{cursor}:{})});
 const response=await transport(`${base}/multipart?${query}`,{method:"POST",credentials:"same-origin",cache:"no-store",signal});
 const data=await response.json().catch(()=>null);
 if(!response.ok&&data?.code==="BUILD_MEDIA_MULTIPART_NOT_ACTIVATED")return null;
 if(!response.ok||data?.ok!==true||!Array.isArray(data.sessions)||data.sessions.length>40)throw Error("Pending uploads are temporarily unavailable.");
 let prior=cursor??"";
 const sessions:PendingProjectUpload[]=data.sessions.map((value:unknown)=>{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid pending upload receipt.");
  const row=value as PendingProjectUpload;
  if(typeof row.assetId!=="string"||!/^asset_[a-f0-9]{32}$/.test(row.assetId)||row.assetId<=prior||!["admitted","starting","uploading","completing","verified","rejected","canceling","purging"].includes(row.phase)||typeof row.name!=="string"||typeof row.mimeType!=="string"||multipartOriginalMime(row.name,row.byteLength)!==row.mimeType||!Number.isSafeInteger(row.receivedBytes)||row.receivedBytes<0||row.receivedBytes>row.byteLength||(row.folderId!==null&&!isProjectFolderId(row.folderId)))throw Error("Invalid pending upload receipt.");
  prior=row.assetId;
  return {assetId:row.assetId,phase:row.phase,name:row.name,folderId:row.folderId,mimeType:row.mimeType,byteLength:row.byteLength,receivedBytes:row.receivedBytes};
 });
 if(data.nextCursor!==null&&(sessions.length!==40||data.nextCursor!==prior))throw Error("Invalid pending upload cursor.");
 return {sessions,nextCursor:data.nextCursor};
}

/** Explicit deletion request for a trashed, immutable original. Receipt means
 * queued, not freed storage. The existing pending list tracks verification. */
export async function purgeCompletedProjectOriginal(base:string,assetId:string,trashedAt:string,transport:typeof fetch=fetch,signal?:AbortSignal){
 if(!/^asset_[a-f0-9]{32}$/.test(assetId))throw Error("Invalid file identity.");
 const response=await transport(`${base}/multipart?${new URLSearchParams({action:"purge",assetId})}`,{method:"POST",credentials:"same-origin",cache:"no-store",signal,headers:{"Content-Type":"application/json"},body:JSON.stringify({trashedAt})});
 const result=await response.json().catch(()=>null);
 if(result?.code==="BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN")throw Error("This file is still referenced or its retained history cannot prove it is unused. It remains in Trash and continues to use storage.");
 if(!response.ok||result?.ok!==true||result.session?.assetId!==assetId||!["purging","purged"].includes(result.session.phase))throw Error("Permanent deletion was not confirmed. Refresh files before trying again.");
 return result.session.phase as "purging"|"purged";
}
