/** Clone-only persistence rehearsal. Real PostgreSQL, real R2 variant reads, local PNG object adapter. */
import {describe,it,expect,vi} from "vitest";
import {createHash} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMediaVariant} from "@zoeskoul/build-application";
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
import type {BuildMediaPrivateObjectStore} from "@zoeskoul/build-application";
vi.mock("server-only",()=>({}));
// All object writes are blocked unless the clone-only in-memory adapter is set.
// Real catalog reads still use the unmodified variant store.
const adapter=vi.hoisted(()=>({store:undefined as BuildMediaPrivateObjectStore|undefined}));
vi.mock("./cloudflareR2MediaServer",async importOriginal=>{
  const actual=await importOriginal<typeof import("./cloudflareR2MediaServer")>();
  return {...actual,createZoeBuildPrivateR2ObjectStore:():BuildMediaPrivateObjectStore=>({
    async putIfAbsent(request){if(!adapter.store)throw Error("REAL_R2_WRITE_FORBIDDEN");return adapter.store.putIfAbsent(request);},
    async read(key){return adapter.store?adapter.store.read(key):actual.createZoeBuildPrivateR2ObjectStore().read(key);},
  }),createZoeBuildPrivateR2VariantStore:():BuildMediaPrivateObjectStore=>({
    async putIfAbsent(){throw Error("REAL_VARIANT_WRITE_FORBIDDEN");},
    async read(key){return actual.createZoeBuildPrivateR2VariantStore().read(key);},
  })};
});
const scope={ownerId:"cmt3w1ug9000eohdlocehhcs3",buildProjectId:"cmwvhkw410005u0dl1vc91xye"};
const access={userId:scope.ownerId,entitlements:[]};
const sha=(b:Uint8Array)=>createHash("sha256").update(b).digest("hex");
async function guard(){
  const name=process.env.ZOEBUILD_PREVIEW_REHEARSAL_DB??"";
  const nonce=process.env.ZOEBUILD_PREVIEW_REHEARSAL_NONCE??"";
  const uri=new URL(process.env.DATABASE_URL??"");
  if(process.platform!=="darwin"||process.env.NODE_ENV!=="test"||!/^zoebuild_media_preview_test_[a-f0-9]{12}$/.test(name)||!(/^[a-f0-9]{32}$/.test(nonce))||!(["postgres:","postgresql:"].includes(uri.protocol))||!(["127.0.0.1","localhost","[::1]"].includes(uri.hostname))||uri.port!=="55432"||uri.pathname!==`/${name}`||process.env.ZOEBUILD_MANAGED_R2_GENERAL_WRITES!=="0"||process.env.ZOEBUILD_MANAGED_R2_READS!=="1"||!(process.env.ZOEBUILD_MANAGED_R2_WRITES==="0"||(process.env.ZOEBUILD_MANAGED_R2_WRITES==="1"&&process.env.ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID===scope.buildProjectId&&process.env.ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID===scope.ownerId)))throw Error("PREVIEW_REHEARSAL_DB_REFUSED");
  const id=await prisma.$queryRaw<Array<{db:string;port:number;recovery:boolean}>>`SELECT current_database() AS db,inet_server_port() AS port,pg_is_in_recovery() AS recovery`;
  const marker=await prisma.$queryRaw<Array<{nonce:string}>>`SELECT nonce FROM public.__zoebuild_media_preview_guard LIMIT 2`;
  if(id.length!==1||id[0]?.db!==name||id[0]?.port!==55432||id[0]?.recovery!==false||marker.length!==1||marker[0]?.nonce!==nonce)throw Error("PREVIEW_REHEARSAL_DB_IDENTITY_REFUSED");
}

