import {disposable,isolatedBillingClient} from "./isolatedBillingClient.fixture";
import { randomUUID } from "node:crypto";
import { expect,it } from "vitest";
import type { Prisma,PrismaClient } from "@zoeskoul/db";
import {readNativeRetainedStorageInventory,MANAGED_BINARY_RESOURCE} from "./platformResourceLedger";

it.runIf(disposable || process.env.NATIVE_STORAGE_INVENTORY_ACCEPTANCE==="LOCAL_55432_LEARNOIR")("observes exact retained bytes, archived projects and shared object keys on PostgreSQL",async()=>{
 if(!disposable){
 const url=new URL(process.env.DATABASE_URL??"");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("LOCAL_DATABASE_REQUIRED");
 }
 const {getPrismaClient}=await import("@zoeskoul/db");const db=disposable?await isolatedBillingClient():getPrismaClient();
 const id=randomUUID(),owner=`inventory-${id}`,other=`inventory-other-${id}`,code=`code-${id}`,build=`build-${id}`;
 const rollback=new Error("INVENTORY_SYNTHETIC_ROLLBACK");
 try {
  if(!disposable){
 const [identity]=await db.$queryRaw<Array<{ok:boolean}>>`SELECT current_database()='learnoir_db' AND current_schema()='public' AND inet_server_port()=55432 AND host(inet_server_addr()) IN ('127.0.0.1','::1') AND NOT pg_is_in_recovery() AS ok`;
  expect(identity?.ok).toBe(true);}
  await expect(db.$transaction(async tx=>{
   await tx.user.createMany({data:[{id:owner},{id:other}]});
   await tx.codeProject.create({data:{id:code,ownerId:owner,title:"Synthetic archived inventory",language:"web",workspace:{note:"é"},archivedAt:new Date()}});
   await tx.buildProject.create({data:{id:build,codeProjectId:code,status:"archived"}});
   await tx.codeProjectRevision.create({data:{projectId:code,version:1,snapshot:{note:"old"}}});
   await tx.codeProject.create({data:{id:`foreign-${code}`,ownerId:other,title:"Other owner",language:"web",workspace:{note:"excluded"}}});
   await tx.buildProject.create({data:{id:`foreign-${build}`,codeProjectId:`foreign-${code}`}});
   await tx.codeProject.create({data:{id:`learning-${code}`,ownerId:owner,title:"Non-ZoeBuild",language:"python",workspace:{note:"excluded"}}});
   await tx.zoeBuildAgentCheckpoint.create({data:{buildProjectId:build,userId:owner,operationId:`zb:edit:${build}:fixture`,sourceVersion:1,requestSha256:"a".repeat(64),nextStep:1,phase:"working",stagedFileCount:1,keyId:"v1",nonce:"A".repeat(16),tag:"A".repeat(24),ciphertext:"YWJj",contentSha256:"b".repeat(64)}});
   const sha256="c".repeat(64),objectKey=`project-media/${owner}/${build}/fixture-object/${sha256}`;
   await tx.buildManagedBinaryUploadIntent.create({data:{assetId:`intent-${id}`,buildProjectId:build,ownerId:owner,plannedBaseVersion:1,objectKey,sha256,mimeType:"image/png",byteLength:100,state:"committed"}});
   await tx.buildMediaAsset.create({data:{id:`gallery-${id}`,buildProjectId:build,ownerId:owner,objectKey,sha256,kind:"image",origin:"generated",visibility:"private",state:"ready",mimeType:"image/png",byteLength:100}});
   await tx.buildManagedBinaryUploadIntent.createMany({data:[
    {assetId:`video-${id}`,buildProjectId:build,ownerId:owner,plannedBaseVersion:1,objectKey:`${objectKey}-video`,sha256,mimeType:"video/mp4",byteLength:300,state:"committed"},
    {assetId:`other-${id}`,buildProjectId:build,ownerId:owner,plannedBaseVersion:1,objectKey:`${objectKey}-other`,sha256,mimeType:"application/octet-stream",byteLength:25,state:"committed"},
   ]});
   await tx.platformResourceAccount.create({data:{userId:owner,resource:MANAGED_BINARY_RESOURCE,includedUnits:1000n,usedUnits:100n,meteredAt:new Date()}});
   // Use the same observation function in an isolated rollback-only transaction.
   const scopedClient={$transaction:(fn:(t:Prisma.TransactionClient)=>Promise<unknown>)=>fn(tx)} as unknown as PrismaClient;
   const snapshot=await readNativeRetainedStorageInventory(scopedClient,owner);
   const head=Buffer.byteLength('{"note": "é"}'),revision=Buffer.byteLength('{"note": "old"}');
   expect(snapshot.capacity).toMatchObject({used:"100",reserved:"0",limit:"1000"});
   expect(snapshot.inventory).toMatchObject({retainedDatabaseBytes:String(head+revision+4),recordedRemoteObjectBytes:"425",observedTotalBytes:String(head+revision+4+425),categories:{source:String(head),revisions:String(revision),drafts:"4",manifests:"0",artifacts:"0",applicationData:"0",images:"100",videos:"300",other:"25"},breakdown:{sourceHeads:String(head),sourceRevisions:String(revision),agentCheckpoints:"4",managedBinaryIntents:"425",galleryAssets:"100",distinctRecordedObjects:"425",sharedObjectKeys:"1"}});
   const foreign=await readNativeRetainedStorageInventory(scopedClient,other);
   expect(foreign.inventory).toMatchObject({recordedRemoteObjectBytes:"0",breakdown:{sourceHeads:String(Buffer.byteLength('{"note": "excluded"}')),agentCheckpoints:"0"}});
   // Prisma inserts, payload changes and raw SQL writes must all update the
   // same internal per-record meter. Meter metadata must not enter the normal
   // Prisma payloads (in particular JSON serialization of BigInt).
   const headRecord=await tx.codeProject.update({where:{id:code},data:{workspace:{note:"é🌱 updated"}}});
   expect(Object.hasOwn(headRecord,"retainedPayloadBytes")).toBe(false);
   await tx.codeProjectRevision.update({where:{projectId_version:{projectId:code,version:1}},data:{snapshot:{note:"revised 🧪"}}});
   await tx.zoeBuildAgentCheckpoint.updateMany({where:{buildProjectId:build,userId:owner},data:{ciphertext:"YWJjZA=="}});
   const manifest={bindings:[],note:"é"};
   await tx.buildManagedBinaryRevision.create({data:{buildProjectId:build,ownerId:owner,sourceVersion:1,manifest}});
   const artifact=await tx.buildArtifact.create({data:{buildProjectId:build,sourceVersion:1,kind:"compiled",outputPath:"dist",provider:"fixture",artifactHash:"d".repeat(64),fileCount:1,totalBytes:5}});
   const file=await tx.buildArtifactFile.create({data:{artifactId:artifact.id,path:"dist/index.js",content:Buffer.from([0,1,2,3,4]),sizeBytes:5}});
   // A direct attempted change of the meter is overwritten by the trigger.
   await tx.$executeRaw`UPDATE "CodeProject" SET "retainedPayloadBytes"=0 WHERE id=${code}`;
   await tx.$executeRaw`UPDATE "BuildArtifactFile" SET "retainedPayloadBytes"=1 WHERE id=${file.id}`;
   const [actual]=await tx.$queryRaw<Array<{source:bigint;revisions:bigint;drafts:bigint;manifests:bigint;artifacts:bigint}>>`
     SELECT
       (SELECT octet_length(convert_to(workspace::text,'UTF8'))::bigint FROM "CodeProject" WHERE id=${code}) AS source,
       (SELECT octet_length(convert_to(snapshot::text,'UTF8'))::bigint FROM "CodeProjectRevision" WHERE "projectId"=${code} AND version=1) AS revisions,
       (SELECT octet_length(convert_to(ciphertext,'UTF8'))::bigint FROM "ZoeBuildAgentCheckpoint" WHERE "buildProjectId"=${build} AND "userId"=${owner}) AS drafts,
       (SELECT octet_length(convert_to(manifest::text,'UTF8'))::bigint FROM "BuildManagedBinaryRevision" WHERE "buildProjectId"=${build} AND "sourceVersion"=1) AS manifests,
       (SELECT octet_length(content)::bigint FROM "BuildArtifactFile" WHERE id=${file.id}) AS artifacts`;
   const updated=await readNativeRetainedStorageInventory(scopedClient,owner);
   expect(updated.inventory.categories).toMatchObject(Object.fromEntries(Object.entries(actual).map(([k,v])=>[k,v.toString()])));
   expect(actual.drafts).toBe(8n);expect(actual.artifacts).toBe(5n);
   expect(updated.inventory.retainedDatabaseBytes).toBe(Object.values(actual).reduce((a,b)=>a+b,0n).toString());
   // Removing retained rows removes their accounted bytes immediately; no
   // separate aggregate counter needs to be decremented or repaired.
   await tx.buildArtifact.delete({where:{id:artifact.id}});
   await tx.buildManagedBinaryRevision.deleteMany({where:{buildProjectId:build,ownerId:owner}});
   const deleted=await readNativeRetainedStorageInventory(scopedClient,owner);
   expect(deleted.inventory.categories).toMatchObject({artifacts:"0",manifests:"0"});
   expect(deleted.capacity).toEqual(snapshot.capacity);
   console.log("RETAINED_PAYLOAD_METER_POSTGRES=PASS INSERT_UPDATE_DELETE_TAMPER=PASS");
   // A large original is a synthetic catalog fixture only: no R2 upload or AI charge.
   const largeBytes=80n*1024n*1024n*1024n;
   const large=await tx.buildMediaAsset.create({data:{id:`large-${id}`,buildProjectId:build,ownerId:owner,objectKey:`${objectKey}-large`,sha256,kind:"video",origin:"uploaded",visibility:"private",state:"ready",mimeType:"video/mp4",byteLength:largeBytes}});
   expect(large.byteLength).toBe(largeBytes);
   expect((await readNativeRetainedStorageInventory(scopedClient,owner)).inventory).toMatchObject({recordedRemoteObjectBytes:(largeBytes+425n).toString(),categories:{videos:(largeBytes+300n).toString()}});
   await tx.buildMediaAsset.delete({where:{id:large.id}});
   expect((await readNativeRetainedStorageInventory(scopedClient,owner)).inventory.recordedRemoteObjectBytes).toBe("425");
   console.log("ORIGINAL_MEDIA_BIGINT_POSTGRES=PASS");
   // A shared object with conflicting media classifications remains counted once.
   await tx.buildMediaAsset.update({where:{id:`gallery-${id}`},data:{mimeType:"video/mp4"}});
   expect((await readNativeRetainedStorageInventory(scopedClient,owner)).inventory.categories).toMatchObject({images:"0",videos:"300",other:"125"});
   await tx.buildMediaAsset.update({where:{id:`gallery-${id}`},data:{byteLength:101}});
   await expect(readNativeRetainedStorageInventory(scopedClient,owner)).rejects.toThrow("NATIVE_STORAGE_OBJECT_IDENTITY_CONFLICT");
   throw rollback;
  },{isolationLevel:"RepeatableRead",timeout:30000})).rejects.toBe(rollback);
  expect(await db.user.count({where:{id:{in:[owner,other]}}})).toBe(0);
  console.log("NATIVE_STORAGE_INVENTORY_POSTGRES=PASS SYNTHETIC_FIXTURES_ROLLED_BACK=YES");
 }finally{await db.$disconnect();}
},45000);
