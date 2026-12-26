/** AI4B4E2G: actual application ports with real ephemeral PostgreSQL and
 * a simulated private R2 object store. Never run writes on an application DB. */
import {afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi} from "vitest";
import {createHash} from "node:crypto";
import {websitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import {websitePassiveAssetFixtures} from "./websitePassiveAssetFixtures.testdata";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {BuildMediaPrivateObjectStore} from "@zoeskoul/build-application";
vi.mock("server-only",()=>({}));
// Stub only external identity/rate services. The actual HTTP handlers, origin
// checks, workspace parser, ownership checks, Prisma and transaction run here.
const httpActor = vi.hoisted(()=>({userId:null as string|null}));
vi.mock("@/lib/build/currentBuildAccess",()=>({loadCurrentBuildAccessSnapshot:async()=>({userId:httpActor.userId,entitlements:[]})}));
vi.mock("@zoeskoul/platform-server/security/ratelimit",()=>({rateLimit:async()=>({ok:true,resetMs:Date.now()+60_000})}));
// A managed restore must never call the legacy Runner verification branch.
vi.mock("@/lib/build/zoeReactIsolatedBuild",()=>({verifyZoeReactCandidateAtRunner:async()=>{throw Error("UNEXPECTED_LEGACY_RUNNER_CALL");}}));
// The project detail module also defines DELETE; unrelated deletion/Runner
// exports are deliberately forbidden in these read/save route tests.
vi.mock("@/lib/build/projectDeletionCommand",()=>({requestOwnedProjectDeletion:async()=>{throw Error("UNEXPECTED_PROJECT_DELETE");},readOwnedProjectDeletion:async()=>{throw Error("UNEXPECTED_PROJECT_DELETE_STATUS");}}));
vi.mock("@/lib/build/deleteOwnedBuildProject",()=>({BuildProjectDeleteBlockedError:class extends Error{}}));
const previewFixture=vi.hoisted(()=>({userId:"zz_storage_reconcile",actor:"u:"+"c".repeat(64),post:vi.fn()}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:async(userId:string)=>{
  if(userId===owner && httpActor.userId===owner)return "u:"+"d".repeat(64);
  if(userId!==previewFixture.userId)throw Error("UNEXPECTED_RUNNER_AUTH");
  return previewFixture.actor;
}}));
vi.mock("@zoeskoul/platform-server/server/runnerClient",async original=>({
  ...await original<typeof import("@zoeskoul/platform-server/server/runnerClient")>(),runnerPost:previewFixture.post,
}));
vi.mock("@/lib/build/reactPreviewRunnerClient",()=>({drainTrustedReactProjectPreviewsAtRunner:async()=>{throw Error("UNEXPECTED_RUNNER_DRAIN");},releaseTrustedReactProjectPreviewDrainAtRunner:async()=>{throw Error("UNEXPECTED_RUNNER_DRAIN");}}));
const mock = vi.hoisted(()=>({put:vi.fn<BuildMediaPrivateObjectStore["putIfAbsent"]>(),read:vi.fn<BuildMediaPrivateObjectStore["read"]>()}));
// No R2 credentials are read, even when the application writer's gate is active.
vi.mock("./cloudflareR2MediaServer",()=>({createZoeBuildPrivateR2ObjectStore:()=>({putIfAbsent:mock.put,read:mock.read}),createZoeBuildManagedBinaryChunkReader:()=>({async *readChunks(key:string){const bytes=await mock.read(key);if(!bytes)throw Error("MISSING_TEST_OBJECT");yield bytes;}})}));
const dbName = process.env.AI4B4E2E_TEST_DATABASE_NAME ?? "";
const enabled = /^zoebuild_ai4b4e2e_test_[a-f0-9]{12}$/.test(dbName) && process.env.AI4B4E2E_CONFIRM === "EPHEMERAL_ONLY";
const owner = "ai4b4e2g_owner_12345", other = "ai4b4e2g_other_12345", imageId = "ai4b4e2g_image_node";
const red = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==";
const blue = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkYPjPwMDAxMDAwMDAAAALHwEDmIWXfgAAAABJRU5ErkJggg==";
function workspace(data?:string, name="hero.png"):WorkspaceStateV2 {
  const nodes:WorkspaceStateV2["nodes"] = [
    {id:"ai4b4e2g_index_node",kind:"file",parentId:null,name:"index.tsx",content:"export default function Home(){return null;}",createdAt:1,updatedAt:1},
    {id:"ai4b4e2g_public",kind:"folder",parentId:null,name:"public",createdAt:1,updatedAt:1},
  ];
  if(data){const bytes=Buffer.from(data,"base64");nodes.push({id:imageId,kind:"file",name,parentId:"ai4b4e2g_public",content:"",createdAt:1,updatedAt:1,
    binary:{encoding:"base64",data,mimeType:"image/png",sizeBytes:bytes.length,checksum:`sha256:${createHash("sha256").update(bytes).digest("hex")}`}});}
  return {version:2,language:"web",leftPct:30,entryFileId:"ai4b4e2g_index_node",activeFileId:"ai4b4e2g_index_node",openTabs:["ai4b4e2g_index_node"],expanded:[],stdin:"",nodes};
}
type PrismaType=typeof import("@zoeskoul/platform-server/prisma")["prisma"];
let prisma:PrismaType;
let writer:typeof import("./saveBuildProjectSource")["createPrismaBuildProjectSourceWriter"];
let reader:typeof import("./readBuildProjects")["createPrismaBuildProjectReader"];
let saveCommand:typeof import("@zoeskoul/build-application")["saveBuildProjectSourceCommand"];
let getCommand:typeof import("@zoeskoul/build-application")["getBuildProjectCommand"];
let portFactory:typeof import("./prismaManagedBinaryPort")["createPrismaManagedBinaryPort"];
let historicalRead:typeof import("./prismaManagedBinaryRead")["readCanonicalOwnedBuildWorkspace"];
const objects=new Map<string,Uint8Array>();
async function fixture(suffix:string){
  const buildProjectId=`ai4b4e2g_build_${suffix}`, codeProjectId=`ai4b4e2g_code_${suffix}`;
  const initial=JSON.parse(JSON.stringify(workspace()));
  await prisma.codeProject.create({data:{id:codeProjectId,ownerId:owner,title:"Isolated native upload rehearsal",language:"web",workspace:initial,currentVersion:1,entryPath:"index.tsx",activePath:"index.tsx"}});
  await prisma.buildProject.create({data:{id:buildProjectId,codeProjectId,stackId:"tanstack-start-v1"}});
  await prisma.codeProjectRevision.create({data:{projectId:codeProjectId,version:1,snapshot:initial,createdById:owner}});
  return {buildProjectId,codeProjectId};
}
function save(id:string,baseVersion:number,ws:WorkspaceStateV2,userId=owner){
  return saveCommand({access:{userId,entitlements:[]},buildProjectId:id,baseVersion,workspace:ws,writer:writer(prisma)});
}
function get(id:string,userId=owner){return getCommand({access:{userId,entitlements:[]},buildProjectId:id,reader:reader(prisma)});}
function imageData(ws:WorkspaceStateV2|undefined){const node=ws?.nodes.find(x=>x.id===imageId);return node?.kind==="file"?node.binary?.data:undefined;}
async function head(id:string){return prisma.codeProject.findUniqueOrThrow({where:{id}});}

