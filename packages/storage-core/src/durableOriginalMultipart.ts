import {createHash,randomBytes} from "node:crypto";
import {isWebsiteLibraryFileMime,PROJECT_FILE_MAX_BYTES,buildMediaObjectKey,projectFileMimeForName} from "@zoeskoul/build-contracts";
import {planR2Multipart,r2MultipartPartBytes,type R2MultipartIdentity,type R2MultipartPart} from "./cloudflareR2ObjectStore";
import {isProjectAssetNameForMime,isProjectFolderId} from "./projectFileOrganizationContract";
import {verifyOriginalMultipartObject,reconcileOriginalMultipartCommit} from "./verifyOriginalMultipartObject";
import type {createCloudflareR2OriginalMultipartStore} from "./cloudflareR2ObjectStore";
import {MediaHttpError} from "./error";

export type MultipartScope=Readonly<{ownerId:string;buildProjectId:string}>;
export type MultipartPhase="admitted"|"starting"|"uploading"|"completing"|"verified"|"ready"|"canceling"|"rejected";
export type MultipartAdmission=Readonly<{scope:MultipartScope;assetId:string;key:string;writeId:string;name:string;folderId:string|null;mimeType:string;kind:"file"|"image"|"video";byteLength:number;sha256:string}>;
export type MultipartSession=MultipartAdmission&Readonly<{phase:MultipartPhase;uploadId:string|null}>;
export type MultipartPart=Readonly<{partNumber:number;byteLength:number;sha256:string;etag:string|null}>;
export type MultipartLocked=Readonly<{
 session:MultipartSession;
 findPart(partNumber:number):Promise<MultipartPart|null>;
 listParts():Promise<readonly MultipartPart[]>;
 insertPart(part:MultipartPart):Promise<void>;
 recordPart(partNumber:number,etag:string):Promise<void>;
 setPhase(phase:MultipartPhase,uploadId:string|null):Promise<void>;
}>;
export interface MultipartJournal {
 admit(input:MultipartAdmission):Promise<MultipartSession>;
 withLocked<T>(scope:MultipartScope,assetId:string,run:(tx:MultipartLocked)=>Promise<T>):Promise<T>;
}
type Store=Pick<ReturnType<typeof createCloudflareR2OriginalMultipartStore>,"begin"|"recoverStartedUpload"|"putPart"|"complete"|"committedIdentity"|"readRange">;
const sha=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");
const invalid=()=>new MediaHttpError(400,"BUILD_MEDIA_MULTIPART_INVALID");
const conflict=()=>new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
const unavailable=()=>new MediaHttpError(503,"BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED");
const isDigest=(value:unknown):value is string=>typeof value==="string"&&/^[a-f0-9]{64}$/.test(value);
const isUploadId=(value:unknown):value is string=>typeof value==="string"&&value.length>0&&value.length<=2048&&!/[^\x21-\x7e]/.test(value);
const validAssetId=(value:unknown):value is string=>typeof value==="string"&&/^asset_[a-f0-9]{32}$/.test(value);
const imageMimes=["image/png","image/jpeg","image/webp"];

/** Only the caller's authenticated scope enters this builder. Request IDs are
 * replay identities, not credentials. A changed request cannot reuse a hold. */
