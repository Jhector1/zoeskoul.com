import {createHash,randomUUID} from "node:crypto";
import {expect,it,vi} from "vitest";
import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {MANAGED_BINARY_RESOURCE} from "@zoeskoul/platform-server/billing/platformResourceLedger";
import {createDurableOriginalMultipart} from "./durableOriginalMultipart";
import {createPrismaOriginalMultipartJournal,cancelUnstartedOriginalMultipart,promoteInspectedOriginalMultipart,requestOwnedOriginalMultipartCancellation,settleCanceledOriginalMultipart,listOwnedOriginalMultipartPending} from "./prismaOriginalMultipartJournal";
import {requestOwnedCompletedOriginalPurge,advanceOwnedCompletedOriginalPurge} from "./ownedOriginalPurge";
import {confirmOriginalMultipartCancellation} from "./cancelOriginalMultipart";
import {assertPrivateProjectFile,type R2MultipartIdentity} from "@zoeskoul/build-application";
vi.mock("server-only",()=>({}));

it.runIf(process.env.NATIVE_STORAGE_INVENTORY_ACCEPTANCE==="LOCAL_55432_LEARNOIR")("atomically admits and settles original multipart on the isolated PostgreSQL fixture",async()=>{
 const url=new URL(process.env.DATABASE_URL??"");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");
 const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
 const nonce=randomUUID(),ownerId=`multipart-${nonce}`,codeProjectId=`code-${nonce}`,buildProjectId=`build-${nonce}`;
 const scope={ownerId,buildProjectId},account={userId:ownerId,resource:MANAGED_BINARY_RESOURCE};
 const rollback=new Error("MULTIPART_SYNTHETIC_ROLLBACK");
 const bytes=new TextEncoder().encode("%PDF-test-verified");
 const request={name:"receipt.pdf",mimeType:"application/pdf",byteLength:bytes.length,sha256:createHash("sha256").update(bytes).digest("hex"),folderId:null,requestId:randomUUID()};
 try{
  const [identity]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
  expect(identity?.ok).toBe(true);
  await expect(db.$transaction(async tx=>{
   await tx.user.create({data:{id:ownerId}});
   await tx.codeProject.create({data:{id:codeProjectId,ownerId,title:"Synthetic multipart journal",language:"web",workspace:{}}});
   await tx.buildProject.create({data:{id:buildProjectId,codeProjectId,stackId:"tanstack-start-v1"}});
   await tx.platformResourceAccount.create({data:{...account,includedUnits:100n*1024n**3n,usedUnits:0n,meteredAt:new Date()}});
   // Rollback-only SQL fixture using the same adapter operations inside one
   // outer ReadCommitted transaction. No production rows or actual R2 writes.
   const scopedClient={$transaction:(fn:(t:Prisma.TransactionClient)=>Promise<unknown>)=>fn(tx),buildMediaOriginalPurge:tx.buildMediaOriginalPurge} as unknown as PrismaClient;
   const journal=createPrismaOriginalMultipartJournal(scopedClient);
   let committed=false,dispatched=0,loseBegin=false,started:R2MultipartIdentity|null=null;
   const store={
    async begin(input:{key:string;writeId:string;byteLength:number;mimeType:string}){dispatched++;started={key:input.key,writeId:input.writeId,byteLength:input.byteLength,uploadId:"synthetic-upload-id"};if(loseBegin)throw Error("synthetic lost begin response");return started;},
    async recoverStartedUpload(input:{key:string;writeId:string;byteLength:number}){return started&&started.key===input.key&&started.writeId===input.writeId?started:null;},
    async putPart(_id:R2MultipartIdentity,partNumber:number,data:Uint8Array){return {partNumber,byteLength:data.byteLength,etag:`"${createHash("md5").update(data).digest("hex")}"`};},
    async complete(){committed=true;},async committedIdentity(){return committed?"matching" as const:"absent" as const;},
    async readRange(r:{start:number;end:number}){return bytes.slice(r.start,r.end+1);},
   };
   const service=createDurableOriginalMultipart(journal,store);
   const large=await service.admit(scope,{...request,requestId:randomUUID(),byteLength:80*1024**3});
   expect(large.partCount).toBe(5120);expect(dispatched).toBe(0);
   const listed=await listOwnedOriginalMultipartPending(scope,null,scopedClient);
   expect(listed).toEqual({sessions:[{assetId:large.assetId,phase:"admitted",name:request.name,folderId:null,mimeType:request.mimeType,byteLength:80*1024**3,receivedBytes:0}],nextCursor:null});
   await expect(listOwnedOriginalMultipartPending({...scope,ownerId:"foreign-owner"},null,scopedClient)).rejects.toThrow();
   expect(await tx.buildMediaAsset.findUniqueOrThrow({where:{id:large.assetId}})).toMatchObject({state:"pending",byteLength:80n*1024n**3n});
   const hold=(assetId:string)=>tx.platformResourceReservation.findUniqueOrThrow({where:{userId_resource_operationKey:{...account,operationKey:`media-upload:${assetId}`}}});
   expect(await hold(large.assetId)).toMatchObject({state:"reserved",maximumUnits:80n*1024n**3n});
   await expect(service.admit(scope,{...request,requestId:randomUUID(),byteLength:30*1024**3})).rejects.toThrow("MEDIA_STORAGE_CAPACITY_REQUIRED");
   await cancelUnstartedOriginalMultipart(scope,large.assetId,scopedClient);
   expect(await hold(large.assetId)).toMatchObject({state:"released",settledUnits:0n});
   expect(await tx.buildMediaAsset.count({where:{id:large.assetId}})).toBe(0);
   expect(await listOwnedOriginalMultipartPending(scope,null,scopedClient)).toEqual({sessions:[],nextCursor:null});
   const canceled=await service.admit(scope,{...request,requestId:randomUUID()});await service.start(scope,canceled.assetId);
   await requestOwnedOriginalMultipartCancellation(scope,canceled.assetId,scopedClient);
   expect((await service.status(scope,canceled.assetId)).phase).toBe("canceling");
   expect(await hold(canceled.assetId)).toMatchObject({state:"reserved"});
   const cancellation=await journal.withLocked(scope,canceled.assetId,async tx=>tx.session);
   await confirmOriginalMultipartCancellation(cancellation,{async abort(){},async isUploadAbsent(){return true;},async committedIdentity(){return "absent";},async removeNative(){throw Error("unexpected object removal");}});
   await settleCanceledOriginalMultipart(scope,cancellation,scopedClient);
   expect(await hold(canceled.assetId)).toMatchObject({state:"released",settledUnits:0n});
   expect(await tx.buildMediaAsset.count({where:{id:canceled.assetId}})).toBe(0);
   const small=await service.admit(scope,request);loseBegin=true;
   await expect(service.start(scope,small.assetId)).rejects.toThrow("synthetic lost begin response");
   expect((await service.status(scope,small.assetId)).phase).toBe("starting");
   expect(await hold(small.assetId)).toMatchObject({state:"reserved"});
   expect((await service.start(scope,small.assetId)).phase).toBe("uploading");
   await expect(cancelUnstartedOriginalMultipart(scope,small.assetId,scopedClient)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CONFLICT");
   await service.uploadPart(scope,small.assetId,1,bytes);
   expect((await listOwnedOriginalMultipartPending(scope,null,scopedClient)).sessions).toMatchObject([{assetId:small.assetId,phase:"uploading",receivedBytes:bytes.length}]);
   await service.complete(scope,small.assetId);
   expect(await hold(small.assetId)).toMatchObject({state:"reserved",settledUnits:0n});
   expect(await tx.buildMediaAsset.findUniqueOrThrow({where:{id:small.assetId}})).toMatchObject({state:"pending"});
   assertPrivateProjectFile(bytes,request.name,request.mimeType);
   const metadata={width:null,height:null,durationMs:null};
   await promoteInspectedOriginalMultipart(scope,small.assetId,metadata,scopedClient);
   await promoteInspectedOriginalMultipart(scope,small.assetId,metadata,scopedClient);
   expect(await hold(small.assetId)).toMatchObject({state:"settled",settledUnits:BigInt(bytes.length)});
   expect(await tx.buildMediaAsset.findUniqueOrThrow({where:{id:small.assetId}})).toMatchObject({state:"ready",displayName:request.name});
   expect(await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).toMatchObject({usedUnits:BigInt(bytes.length)});
   expect(dispatched).toBe(2);expect((await service.status(scope,small.assetId)).phase).toBe("ready");
   const trashTime=new Date();await tx.buildMediaAsset.update({where:{id:small.assetId},data:{trashedAt:trashTime}});
   const stamp=trashTime.toISOString();
   const message=await tx.zoeBuildChatMessage.create({data:{buildProjectId,role:"user",clientTurnId:randomUUID(),text:`Reference ${small.assetId}`,savedVersion:0}});
   await expect(requestOwnedCompletedOriginalPurge(scope,small.assetId,stamp,scopedClient)).rejects.toThrow("BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN");
   await tx.zoeBuildChatMessage.delete({where:{id:message.id}});
   expect(await requestOwnedCompletedOriginalPurge(scope,small.assetId,stamp,scopedClient)).toEqual({assetId:small.assetId,phase:"purging"});
   expect(await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).toMatchObject({usedUnits:BigInt(bytes.length)});
   expect((await listOwnedOriginalMultipartPending(scope,null,scopedClient)).sessions).toMatchObject([{assetId:small.assetId,phase:"purging"}]);
   await tx.$executeRawUnsafe("SAVEPOINT purge_fence_test");
   try{await expect(tx.zoeBuildChatMessage.create({data:{buildProjectId,role:"user",clientTurnId:randomUUID(),text:`Reference ${small.assetId}`,savedVersion:0}})).rejects.toThrow("BUILD_PROJECT_MEDIA_PURGE_PENDING");}finally{await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT purge_fence_test");}
   const lock=async(projectId:string)=>({projectId,check:async()=>{},close:async()=>{}});
   const remote=()=>({async isUploadAbsent(){return true;},async recoverStartedUpload(){return null;},async committedIdentity(){return committed?"matching" as const:"absent" as const;},async removeNative(){committed=false;}});
   await expect(advanceOwnedCompletedOriginalPurge(async()=>{},scopedClient,()=>({...remote(),async removeNative(){throw Error("uncertain delete");}}),lock)).rejects.toThrow("uncertain delete");
   expect(await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).toMatchObject({usedUnits:BigInt(bytes.length)});
   await advanceOwnedCompletedOriginalPurge(async()=>{},scopedClient,remote,lock);
   expect(await tx.buildMediaAsset.count({where:{id:small.assetId}})).toBe(0);
   expect(await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).toMatchObject({usedUnits:0n});
   expect(await hold(small.assetId)).toMatchObject({state:"settled",settledUnits:BigInt(bytes.length)});
   expect(await requestOwnedCompletedOriginalPurge(scope,small.assetId,stamp,scopedClient)).toEqual({assetId:small.assetId,phase:"purged"});
   await tx.$executeRawUnsafe("SAVEPOINT purge_stale_test");
   try{await expect(tx.zoeBuildChatMessage.create({data:{buildProjectId,role:"user",clientTurnId:randomUUID(),text:`Reference ${small.assetId}`,savedVersion:0}})).rejects.toThrow("BUILD_PROJECT_MEDIA_PURGED_REFERENCE");}finally{await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT purge_stale_test");}
   await expect(service.admit(scope,request)).rejects.toThrow("BUILD_MEDIA_MULTIPART_CANCELED");
   throw rollback;
  },{isolationLevel:"ReadCommitted",timeout:30000})).rejects.toBe(rollback);
  expect(await db.user.count({where:{id:ownerId}})).toBe(0);
  console.log("ORIGINAL_MULTIPART_JOURNAL_POSTGRES=PASS SYNTHETIC_FIXTURES_ROLLED_BACK=YES");
 }finally{await db.$disconnect();}
},45000);


it.runIf(process.env.NATIVE_STORAGE_INVENTORY_ACCEPTANCE==="LOCAL_55432_LEARNOIR")("excludes a second media worker without blocking the generation project lane",async()=>{
 const url=new URL(process.env.DATABASE_URL??"");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");
 const {acquireZoeOriginalMultipartWorkerOwnership,acquireZoeGenerationOwnership}=await import("@zoeskoul/db/zoe-generation-ownership");
 const first=await acquireZoeOriginalMultipartWorkerOwnership();if(!first)throw Error("ISOLATED_MEDIA_WORKER_LOCK_BUSY");
 try{
  expect(await acquireZoeOriginalMultipartWorkerOwnership()).toBeNull();
  const project=await acquireZoeGenerationOwnership("acceptance-"+randomUUID());if(!project)throw Error("ISOLATED_PROJECT_LOCK_BUSY");
  try{await project.check();await first.check();}finally{await project.close();}
 }finally{await first.close();}
 await expect(first.check()).rejects.toThrow("GENERATION_OWNERSHIP_LOST");
 const next=await acquireZoeOriginalMultipartWorkerOwnership();if(!next)throw Error("MEDIA_WORKER_LOCK_NOT_RELEASED");
 try{await next.check();}finally{await next.close();}
});