describe.skipIf(!enabled)("AI4B4E2G canonical application save and load rehearsal",()=>{
  beforeAll(async()=>{
    const url=new URL(process.env.DATABASE_URL??"");
    const nonce=process.env.AI4B4E2E_TEST_NONCE??"";
    const expectedPort=process.env.AI4B4E2E_TEST_PORT??"55432";
    if(!/^5543[2-9]$/.test(expectedPort)||url.protocol!=="postgresql:"||url.hostname!=="127.0.0.1"||url.port!==expectedPort||decodeURIComponent(url.pathname.slice(1))!==dbName||!/^[a-f0-9]{32}$/.test(nonce))throw Error("REHEARSAL_UNSAFE_URL");
    ({prisma}=await import("@zoeskoul/platform-server/prisma"));
    const actual=await prisma.$queryRaw<Array<{database:string;standby:boolean;port:number;address:string}>>`SELECT current_database()::text AS database, pg_is_in_recovery() AS standby, inet_server_port() AS port, host(inet_server_addr()) AS address`;
    if(actual.length!==1||actual[0]?.database!==dbName||actual[0]?.standby!==false||actual[0]?.port!==Number(expectedPort)||actual[0]?.address!=="127.0.0.1")throw Error("REHEARSAL_DATABASE_MISMATCH");
    const guard=await prisma.$queryRaw<Array<{nonce:string}>>`SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`;
    if(guard.length!==1||guard[0]?.nonce!==nonce)throw Error("REHEARSAL_MARKER_MISMATCH");
    await prisma.user.createMany({data:[{id:owner},{id:other}]});
    ({createPrismaBuildProjectSourceWriter:writer}=await import("./saveBuildProjectSource"));
    ({createPrismaBuildProjectReader:reader}=await import("./readBuildProjects"));
    ({saveBuildProjectSourceCommand:saveCommand,getBuildProjectCommand:getCommand}=await import("@zoeskoul/build-application"));
    ({createPrismaManagedBinaryPort:portFactory}=await import("./prismaManagedBinaryPort"));
    ({readCanonicalOwnedBuildWorkspace:historicalRead}=await import("./prismaManagedBinaryRead"));
  },20000);
  afterAll(async()=>{if(prisma)await prisma.$disconnect();});
  beforeEach(()=>{
    objects.clear();mock.put.mockReset();mock.read.mockReset();
    mock.put.mockImplementation(async request=>{
      const intent=await prisma.buildManagedBinaryUploadIntent.findUnique({where:{objectKey:request.key}});
      // Real durable intent must be present BEFORE the simulated private PUT.
      expect(intent?.state).toBe("pending");expect(intent?.sha256).toBe(request.sha256);
      if(objects.has(request.key))return "already-exists";
      objects.set(request.key,Uint8Array.from(request.bytes));return "created";
    });
    mock.read.mockImplementation(async key=>objects.get(key)??null);
  });
  afterEach(()=>{httpActor.userId=null;vi.unstubAllEnvs();});
  it("general lane supports two ordinary private owners without a fixed project ID",async()=>{
    const f=await fixture("general_a"), g=await fixture("general_b");
    await prisma.buildProject.updateMany({where:{id:{in:[f.buildProjectId,g.buildProjectId]}},data:{stackId:"tanstack-start-v1"}});
    await prisma.codeProject.update({where:{id:g.codeProjectId},data:{ownerId:other}});
    await expect(save(f.buildProjectId,1,workspace(red),other)).resolves.toBeNull();
    expect(mock.put).not.toHaveBeenCalled();
    const a=await save(f.buildProjectId,1,workspace(red),owner);
    const b=await save(g.buildProjectId,1,workspace(blue),other);
    expect(a?.sourceVersion).toBe(2);expect(b?.sourceVersion).toBe(2);
    expect(imageData((await get(f.buildProjectId,owner))?.workspace)).toBe(red);
    expect(imageData((await get(g.buildProjectId,other))?.workspace)).toBe(blue);
    expect(await get(f.buildProjectId,other)).toBeNull();
    expect(mock.put).toHaveBeenCalledTimes(2);
    await save(f.buildProjectId,2,workspace(red,"renamed.png"),owner);
    expect(mock.put).toHaveBeenCalledTimes(2);
    vi.stubEnv("ZOEBUILD_MANAGED_R2_GENERAL_WRITES","0");
    await expect(save(f.buildProjectId,3,workspace(blue),owner)).resolves.toMatchObject({sourceVersion:4,changed:true});
    expect((await head(f.codeProjectId)).currentVersion).toBe(4);
    expect(imageData((await get(f.buildProjectId,owner))?.workspace)).toBe(blue);
    expect(mock.put).toHaveBeenCalledTimes(3);
  },20000);
  it("reconciles archived legacy owners and interrupted holds through the worker with a reconciled Runner",async()=>{
    const {advanceStorageMeasurements,verifyStorageMeasurementSchema,recordPreviewStorage}=await import("./managedBinaryResource");
    const {userId,actor,post}=previewFixture;
    await verifyStorageMeasurementSchema();
    await prisma.user.create({data:{id:userId}});
    const code=await prisma.codeProject.create({data:{ownerId:userId,title:"storage",language:"web",workspace:{}}});
    const project=await prisma.buildProject.create({data:{codeProjectId:code.id,stackId:"tanstack-start-v1"}});
    const observedAt=Date.now();
    const report={actorKey:actor,buildProjectId:project.id,sourceVersion:1,admit:true,bytes:0,pendingBytes:120,observedAt:observedAt+2};
    const account=()=>prisma.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:{userId,resource:"build_managed_binary_bytes"}}});
    const scan=()=>advanceStorageMeasurements(prisma,"zz_");
    const empty=(at:number)=>({ok:true,limit:2,pendingStarts:0,otherSessions:0,sessions:[],storage:{bytes:0,pendingBytes:0,observedAt:at}});
    post.mockResolvedValueOnce(empty(observedAt));
    await scan();
    expect(post).toHaveBeenCalledWith("/build/previews/owner-sessions",actor,{action:"list"});
    expect((await account()).previewBytes).toBe(0n);
    expect(await recordPreviewStorage(report)).toBe(true);
    await prisma.buildProject.update({where:{id:project.id},data:{status:"archived"}});
    post.mockRejectedValueOnce(Error("Runner restarting")).mockResolvedValueOnce(empty(observedAt+1))
      .mockResolvedValueOnce(empty(observedAt+3));
    for(let i=0;i<2;i++){await scan();expect((await account()).previewPendingBytes).toBe(120n);}
    await scan();
    expect((await account()).previewPendingBytes).toBe(0n);
    expect(await recordPreviewStorage({...report,observedAt:observedAt+4})).toBe(false);
  },20000);
  it("uploads decodable native media on the first managed save and restores exact bytes through the central loader",async()=>{
    const {advanceStorageMeasurements}=await import("./managedBinaryResource");
    expect(await advanceStorageMeasurements(prisma,"")).toBe("");
    const f=await fixture("upload");
    const result=await save(f.buildProjectId,1,workspace(red));
    expect(result).toMatchObject({sourceVersion:2,changed:true});expect(mock.put).toHaveBeenCalledTimes(1);
    const row=await head(f.codeProjectId);expect(row.currentVersion).toBe(2);expect(JSON.stringify(row.workspace)).not.toContain(red);
    const history=await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:f.codeProjectId,version:2}}});
    expect(JSON.stringify(history.snapshot)).not.toContain(red);
    const manifest=await prisma.buildManagedBinaryRevision.findUniqueOrThrow({where:{buildProjectId_sourceVersion:{buildProjectId:f.buildProjectId,sourceVersion:2}}});
    expect(manifest.manifest).toMatchObject({ownerId:owner,bindings:[{path:"public/hero.png",nodeId:imageId}]});
    const loaded=await get(f.buildProjectId);expect(loaded?.sourceVersion).toBe(2);expect(imageData(loaded?.workspace)).toBe(red);
    expect(JSON.stringify(loaded)).not.toContain("project-media/");
    const intent=await prisma.buildManagedBinaryUploadIntent.findFirstOrThrow({where:{buildProjectId:f.buildProjectId}});expect(intent.state).toBe("committed");
    const noOp=await save(f.buildProjectId,2,loaded!.workspace);expect(noOp).toMatchObject({sourceVersion:2,changed:false});expect(mock.put).toHaveBeenCalledTimes(1);
    const {organizeOwnedProjectFile}=await import("./projectFileOrganization");
    const organize=(cmd:unknown)=>organizeOwnedProjectFile({buildProjectId:f.buildProjectId,ownerId:owner},cmd,prisma);
    const created=await organize({action:"createFolder",name:"Photos",parentId:""});
    if(created.action!=="createFolder")throw Error("Missing folder");
    const assetId=intent.assetId,next={folderId:created.folder.id,displayName:"Banner.png"};
    await organize({action:"organizeAsset",assetId,expected:{folderId:null,displayName:"hero.png"},next});
    expect(await head(f.codeProjectId)).toEqual(row);
    const {listOwnedProjectFilePage}=await import("./projectFileInventory");
    expect((await listOwnedProjectFilePage({buildProjectId:f.buildProjectId,ownerId:owner},{cursor:null,folderId:next.folderId})).items).toMatchObject([{id:assetId,organization:next,sourceLinkCount:1}]);
    const trash=await organize({action:"trashAsset",assetId,expected:next});
    if(trash.action!=="trashAsset")throw Error("Missing trash receipt");
    await organize({action:"restoreAsset",assetId,expected:next,trashedAt:trash.trashedAt});
    expect(imageData((await get(f.buildProjectId))?.workspace)).toBe(red);
    expect(mock.put).toHaveBeenCalledTimes(1);
    // Exercise the ordinary editor ingress (not ZIP import) on a fresh text head.
    const mixed=await fixture("ordinary_folder_media");
    const source=workspace();
    const sharp=(await import("sharp")).default;
    const jpeg=await sharp({create:{width:8,height:6,channels:3,background:"#123456"}}).jpeg().toBuffer();
    const webp=await sharp({create:{width:8,height:6,channels:3,background:"#123456"}}).webp().toBuffer();
    // A real bounded PCM WAV with a valid 0.1-second stream.
    const wav=Buffer.alloc(44+1600);wav.write("RIFF",0);wav.writeUInt32LE(wav.length-8,4);
    wav.write("WAVEfmt ",8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);
    wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);
    wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write("data",36);wav.writeUInt32LE(1600,40);
    const avif=await sharp({create:{width:8,height:6,channels:3,background:"#123456"}}).avif().toBuffer();
    const nativeAssets:readonly (readonly [string,string,Buffer])[]=[
      ["hero.jpg","image/jpeg",jpeg],["detail.webp","image/webp",webp],["sample.wav","audio/wav",wav],["detail.avif","image/avif",avif],
      ...Object.entries(websitePassiveAssetFixtures).map(([ext,data])=>{
        const name="sample."+ext;
        return [name,websitePassiveAssetMime(name)!,Buffer.from(data,"base64")] as const;
      })
    ];
    for(const [name,mimeType,bytes] of nativeAssets){
      source.nodes.push({id:"native_"+name.replace(".","_"),kind:"file",name,parentId:"ai4b4e2g_public",content:"",createdAt:1,updatedAt:1,
        binary:{encoding:"base64",data:bytes.toString("base64"),mimeType,sizeBytes:bytes.length,checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex")}});
    }
    mock.put.mockClear();
    await expect(save(mixed.buildProjectId,1,source,other)).resolves.toBeNull();
    expect(mock.put).not.toHaveBeenCalled();
    await expect(save(mixed.buildProjectId,1,source)).resolves.toMatchObject({sourceVersion:2,changed:true});
    expect(mock.put).toHaveBeenCalledTimes(nativeAssets.length);
    const scope={ownerId:owner,buildProjectId:mixed.buildProjectId};
    const {readPrivateProjectMediaPage}=await import("../../components/builder/projectMediaClient");
    // Exercise upgrades as well as first saves against the real catalog.
    expect(await prisma.buildMediaAsset.count({where:{...scope,origin:"managed"}})).toBe(nativeAssets.length);
    await prisma.buildMediaAsset.deleteMany({where:{...scope,origin:"managed"}});
    const page=await listOwnedProjectFilePage(scope,{folderId:null,cursor:null});
    const decoded=readPrivateProjectMediaPage({ok:true,...page},scope.buildProjectId);
    expect(decoded.items.map(item=>item.organization?.displayName).sort()).toEqual(nativeAssets.map(([name])=>name).sort());
    expect(decoded.items.every(item=>item.managedOriginal&&item.sourceLinkCount===1)).toBe(true);
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:scope})).toBe(nativeAssets.length);
    expect(mock.put).toHaveBeenCalledTimes(nativeAssets.length);
    const manifest2=await prisma.buildManagedBinaryRevision.findUniqueOrThrow({where:{buildProjectId_sourceVersion:{buildProjectId:mixed.buildProjectId,sourceVersion:2}}});
    expect(manifest2.manifest).toMatchObject({bindings:expect.arrayContaining([
      ...nativeAssets.map(([name])=>expect.objectContaining({path:"public/"+name}))
    ])});
    const restored=(await get(mixed.buildProjectId))!.workspace;
    for(const node of source.nodes)if(node.kind==="file"&&node.binary){
      expect(restored.nodes.find(n=>n.id===node.id)).toMatchObject({binary:node.binary});
      expect(JSON.stringify((await head(mixed.codeProjectId)).workspace)).not.toContain(node.binary.data);
    }
    await expect(save(mixed.buildProjectId,2,restored)).resolves.toMatchObject({sourceVersion:2,changed:false});
    expect(mock.put).toHaveBeenCalledTimes(nativeAssets.length);
    const changedWav=Buffer.from(wav);changedWav.writeInt16LE(123,44);
    const audio=restored.nodes.find(n=>n.kind==="file"&&n.name==="sample.wav");
    if(audio?.kind!=="file"||!audio.binary)throw Error("missing native audio fixture");
    const originalAudio=structuredClone(audio.binary);
    const replacementAudio={...audio.binary,data:changedWav.toString("base64"),checksum:"sha256:"+createHash("sha256").update(changedWav).digest("hex")};
    const replacement={...restored,nodes:restored.nodes.map(n=>n.id===audio.id?{...audio,binary:replacementAudio,updatedAt:audio.updatedAt+1}:n)};
    await expect(save(mixed.buildProjectId,2,replacement)).resolves.toMatchObject({sourceVersion:3,changed:true});
    expect(mock.put).toHaveBeenCalledTimes(nativeAssets.length+1);
    await prisma.buildMediaAsset.deleteMany({where:{...scope,origin:"managed",mimeType:"audio/wav"}});
    const concurrent=await Promise.all([1,2].map(()=>listOwnedProjectFilePage(scope,{cursor:null,folderId:null})));
    for(const restored of concurrent){
      const audioRows=restored.items.filter(a=>a.mimeType==="audio/wav");
      expect(audioRows.map(a=>a.sourceLinkCount).sort()).toEqual([0,1]);
    }
    expect(mock.put).toHaveBeenCalledTimes(nativeAssets.length+1);
    const current=(await get(mixed.buildProjectId))!.workspace;
    expect(current.nodes.find(n=>n.id===audio.id)).toMatchObject({name:"sample.wav",binary:replacementAudio});
    const prior=await historicalRead({client:prisma,ownerId:owner,buildProjectId:mixed.buildProjectId,sourceVersion:2,legacyWorkspace:null});
    expect(prior.nodes.find(n=>n.id===audio.id)).toMatchObject({name:"sample.wav",binary:originalAudio});
    expect((await prisma.buildManagedBinaryUploadIntent.findMany({where:{buildProjectId:mixed.buildProjectId,mimeType:"audio/wav"}})).map(row=>row.state)).toEqual(["committed","committed"]);
  },20000);
  it("renames, replaces and deletes bindings while earlier revisions keep their original bytes",async()=>{
    const f=await fixture("lifecycle");await save(f.buildProjectId,1,workspace(red));
    await save(f.buildProjectId,2,workspace(red,"renamed.png"));expect(mock.put).toHaveBeenCalledTimes(1);
    await save(f.buildProjectId,3,workspace(blue,"renamed.png"));expect(mock.put).toHaveBeenCalledTimes(2);
    await save(f.buildProjectId,4,workspace());expect(imageData((await get(f.buildProjectId))?.workspace)).toBeUndefined();
    const old=await historicalRead({client:prisma,ownerId:owner,buildProjectId:f.buildProjectId,sourceVersion:2,legacyWorkspace:null});
    expect(imageData(old)).toBe(red);expect(old.nodes.find(x=>x.id===imageId)?.name).toBe("hero.png");
    const recent=await historicalRead({client:prisma,ownerId:owner,buildProjectId:f.buildProjectId,sourceVersion:4,legacyWorkspace:null});expect(imageData(recent)).toBe(blue);
    expect((await head(f.codeProjectId)).currentVersion).toBe(5);expect(objects.size).toBe(2);
  },20000);
  it("denies cross-owner reads and writes before any private object access, and rejects stale saves",async()=>{
    const f=await fixture("security");await save(f.buildProjectId,1,workspace(red));mock.read.mockClear();mock.put.mockClear();
    expect(await get(f.buildProjectId,other)).toBeNull();expect(await save(f.buildProjectId,2,workspace(blue),other)).toBeNull();
    await expect(save(f.buildProjectId,1,workspace(blue))).rejects.toMatchObject({code:"BUILD_SOURCE_CONFLICT"});
    expect(mock.read).not.toHaveBeenCalled();expect(mock.put).not.toHaveBeenCalled();
  });
  it("leaves a durable pending intent but no source/manifests after a failed object write",async()=>{
    const f=await fixture("putfail");mock.put.mockRejectedValueOnce(Error("SIMULATED_R2_FAILURE"));
    await expect(save(f.buildProjectId,1,workspace(red))).rejects.toThrow("SIMULATED_R2_FAILURE");
    expect((await head(f.codeProjectId)).currentVersion).toBe(1);
    expect(await prisma.buildManagedBinaryRevision.count({where:{buildProjectId:f.buildProjectId}})).toBe(0);
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:{buildProjectId:f.buildProjectId,state:"pending"}})).toBe(1);
  });
  it("fails closed on corrupt object bytes in the real project loader",async()=>{
    const f=await fixture("corrupt");await save(f.buildProjectId,1,workspace(red));
    mock.read.mockResolvedValueOnce(Uint8Array.of(1,2,3));await expect(get(f.buildProjectId)).rejects.toThrow("MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE");
  });
  it("externalizes eligible native PNGs even when retired write and read flags are off",async()=>{
    const f=await fixture("canonical_flags");
    vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");vi.stubEnv("ZOEBUILD_MANAGED_R2_READS","0");
    await expect(save(f.buildProjectId,1,workspace(red))).resolves.toMatchObject({sourceVersion:2,changed:true});
    expect(mock.put).toHaveBeenCalledTimes(1);
    expect(JSON.stringify((await head(f.codeProjectId)).workspace)).not.toContain(red);
    expect(imageData((await get(f.buildProjectId))?.workspace)).toBe(red);
    expect(await prisma.buildManagedBinaryRevision.count({where:{buildProjectId:f.buildProjectId}})).toBe(1);
  });
  it("rejects a nonprivate or unsupported project before staging managed bytes",async()=>{
    const f=await fixture("scope");
    await prisma.buildProject.update({where:{id:f.buildProjectId},data:{stackId:null}});
    await expect(save(f.buildProjectId,1,workspace(red))).rejects.toThrow("Managed catalog project scope is not eligible");
    await prisma.buildProject.update({where:{id:f.buildProjectId},data:{stackId:"tanstack-start-v1"}});
    await prisma.codeProject.update({where:{id:f.codeProjectId},data:{shareToken:"ai4b4e2g_untrusted_share"}});
    await expect(save(f.buildProjectId,1,workspace(red))).rejects.toThrow("Managed catalog project scope is not eligible");
    expect(mock.put).not.toHaveBeenCalled();expect((await head(f.codeProjectId)).currentVersion).toBe(1);
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:{buildProjectId:f.buildProjectId}})).toBe(0);
  });
  it("rejects a mismatching native PNG checksum before any R2 write or journal entry",async()=>{
    const f=await fixture("checksum");const bad=workspace(red);
    const node=bad.nodes.find(x=>x.id===imageId);
    if(node?.kind!=="file"||!node.binary)throw Error("IMAGE_FIXTURE_MISSING");
    node.binary={...node.binary,checksum:`sha256:${"0".repeat(64)}`};
    await expect(save(f.buildProjectId,1,bad)).rejects.toMatchObject({code:"BUILD_SOURCE_INVALID"});
    expect(mock.put).not.toHaveBeenCalled();expect((await head(f.codeProjectId)).currentVersion).toBe(1);
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:{buildProjectId:f.buildProjectId}})).toBe(0);
  });
  it("keeps canonical managed reads and writes active despite retired flags",async()=>{
    const f=await fixture("flags_off");await save(f.buildProjectId,1,workspace(red));
    const hydrated=(await get(f.buildProjectId))!.workspace;
    vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");vi.stubEnv("ZOEBUILD_MANAGED_R2_READS","0");
    vi.stubEnv("ZOEBUILD_MANAGED_R2_GENERAL_WRITES","0");
    vi.stubEnv("ZOEBUILD_MANAGED_R2_PILOT_PROJECT_ID","unrelated_project");
    mock.put.mockClear();mock.read.mockClear();
    expect((await get(f.buildProjectId))?.workspace).toEqual(hydrated);
    expect(mock.read).toHaveBeenCalled();
    await expect(save(f.buildProjectId,2,workspace(blue))).resolves.toMatchObject({sourceVersion:3,changed:true});
    expect(imageData((await get(f.buildProjectId))?.workspace)).toBe(blue);
    expect(JSON.stringify((await head(f.codeProjectId)).workspace)).not.toContain(blue);
    expect(mock.put).toHaveBeenCalledTimes(1);
  });
  it("never falls back to a stripped head when a durable history marker has no manifest",async()=>{
    const f=await fixture("missing_manifest");
    await prisma.codeProjectRevision.update({where:{projectId_version:{projectId:f.codeProjectId,version:1}},data:{meta:{managedBinaryRevisionDigest:"invalid"}}});
    await expect(get(f.buildProjectId)).rejects.toThrow("MANAGED_DB_MARKED_MANIFEST_MISSING");
    expect(mock.read).not.toHaveBeenCalled();expect(mock.put).not.toHaveBeenCalled();
    vi.stubEnv("ZOEBUILD_MANAGED_R2_READS","0");vi.stubEnv("ZOEBUILD_MANAGED_R2_WRITES","0");
    await expect(get(f.buildProjectId)).rejects.toThrow("MANAGED_DB_MARKED_MANIFEST_MISSING");
    await expect(save(f.buildProjectId,1,workspace(red))).rejects.toThrow("MANAGED_DB_MARKED_MANIFEST_MISSING");
    expect((await head(f.codeProjectId)).currentVersion).toBe(1);
    expect(mock.put).not.toHaveBeenCalled();expect(mock.read).not.toHaveBeenCalled();
  });
  it("persists automatic dependency preparation without reuploading PNGs or moving visible history",async()=>{
    const f=await fixture("auto_deps");const initial=workspace(red);
    initial.nodes.push({id:"ai4b4k_package",kind:"file",parentId:null,name:"package.json",content:'{"packageManager":"pnpm@10.33.0","dependencies":{"react":"19.2.3"}}',createdAt:1,updatedAt:1});
    await save(f.buildProjectId,1,initial);
    const next=(await get(f.buildProjectId))!.workspace;
    next.nodes.push({id:"ai4b4k_lock",kind:"file",parentId:null,name:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'",createdAt:1,updatedAt:1},
      {id:"ai4b4k_seal",kind:"file",parentId:null,name:"zoebuild-dependency-approval.json",content:"{}",createdAt:1,updatedAt:1});
    const command={access:{userId:owner,entitlements:[]},buildProjectId:f.buildProjectId,baseVersion:2,workspace:next,clientInstanceId:"zoebuild-lock-bootstrap"};
    await expect(saveCommand({...command,writer:writer(prisma)})).rejects.toMatchObject({code:"BUILD_SOURCE_INVALID"});
    const malicious=JSON.parse(JSON.stringify(next)) as WorkspaceStateV2;
    const node=malicious.nodes.find(n=>n.id==="ai4b4e2g_index_node");if(node?.kind!=="file")throw Error("MISSING_NODE");node.content="tampered";
    await expect(saveCommand({...command,workspace:malicious,writer:writer(prisma,{createRevision:false},"automatic")})).rejects.toMatchObject({code:"BUILD_SOURCE_INVALID"});
    expect((await head(f.codeProjectId)).currentVersion).toBe(2);
    const prepared=await saveCommand({...command,writer:writer(prisma,{createRevision:false},"automatic")});
    expect(prepared).toMatchObject({sourceVersion:3,changed:true});expect(mock.put).toHaveBeenCalledTimes(1);
    const {MANAGED_DEPENDENCY_PREPARATION_NOTE}=await import("./prismaManagedBinaryPort");
    const {activeSavedHistoryVersion}=await import("./activeSavedHistoryVersion");
    const row=await head(f.codeProjectId);expect(activeSavedHistoryVersion(3,row.meta)).toBe(2);
    const revisions=await prisma.codeProjectRevision.findMany({where:{projectId:f.codeProjectId,OR:[{note:null},{note:{not:MANAGED_DEPENDENCY_PREPARATION_NOTE}}]},orderBy:{version:"asc"}});
    expect(revisions.map(x=>x.version)).toEqual([1,2]);
    const internal=await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:f.codeProjectId,version:3}}});
    expect(internal.note).toBe(MANAGED_DEPENDENCY_PREPARATION_NOTE);expect(JSON.stringify(internal.snapshot)).not.toContain(red);
    const loaded=(await get(f.buildProjectId))!;expect(imageData(loaded.workspace)).toBe(red);expect(loaded.workspace.nodes.some(n=>n.name==="pnpm-lock.yaml")).toBe(true);
    const old=await historicalRead({client:prisma,ownerId:owner,buildProjectId:f.buildProjectId,sourceVersion:2,legacyWorkspace:null});
    expect(old.nodes.some(n=>n.name==="pnpm-lock.yaml")).toBe(false);expect(imageData(old)).toBe(red);
    const edited=loaded.workspace;edited.stdin="user edit";await save(f.buildProjectId,3,edited);
    expect(activeSavedHistoryVersion(4,(await head(f.codeProjectId)).meta)).toBe(4);
  },20000);
  it("keeps a trusted explicit dependency reconciliation visible and retains its new lock",async()=>{
    const f=await fixture("explicit_deps");const initial=workspace(red);
    initial.nodes.push({id:"ai4b4k_package",kind:"file",parentId:null,name:"package.json",content:'{"packageManager":"pnpm@10.33.0","dependencies":{"react":"19.2.3"}}',createdAt:1,updatedAt:1});
    await save(f.buildProjectId,1,initial);
    const next=(await get(f.buildProjectId))!.workspace;
    const pkg=next.nodes.find(n=>n.name==="package.json");if(pkg?.kind!=="file")throw Error("MISSING_PACKAGE");pkg.content='{"packageManager":"pnpm@10.33.0","dependencies":{"react":"19.2.3","lucide-react":"0.468.0"}}';
    next.nodes.push({id:"ai4b4k_lock",kind:"file",parentId:null,name:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'",createdAt:1,updatedAt:1},
      {id:"ai4b4k_seal",kind:"file",parentId:null,name:"zoebuild-dependency-approval.json",content:"{}",createdAt:1,updatedAt:1});
    const command={access:{userId:owner,entitlements:[]},buildProjectId:f.buildProjectId,baseVersion:2,workspace:next,clientInstanceId:"zoebuild-lock-bootstrap"};
    await expect(saveCommand({...command,writer:writer(prisma,{createRevision:false},"automatic")})).rejects.toMatchObject({code:"BUILD_SOURCE_INVALID"});
    const applied=await saveCommand({...command,writer:writer(prisma,{},"explicit")});
    expect(applied).toMatchObject({sourceVersion:3,changed:true});expect(mock.put).toHaveBeenCalledTimes(1);
    const loaded=(await get(f.buildProjectId))!.workspace;expect(imageData(loaded)).toBe(red);
    expect(loaded.nodes.some(n=>n.name==="pnpm-lock.yaml")).toBe(true);expect(loaded.nodes.some(n=>n.name==="zoebuild-dependency-approval.json")).toBe(true);
    const {activeSavedHistoryVersion}=await import("./activeSavedHistoryVersion");expect(activeSavedHistoryVersion(3,(await head(f.codeProjectId)).meta)).toBe(3);
    const revision=await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:f.codeProjectId,version:3}}});
    expect(revision.note).toBe("ZoeBuild managed R2 source save");
    await expect(saveCommand({...command,writer:writer(prisma,{},"explicit")})).rejects.toMatchObject({code:"BUILD_SOURCE_CONFLICT"});
  });
  it("restores an older managed TanStack image revision without another PUT or visible history row",async()=>{
    const f=await fixture("restore_png");
    await prisma.buildProject.update({where:{id:f.buildProjectId},data:{stackId:"tanstack-start-v1"}});
    await save(f.buildProjectId,1,workspace(red));await save(f.buildProjectId,2,workspace(blue,"next.png"));
    const {restoreManagedBinaryHistory:restore}=await import("./managedBinarySourceWriter");
    const {MANAGED_INTERNAL_HISTORY_NOTES,MANAGED_HISTORY_RESTORE_NOTE}=await import("./prismaManagedBinaryPort");
    const {activeSavedHistoryVersion}=await import("./activeSavedHistoryVersion");
    const args={ownerId:owner,buildProjectId:f.buildProjectId,expectedVersion:3,restoreVersion:2};
    mock.read.mockClear();expect(await restore(prisma,{...args,ownerId:other})).toBeNull();expect(mock.read).not.toHaveBeenCalled();
    await expect(restore(prisma,{...args,expectedVersion:2,restoreVersion:1})).rejects.toThrow("MANAGED_HISTORY_RESTORE_STALE");
    await prisma.buildRun.create({data:{id:"ai4b4l_active_run",buildProjectId:f.buildProjectId,operation:"ai_edit",status:"running"}});
    await expect(restore(prisma,args)).rejects.toThrow("MANAGED_HISTORY_ACTIVE_OPERATION");
    expect((await head(f.codeProjectId)).currentVersion).toBe(3);
    await prisma.buildRun.deleteMany({where:{id:"ai4b4l_active_run",buildProjectId:f.buildProjectId}});
    expect(await restore(prisma,args)).toEqual({sourceVersion:4,changed:true});
    expect(mock.put).toHaveBeenCalledTimes(2);
    const row=await head(f.codeProjectId);expect(activeSavedHistoryVersion(4,row.meta)).toBe(2);expect(JSON.stringify(row.workspace)).not.toContain(red);
    const loaded=await get(f.buildProjectId);expect(imageData(loaded?.workspace)).toBe(red);expect(loaded?.workspace.nodes.find(n=>n.id===imageId)?.name).toBe("hero.png");
    const visible=await prisma.codeProjectRevision.findMany({where:{projectId:f.codeProjectId,OR:[{note:null},{note:{notIn:MANAGED_INTERNAL_HISTORY_NOTES}}]},orderBy:{version:"asc"}});
    expect(visible.map(r=>r.version)).toEqual([1,2,3]);
    const hidden=await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:f.codeProjectId,version:4}}});expect(hidden.note).toBe(MANAGED_HISTORY_RESTORE_NOTE);
    const prior=await historicalRead({client:prisma,ownerId:owner,buildProjectId:f.buildProjectId,sourceVersion:3,legacyWorkspace:null});expect(imageData(prior)).toBe(blue);
    await expect(restore(prisma,{...args,expectedVersion:4})).rejects.toThrow("MANAGED_HISTORY_RESTORE_INVALID");
    expect((await head(f.codeProjectId)).currentVersion).toBe(4);
  });
  it("fails closed on missing restore objects and unsupported legacy targets",async()=>{
    const f=await fixture("restore_bad");await prisma.buildProject.update({where:{id:f.buildProjectId},data:{stackId:"tanstack-start-v1"}});
    await save(f.buildProjectId,1,workspace(red));await save(f.buildProjectId,2,workspace(blue));
    const {restoreManagedBinaryHistory:restore}=await import("./managedBinarySourceWriter");
    const args={ownerId:owner,buildProjectId:f.buildProjectId,expectedVersion:3,restoreVersion:2};
    await expect(restore(prisma,{...args,restoreVersion:1})).rejects.toThrow("MANAGED_HISTORY_RESTORE_MANAGED_ONLY");
    mock.read.mockImplementation(async()=>null);
    await expect(restore(prisma,args)).rejects.toThrow();
    expect((await head(f.codeProjectId)).currentVersion).toBe(3);expect(mock.put).toHaveBeenCalledTimes(2);
  });
  it("enforces exact configured origins in production and test, with loopback fallback only outside production",async()=>{
    const {enforceBuildMutationOrigin:check}=await import("../server/enforceBuildMutationOrigin");
    const url="http://localhost:3004/api/build/projects/demo/source";
    const origin="http://localhost:3004";
    const req=(headers:Record<string,string>={},target=url)=>new Request(target,{method:"PATCH",headers});
    vi.stubEnv("APP_ORIGIN",origin);
    for(const mode of ["test","production"]){
      vi.stubEnv("NODE_ENV",mode);
      expect(check(req({origin}))).toBe(true);
      expect(check(req({referer:origin+"/editor"}))).toBe(true);
      expect(check(req({origin:"https://untrusted.invalid",referer:origin+"/editor"}))).toBe(false);
      expect(check(req({origin:"null"}))).toBe(false);
      expect(check(req({origin:"http://localhost:3005"}))).toBe(false);
      expect(check(req())).toBe(false);
      expect(check(req({referer:"not a URL"}))).toBe(false);
    }
    vi.stubEnv("APP_ORIGIN",undefined);
    expect(check(req({origin}))).toBe(false);
    vi.stubEnv("NODE_ENV","test");
    expect(check(req({origin}))).toBe(true);
    expect(check(req({origin:"https://untrusted.invalid"},"https://untrusted.invalid/api"))).toBe(false);
    expect(check(req({origin:"https://untrusted.invalid","x-forwarded-host":"untrusted.invalid"}))).toBe(false);
    vi.stubEnv("APP_ORIGIN","not a URL");
    expect(check(req({origin}))).toBe(false);
  });
  it("executes the actual source PATCH and detail GET with managed bytes and HTTP ownership/version protections",async()=>{
    const f=await fixture("http_save");
    const {PATCH}=await import("../../app/api/build/projects/[buildProjectId]/source/route");
    const {GET}=await import("../../app/api/build/projects/[buildProjectId]/route");
    vi.stubEnv("APP_ORIGIN","http://localhost:3004");
    const origin="http://localhost:3004", url=`${origin}/api/build/projects/${f.buildProjectId}`;
    const ctx={params:Promise.resolve({buildProjectId:f.buildProjectId})};
    function patch(version:number, data:string, from=origin){return PATCH(new Request(`${url}/source`,{
      method:"PATCH",headers:{host:"localhost:3004",origin:from,"content-type":"application/json"},
      body:JSON.stringify({baseVersion:version,workspace:workspace(data)})}),ctx);}
    const read=()=>GET(new Request(url),ctx);
    expect((await read()).status).toBe(401);
    expect((await patch(1,red)).status).toBe(401);
    httpActor.userId=owner;
    expect((await patch(1,red,"https://untrusted.invalid")).status).toBe(403);
    expect((await patch(1,red,"null")).status).toBe(403);
    expect((await patch(1,red,"http://localhost:3005")).status).toBe(403);
    expect((await head(f.codeProjectId)).currentVersion).toBe(1);
    expect(mock.put).not.toHaveBeenCalled();
    httpActor.userId=other;
    expect((await patch(1,red)).status).toBe(404);expect((await read()).status).toBe(404);
    expect(mock.put).not.toHaveBeenCalled();expect(mock.read).not.toHaveBeenCalled();
    httpActor.userId=owner;
    const saved=await patch(1,red);expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ok:true,source:{sourceVersion:2,changed:true}});
    const response=await read();expect(response.status).toBe(200);expect(response.headers.get("cache-control")).toContain("no-store");
    const data=await response.json();expect(data).toMatchObject({ok:true,project:{sourceVersion:2}});
    expect(imageData(data.project.workspace)).toBe(red);expect(JSON.stringify(data)).not.toContain("project-media/");
    expect(JSON.stringify((await head(f.codeProjectId)).workspace)).not.toContain(red);
    expect((await patch(1,blue)).status).toBe(409);expect(mock.put).toHaveBeenCalledTimes(1);
    const {encodeRetainedBinarySource}=await import("./retainedBinarySourceTransport");
    const base=data.project.workspace as WorkspaceStateV2;
    const edited:WorkspaceStateV2={...base,nodes:base.nodes.map(node=>node.kind==="file"&&node.id===base.entryFileId?{...node,content:"export default function Home(){return 'edited';}"}:node)};
    const retained=encodeRetainedBinarySource(edited,base);
    expect(retained.retainedBinaries).toHaveLength(1);
    expect(JSON.stringify(retained)).not.toContain(red);
    const retain=(version:number)=>PATCH(new Request(`${url}/source`,{method:"PATCH",headers:{host:"localhost:3004",origin,"content-type":"application/json"},body:JSON.stringify({baseVersion:version,...retained})}),ctx);
    mock.read.mockClear();httpActor.userId=other;
    expect((await retain(2)).status).toBe(404);expect(mock.read).not.toHaveBeenCalled();
    httpActor.userId=owner;expect((await retain(1)).status).toBe(409);expect(mock.read).not.toHaveBeenCalled();
    const retainedResult=await retain(2);expect(retainedResult.status).toBe(200);
    expect(await retainedResult.json()).toMatchObject({ok:true,source:{sourceVersion:3,changed:true}});
    expect(mock.read).not.toHaveBeenCalled();
    const noOp=await retain(3);expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ok:true,source:{sourceVersion:3,changed:false}});
    expect(mock.read).not.toHaveBeenCalled();
    expect(mock.put).toHaveBeenCalledTimes(1);
    expect(imageData((await get(f.buildProjectId))?.workspace)).toBe(red);
    const {GET:media}=await import("../../app/api/build/projects/[buildProjectId]/media/source/route");
    const mediaUrl=`${url}/media/source?sourceVersion=2&nodeId=${imageId}`;
    mock.read.mockClear();httpActor.userId=other;
    expect((await media(new Request(mediaUrl),ctx)).status).toBe(404);expect(mock.read).not.toHaveBeenCalled();
    httpActor.userId=owner;const selected=await media(new Request(mediaUrl),ctx);
    expect(selected.status).toBe(200);expect(Buffer.from(await selected.arrayBuffer()).toString("base64")).toBe(red);
    expect(mock.read).toHaveBeenCalledTimes(1);

  },20000);
  it("executes the actual history GET and POST without leaking object keys or duplicating restored uploads",async()=>{
    const f=await fixture("http_history");
    const {parseProjectSpecification}=await import("@zoeskoul/build-application");
    const spec=parseProjectSpecification({version:1,name:"TanStack App",projectType:"fullstack-app",targets:["web"],pages:["Home"],stackId:"tanstack-start-v1",
      requirements:{backend:true,database:false,auth:false,storage:false,payments:false,email:false,commerce:false},deployment:{preference:"managed-runtime"}});
    await prisma.buildProject.update({where:{id:f.buildProjectId},data:{stackId:"tanstack-start-v1",specification:JSON.parse(JSON.stringify(spec))}});
    await save(f.buildProjectId,1,workspace(red));await save(f.buildProjectId,2,workspace(blue));
    const {GET,POST}=await import("../../app/api/build/projects/[buildProjectId]/source-history/route");
    vi.stubEnv("APP_ORIGIN","http://localhost:3004");
    const origin="http://localhost:3004", url=`${origin}/api/build/projects/${f.buildProjectId}/source-history`;
    const ctx={params:Promise.resolve({buildProjectId:f.buildProjectId})};
    const list=(query="")=>GET(new Request(url+query),ctx);
    const restore=(baseVersion:number,restoreVersion:number,from=origin)=>POST(new Request(url,{method:"POST",headers:{host:"localhost:3004",origin:from,"content-type":"application/json"},body:JSON.stringify({baseVersion,restoreVersion})}),ctx);
    mock.read.mockClear();
    expect((await list()).status).toBe(401);
    httpActor.userId=other;expect((await list()).status).toBe(404);expect((await restore(3,2)).status).toBe(404);expect(mock.read).not.toHaveBeenCalled();
    httpActor.userId=owner;
    expect((await restore(3,2,"https://untrusted.invalid")).status).toBe(403);
    expect((await restore(3,2,"null")).status).toBe(403);
    expect((await head(f.codeProjectId)).currentVersion).toBe(3);
    expect(mock.read).not.toHaveBeenCalled();
    const history=await list();expect(history.status).toBe(200);expect(await history.json()).toMatchObject({ok:true,currentVersion:3,activeVersion:3,revisions:[{version:3,restoreAvailable:false},{version:2,restoreAvailable:true},{version:1,restoreAvailable:false}]});
    expect(mock.read).not.toHaveBeenCalled(); // Metadata listing must not hydrate the current revision.
    const comparison=await list("?compareFrom=2&compareTo=3&expectedSourceVersion=3");expect(comparison.status).toBe(200);
    const compared=await comparison.json();expect(compared.comparison.changes).toContainEqual({path:"public/hero.png",kind:"changed",group:"other"});expect(JSON.stringify(compared)).not.toContain(red);expect(JSON.stringify(compared)).not.toContain("project-media/");
    const detail=await list("?version=2");expect(detail.status).toBe(200);const preview=await detail.json();expect(JSON.stringify(preview)).not.toContain(red);expect(JSON.stringify(preview)).not.toContain("project-media/");
    expect(mock.read).not.toHaveBeenCalled(); // Both read-only history inspections are metadata-only.
    expect((await restore(2,1)).status).toBe(409);
    const restored=await restore(3,2);expect(restored.status).toBe(200);expect(await restored.json()).toMatchObject({ok:true,sourceVersion:4,activeVersion:2,restoredFromVersion:2});
    expect(mock.read).toHaveBeenCalledTimes(1); // Restore verifies the original before commit.
    mock.read.mockClear();
    const metadata=await getCommand({access:{userId:owner,entitlements:[]},buildProjectId:f.buildProjectId,
      reader:reader(prisma,{metadataOnly:true,editorScope:true})});
    expect(metadata?.chatScope).toEqual({sourceVersion:4,savedVersion:2});
    expect(metadata).not.toHaveProperty("meta");
    const scope=await (await list("?scope=current")).json();
    expect(scope).toMatchObject({ok:true,currentVersion:4,activeVersion:2});
    expect(scope).not.toHaveProperty("revisions");
    httpActor.userId=other;
    expect((await list("?scope=current")).status).toBe(404);
    httpActor.userId=owner;
    expect(mock.read).not.toHaveBeenCalled();
    const after=await list();expect(after.status).toBe(200);expect(await after.json()).toMatchObject({currentVersion:4,activeVersion:2,revisions:[{version:3,restoreAvailable:true},{version:2,restoreAvailable:true},{version:1,restoreAvailable:false}]});
    expect(imageData((await get(f.buildProjectId))?.workspace)).toBe(red);expect(mock.put).toHaveBeenCalledTimes(2);
  },20000);
  it("reads legacy current head state rather than a distinct older history snapshot",async()=>{
    const f=await fixture("head");const next=workspace();next.stdin="fresh head";
    await prisma.codeProject.update({where:{id:f.codeProjectId},data:{workspace:JSON.parse(JSON.stringify(next))}});
    const record=await portFactory(prisma).readOwnedRevision({scope:{ownerId:owner,buildProjectId:f.buildProjectId},sourceVersion:1});
    expect(record).toMatchObject({kind:"legacy",workspace:{stdin:"fresh head"}});
  });
  it("opens a large saved media head without object reads, verifies the selection and saves retained edits",async()=>{
    const {default:sharp}=await import("sharp");
    const {readOwnedEditorReferenceWorkspace}=await import("./prismaManagedBinaryRead");
    const {encodeEditorReferenceDraft}=await import("./editorReferenceWorkspace");
    const {listOwnedImageReplacementCandidates}=await import("./managedImageReplacementJournal");
    const {buildProjectId,codeProjectId}=await fixture("heavy");
    const scope={ownerId:owner,buildProjectId};
    const source=workspace(),count=72;
    const pixels=Buffer.alloc(384*384*3);
    let seed=173;
    for(let i=0;i<pixels.length;i++){
      seed=(Math.imul(seed,1664525)+1013904223)>>>0;
      pixels[i]=seed>>>24;
    }
    for(let i=0;i<count;i++){
      pixels[0]=i;
      const png=await sharp(pixels,{raw:{width:384,height:384,channels:3}}).png().toBuffer();
      const file=workspace(png.toString("base64"),`photo-${i}.png`).nodes[2]!;
      source.nodes.push({...file,id:`photo_node_${i}`});
    }
    expect(await save(buildProjectId,1,source)).toMatchObject({sourceVersion:2});
    const input={client:prisma,...scope,sourceVersion:2};
    await expect(readOwnedEditorReferenceWorkspace({...input,ownerId:other})).rejects.toThrow();
    const selection={nodeId:"photo_node_0",baseVersion:2};
    const times:Record<string,number[]>={};
    async function measure<T>(key:string,run:()=>Promise<T>){
      const start=performance.now(),result=await run();
      (times[key]??=[]).push(Math.round((performance.now()-start)*10)/10);
      return result;
    }
    const {readOwnedEditorProject}=await import("./readBuildProjects");
    const open=(userId=owner)=>readOwnedEditorProject(prisma,{userId,entitlements:[]},buildProjectId);
    vi.stubEnv("ZOEBUILD_EDITOR_REFERENCE_MODE",undefined);
    expect(await open(other)).toBeNull();
    const sample=async(reference:boolean)=>{
      mock.read.mockClear();
      const data=await measure(reference?"reference":"hydrated",async()=>{
        const entry=reference?await open():null;
        const project=reference?entry?.project:await get(buildProjectId);
        if(!project||project.sourceVersion!==2)throw Error("Unexpected head");
        const {language,status,stackId,title,description,sourceVersion,workspace}=project;
        return JSON.stringify({project:{buildProjectId,codeProjectId,title,description,status,stackId,language,
          sourceVersion,workspace,editorReferences:entry?.editorReferences}});
      });
      expect(mock.read).toHaveBeenCalledTimes(reference?0:count);
      if(reference){
        expect(data).not.toContain("project-media/");
        expect(data).not.toContain('"encoding":"base64"');
        expect(Buffer.byteLength(data)).toBeLessThan(64*1024);
      }
      return Buffer.byteLength(data);
    };
    let hydrated=0,reference=0;
    const rounds=process.env.ZOEBUILD_MEASURE_EDITOR==="1"?6:1;
    for(let i=0;i<rounds;i++){
      if(i%2)reference=await sample(true);
      hydrated=await sample(false);
      if(!(i%2))reference=await sample(true);
      mock.read.mockClear();
      const page=await measure("picker",()=>listOwnedImageReplacementCandidates(scope,selection,null));
      expect(page.sourceAssetId).toMatch(/^asset_/);
      expect(mock.read).not.toHaveBeenCalled();
    }
    if(rounds>1)console.log("EDITOR_MEASURE",JSON.stringify({count,hydrated,reference,times}));
    vi.stubEnv("ZOEBUILD_EDITOR_REFERENCE_MODE","1");
    expect((await open())?.editorReferences).toHaveLength(count);
    expect(mock.read).not.toHaveBeenCalled();
    httpActor.userId=owner;
    const ctx={params:Promise.resolve({buildProjectId})};
    vi.stubEnv("APP_ORIGIN","http://localhost:3004");
    const url="http://localhost:3004/api/build/projects/"+buildProjectId;
    const {GET}=await import("../../app/api/build/projects/[buildProjectId]/route");
    const response=await GET(new Request(url+"?editorReferences=1"),ctx);
    const {editor}=await response.json();
    expect(editor.references).toHaveLength(count);
    expect(mock.read).not.toHaveBeenCalled();
    const {GET:media}=await import("../../app/api/build/projects/[buildProjectId]/media/source/route");
    const selected=await media(new Request(url+"/media/source?sourceVersion=2&nodeId="+selection.nodeId),ctx);
    expect(selected.status).toBe(200);
    expect(mock.read).toHaveBeenCalledTimes(1);
    expect(createHash("sha256").update(Buffer.from(await selected.arrayBuffer())).digest("hex")).toBe(
      editor.references.find((r:{nodeId:string})=>r.nodeId===selection.nodeId).checksum.slice(7));
    const draft:WorkspaceStateV2=editor.workspace;
    const payload=encodeEditorReferenceDraft(editor,{...draft,nodes:draft.nodes.map(n=>
      n.id===selection.nodeId?{...n,name:"feature.png"}:n.kind==="file"&&n.name==="index.tsx"?{...n,content:n.content+"\n// edited"}:n)});
    expect(payload.retainedBinaries).toHaveLength(count);
    const {PATCH}=await import("../../app/api/build/projects/[buildProjectId]/source/route");
    const saved=await PATCH(new Request(url+"/source",{method:"PATCH",headers:{host:"localhost:3004","Content-Type":"application/json",Origin:new URL(url).origin},body:JSON.stringify({baseVersion:2,...payload})}),ctx);
    expect(saved.status).toBe(200);
    const next=await readOwnedEditorReferenceWorkspace({...input,sourceVersion:3});
    expect(next.references).toContainEqual(expect.objectContaining({nodeId:selection.nodeId,path:"public/feature.png"}));
    expect(mock.put).toHaveBeenCalledTimes(count);
  },90000);
  it("admits a media-bearing v3 cold miss through Runner and the real storage authority without charging temporary installation",async()=>{
    const secret="a".repeat(64), actor="u:"+"d".repeat(64);
    vi.stubEnv("RUNNER_SHARED_SECRET","e".repeat(64));
    vi.stubEnv("ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET",secret);
    const {handlePrivateRunnerAuthority}=await import("./privateRunnerAuthority");
    const {reportPreviewStorage}=await import("../../../../runner/src/services/build/tanstackSavedSourceAuthorityClient");
    const {SharedFullStackPreviewRegistry}=await import("../../../../runner/src/services/build/sharedPreviewRegistry");
    // Keep Next's globally augmented ProcessEnv out of the Docker driver.
    // Load the real modules in Vitest without importing them into the Web build.
    const {PreviewDependencyLayerStore}=await vi.importActual<{PreviewDependencyLayerStore:new(root:string)=>object}>(
      "../../../../runner/src/services/build/previewDependencyLayerStore");
    const {prepareTanstackPreviewDependencies}=await vi.importActual<{
      prepareTanstackPreviewDependencies(input:{store:object;workspaceDir:string;key:string;
        beforePrivateInstall:()=>Promise<void>;install:()=>Promise<void>}):Promise<{mode:string}>;
    }>("../../../../runner/src/services/build/tanstackPreviewDockerDriver");
    const {reservePrivateInstall,measurePreviewWorkspace}=await vi.importActual<{
      reservePrivateInstall(root:string):Promise<()=>void>;measurePreviewWorkspace(root:string,dir:string):Promise<number>;
    }>("../../../../runner/src/services/build/previewWorkspaceStorage");
    const fs=await import("node:fs/promises"), {join}=await import("node:path"), {tmpdir}=await import("node:os");
    const {buildProjectId}=await fixture("cold");
    await save(buildProjectId,1,workspace(red));
    await save(buildProjectId,2,workspace(blue));
    const saved=await get(buildProjectId);
    expect(saved?.sourceVersion).toBe(3);
    const bytes=Buffer.from(imageData(saved?.workspace)!,"base64");
    expect(bytes.equals(Buffer.from(blue,"base64"))).toBe(true);
    vi.stubEnv("ZOEBUILD_RETAINED_STORAGE_ADMISSION","1");
    httpActor.userId=owner;
    const registry=new SharedFullStackPreviewRegistry();
    const options={secret,endpoint:"https://authority.test/api/internal/build/preview-source-authority",
      fetchImpl:async(url:RequestInfo|URL,init?:RequestInit)=>handlePrivateRunnerAuthority(new Request(url,init))};
    const report=(sample:{bytes:number;pendingBytes:number;observedAt:number},admit:boolean)=>
      reportPreviewStorage(actor,{buildProjectId,sourceVersion:3},sample,admit,options);
    const where={userId_resource:{userId:owner,resource:"build_managed_binary_bytes" as const}};
    const account=()=>prisma.platformResourceAccount.findUniqueOrThrow({where});
    const previous=await account();
    const source={files:[{path:"index.tsx",content:"export default function Home(){return null;}"}],
      binaryFiles:[{path:"public/hero.png",sizeBytes:bytes.length,encoding:"base64" as const,data:blue,mimeType:"image/png" as const,
        checksum:"sha256:"+createHash("sha256").update(bytes).digest("hex")}]};
    const root=await fs.mkdtemp(join(tmpdir(),"cold-storage-"));
    const workspaceDir=join(root,"zoeskoul-run-"+crypto.randomUUID());
    try {
      const store=new PreviewDependencyLayerStore(root);
      // Legacy owner with media history, no initial Runner measurement.
      await prisma.platformResourceAccount.update({where,data:{includedUnits:1073741824n,
        previewBytes:null,previewPendingBytes:null,previewObservedAt:null}});
      const otherBudget=142*1024**2;
      const otherHold=await registry.holdStorage(actor,otherBudget,report);
      await fs.mkdir(join(workspaceDir,"public"),{recursive:true});
      await fs.writeFile(join(workspaceDir,"public","hero.png"),bytes);
      await fs.writeFile(join(workspaceDir,"index.tsx"),source.files[0]!.content);
      const install=vi.fn(async()=>{
        expect((await account()).previewPendingBytes).toBe(BigInt(otherBudget));
        await fs.mkdir(join(workspaceDir,"node_modules"));
        await fs.writeFile(join(workspaceDir,"node_modules","test.js"),Buffer.alloc(65536,1));
      });
      // Simulate the reviewed host capacity independently of developer disk
      // pressure. Directory writes and account settlement remain real.
      const capacity=vi.spyOn(fs.default,"statfs").mockResolvedValue({type:0,bsize:4096,blocks:20_000_000,bfree:7_000_000,bavail:7_000_000,files:1e9,ffree:1e9} as never);
      let release:(()=>void)|undefined;
      try{
        await expect(prepareTanstackPreviewDependencies({store,workspaceDir,key:"a".repeat(64),
          beforePrivateInstall:async()=>{release=await reservePrivateInstall(root);},install}))
          .resolves.toMatchObject({mode:"private-install"});
      }finally{release?.();capacity.mockRestore();}
      expect(install).toHaveBeenCalledTimes(1);
      const measured=await measurePreviewWorkspace(root,workspaceDir);
      expect(measured).toBeGreaterThan(bytes.length);
      const hold=await registry.holdStorage(actor,measured,report);
      await expect(registry.holdStorage(actor,1024**3,report)).rejects.toMatchObject({code:"PREVIEW_STORAGE_CAPACITY_REQUIRED"});
      expect((await account()).previewPendingBytes).toBe(BigInt(otherBudget+measured));
      otherHold.release();
      await registry.syncStorage(actor,report,false);
      const row=await account();
      expect(row.previewPendingBytes).toBe(BigInt(measured));
      await expect(report({bytes:0,pendingBytes:0,observedAt:row.previewObservedAt!.getTime()},true))
        .rejects.toMatchObject({code:"PREVIEW_STORAGE_STALE_MEASUREMENT"});
      expect((await account()).previewPendingBytes).toBe(BigInt(measured));
      await fs.rm(workspaceDir,{recursive:true});
      hold.release();
      await registry.syncStorage(actor,report,false);
      expect((await account()).previewPendingBytes).toBe(0n);
    } finally {
      await fs.rm(root,{recursive:true,force:true});
      await prisma.platformResourceAccount.update({where,data:{includedUnits:previous.includedUnits}});
    }
  },30000);
});