export function multipartAdmission(scope:MultipartScope,value:unknown):MultipartAdmission {
 if(!value||typeof value!=="object"||Array.isArray(value))throw invalid();
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="byteLength,folderId,mimeType,name,requestId,sha256"||
   typeof v.requestId!=="string"||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v.requestId)||
   typeof v.byteLength!=="number"||typeof v.mimeType!=="string"||!isDigest(v.sha256)||
   (v.folderId!==null&&!isProjectFolderId(v.folderId))||!isProjectAssetNameForMime(v.name,v.mimeType))throw invalid();
 try{planR2Multipart(v.byteLength);}catch{throw invalid();}
 const kind=v.mimeType==="video/mp4"?"video":imageMimes.includes(v.mimeType)?"image":projectFileMimeForName(v.name)===v.mimeType?"file":null;
 if(!kind||(isWebsiteLibraryFileMime(v.mimeType)&&v.byteLength>PROJECT_FILE_MAX_BYTES))throw invalid();
 const assetId=`asset_${sha(JSON.stringify(["zoe-original-multipart-v1",scope.ownerId,scope.buildProjectId,v.requestId])).slice(0,32)}`;
 return {scope,assetId,key:buildMediaObjectKey(scope,assetId,v.sha256),writeId:randomBytes(16).toString("hex"),name:v.name,folderId:v.folderId,mimeType:v.mimeType,kind,byteLength:v.byteLength,sha256:v.sha256};
}
export function sameMultipartAdmission(a:MultipartAdmission,b:MultipartAdmission):boolean {
 return a.assetId===b.assetId&&a.scope.ownerId===b.scope.ownerId&&a.scope.buildProjectId===b.scope.buildProjectId&&a.key===b.key&&a.name===b.name&&a.folderId===b.folderId&&a.mimeType===b.mimeType&&a.kind===b.kind&&a.byteLength===b.byteLength&&a.sha256===b.sha256;
}
function identity(s:MultipartSession):R2MultipartIdentity {
 if(!isUploadId(s.uploadId))throw conflict();
 return {key:s.key,writeId:s.writeId,byteLength:s.byteLength,uploadId:s.uploadId};
}
function publicState(s:MultipartSession,parts:readonly MultipartPart[]) {
 const plan=planR2Multipart(s.byteLength);
 return {assetId:s.assetId,phase:s.phase,byteLength:s.byteLength,partBytes:plan.partBytes,partCount:plan.partCount,
   receivedParts:parts.filter(p=>p.etag!==null).map(p=>p.partNumber).sort((a,b)=>a-b)};
}

/** Server-only protocol. All journal operations finish before external I/O.
 * No route may expose this until bounded inspection, cancellation/recovery and
 * streaming delivery are wired. Never release a hold on an uncertain response. */
