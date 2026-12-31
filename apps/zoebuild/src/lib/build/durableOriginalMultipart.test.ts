import {createHash} from "node:crypto";
import {describe,it,expect} from "vitest";
import {createDurableOriginalMultipart,multipartAdmission,sameMultipartAdmission,type MultipartJournal,type MultipartLocked,type MultipartPart,type MultipartScope,type MultipartSession} from "./durableOriginalMultipart";
import {planR2Multipart,type R2MultipartIdentity,type R2MultipartPart} from "@zoeskoul/build-application";
const owner={ownerId:"owner_test",buildProjectId:"build_test"},other={...owner,ownerId:"other_owner"};
const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const requestId="12345678-1234-4234-8234-123456789abc";
const bytes=new TextEncoder().encode("%PDF-test-original");
const request={name:"document.pdf",mimeType:"application/pdf",byteLength:bytes.length,sha256:digest(bytes),folderId:null,requestId};
function fixture(capacity=100*1024**3){
 let session:MultipartSession|undefined, reserved=0,tail=Promise.resolve();
 let parts=new Map<number,MultipartPart>();
 const events:string[]=[],remoteParts=new Map<number,Uint8Array>();
 let committed:Uint8Array|null=null,created:R2MultipartIdentity|null=null;
 const controls={beginFails:false,beginCreatedButFails:false,foreignRecovered:false,partFails:false,completeFails:false,completeCommitsButFails:false,corrupt:false,foreign:false};
 const journal:MultipartJournal={
  async admit(input){
   if(session){if(!sameMultipartAdmission(session,input))throw Error("BUILD_MEDIA_MULTIPART_CONFLICT");return session;}
   if(input.byteLength>capacity)throw Error("MEDIA_STORAGE_CAPACITY_REQUIRED");
   reserved=input.byteLength;session={...input,phase:"admitted",uploadId:null};events.push("reserved");return session;
  },
  async withLocked<T>(scope:MultipartScope,assetId:string,run:(tx:MultipartLocked)=>Promise<T>){
   const before=tail;let release!:()=>void;tail=new Promise<void>(r=>{release=r;});await before;
   try{
    if(!session||session.assetId!==assetId||session.scope.ownerId!==scope.ownerId||session.scope.buildProjectId!==scope.buildProjectId)throw Error("BUILD_MEDIA_NOT_FOUND");
    const original=session,originalParts=new Map(parts);
    try{return await run({session,findPart:async n=>parts.get(n)??null,listParts:async()=>[...parts.values()].sort((a,b)=>a.partNumber-b.partNumber),
     async insertPart(p){parts.set(p.partNumber,p);events.push("part-claimed");},
     async recordPart(n,etag){parts.set(n,{...parts.get(n)!,etag});events.push("part-recorded");},
     async setPhase(phase,uploadId){session={...session!,phase,uploadId};events.push(phase);}});}
    catch(error){session=original;parts=originalParts;throw error;}
   }finally{release();}
  },
 };
 const store={
  async begin(input:{key:string;writeId:string;byteLength:number;mimeType:string}){events.push("r2-begin");if(controls.beginFails)throw Error("lost begin");created={key:input.key,writeId:input.writeId,byteLength:input.byteLength,uploadId:"remote-id"};if(controls.beginCreatedButFails)throw Error("lost begin response");return created;},
  async recoverStartedUpload(){return controls.foreignRecovered&&created?{...created,writeId:"foreign"}:created;},
  async putPart(_id:R2MultipartIdentity,partNumber:number,data:Uint8Array){events.push("r2-part");remoteParts.set(partNumber,data.slice());if(controls.partFails)throw Error("lost part");return {partNumber,byteLength:data.byteLength,etag:`"${createHash("md5").update(data).digest("hex")}"`};},
  async complete(_id:R2MultipartIdentity,receipts:readonly R2MultipartPart[]){events.push("r2-complete");if(controls.completeFails)throw Error("lost completion");const output=new Uint8Array(receipts.reduce((sum,p)=>sum+p.byteLength,0));let offset=0;for(const p of receipts){output.set(remoteParts.get(p.partNumber)!,offset);offset+=p.byteLength;}committed=output;if(controls.completeCommitsButFails)throw Error("lost completion response");},
  async committedIdentity(){return controls.foreign?"different" as const:committed?"matching" as const:"absent" as const;},
  async readRange(r:{start:number;end:number}){const out=committed!.slice(r.start,r.end+1);if(controls.corrupt)out[0]^=1;return out;},
 };
 return {journal,store,controls,events,reserved:()=>reserved,session:()=>session,service:createDurableOriginalMultipart(journal,store)};
}
async function started(f:ReturnType<typeof fixture>){const s=await f.service.admit(owner,request);await f.service.start(owner,s.assetId);return s.assetId;}
async function uploaded(f:ReturnType<typeof fixture>){const id=await started(f);await f.service.uploadPart(owner,id,1,bytes);return id;}
describe("durable quota-driven original multipart protocol",()=>{
 it("plans an 80 GiB original against quota without buffering or dispatch",async()=>{
  const f=fixture();const large={...request,byteLength:80*1024**3};const s=await f.service.admit(owner,large);
  expect(s).toMatchObject({phase:"admitted",partCount:5120,receivedParts:[]});expect(f.reserved()).toBe(large.byteLength);expect(f.events).toEqual(["reserved"]);
  expect(await f.service.admit(owner,large)).toEqual(s);expect(f.events).toEqual(["reserved"]);
 });
 it("denies over-quota before remote writes and rejects invalid plan or mismatched names",async()=>{
  const f=fixture(10);await expect(f.service.admit(owner,request)).rejects.toThrow("MEDIA_STORAGE_CAPACITY_REQUIRED");expect(f.events).toEqual([]);
  expect(()=>multipartAdmission(owner,{...request,name:"bad.exe"})).toThrow("BUILD_MEDIA_MULTIPART_INVALID");
  expect(()=>multipartAdmission(owner,{...request,byteLength:Number.MAX_SAFE_INTEGER})).toThrow("BUILD_MEDIA_MULTIPART_INVALID");
  expect(()=>multipartAdmission(owner,{...request,ownerId:other.ownerId})).toThrow("BUILD_MEDIA_MULTIPART_INVALID");
 });
 it("binds admission to immutable scope and metadata and hides remote identifiers",async()=>{
  const f=fixture();const id=await started(f);const s=await f.service.status(owner,id);
  expect(Object.keys(s).sort()).toEqual(["assetId","byteLength","partBytes","partCount","phase","receivedParts"]);
  await expect(f.service.admit(owner,{...request,name:"other.pdf"})).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
  await expect(f.service.status(other,id)).rejects.toThrow("BUILD_MEDIA_NOT_FOUND");
  await expect(f.service.uploadPart(other,id,1,bytes)).rejects.toThrow("BUILD_MEDIA_NOT_FOUND");
  expect(f.events).toEqual(["reserved","starting","r2-begin","uploading"]);
 });
 it("does not blindly repeat an ambiguous begin or release its reservation",async()=>{
  const f=fixture();f.controls.beginFails=true;const {assetId}=await f.service.admit(owner,request);
  await expect(f.service.start(owner,assetId)).rejects.toThrow("lost begin");
  await expect(f.service.start(owner,assetId)).rejects.toThrow("BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED");
  expect(f.events.filter(e=>e==="r2-begin")).toHaveLength(1);expect(f.reserved()).toBe(bytes.length);expect(f.session()?.phase).toBe("starting");
 });
 it("serializes concurrent begin claims and reuses the original remote identity",async()=>{
  const f=fixture();const {assetId}=await f.service.admit(owner,request);
  const results=await Promise.allSettled([f.service.start(owner,assetId),f.service.start(owner,assetId)]);
  expect(results.some(r=>r.status==="fulfilled")).toBe(true);expect(f.events.filter(e=>e==="r2-begin")).toHaveLength(1);
  expect((await f.service.start(owner,assetId)).phase).toBe("uploading");
 });
 it("records the part digest before writing; retry after loss can only use identical bytes",async()=>{
  const f=fixture();const id=await started(f);f.controls.partFails=true;
  await expect(f.service.uploadPart(owner,id,1,bytes)).rejects.toThrow("lost part");
  expect(f.events.slice(-2)).toEqual(["part-claimed","r2-part"]);
  const changed=bytes.slice();changed[0]^=1;
  await expect(f.service.uploadPart(owner,id,1,changed)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
  f.controls.partFails=false;const part=await f.service.uploadPart(owner,id,1,bytes);
  expect(await f.service.uploadPart(owner,id,1,bytes)).toEqual(part);expect(f.events.filter(e=>e==="r2-part")).toHaveLength(2);
  expect((await f.service.status(owner,id)).receivedParts).toEqual([1]);
 });
 it("rejects invalid parts and incomplete completion without remote calls",async()=>{
  const f=fixture();const id=await started(f);
  await expect(f.service.uploadPart(owner,id,2,bytes)).rejects.toThrow("BUILD_MEDIA_MULTIPART_INVALID");
  await expect(f.service.uploadPart(owner,id,1,bytes.slice(1))).rejects.toThrow("BUILD_MEDIA_MULTIPART_INVALID");
  await expect(f.service.complete(owner,id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
  expect(f.events).toEqual(["reserved","starting","r2-begin","uploading"]);
 });
 it("completes only from recorded ordered receipts and verifies the entire immutable object",async()=>{
  const f=fixture();const data=new Uint8Array(16*1024**2+3).fill(9);
  const {assetId:id}=await f.service.admit(owner,{...request,byteLength:data.length,sha256:digest(data)});await f.service.start(owner,id);
  const plan=planR2Multipart(data.length);await f.service.uploadPart(owner,id,2,data.subarray(plan.partBytes));await f.service.uploadPart(owner,id,1,data.subarray(0,plan.partBytes));
  const result=await f.service.complete(owner,id);expect(result).toMatchObject({phase:"verified",receivedParts:[1,2]});
  expect(await f.service.complete(owner,id)).toEqual(result);expect(f.events.filter(e=>e==="r2-complete")).toHaveLength(1);expect(f.reserved()).toBe(data.length);
 });
 it("recovers a lost completion response without creating or charging another object",async()=>{
  const f=fixture();const id=await uploaded(f);f.controls.completeCommitsButFails=true;
  expect((await f.service.complete(owner,id)).phase).toBe("verified");expect(f.events.filter(e=>e==="r2-complete")).toHaveLength(1);expect(f.reserved()).toBe(bytes.length);
 });
 it("retains an unresolved completion and retries using the same immutable receipts",async()=>{
  const f=fixture();const id=await uploaded(f);f.controls.completeFails=true;
  await expect(f.service.complete(owner,id)).rejects.toThrow("lost completion");expect(f.session()?.phase).toBe("completing");
  f.controls.completeFails=false;expect((await f.service.complete(owner,id)).phase).toBe("verified");expect(f.events.filter(e=>e==="r2-begin")).toHaveLength(1);
 });
 it("never verifies a corrupt object or a foreign write identity",async()=>{
  const f=fixture();const id=await uploaded(f);f.controls.corrupt=true;
  await expect(f.service.complete(owner,id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_DIGEST_MISMATCH");expect(f.session()?.phase).toBe("completing");
  f.controls.corrupt=false;f.controls.foreign=true;await expect(f.service.complete(owner,id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED");
  expect(f.events.filter(e=>e==="r2-complete")).toHaveLength(1);expect(f.reserved()).toBe(bytes.length);
 });
});

it("records completion admission without doing R2 completion in the browser request",async()=>{
 const f=fixture();const id=await started(f);
 await expect(f.service.requestCompletion(owner,id)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
 await f.service.uploadPart(owner,id,1,bytes);
 const pending=await f.service.requestCompletion(owner,id);
 expect(pending.phase).toBe("completing");expect(f.events.filter(e=>e==="r2-complete")).toHaveLength(0);
 expect(await f.service.requestCompletion(owner,id)).toEqual(pending);
 expect((await f.service.complete(owner,id)).phase).toBe("verified");expect(f.events.filter(e=>e==="r2-complete")).toHaveLength(1);
});

it("recovers a lost begin response without creating a second remote upload or reservation",async()=>{
 const f=fixture();f.controls.beginCreatedButFails=true;const {assetId}=await f.service.admit(owner,request);
 await expect(f.service.start(owner,assetId)).rejects.toThrow("lost begin response");
 expect(f.session()?.phase).toBe("starting");
 expect((await f.service.start(owner,assetId)).phase).toBe("uploading");
 expect(f.session()?.uploadId).toBe("remote-id");expect(f.events.filter(e=>e==="r2-begin")).toHaveLength(1);expect(f.reserved()).toBe(bytes.length);
 await f.service.uploadPart(owner,assetId,1,bytes);expect((await f.service.complete(owner,assetId)).phase).toBe("verified");
});
it("rejects a recovery result for a different write identity",async()=>{
 const f=fixture();f.controls.beginCreatedButFails=true;const {assetId}=await f.service.admit(owner,request);
 await expect(f.service.start(owner,assetId)).rejects.toThrow("lost begin response");f.controls.foreignRecovered=true;
 await expect(f.service.start(owner,assetId)).rejects.toThrow("BUILD_MEDIA_MULTIPART_RECONCILIATION_REQUIRED");
 expect(f.session()?.phase).toBe("starting");expect(f.reserved()).toBe(bytes.length);
});

it("delegates completion without local commit or verification and retains the reservation on failure",async()=>{
 const f=fixture(),assetId=await uploaded(f);
 let attempts=0;
 const service=createDurableOriginalMultipart(f.journal,f.store,undefined,async(scope,id,identity)=>{
  expect(scope).toEqual(owner);expect(id).toBe(assetId);
  expect(identity.uploadId).toBe("remote-id");expect(f.session()?.phase).toBe("completing");
  if(++attempts===1)throw Error("remote unavailable");
 });
 await expect(service.complete(owner,assetId)).rejects.toThrow("remote unavailable");
 expect(f.session()?.phase).toBe("completing");expect(f.reserved()).toBe(bytes.length);
 expect((await service.complete(owner,assetId)).phase).toBe("verified");
 expect(attempts).toBe(2);expect(f.events.filter(e=>e==="r2-complete")).toEqual([]);
 expect(f.reserved()).toBe(bytes.length);
});

it("delegates creation and parts without a local adapter and retains journal authority on failure",async()=>{
 const f=fixture();let begins=0,parts=0;
 const service=createDurableOriginalMultipart(f.journal,undefined,undefined,async()=>{}, {
  async start(s,recover){
   expect(s.scope).toEqual(owner);expect(f.session()?.phase).toBe("starting");begins++;
   return recover?f.store.recoverStartedUpload():f.store.begin({key:s.key,writeId:s.writeId,byteLength:s.byteLength,mimeType:s.mimeType});
  },
  async part(s,id,n,data,hash){
   expect(s.scope).toEqual(owner);expect(f.session()?.phase).toBe("uploading");expect(hash).toBe(digest(data));
   expect(f.events.filter(e=>e==="part-claimed")).toHaveLength(1);parts++;
   return f.store.putPart(id,n,data);
  },
 });
 const {assetId}=await service.admit(owner,request);f.controls.beginCreatedButFails=true;
 await expect(service.start(owner,assetId)).rejects.toThrow("lost begin response");
 expect(f.session()?.phase).toBe("starting");expect(f.reserved()).toBe(bytes.length);
 expect((await service.start(owner,assetId)).phase).toBe("uploading");expect(begins).toBe(2);
 f.controls.partFails=true;await expect(service.uploadPart(owner,assetId,1,bytes)).rejects.toThrow("lost part");
 expect(f.reserved()).toBe(bytes.length);expect((await service.status(owner,assetId)).receivedParts).toEqual([]);
 const changed=bytes.slice();changed[0]^=1;
 await expect(service.uploadPart(owner,assetId,1,changed)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
 // A retry with the same journaled digest is allowed and records the receipt.
 f.controls.partFails=false;await service.uploadPart(owner,assetId,1,bytes);
 expect(parts).toBe(2);expect((await service.status(owner,assetId)).receivedParts).toEqual([1]);
 expect((await service.complete(owner,assetId)).phase).toBe("verified");expect(f.reserved()).toBe(bytes.length);
});
