import {randomUUID} from "node:crypto";
import {describe,it,expect,vi} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {createDurableManagedBinaryUploader,reconcilePendingUpload} from "./managedBinaryUploadJournal";
import {reclaimStaleManagedBinaryUploads} from "./managedBinaryReclamation";
import {MANAGED_BINARY_RESOURCE,readManagedBinaryCapacity} from "./managedBinaryResource";
vi.mock("server-only",()=>({}));
const enabled=process.env.RESOURCE_PG_ACCEPTANCE==="LOCAL_55432_LEARNOIR";
describe.runIf(enabled)("native binary resource PostgreSQL acceptance",()=>{
 it("denies before PUT, accepts a grant, settles bytes, holds ambiguous uploads and protects journal ownership",async()=>{
  const url=new URL(process.env.DATABASE_URL??"");
  if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||url.pathname!=="/learnoir_db"||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("RESOURCE_ACCEPTANCE_REFUSED_URL");
  const db=getPrismaClient();const ownerId=`resource-native-${randomUUID()}`, buildProjectId=`build-${randomUUID()}`,codeProjectId=`code-${randomUUID()}`;
  const account={userId:ownerId,resource:MANAGED_BINARY_RESOURCE};let created=false;
  const bytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==","base64");
  const size=BigInt(bytes.length);
  try{
   const [identity]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});expect(["127.0.0.1","::1"]).toContain(identity.addr);
   await db.user.create({data:{id:ownerId}});created=true;
   await db.codeProject.create({data:{id:codeProjectId,ownerId,title:"Native resource synthetic fixture",language:"web",workspace:{}}});
   await db.buildProject.create({data:{id:buildProjectId,codeProjectId,stackId:"tanstack-start-v1"}});
   vi.stubEnv("ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES",size.toString());
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({accountInitialized:false,capacity:{included:size.toString(),used:"0",reserved:"0",state:"normal"}});
   expect(await db.platformResourceAccount.count({where:account})).toBe(0);
   let ambiguous=false;
   const put=vi.fn(async (request:{key:string})=>{
    const intent=await db.buildManagedBinaryUploadIntent.findUniqueOrThrow({where:{objectKey:request.key}});
    expect(intent.state).toBe("pending");
    expect(await db.platformResourceReservation.findUniqueOrThrow({where:{userId_resource_operationKey:{...account,operationKey:intent.assetId}}})).toMatchObject({state:"reserved",maximumUnits:size});
    if(ambiguous)throw Error("SYNTHETIC_AMBIGUOUS_PUT");return "created" as const;
   });
   const uploader=createDurableManagedBinaryUploader({scope:{ownerId,buildProjectId},baseVersion:1,client:db,general:true,store:{putIfAbsent:put,read:async()=>null},inspectPng:async()=>({mimeType:"image/png"})});
   const upload=()=>uploader.upload({path:"public/hero.png",bytes,mimeType:"image/png"});
   await upload();expect((await db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).usedUnits).toBe(size);
   await expect(upload()).rejects.toMatchObject({name:"ManagedBinaryCapacityRequired",shortfall:size.toString()});expect(put).toHaveBeenCalledTimes(1);
   await db.$transaction(async tx=>{
    await tx.$queryRaw`SELECT "userId" FROM "PlatformResourceAccount" WHERE "userId"=${ownerId} AND "resource"=${MANAGED_BINARY_RESOURCE}::"PlatformResourceKey" FOR UPDATE`;
    await tx.platformResourceGrant.create({data:{...account,sourceKey:`${ownerId}:synthetic-grant`,units:2n*size,startsAt:new Date(Date.now()-1000)}});
   });
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({accountInitialized:true,capacity:{purchased:(2n*size).toString(),used:size.toString(),remaining:(2n*size).toString()}});
   await upload();expect(put).toHaveBeenCalledTimes(2);
   ambiguous=true;await expect(upload()).rejects.toThrow("SYNTHETIC_AMBIGUOUS_PUT");
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({accountInitialized:true,capacity:{used:(2n*size).toString(),reserved:size.toString(),remaining:"0",state:"reached"}});
   expect((await db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).usedUnits).toBe(2n*size);
   expect(await db.platformResourceReservation.count({where:{...account,state:"reserved"}})).toBe(1);
   await expect(upload()).rejects.toMatchObject({name:"ManagedBinaryCapacityRequired"});expect(put).toHaveBeenCalledTimes(3);
   await expect(
    db.buildProject.delete({where:{id:buildProjectId}})
   ).rejects.toMatchObject({
    name:"DriverAdapterError",
    cause:{
     code:"23001",
     message:expect.stringContaining(
      "BuildManagedBinaryUploadIntent_buildProjectId_fkey"
     )
    }
   });
   expect(await db.buildProject.count({
    where:{id:buildProjectId}
   })).toBe(1);
   expect(await db.buildManagedBinaryUploadIntent.count({
    where:{ownerId,buildProjectId}
   })).toBeGreaterThan(0);
   expect(await db.platformResourceReservation.count({
    where:{...account,state:"reserved"}
   })).toBe(1);
   // Simulate a completed source save that superseded the two uploaded intents.
   const uploaded=await db.buildManagedBinaryUploadIntent.findMany({where:{ownerId,buildProjectId,state:"uploaded"},orderBy:{assetId:"asc"}});
   expect(uploaded).toHaveLength(2);
   const removeNative=vi.fn(async (_key:string)=>{});
   const reclamation={removeNative};
   await db.buildManagedBinaryUploadIntent.updateMany({where:{ownerId,buildProjectId,state:"uploaded"},data:{updatedAt:new Date(Date.now()-3600000)}});
   expect(await reclaimStaleManagedBinaryUploads(db,ownerId,reclamation)).toMatchObject({reclaimedBytes:"0"});
   expect(removeNative).not.toHaveBeenCalled();
   // Protect a referenced object even if its journal state is unexpectedly uploaded.
   await db.buildManagedBinaryRevision.create({data:{ownerId,buildProjectId,sourceVersion:2,manifest:{bindings:[{assetId:uploaded[0].assetId,objectKey:uploaded[0].objectKey}]}}});
   await db.codeProject.update({where:{id:codeProjectId},data:{currentVersion:2}});
   removeNative.mockRejectedValueOnce(Error("SYNTHETIC_DELETE_UNCERTAIN"));
   expect(await reclaimStaleManagedBinaryUploads(db,ownerId,reclamation)).toMatchObject({reclaimedBytes:"0",failedObjects:1});
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({capacity:{used:(2n*size).toString(),reserved:size.toString()}});
   const results=await Promise.all([reclaimStaleManagedBinaryUploads(db,ownerId,reclamation),reclaimStaleManagedBinaryUploads(db,ownerId,reclamation)]);
   expect(results.reduce((sum,r)=>sum+BigInt(r.reclaimedBytes),0n)).toBe(size);
   expect(removeNative.mock.calls.every(([key])=>key===uploaded[1].objectKey)).toBe(true);
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({capacity:{used:size.toString(),reserved:size.toString(),remaining:size.toString()}});
   expect(await db.buildManagedBinaryUploadIntent.count({where:{ownerId,buildProjectId}})).toBe(2);
   expect(await reclaimStaleManagedBinaryUploads(db,ownerId,reclamation)).toMatchObject({reclaimedBytes:"0"});
   const age=()=>db.buildManagedBinaryUploadIntent.updateMany({where:{ownerId,state:"pending"},data:{updatedAt:new Date(1)}});
   await age();
   expect(await reconcilePendingUpload(db,ownerId,async()=>null)).toBe("missing");
   await age();
   expect(await reconcilePendingUpload(db,ownerId,async()=>Buffer.alloc(bytes.length))).toBe("inconsistent");
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({capacity:{reserved:size.toString()}});
   await age();
   await Promise.all([1,2].map(()=>reconcilePendingUpload(db,ownerId,async()=>bytes)));
   expect(await readManagedBinaryCapacity(db,ownerId)).toMatchObject({capacity:{used:(size*2n).toString(),reserved:"0"}});
  }finally{
   vi.unstubAllEnvs();
   try{if(created)await db.$transaction(async tx=>{
    await tx.buildManagedBinaryUploadIntent.deleteMany({where:{ownerId,buildProjectId}});
    await tx.platformResourceReservation.deleteMany({where:account});await tx.platformResourceGrant.deleteMany({where:account});await tx.platformResourceAccount.deleteMany({where:account});
    await tx.codeProject.deleteMany({where:{id:codeProjectId,ownerId}});await tx.user.delete({where:{id:ownerId}});
   },{maxWait:10000,timeout:30000});}finally{await db.$disconnect();}
  }
  console.log("NATIVE_RESOURCE_POSTGRES_ACCEPTANCE=PASS");
 },90000);
});