export function createDurableOriginalMultipart(journal:MultipartJournal,store:Store|undefined,
 verify?:(scope:MultipartScope,assetId:string,id:R2MultipartIdentity)=>Promise<void>,
 finishRemote?:(scope:MultipartScope,assetId:string,id:R2MultipartIdentity)=>Promise<void>,
 writeRemote?:{
  start:(s:MultipartSession,recover:boolean)=>Promise<R2MultipartIdentity|null>;
  part:(s:MultipartSession,id:R2MultipartIdentity,partNumber:number,bytes:Uint8Array,digest:string)=>Promise<R2MultipartPart>;
 }) {
 const local=()=>{if(!store)throw unavailable();return store;};
 const locked=<T>(scope:MultipartScope,assetId:string,run:(tx:MultipartLocked)=>Promise<T>)=>{
  if(!validAssetId(assetId))throw invalid();return journal.withLocked(scope,assetId,run);
 };
 const status=(scope:MultipartScope,assetId:string)=>locked(scope,assetId,async tx=>publicState(tx.session,await tx.listParts()));
 const claimCompletion=(scope:MultipartScope,assetId:string)=>locked(scope,assetId,async tx=>{
    const s=tx.session;
    if(s.phase==="verified"||s.phase==="ready")return null;
    if(s.phase!=="uploading"&&s.phase!=="completing")throw conflict();
    const plan=planR2Multipart(s.byteLength),rows=await tx.listParts();
    const parts:R2MultipartPart[]=[];
    if(rows.length!==plan.partCount)throw conflict();
    for(let i=0;i<rows.length;i++){
     const row=rows[i]!;
     if(row.partNumber!==i+1||row.byteLength!==r2MultipartPartBytes(plan,i+1)||row.etag===null||!/^"[0-9a-f]{32}"$/.test(row.etag))throw conflict();
     parts.push({partNumber:row.partNumber,byteLength:row.byteLength,etag:row.etag});
    }
    if(s.phase==="uploading")await tx.setPhase("completing",s.uploadId);
    return {id:identity(s),parts};
   });
 return {
  async admit(scope:MultipartScope,request:unknown){
   const input=multipartAdmission(scope,request),session=await journal.admit(input);
   if(!sameMultipartAdmission(session,input))throw conflict();
   return status(scope,session.assetId);
  },
  status,
  async start(scope:MultipartScope,assetId:string){
   const claim=await locked(scope,assetId,async tx=>{
    const s=tx.session;
    if(s.phase==="starting")return {session:s,recover:true};
    if(s.phase!=="admitted")return null;
    await tx.setPhase("starting",null);return {session:s,recover:false};
   });
   if(claim){
    const s=claim.session,input={key:s.key,writeId:s.writeId,byteLength:s.byteLength};
    // A lost response does not authorize another CreateMultipartUpload.
    const remote=writeRemote?await writeRemote.start(s,claim.recover):claim.recover?await local().recoverStartedUpload(input):await local().begin({...input,mimeType:s.mimeType});
    if(!remote||remote.key!==s.key||remote.writeId!==s.writeId||remote.byteLength!==s.byteLength||!isUploadId(remote.uploadId))throw unavailable();
    await locked(scope,assetId,async tx=>{
     if(tx.session.writeId!==s.writeId||!sameMultipartAdmission(tx.session,s))throw conflict();
     if(tx.session.phase!=="starting"){
      // The original begin response and recovery can race. Only the exact
      // already-persisted remote identity is an idempotent success.
      if(tx.session.uploadId===remote.uploadId)return;
      throw conflict();
     }
     if(tx.session.uploadId!==null||(await tx.listParts()).length!==0)throw conflict();
     await tx.setPhase("uploading",remote.uploadId);
    });
   }
   return status(scope,assetId);
  },
  async uploadPart(scope:MultipartScope,assetId:string,partNumber:number,input:Uint8Array){
   // Copy only one canonical part, never the full object; hash before remote I/O.
   if(!(input instanceof Uint8Array)||!input.byteLength)throw invalid();
   const claim=await locked(scope,assetId,async tx=>{
    const s=tx.session;
    let size:number;try{size=r2MultipartPartBytes(planR2Multipart(s.byteLength),partNumber);}catch{throw invalid();}
    if(input.byteLength!==size)throw invalid();
    const bytes=Uint8Array.from(input),digest=sha(bytes);
    const old=await tx.findPart(partNumber);
    if(old&&(old.sha256!==digest||old.byteLength!==size))throw conflict();
    if(old?.etag)return {receipt:{partNumber,byteLength:size,etag:old.etag}} as const;
    if(s.phase!=="uploading")throw conflict();
    if(!old)await tx.insertPart({partNumber,byteLength:size,sha256:digest,etag:null});
    return {session:s,id:identity(s),bytes,digest} as const;
   });
   if("receipt" in claim)return claim.receipt;
   const part=writeRemote?await writeRemote.part(claim.session,claim.id,partNumber,claim.bytes,claim.digest):await local().putPart(claim.id,partNumber,claim.bytes);
   if(part.partNumber!==partNumber||part.byteLength!==claim.bytes.byteLength||!/^"[0-9a-f]{32}"$/.test(part.etag))throw unavailable();
   await locked(scope,assetId,async tx=>{
    const old=await tx.findPart(partNumber);
    if(!old||old.sha256!==claim.digest||old.byteLength!==part.byteLength||tx.session.uploadId!==claim.id.uploadId)throw conflict();
    if(old.etag!==null){if(old.etag!==part.etag)throw conflict();return;}
    if(tx.session.phase!=="uploading")throw conflict();
    await tx.recordPart(partNumber,part.etag);
   });
   return part;
  },
  async requestCompletion(scope:MultipartScope,assetId:string){
   await claimCompletion(scope,assetId);
   return status(scope,assetId);
  },
  async complete(scope:MultipartScope,assetId:string,check:()=>Promise<void>=async()=>{}){
   await check();
   const claim=await claimCompletion(scope,assetId);
   if(claim){
    await check();
    if(finishRemote)await finishRemote(scope,assetId,claim.id);
    else{
     await reconcileOriginalMultipartCommit(local(),claim.id,claim.parts,check);
     if(verify){await check();await verify(scope,assetId,claim.id);}
     else await verifyOriginalMultipartObject(local(),claim.id,check);
    }
    await check();
    await locked(scope,assetId,async tx=>{
     if(tx.session.uploadId!==claim.id.uploadId||tx.session.writeId!==claim.id.writeId)throw conflict();
     if(tx.session.phase==="verified"||tx.session.phase==="ready")return;
     if(tx.session.phase!=="completing")throw conflict();
     await tx.setPhase("verified",claim.id.uploadId);
    });
   }
   return status(scope,assetId);
  },
 };
}
