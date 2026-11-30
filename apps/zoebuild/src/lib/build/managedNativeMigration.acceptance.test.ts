/** Explicit operator-only migration of the already-verified local V59 website.
 * No runtime routes, synthetic object adapter, AI requests, or schema changes. */
import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMediaVariant} from "@zoeskoul/build-application";
import {createRegisteredWorkerVerificationJob} from "@zoeskoul/build-preparation";
import {BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES,requiresDetachedWorkerTransport} from "@zoeskoul/build-executor-contracts";
import {requireLocalMediaOptimizationDatabase} from "./prismaBuildMediaOptimizationClaims";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {loadHydratedManagedBinaryRevision} from "./managedBinaryCommit";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "./cloudflareR2MediaServer";
import {prepareManagedNativePlacement,readNativePlacementReferences} from "./managedBinaryNativePlacement";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";
import {requireOwnedReactPreviewProject} from "./reactPreviewServer";
import {createPrismaBuildProjectSourceWriter} from "./saveBuildProjectSource";
import {inspectPrivatePng} from "./privatePngInspector";
import {assertManagedBinaryStorageBudget} from "./managedBinaryPrismaPolicy";
import {detachedWorkerBody} from "./zoeTanstackWorkerTransport";
vi.mock("server-only",()=>({}));
const scope={ownerId:"cmt3w1ug9000eohdlocehhcs3",buildProjectId:"cmwvhkw410005u0dl1vc91xye"};
const access={userId:scope.ownerId,entitlements:[]};
const sha=(b:Uint8Array|string)=>createHash("sha256").update(b).digest("hex");
const digest=(v:unknown)=>sha(JSON.stringify(v));
const expected=new Map<string,readonly [number,string]>([
  ["video-poster-v1",[165094,"81e59551cb9d92e00515e9252ddaff14659aa26dee8ce3ea6197afe0f018ab63"] as const],
  ["video-mobile-v1",[1377301,"d63c1ad8a97bb97c6ea7e98e260e7f0e16bd4ce6acd72f3600da9375f991dd59"] as const],
  ["video-desktop-v1",[2592859,"5c68c1a496a5866a66ef9fe33997c3e7d9dffac9e9ac01b70aec914d29e84d88"] as const],
  ["image-card-v1",[145084,"86243a89aea6e6883eafa29d1c769059d31fadbfb00255b7adf52fd5b244262d"] as const],
]);
const mode=process.env.ZOEBUILD_NATIVE_MIGRATION_MODE;
async function guard(){
  if(!["preflight","commit"].includes(mode??"")||process.env.NODE_ENV!=="test"||process.env.ZOEBUILD_NATIVE_MIGRATION_CONFIRM!=="LOCAL_V59_TO_V60"||process.env.ZOEBUILD_MANAGED_R2_READS!=="1"||process.env.ZOEBUILD_MANAGED_R2_GENERAL_WRITES!=="0"||process.env.ZOEBUILD_MANAGED_R2_PILOT_PROJECT_ID!==""||process.env.ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID!==scope.buildProjectId||process.env.ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID!==scope.ownerId||process.env.ZOEBUILD_MANAGED_R2_WRITES!==(mode==="commit"?"1":"0"))throw Error("LOCAL_NATIVE_MIGRATION_GUARD_REFUSED");
  if(mode==="commit"&&!/^[a-f0-9]{64}$/.test(process.env.ZOEBUILD_NATIVE_MIGRATION_EXPECTED_DIGEST??""))throw Error("MIGRATION_PREFLIGHT_DIGEST_REQUIRED");
  await requireLocalMediaOptimizationDatabase(scope.ownerId);
}
async function head(){
  const project=await prisma.buildProject.findFirst({where:{id:scope.buildProjectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null,visibility:"private",shareToken:null}},select:{codeProject:{select:{id:true,currentVersion:true,workspace:true}}}});
  if(!project)throw Error("MIGRATION_PROJECT_NOT_FOUND");return project.codeProject;
}
async function requireIdle(){
  if(await prisma.buildRun.count({where:{buildProjectId:scope.buildProjectId,status:{in:["queued","running"]}}}))throw Error("MIGRATION_ACTIVE_BUILD");
  if(await prisma.buildMediaGenerationJob.count({where:{...scope,state:{notIn:["completed","failed","cancelled"]}}}))throw Error("MIGRATION_ACTIVE_MEDIA_JOB");
  if(await prisma.buildManagedBinaryUploadIntent.count({where:{...scope,plannedBaseVersion:59}}))throw Error("MIGRATION_PRIOR_UPLOAD_INTENTS_REVIEW_REQUIRED");
}
describe.skipIf(!mode)("MEDIA4E2R4C3 actual local native migration",()=>{
  it("prepares exact V59 or explicitly commits V60 using real R2",async()=>{
    try{
      await guard();await requireIdle();
      const before=await head();expect(before.currentVersion).toBe(59);
      const history=await prisma.codeProjectRevision.findUnique({where:{projectId_version:{projectId:before.id,version:59}},select:{snapshot:true,meta:true,settings:true,workspaceHash:true}});
      if(!history)throw Error("MIGRATION_V59_HISTORY_REQUIRED");
      const originalDigest=digest(before.workspace);const historyDigest=digest(history);
      if(mode==="commit"&&originalDigest!==process.env.ZOEBUILD_NATIVE_MIGRATION_EXPECTED_DIGEST)throw Error("MIGRATION_SOURCE_CHANGED_AFTER_PREFLIGHT");
      const port=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
      const base=await port.readOwnedRevision({scope,sourceVersion:59});
      if(base?.kind!=="legacy"||digest(base.workspace)!==originalDigest)throw Error("MIGRATION_EXPECTED_LEGACY_HEAD");
      const workspace=parseBuildWorkspaceMutation(base.workspace);
      const legacy=workspace.nodes.flatMap(n=>n.kind==="file"&&n.binary?[n.binary]:[]);
      expect(legacy.length).toBe(3);expect(legacy.reduce((s,b)=>s+b.sizeBytes,0)).toBe(3093816);
      const ownerUsage=await prisma.buildManagedBinaryUploadIntent.aggregate({where:{ownerId:scope.ownerId},_sum:{byteLength:true},_count:true});
      const projectUsage=await prisma.buildManagedBinaryUploadIntent.aggregate({where:scope,_sum:{byteLength:true},_count:true});
      let bytes=0,objects=0;
      for(const b of legacy){const raw=Buffer.from(b.data,"base64");expect(b.mimeType).toBe("image/png");expect(raw.length).toBe(b.sizeBytes);expect(`sha256:${sha(raw)}`).toBe(b.checksum);expect((await inspectPrivatePng(raw)).mimeType).toBe("image/png");
        assertManagedBinaryStorageBudget({owner:{bytes:(ownerUsage._sum.byteLength??0)+bytes,objects:ownerUsage._count+objects},project:{bytes:(projectUsage._sum.byteLength??0)+bytes,objects:projectUsage._count+objects},additionalBytes:raw.length});bytes+=raw.length;objects++;
      }
      const refs=readNativePlacementReferences(workspace);expect(refs.length).toBe(4);expect(new Set(refs.map(r=>r.profileId)).size).toBe(4);
      const bound=createPrismaBuildMediaCatalog();const variants=[];
      for(const reference of refs){const pin=expected.get(reference.profileId);if(!pin||reference.sha256!==pin[1])throw Error("MIGRATION_VARIANT_PIN_MISMATCH");
        const row=await readPrivateBuildMediaVariant({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:reference.assetId,profileId:reference.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore()});
        if(!row||row.variant.sha256!==pin[1]||row.bytes.length!==pin[0]||sha(row.bytes)!==pin[1])throw Error("MIGRATION_VARIANT_BYTES_MISMATCH");variants.push({...row,reference});
      }
      const prepared=prepareManagedNativePlacement({scope,workspace,variants,timestamp:Date.now()});
      const candidate=parseBuildWorkspaceMutation(prepared.workspace);expect(readNativePlacementReferences(candidate)).toEqual([]);expect(prepared.verifiedVariants.length).toBe(4);
      const owned=await requireOwnedReactPreviewProject({access,buildProjectId:scope.buildProjectId});expect(owned.sourceVersion).toBe(59);
      const job=createRegisteredWorkerVerificationJob({buildProjectId:scope.buildProjectId,specification:owned.specification,sourceVersion:60,workspace:candidate});
      expect(requiresDetachedWorkerTransport(job)).toBe(true);const frame=detachedWorkerBody(job);if(!frame)throw Error("MIGRATION_DETACHED_FRAME_REQUIRED");
      expect(frame.byteLength).toBeLessThanOrEqual(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES);
      expect(job.binaryFiles?.length).toBe(7);expect(job.binaryFiles?.reduce((s,b)=>s+b.sizeBytes,0)).toBe(7374154);
      const fresh=await head();expect(fresh.currentVersion).toBe(59);expect(digest(fresh.workspace)).toBe(originalDigest);
      console.log(JSON.stringify({baseVersion:59,candidateVersion:60,legacyPngs:3,reusedCatalogVariants:4,binaryBytes:7374154,frameBytes:frame.byteLength}));
      if(mode==="preflight"){console.log("NATIVE_MIGRATION_SOURCE_DIGEST="+originalDigest);console.log("MEDIA4E2R4C3_PREFLIGHT=PASS");return;}
      await guard();await requireIdle();
      const writer=createPrismaBuildProjectSourceWriter(prisma,{verifiedManagedVariants:prepared.verifiedVariants});
      const start=Date.now();const saved=await writer.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate});
      expect(saved?.sourceVersion).toBe(60);console.log("NATIVE_MIGRATION_COMMITTED_V60=YES");
      const v60=await port.readOwnedRevision({scope,sourceVersion:60});if(v60?.kind!=="managed")throw Error("MIGRATION_MANAGED_V60_MISSING");
      expect(v60.revision.bindings.length).toBe(7);expect(v60.revision.bindings.filter(b=>b.variant).length).toBe(4);expect(v60.snapshot.workspace.nodes.some(n=>n.kind==="file"&&n.binary)).toBe(false);
      expect(await prisma.buildManagedBinaryVariantPin.count({where:{...scope,sourceVersion:60}})).toBe(4);
      const intents=await prisma.buildManagedBinaryUploadIntent.findMany({where:{...scope,plannedBaseVersion:59}});expect(intents.length).toBe(3);expect(intents.every(i=>i.state==="committed"&&i.mimeType==="image/png")).toBe(true);
      for(const b of v60.revision.bindings.filter(b=>!b.variant))expect(intents.some(i=>i.assetId===b.assetId&&i.objectKey===b.objectKey&&i.sha256===b.sha256&&i.byteLength===b.byteLength)).toBe(true);
      const hydrated=parseBuildWorkspaceMutation(await loadHydratedManagedBinaryRevision({scope,sourceVersion:60,port,readObject:readManagedBinaryR2Object}));
      expect(isDeepStrictEqual(hydrated,candidate)).toBe(true);expect(readNativePlacementReferences(hydrated)).toEqual([]);
      const afterHistory=await prisma.codeProjectRevision.findUnique({where:{projectId_version:{projectId:before.id,version:59}},select:{snapshot:true,meta:true,settings:true,workspaceHash:true}});
      expect(digest(afterHistory)).toBe(historyDigest);expect((await port.readOwnedRevision({scope,sourceVersion:59}))?.kind).toBe("legacy");
      expect((await head()).currentVersion).toBe(60);expect((await requireOwnedReactPreviewProject({access,buildProjectId:scope.buildProjectId})).sourceVersion).toBe(60);
      console.log(JSON.stringify({sourceVersion:60,elapsedMs:Date.now()-start,storedWorkspaceBytes:Buffer.byteLength(JSON.stringify(v60.snapshot.workspace)),r2VerifiedFiles:7,committedPngIntents:3,catalogPins:4}));
      console.log("V59_HISTORY_PRESERVED=YES\nMEDIA4E2R4C3_ACTUAL_R2_MIGRATION=PASS");
    }finally{await prisma.$disconnect();}
  },180000);
});