describe.skipIf(process.env.ZOEBUILD_PREVIEW_REHEARSAL!=="1")("MEDIA4E2R4C2 isolated actual managed source writer",()=>{
  it("persists stripped V60/V61 with real catalog pins and local PNG object adapter",async()=>{
    try{
      await guard();
      expect(process.env.ZOEBUILD_MANAGED_R2_WRITES).toBe("0");
      const owned=await requireOwnedReactPreviewProject({access,buildProjectId:scope.buildProjectId});
      expect(owned.sourceVersion).toBe(59);
      const port=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
      const base=await port.readOwnedRevision({scope,sourceVersion:59});
      expect(base?.kind).toBe("legacy");
      const raw=await loadHydratedManagedBinaryRevision({scope,sourceVersion:59,port,readObject:readManagedBinaryR2Object});
      const workspace=parseBuildWorkspaceMutation(raw);
      const refs=readNativePlacementReferences(workspace);expect(refs.length).toBe(4);
      const bound=createPrismaBuildMediaCatalog();
      const variants=[];
      for(const reference of refs){
        const row=await readPrivateBuildMediaVariant({actorUserId:scope.ownerId,buildProjectId:scope.buildProjectId,assetId:reference.assetId,profileId:reference.profileId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildPrivateR2VariantStore()});
        if(!row||row.variant.sha256!==reference.sha256)throw Error("REHEARSAL_VARIANT_UNAVAILABLE");
        variants.push({...row,reference});
      }
      const prepared=prepareManagedNativePlacement({scope,workspace,variants,timestamp:Date.now()});
      const candidate=parseBuildWorkspaceMutation(prepared.workspace);
      expect(readNativePlacementReferences(candidate)).toEqual([]);
      const objects=new Map<string,Uint8Array>();
      let puts=0;
      const store:BuildMediaPrivateObjectStore={
        async putIfAbsent(request){
          await guard();
          expect(request.mimeType).toBe("image/png");
          expect(sha(request.bytes)).toBe(request.sha256);
          const intent=await prisma.buildManagedBinaryUploadIntent.findFirst({where:{...scope,objectKey:request.key,state:"pending"}});
          expect(intent?.plannedBaseVersion).toBe(59);
          puts++;
          if(objects.has(request.key))return "already-exists";
          objects.set(request.key,Uint8Array.from(request.bytes));return "created";
        },
        async read(key){return objects.get(key)??null;},
      };
      adapter.store=store;
      const migrationWriter=createPrismaBuildProjectSourceWriter(prisma,{verifiedManagedVariants:prepared.verifiedVariants});
      await expect(migrationWriter.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate})).rejects.toThrow("cannot fall back");
      expect(puts).toBe(0);
      vi.stubEnv("ZOEBUILD_MANAGED_R2_PILOT_PROJECT_ID","");
      vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_PROJECT_ID",scope.buildProjectId);
      vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID",scope.ownerId);
      vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","1");
      const normalWriter=createPrismaBuildProjectSourceWriter(prisma);
      vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID","wrong_owner");
      await expect(migrationWriter.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate})).rejects.toThrow("scope is not eligible");
      vi.stubEnv("ZOEBUILD_MANAGED_R2_CATALOG_OWNER_ID",scope.ownerId);
      await expect(normalWriter.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate})).rejects.toThrow("exact verified catalog variant");
      expect(puts).toBe(0);
      console.log("CATALOG_WRITER_SCOPE_AND_SELECTION_FENCES=PASS");
      const readObject=async(key:string)=>objects.get(key)??(key.startsWith("project-media-variants/")?await readManagedBinaryR2Object(key):null);
      const started=Date.now();
      await guard();
      const saved=await migrationWriter.saveOwnedBuildProjectSource({...scope,baseVersion:59,workspace:candidate});
      expect(saved?.sourceVersion).toBe(60);expect(puts).toBe(3);
      const v60=await port.readOwnedRevision({scope,sourceVersion:60});
      if(v60?.kind!=="managed")throw Error("MANAGED_V60_MISSING");
      expect(v60.revision.bindings.length).toBe(7);
      expect(v60.snapshot.workspace.nodes.some(n=>n.kind==="file"&&n.binary)).toBe(false);
      const pins=await prisma.buildManagedBinaryVariantPin.findMany({where:{...scope,sourceVersion:60}});
      expect(pins.length).toBe(4);
      const assertBytes=(value:typeof candidate)=>{
        const files=(w:typeof candidate)=>w.nodes.flatMap(n=>n.kind==="file"&&n.binary?[{id:n.id,sha256:sha(Buffer.from(n.binary.data,"base64")),size:n.binary.sizeBytes}]:[]).sort((a,b)=>a.id.localeCompare(b.id));
        expect(files(value)).toEqual(files(candidate));
      };
      assertBytes(parseBuildWorkspaceMutation(await loadHydratedManagedBinaryRevision({scope,sourceVersion:60,port,readObject})));
      console.log(JSON.stringify({managedV60Ms:Date.now()-started,inlineBytes:Buffer.byteLength(JSON.stringify(candidate)),strippedBytes:Buffer.byteLength(JSON.stringify(v60.snapshot.workspace)),localPngPuts:puts,catalogPins:pins.length}));
      const css=candidate.nodes.find(n=>n.kind==="file"&&!n.binary&&n.name.endsWith(".css"));
      if(!css||css.kind!=="file")throw Error("REHEARSAL_CSS_NOT_FOUND");
      const next=parseBuildWorkspaceMutation({...candidate,nodes:candidate.nodes.map(n=>n.id===css.id&&n.kind==="file"?{...n,content:n.content+"\n:root { --zoebuild-managed-rehearsal: 61; }\n",updatedAt:Date.now()}:n)});
      const t=Date.now();
      const putsBeforeUpdate=puts;
      const updated=await normalWriter.saveOwnedBuildProjectSource({...scope,baseVersion:60,workspace:next});
      const managedV61WriterMs=Date.now()-t;
      expect(updated?.sourceVersion).toBe(61);expect(puts).toBe(putsBeforeUpdate);
      const v61=await port.readOwnedRevision({scope,sourceVersion:61});
      if(v61?.kind!=="managed")throw Error("MANAGED_V61_MISSING");
      expect(v61.revision.bindings).toEqual(v60.revision.bindings);
      expect(v61.snapshot.workspace.nodes.some(n=>n.kind==="file"&&n.binary)).toBe(false);
      expect(await prisma.buildManagedBinaryVariantPin.count({where:{...scope,sourceVersion:61}})).toBe(4);
      assertBytes(parseBuildWorkspaceMutation(await loadHydratedManagedBinaryRevision({scope,sourceVersion:61,port,readObject})));
      expect((await port.readOwnedRevision({scope:{...scope,ownerId:"wrong_owner"},sourceVersion:61}))).toBeNull();
      expect(await port.commitOwnedRevision({scope,expectedBaseVersion:60,sourceVersion:61,snapshot:v61.snapshot,revision:v61.revision})).toEqual({kind:"conflict"});
      // Deferred foreign key must prevent removing a variant retained by either revision.
      const pin=pins[0]!;
      await guard();
      let blocked=false;
      let checkingConstraint=false;
      try {
        await prisma.$transaction(async tx=>{
          const deleted=await tx.buildMediaVariant.deleteMany({where:{...scope,identity:pin.variantIdentity}});
          expect(deleted.count).toBe(1);
          checkingConstraint=true;
          await tx.$executeRaw`SET CONSTRAINTS "BuildManagedBinaryVariantPin_variant_fkey" IMMEDIATE`;
          checkingConstraint=false;
          throw Error("EXPECTED_VARIANT_FK_REJECTION_MISSING");
        });
      } catch(error){
        // Prisma driver adapters can expose SQLSTATE in the rendered error
        // instead of meta.code. Only accept the observed exact constraint
        // rejection at the explicit deferred-constraint check.
        if(!checkingConstraint || !(error instanceof Error) ||
          error.name!=="PrismaClientKnownRequestError" ||
          !error.message.includes("Raw query failed. Code: `23503`.") ||
          !error.message.includes('violates foreign key constraint "BuildManagedBinaryVariantPin_variant_fkey" on table "BuildManagedBinaryVariantPin"'))throw error;
        blocked=true;
      }
      expect(blocked).toBe(true);
      expect(await prisma.buildMediaVariant.count({where:{...scope,identity:pin.variantIdentity}})).toBe(1);
      const pinsRetained=await prisma.buildManagedBinaryVariantPin.count({where:{...scope,sourceVersion:{in:[60,61]}}});
      expect(pinsRetained).toBe(8);
      console.log("PINNED_VARIANT_DELETE_REJECTED_AND_ROLLED_BACK=PASS");
      console.log(JSON.stringify({managedV61WriterMs,managedV61AcceptanceMs:Date.now()-t,additionalUploads:0,pinsRetained,binaryFiles:7}));
      await expect(normalWriter.saveOwnedBuildProjectSource({...scope,ownerId:"wrong_owner",baseVersion:61,workspace:next})).resolves.toBeNull();
      await expect(normalWriter.saveOwnedBuildProjectSource({...scope,baseVersion:60,workspace:next})).rejects.toMatchObject({code:"BUILD_SOURCE_CONFLICT"});
      vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");
      await expect(normalWriter.saveOwnedBuildProjectSource({...scope,baseVersion:61,workspace:next})).rejects.toThrow("Managed project writes are disabled");
      expect(puts).toBe(putsBeforeUpdate);
      console.log("MEDIA4E2R4C2_ACTUAL_SOURCE_WRITER=PASS");
    }finally{adapter.store=undefined;vi.unstubAllEnvs();await prisma.$disconnect();}
  },180000);
});
