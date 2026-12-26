/**
 * AI4B4E2E: REAL Prisma data-port integration in a dedicated, ephemeral PostgreSQL
 * database. This file is disabled during normal test runs and MUST NEVER run
 * against the application DB. The runner seeds only its private test DB.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { ManagedBinaryRevision } from "./managedBinaryRevision";
import type { ManagedBinaryAtomicSourcePort } from "./managedBinaryCommit";

// This test runs in Node, not the Next.js server renderer.
vi.mock("server-only", () => ({}));

const expected = process.env.AI4B4E2E_TEST_DATABASE_NAME ?? "";
const enabled = /^zoebuild_ai4b4e2e_test_[0-9a-f]{12}$/.test(expected) &&
  process.env.AI4B4E2E_CONFIRM === "EPHEMERAL_ONLY";

const png = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
  0, 0, 0, 1, 0, 0, 0, 1,
]);
const sha = createHash("sha256").update(png).digest("hex");
const imageData = Buffer.from(png).toString("base64");
const owner = "ai4b4e2e_owner_12345";
const attacker = "ai4b4e2e_attacker_12345";
const assetName = "hero.png";
const imageId = "ai4b4e2e_image_node";

function workspace(): WorkspaceStateV2 {
  return {
    version: 2, language: "web", stdin: "", expanded: [], leftPct: 30,
    openTabs: ["ai4b4e2e_index_node", imageId],
    entryFileId: "ai4b4e2e_index_node", activeFileId: imageId,
    nodes: [
      { id: "ai4b4e2e_index_node", kind: "file", name: "index.tsx", parentId: null,
        content: "export default function Page() { return 'AI4B4E2E'; }", createdAt: 1, updatedAt: 1 },
      { id: "ai4b4e2e_public", kind: "folder", name: "public", parentId: null, createdAt: 1, updatedAt: 1 },
      { id: "ai4b4e2e_assets", kind: "folder", name: "assets", parentId: "ai4b4e2e_public", createdAt: 1, updatedAt: 1 },
      { id: "ai4b4e2e_images", kind: "folder", name: "images", parentId: "ai4b4e2e_assets", createdAt: 1, updatedAt: 1 },
      { id: imageId, kind: "file", name: assetName, parentId: "ai4b4e2e_images",
        content: "", createdAt: 1, updatedAt: 1,
        binary: { encoding: "base64", data: imageData, mimeType: "image/png", sizeBytes: png.length } },
    ],
  } as WorkspaceStateV2;
}

type Port = ManagedBinaryAtomicSourcePort<WorkspaceStateV2>;
type PrismaType = typeof import("@zoeskoul/platform-server/prisma")["prisma"];
let prisma: PrismaType;
let port: Port;
let strip: typeof import("./managedBinaryWorkspace")["stripVerifiedManagedBinaryWorkspace"];
let load: typeof import("./managedBinaryCommit")["loadHydratedManagedBinaryRevision"];
let successFixture: Awaited<ReturnType<typeof addProject>>;

async function addProject(projectSuffix: string) {
  const buildProjectId = `ai4b4e2e_build_${projectSuffix}`;
  const codeProjectId = `ai4b4e2e_code_${projectSuffix}`;
  await prisma.codeProject.create({ data: {
    id: codeProjectId, ownerId: owner, title: "AI4B4E2E isolated fixture",
    language: "web", workspace: JSON.parse(JSON.stringify(workspace())), currentVersion: 1,
    entryPath: "index.tsx", activePath: "public/assets/images/hero.png",
  } });
  await prisma.buildProject.create({ data: { id: buildProjectId, codeProjectId, stackId: "tanstack-start-v1" } });
  await prisma.codeProjectRevision.create({ data: {
    projectId: codeProjectId, version: 1, snapshot: JSON.parse(JSON.stringify(workspace())), createdById: owner,
  } });
  const assetId = `asset_ai4b4e2e_${projectSuffix}`;
  const key = `project-media/${owner}/${buildProjectId}/${assetId}/${sha}`;
  const scope = { ownerId: owner, buildProjectId };
  const revision: ManagedBinaryRevision = { ...scope, sourceVersion: 2, bindings: [
    { ...scope, nodeId: imageId, path: "public/assets/images/hero.png", assetId,
      objectKey: key, sha256: sha, mimeType: "image/png", byteLength: png.length },
  ] };
  await prisma.buildManagedBinaryUploadIntent.create({ data: {
    assetId, buildProjectId, ownerId: owner, plannedBaseVersion: 1,
    objectKey: key, sha256: sha, mimeType: "image/png", byteLength: png.length,
    state: "uploaded",
  } });
  const snapshot = await strip({ scope, revision, sourceVersion: 2, workspace: workspace() });
  return { scope, revision, snapshot, codeProjectId, assetId, key };
}

function prepared(fixture: Awaited<ReturnType<typeof addProject>>) {
  return { scope: fixture.scope, expectedBaseVersion: 1,
    sourceVersion: 2, snapshot: fixture.snapshot, revision: fixture.revision };
}

describe.skipIf(!enabled)("AI4B4E2E actual Prisma transaction against isolated temporary PostgreSQL", () => {
  beforeAll(async () => {
    const url = process.env.DATABASE_URL ?? "";
    const uri = new URL(url);
    const expectedPort = process.env.AI4B4E2E_TEST_PORT ?? "";
    if (!/^5543[3-9]$/.test(expectedPort) || uri.protocol !== "postgresql:" ||
        uri.hostname !== "127.0.0.1" || uri.port !== expectedPort ||
        uri.searchParams.get("schema") !== "public" || uri.searchParams.has("options") ||
        decodeURIComponent(uri.pathname.slice(1)) !== expected) {
      throw Error("AI4B4E2E_UNSAFE_DATABASE_URL");
    }
    ({ prisma } = await import("@zoeskoul/platform-server/prisma"));
    // SELECT-only identity check before any database write through Prisma.
    const actual = await prisma.$queryRaw<Array<{ database: string; is_standby: boolean; addr: string; port: number; schema: string }>>`
      SELECT current_database()::text AS database, pg_is_in_recovery() AS is_standby,
        host(inet_server_addr()) AS addr, inet_server_port() AS port, current_schema() AS schema`;
    if (actual.length !== 1 || actual[0]?.database !== expected || actual[0]?.is_standby !== false ||
        actual[0]?.addr !== "127.0.0.1" || actual[0]?.port !== Number(expectedPort) || actual[0]?.schema !== "public") {
      throw Error("AI4B4E2E_CONNECTED_DATABASE_IDENTITY_MISMATCH");
    }
    const nonce = process.env.AI4B4E2E_TEST_NONCE ?? "";
    if (!/^[0-9a-f]{32}$/.test(nonce)) throw Error("AI4B4E2E_TEST_NONCE_INVALID");
    const guard = await prisma.$queryRaw<Array<{ nonce: string }>>`
      SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`;
    if (guard.length !== 1 || guard[0]?.nonce !== nonce) {
      throw Error("AI4B4E2E_EPHEMERAL_DATABASE_MARKER_INVALID");
    }
    await prisma.user.create({ data: { id: owner } });
    const module = await import("./prismaManagedBinaryPort");
    port = module.createPrismaManagedBinaryPort(prisma, { general: true });
    ({ stripVerifiedManagedBinaryWorkspace: strip } = await import("./managedBinaryWorkspace"));
    ({ loadHydratedManagedBinaryRevision: load } = await import("./managedBinaryCommit"));
  }, 20000);

  afterAll(async () => { if (prisma) await prisma.$disconnect(); });

  it("atomically writes version 2, immutable source history, private manifest, and upload state", async () => {
    const fixture = await addProject("success");
    successFixture = fixture;
    const result = await port.commitOwnedRevision(prepared(fixture));
    expect(result).toEqual({ kind: "committed", sourceVersion: 2 });
    const code = await prisma.codeProject.findUniqueOrThrow({ where: { id: fixture.codeProjectId } });
    expect(code.currentVersion).toBe(2);
    expect(JSON.stringify(code.workspace)).not.toContain(imageData);
    const history = await prisma.codeProjectRevision.findUniqueOrThrow({
      where: { projectId_version: { projectId: fixture.codeProjectId, version: 2 } },
    });
    expect(JSON.stringify(history.snapshot)).not.toContain(imageData);
    const manifest = await prisma.buildManagedBinaryRevision.findUniqueOrThrow({
      where: { buildProjectId_sourceVersion: { buildProjectId: fixture.scope.buildProjectId, sourceVersion: 2 } },
    });
    expect(manifest.ownerId).toBe(owner);
    const intent = await prisma.buildManagedBinaryUploadIntent.findUniqueOrThrow({ where: { assetId: fixture.assetId } });
    expect(intent.state).toBe("committed");
    const loaded = await load({ scope: fixture.scope, sourceVersion: 2, port,
      readObject: async key => key === fixture.key ? Uint8Array.from(png) : null });
    const image = loaded?.nodes.find(node => node.id === imageId);
    expect(image?.kind).toBe("file");
    if (!image || image.kind !== "file") throw Error("HYDRATED_IMAGE_MISSING");
    expect(image.binary?.data).toBe(imageData);
    expect(image.binary?.checksum).toBe(`sha256:${sha}`);
  }, 20000);

  it("binds a ready catalog original without creating a second native intent and retains historical reads", async () => {
    const fixture=await addProject("catalog_original");
    // Only the isolated test fixture is changed: use a real library authority
    // instead of the synthetic native upload intent created by addProject.
    await prisma.buildManagedBinaryUploadIntent.delete({where:{assetId:fixture.assetId}});
    const assetId="asset_"+createHash("sha256").update(fixture.scope.buildProjectId).digest("hex").slice(0,32);
    const key=`project-media/${owner}/${fixture.scope.buildProjectId}/${assetId}/${sha}`;
    const revision={...fixture.revision,bindings:fixture.revision.bindings.map(b=>({...b,assetId,objectKey:key}))};
    await prisma.buildMediaAsset.create({data:{...fixture.scope,id:assetId,objectKey:key,sha256:sha,mimeType:"image/png",byteLength:BigInt(png.length),kind:"image",origin:"uploaded",visibility:"private",state:"ready",width:1,height:1,originalFileName:"hero.png"}});
    const snapshot=await strip({scope:fixture.scope,revision,sourceVersion:2,workspace:workspace()});
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const catalogPort=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
    const request={...prepared(fixture),revision,snapshot};
    await expect(port.commitOwnedRevision(request)).rejects.toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
    expect(await catalogPort.commitOwnedRevision(request)).toEqual({kind:"committed",sourceVersion:2});
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:{assetId}})).toBe(0);
    await prisma.buildMediaAsset.update({where:{id:assetId},data:{trashedAt:new Date()}});
    expect((await catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion:2}))?.kind).toBe("managed");
    await prisma.buildMediaAsset.update({where:{id:assetId},data:{state:"pending"}});
    await expect(catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion:2})).rejects.toThrow("MANAGED_DB_ORIGINAL_AUTHORITY_INVALID");
    await prisma.buildMediaAsset.update({where:{id:assetId},data:{state:"ready"}});
  },20000);

  it("replaces a legacy JSONB catalog manifest and then replaces the new canonical head",async()=>{
    const fixture=await addProject("replacement_digest");
    await prisma.buildManagedBinaryUploadIntent.delete({where:{assetId:fixture.assetId}});
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const {managedBinaryRevisionDigestMetadata}=await import("./managedBinaryRevisionDigest");
    const {readManagedReplacementAsset}=await import("./managedImageReplacementOrganization");
    const {validateManagedBinaryRevision}=await import("./managedBinaryRevision");
    const catalogPort=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
    const assets=await Promise.all([0,1,2].map(async i=>{
      const assetId="asset_"+createHash("sha256").update(fixture.scope.buildProjectId+":"+i).digest("hex").slice(0,32);
      const checksum=i===0?sha:createHash("sha256").update("replacement:"+i).digest("hex");
      const objectKey=`project-media/${owner}/${fixture.scope.buildProjectId}/${assetId}/${checksum}`;
      await prisma.buildMediaAsset.create({data:{...fixture.scope,id:assetId,objectKey,sha256:checksum,mimeType:"image/png",byteLength:BigInt(png.length),kind:"image",origin:"uploaded",visibility:"private",state:"ready",width:1,height:1,originalFileName:`replacement-${i}.png`}});
      return {...fixture.scope,assetId,objectKey,sha256:checksum,mimeType:"image/png",byteLength:png.length,nodeId:imageId,path:"public/assets/images/hero.png"};
    }));
    let revision=validateManagedBinaryRevision({...fixture.scope,sourceVersion:2,bindings:[assets[0]!] },fixture.scope,2);
    let snapshot=await strip({scope:fixture.scope,revision,sourceVersion:2,workspace:workspace()});
    expect(await catalogPort.commitOwnedRevision({...prepared(fixture),revision,snapshot})).toEqual({kind:"committed",sourceVersion:2});
    // Recreate only this isolated fixture's pre-V15O history marker. The
    // manifest itself already went through actual Prisma/PostgreSQL JSONB.
    const legacyDigest=createHash("sha256").update(JSON.stringify(revision)).digest("hex");
    await prisma.codeProjectRevision.update({where:{projectId_version:{projectId:fixture.codeProjectId,version:2}},data:{meta:{baseVersion:1,managedBinaryRevisionDigest:legacyDigest}}});
    const persisted=await prisma.buildManagedBinaryRevision.findUniqueOrThrow({where:{buildProjectId_sourceVersion:{buildProjectId:fixture.scope.buildProjectId,sourceVersion:2}}});
    expect(createHash("sha256").update(JSON.stringify(validateManagedBinaryRevision(persisted.manifest as unknown as ManagedBinaryRevision,fixture.scope,2))).digest("hex")).not.toBe(legacyDigest);
    for(let i=1;i<=2;i++){
      const baseVersion=i+1,sourceVersion=baseVersion+1;
      const source=await readManagedReplacementAsset(prisma,fixture.scope,assets[i-1]!.assetId),replacement=await readManagedReplacementAsset(prisma,fixture.scope,assets[i]!.assetId);
      const replacementPort=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true,imageReplacement:{operationId:`replacement_digest_${i}`,source,replacement}});
      revision=validateManagedBinaryRevision({...fixture.scope,sourceVersion,bindings:[assets[i]!] },fixture.scope,sourceVersion);
      snapshot={...snapshot,sourceVersion,workspace:{...snapshot.workspace,nodes:snapshot.workspace.nodes.map(n=>n.id===imageId?{...n,updatedAt:sourceVersion}:n)}};
      expect(await replacementPort.commitOwnedRevision({scope:fixture.scope,expectedBaseVersion:baseVersion,sourceVersion,revision,snapshot})).toEqual({kind:"committed",sourceVersion});
      const history=await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:fixture.codeProjectId,version:sourceVersion}}});
      expect(history.meta).toMatchObject(managedBinaryRevisionDigestMetadata(revision));
      expect((await catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion}))?.kind).toBe("managed");
      expect((await prisma.buildMediaAsset.findUniqueOrThrow({where:{id:source.id}})).trashedAt).toBeInstanceOf(Date);
    }
    expect((await catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion:2}))?.kind).toBe("managed");
    const currentKey={projectId_version:{projectId:fixture.codeProjectId,version:4}};
    const currentHistory=await prisma.codeProjectRevision.findUniqueOrThrow({where:currentKey});
    await prisma.codeProjectRevision.update({where:currentKey,data:{meta:{...managedBinaryRevisionDigestMetadata(revision),managedBinaryRevisionDigest:"0".repeat(64)}}});
    await expect(catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion:4})).rejects.toThrow("MANAGED_DB_MANIFEST_INTEGRITY_FAILED");
    // Restore only the ephemeral fixture marker, not any application history.
    await prisma.codeProjectRevision.update({where:currentKey,data:{meta:JSON.parse(JSON.stringify(currentHistory.meta))}});
    expect((await catalogPort.readOwnedRevision({scope:fixture.scope,sourceVersion:4}))?.kind).toBe("managed");
  },20000);

  it("keeps historical inline revisions readable and denies cross-owner reads", async () => {
    const scope = { ownerId: owner, buildProjectId: "ai4b4e2e_build_success" };
    const legacy = await port.readOwnedRevision({ scope, sourceVersion: 1 });
    expect(legacy?.kind).toBe("legacy");
    const wrong = await port.readOwnedRevision({ scope: { ...scope, ownerId: attacker }, sourceVersion: 2 });
    expect(wrong).toBeNull();
    const conflict = await port.commitOwnedRevision(prepared(successFixture));
    expect(conflict.kind).toBe("conflict");
  });

  it("rolls back source-head CAS and history when manifest insertion fails", async () => {
    const fixture = await addProject("rollback");
    await prisma.buildManagedBinaryRevision.create({ data: {
      buildProjectId: fixture.scope.buildProjectId, sourceVersion: 2, ownerId: owner,
      manifest: JSON.parse(JSON.stringify({ ...fixture.revision, bindings: [] })),
    } });
    await expect(port.commitOwnedRevision(prepared(fixture))).rejects.toThrow();
    const code = await prisma.codeProject.findUniqueOrThrow({ where: { id: fixture.codeProjectId } });
    expect(code.currentVersion).toBe(1);
    const history = await prisma.codeProjectRevision.findUnique({
      where: { projectId_version: { projectId: fixture.codeProjectId, version: 2 } },
    });
    expect(history).toBeNull();
    const intent = await prisma.buildManagedBinaryUploadIntent.findUniqueOrThrow({ where: { assetId: fixture.assetId } });
    expect(intent.state).toBe("uploaded");
  }, 20000);

  it("rejects another owner's source commit without changing that project", async () => {
    const fixture = await addProject("owner_guard");
    await expect(port.commitOwnedRevision({ ...prepared(fixture),
      scope: { ...fixture.scope, ownerId: attacker },
    })).rejects.toThrow();
    const code = await prisma.codeProject.findUniqueOrThrow({ where: { id: fixture.codeProjectId } });
    expect(code.currentVersion).toBe(1);
  });

  // All fixtures below run only after the database, port and nonce checks above.
  const hash=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
  const account={userId:owner,resource:"build_managed_binary_bytes" as const};
  const usage=async()=>(await prisma.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:account}})).usedUnits;
  async function library(suffix:string,kind:"image"|"video"|"file"="image",linked=kind!=="file"){
    const f=await addProject(suffix);
    await prisma.buildManagedBinaryUploadIntent.delete({where:{assetId:f.assetId}});
    const {scope,codeProjectId}=f,{buildProjectId}=scope;
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const {organizeOwnedProjectFile}=await import("./projectFileOrganization");
    const {managedVariantAssetId}=await import("./managedBinaryRevision");
    const catalog=createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true});
    const objects=new Map<string,Uint8Array>();
    const mimeType=kind==="image"?"image/png":kind==="video"?"video/mp4":"application/pdf";
    const ext=kind==="image"?"png":kind==="video"?"mp4":"pdf";
    async function asset(name:string){
      const bytes=kind==="file"?Buffer.from("%PDF-1.7 "+name):Uint8Array.from([...png,name.length,name.charCodeAt(0)]);
      const id="asset_"+hash(buildProjectId+name).slice(0,32),sha256=hash(bytes);
      const objectKey=`project-media/${owner}/${buildProjectId}/${id}/${sha256}`,byteLength=BigInt(bytes.length);
      objects.set(objectKey,bytes);
      await prisma.buildMediaAsset.create({data:{...scope,id,objectKey,sha256,mimeType,byteLength,kind,origin:"uploaded",visibility:"private",state:"ready",originalFileName:name,
        multipartUpload:{create:{writeId:hash(id).slice(0,32),phase:"ready",uploadId:"upload-"+id,requestName:name}}}});
      await prisma.platformResourceAccount.upsert({where:{userId_resource:account},create:{...account,usedUnits:byteLength,meteredAt:new Date()},update:{usedUnits:{increment:byteLength}}});
      await prisma.platformResourceReservation.create({data:{...account,operationKey:"media-upload:"+id,maximumUnits:byteLength,settledUnits:byteLength,state:"settled",finishedAt:new Date()}});
      return {...scope,assetId:id,objectKey,sha256,mimeType,byteLength:bytes.length};
    }
    const original=await asset("hero."+ext),replacement=await asset("new."+ext);
    const expected={folderId:null,displayName:null};
    const trash={action:"trashAsset",assetId:original.assetId,expected} as const;
    const organize=(cmd:unknown,id=randomUUID())=>organizeOwnedProjectFile(scope,cmd,prisma,id);
    const readAsset=(id=original.assetId)=>prisma.buildMediaAsset.findUniqueOrThrow({where:{id}});
    const version=async()=>(await prisma.codeProject.findUniqueOrThrow({where:{id:codeProjectId}})).currentVersion;
    const restore=async()=>({action:"restoreAsset" as const,assetId:original.assetId,expected,trashedAt:(await readAsset()).trashedAt!.toISOString()});
    async function bindings(source:typeof original){
      const direct=["hero","alias"].map(name=>({...source,nodeId:"node_"+name,path:`public/${name}.${ext}`}));
      if(kind!=="image")return direct;
      const profileId="image-card-v1",sourceAssetId=source.assetId,sourceSha256=source.sha256;
      const identity=`project-media-variants/${owner}/${buildProjectId}/${sourceAssetId}/${sourceSha256}/${profileId}`;
      const bytes=Buffer.from("RIFF0000WEBP"+sourceAssetId),sha256=hash(bytes),objectKey=identity+"/"+sha256;
      objects.set(objectKey,bytes);
      const variant={sourceAssetId,sourceSha256,profileId};
      const object={...scope,sha256,objectKey,mimeType:"image/webp",byteLength:bytes.length};
      await prisma.buildMediaVariant.create({data:{...object,...variant,identity,providerId:"fixture",width:1,height:1,hasAudio:false}});
      return [...direct,{...object,assetId:managedVariantAssetId(objectKey),nodeId:"node_card",path:"public/card.webp",variant}];
    }
    const initial=linked?await bindings(original):[],next=linked?await bindings(replacement):[];
    const ws=workspace();
    ws.nodes=[...ws.nodes.slice(0,2),...initial.map(b=>({id:b.nodeId,kind:"file" as const,name:b.path.slice(7),parentId:"ai4b4e2e_public",content:"",createdAt:1,updatedAt:1}))];
    ws.activeFileId=ws.entryFileId;ws.openTabs=[ws.entryFileId];
    const write=(sourceVersion:number,workspace:WorkspaceStateV2,bindings:ManagedBinaryRevision["bindings"],writer=catalog)=>writer.commitOwnedRevision({
      scope,sourceVersion,expectedBaseVersion:sourceVersion-1,revision:{...scope,sourceVersion,bindings},
      snapshot:{format:"zoebuild-r2-binary-snapshot-v1",sourceVersion,workspace}});
    expect(await write(2,ws,initial)).toMatchObject({kind:"committed"});
    const hydrate=(sourceVersion:number)=>load({scope,sourceVersion,port:catalog,readObject:async key=>objects.get(key)??null});
    return {scope,codeProjectId,original,replacement,expected,trash,organize,readAsset,version,restore,initial,next,ws,write,hydrate,catalog,objects};
  }

  async function agent(f:Awaited<ReturnType<typeof library>>,baseVersion=2){
    const {acquireZoeGenerationOwnership}=await import("@zoeskoul/db/zoe-generation-ownership");
    const {claimZoeAgentExecution}=await import("./zoeAgentExecution");
    const {buildProjectId}=f.scope,executionId=randomUUID(),operationId=`zb:edit:${buildProjectId}:${randomUUID()}`;
    const ownership=await acquireZoeGenerationOwnership(buildProjectId);
    if(!ownership)throw Error("fixture ownership unavailable");
    const execution=await claimZoeAgentExecution({client:prisma,userId:owner,buildProjectId,operationId,executionId,sourceVersion:baseVersion,ownership,continuationRequested:true,
      continuationGrant:{format:1,keyId:"fixture",nonce:"test",tag:"test",ciphertext:"test"} as unknown as import("./zoeDurableGenerationGrant").SealedGenerationGrant});
    return {execution,ownership,scope:{...f.scope,operationId,executionId,baseVersion}};
  }

  it("trashes all direct and optimized aliases, retains pins and bytes, replays a lost reply and preserves later code",async()=>{
    const f=await library("linked"),before=await usage(),id=randomUUID();
    const receipt=await f.organize(f.trash,id);
    expect(receipt.sourceVersion).toBe(3);
    const restore=await f.restore();
    expect((await f.readAsset()).sourceTrashVersion).toBe(2);
    expect((await f.hydrate(3))?.nodes).toHaveLength(2);
    expect((await f.hydrate(2))?.nodes.filter(n=>n.kind==="file"&&n.binary)).toHaveLength(3);
    const {requestOwnedCompletedOriginalPurge}=await import("./ownedOriginalPurge");
    await expect(requestOwnedCompletedOriginalPurge(f.scope,f.original.assetId,restore.trashedAt,prisma)).rejects.toThrow("BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN");
    await expect(prisma.buildMediaVariant.delete({where:{identity:f.initial[2]!.objectKey.slice(0,-65)}})).rejects.toThrow();
    const current=await f.hydrate(3);if(!current)throw Error("missing source");
    current.nodes=current.nodes.map(n=>n.kind==="file"?{...n,content:"export default function Updated(){return null}"}:n);
    await f.write(4,current,[]);
    expect(await f.organize(restore)).toMatchObject({sourceVersion:5});
    expect(await f.organize(f.trash,id)).toEqual(receipt);
    await expect(f.organize(restore,id)).rejects.toThrow("BUILD_PROJECT_FILE_CONFLICT");
    expect(await f.version()).toBe(5);
    expect(await f.readAsset()).toMatchObject({sourceTrashVersion:null,trashedAt:null});
    expect((await f.hydrate(5))?.nodes[0]).toMatchObject({content:"export default function Updated(){return null}"});
    expect((await f.hydrate(5))?.nodes).toHaveLength(5);
    expect(await usage()).toBe(before);
  },20000);

  for(const derivative of [false,true])it(`protects and restores ${derivative?"derivative":"original"}-only historical references`,async()=>{
    const f=await library(derivative?"only_variant":"only_original",derivative?"image":"video");
    const {requestOwnedCompletedOriginalPurge}=await import("./ownedOriginalPurge");
    if(derivative)await f.write(3,{...f.ws,nodes:f.ws.nodes.filter(n=>n.id!=="node_alias"&&n.id!=="node_hero")},f.initial.slice(2));
    const base=await f.version();
    await f.organize(f.trash);
    const restore=await f.restore();
    expect((await f.readAsset()).sourceTrashVersion).toBe(base);
    await expect(requestOwnedCompletedOriginalPurge(f.scope,f.original.assetId,restore.trashedAt,prisma)).rejects.toThrow("BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN");
    const retained=await f.hydrate(base);
    expect(retained?.nodes.filter(n=>n.kind==="file"&&n.binary)).toHaveLength(derivative?1:2);
    await f.organize(restore);
    expect(await f.hydrate(base+2)).toEqual(retained);
  });

  it("protects a historical original after an ordinary source edit detached every alias",async()=>{
    const f=await library("detached","video");
    await f.write(3,{...f.ws,nodes:f.ws.nodes.slice(0,2)},[]);
    await f.organize(f.trash);
    expect((await f.readAsset()).sourceTrashVersion).toBeNull();
    const {requestOwnedCompletedOriginalPurge}=await import("./ownedOriginalPurge");
    await expect(requestOwnedCompletedOriginalPurge(f.scope,f.original.assetId,(await f.restore()).trashedAt,prisma)).rejects.toThrow("BUILD_MEDIA_PURGE_REFERENCED_OR_UNPROVEN");
    expect((await f.hydrate(2))?.nodes.filter(n=>n.kind==="file"&&n.binary)).toHaveLength(2);
    expect(await f.version()).toBe(3);
  });

  it("retains the stale native upload debit until verified removal and only settles once",async()=>{
    const {reclaimStaleManagedBinaryUploads}=await import("./managedBinaryReclamation");
    const f=await library("stale"),before=await usage(),size=BigInt(png.length);
    const assetId="asset_"+hash("stale").slice(0,32);
    const objectKey=`project-media/${owner}/${f.scope.buildProjectId}/${assetId}/${sha}`;
    await prisma.buildManagedBinaryUploadIntent.create({data:{...f.scope,assetId,objectKey,plannedBaseVersion:1,state:"uploaded",
      mimeType:"image/png",byteLength:png.length,sha256:sha,updatedAt:new Date(Date.now()-3600000)}});
    await prisma.platformResourceAccount.update({where:{userId_resource:account},data:{usedUnits:{increment:size}}});
    await prisma.platformResourceReservation.create({data:{...account,operationKey:assetId,maximumUnits:size,settledUnits:size,state:"settled",finishedAt:new Date()}});
    const removeNative=vi.fn(async(key:string)=>{expect(key).toBe(objectKey);}).mockRejectedValueOnce(Error("BUILD_MEDIA_R2_DELETE_UNVERIFIED"));
    const reclaim=()=>reclaimStaleManagedBinaryUploads(prisma,owner,{removeNative});
    expect(await reclaim()).toMatchObject({failedObjects:1,reclaimedObjects:0});
    expect(await usage()).toBe(before+size);
    expect(await reclaim()).toMatchObject({reclaimedObjects:1,reclaimedBytes:size.toString()});
    expect(await reclaim()).toMatchObject({reclaimedObjects:0});
    expect(removeNative).toHaveBeenCalledTimes(2);
    expect(await usage()).toBe(before);
    expect(await prisma.buildManagedBinaryUploadIntent.count({where:{assetId}})).toBe(0);
  });

  it("authorizes a delegated administrator in the source transaction and rejects revoked access",async()=>{
    const f=await library("delegated");
    const {organizeOwnedProjectFile}=await import("./projectFileOrganization");
    const {ensureGenerationAuthorityEpoch,registerGenerationAuthority,revokeGenerationSessionAuthority}=await import("@zoeskoul/db/zoe-generation-authority");
    const admin="admin_fixture",sessionHash=hash("delegated"),reason="Restore customer files";
    await prisma.user.create({data:{id:admin,roles:["admin"]}});
    const actorEpoch=await ensureGenerationAuthorityEpoch(prisma,admin),targetEpoch=await ensureGenerationAuthorityEpoch(prisma,owner);
    if(!actorEpoch||!targetEpoch)throw Error("missing authority epochs");
    expect(await registerGenerationAuthority(prisma,{userId:owner,sessionHash,epoch:targetEpoch})).toBe(true);
    await prisma.$executeRaw`INSERT INTO "ZoeBuildSupportSession" ("ticketHash","sessionHash","actorId","targetId","actorEpoch","targetEpoch",reason,"expiresAt")
      VALUES (${hash("ticket")},${sessionHash},${admin},${owner},${actorEpoch}::uuid,${targetEpoch}::uuid,${reason},(clock_timestamp() AT TIME ZONE 'UTC')+interval '1 hour')`;
    const actor={userId:admin,targetId:owner,sessionHash,reason};
    await organizeOwnedProjectFile(f.scope,f.trash,prisma,randomUUID(),actor);
    expect(await prisma.codeProjectRevision.findUniqueOrThrow({where:{projectId_version:{projectId:f.codeProjectId,version:3}}})).toMatchObject({createdById:admin});
    await revokeGenerationSessionAuthority(prisma,sessionHash);
    await expect(organizeOwnedProjectFile(f.scope,await f.restore(),prisma,randomUUID(),actor)).rejects.toThrow("SUPPORT_ACCESS_DENIED");
    expect(await f.version()).toBe(3);
  });

  it("does not end an active execution or append a terminal answer for a tool receipt",async()=>{
    const f=await library("tool"),a=await agent(f);
    const {commitDurableProjectFileCommand}=await import("./zoeProjectFileCommands");
    const apply=()=>commitDurableProjectFileCommand(prisma,a.scope,a.scope.executionId,{action:"trashAsset",path:"hero.png"},a.ownership.check);
    try{
      const result=await apply();
      expect(await apply()).toEqual(result);
      expect(await f.version()).toBe(3);
      expect((await prisma.buildRun.findUniqueOrThrow({where:{id:a.scope.executionId}})).status).toBe("running");
      expect(await prisma.zoeBuildChatMessage.count({where:{buildProjectId:f.scope.buildProjectId}})).toBe(0);
    }finally{await a.execution.finish(true);}
  });

  it("reconciles simultaneous deliveries of the same private replacement without a second retirement",async()=>{
    const f=await library("concurrent","file"),id=randomUUID();
    const command={action:"replaceLibraryAsset",sourceAssetId:f.original.assetId,replacementAssetId:f.replacement.assetId,sourceExpected:f.expected,replacementExpected:f.expected};
    const [a,b]=await Promise.all([f.organize(command,id),f.organize(command,id)]);
    expect(a).toEqual(b);
    expect(await prisma.buildRun.count({where:{buildProjectId:f.scope.buildProjectId}})).toBe(1);
    expect(await f.version()).toBe(2);
  });

  it("rolls back linked AI changes if the durable answer cannot be recorded",async()=>{
    const f=await library("rollback_ai"),a=await agent(f);
    const apply=()=>a.execution.commitProjectFileCommand({action:"trashAsset",path:"hero.png"});
    try{
      await prisma.$executeRawUnsafe("CREATE FUNCTION fixture_answer() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'answer rejected'; END $$");
      try{
        await prisma.$executeRawUnsafe('CREATE TRIGGER fixture_fail_answer BEFORE INSERT ON "ZoeBuildChatMessage" FOR EACH ROW EXECUTE FUNCTION fixture_answer()');
        await expect(apply()).rejects.toThrow();
      }finally{await prisma.$executeRawUnsafe("DROP FUNCTION fixture_answer() CASCADE");}
      expect(await f.readAsset()).toMatchObject({trashedAt:null,sourceTrashVersion:null});
      expect(await f.version()).toBe(2);
      const run=await prisma.buildRun.findUniqueOrThrow({where:{id:a.scope.executionId}});
      expect(run.status).toBe("running");
      expect(run.meta).not.toHaveProperty("fileCommandReceipt");
      expect((await apply()).savedVersion).toBe(3);
    }finally{await a.ownership.close();}
  });

  it("keeps Files folders independent and restores a mixed batch in one source revision",async()=>{
    const f=await library("groups");
    const folder={id:"folder_"+hash("groups").slice(0,32),parentId:"",name:"Photos"};
    await prisma.buildProjectFileFolder.create({data:{...f.scope,...folder}});
    await f.organize({action:"organizeAsset",assetId:f.original.assetId,expected:f.expected,next:{...f.expected,folderId:folder.id}});
    expect(await f.version()).toBe(2);
    const other={assetId:f.replacement.assetId,expected:f.expected};
    for(const assets of [[],[other]]){
      const version=await f.version();
      await f.organize({action:"trashSelection",folders:[folder],assets});
      const trashedAt=(await f.restore()).trashedAt;
      const root={action:"restoreFolder",expected:folder,trashedAt};
      const item={action:"restoreAsset",...other,trashedAt};
      if(assets.length){
        await expect(f.organize({action:"restoreSelection",items:[root,{...item,trashedAt:new Date(1).toISOString()}]})).rejects.toThrow();
        expect((await f.readAsset()).folderTrashId).toBe(folder.id);
      }
      await f.organize(assets.length?{action:"restoreSelection",items:[item,root]}:root);
      expect(await f.version()).toBe(version+2);
      expect((await f.hydrate(version+2))?.nodes).toEqual((await f.hydrate(2))?.nodes);
    }
  },20000);

  it("rolls back catalog, manifest, pins and source for a rejected CAS, manifest or receipt",async()=>{
    for(const [table,event,body] of [["CodeProject","UPDATE","RETURN NULL"],["BuildManagedBinaryRevision","INSERT","RAISE EXCEPTION 'manifest rejected'"],["BuildRun","INSERT","RAISE EXCEPTION 'receipt rejected'"]] as const){
      const f=await library("fail_"+event+table.slice(-6));
      // Only this disposable cluster is writable. Fail one exact statement
      // after the real catalog updates, including a zero-row head CAS.
      await prisma.$executeRawUnsafe(`CREATE FUNCTION fixture_reject() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${body}; END $$`);
      try{
        await prisma.$executeRawUnsafe(`CREATE TRIGGER fixture_fail BEFORE ${event} ON "${table}" FOR EACH ROW EXECUTE FUNCTION fixture_reject()`);
        await expect(f.organize(f.trash)).rejects.toThrow();
      }finally{await prisma.$executeRawUnsafe("DROP FUNCTION fixture_reject() CASCADE");}
      expect(await f.version()).toBe(2);
      expect(await f.readAsset()).toMatchObject({trashedAt:null,sourceTrashVersion:null});
      expect(await prisma.codeProjectRevision.count({where:{projectId:f.codeProjectId}})).toBe(2);
      expect(await prisma.buildManagedBinaryRevision.count({where:f.scope})).toBe(1);
    }
  },20000);

  it("fences manual edits, foreign and stale executions, then replays the exact AI answer against its new head",async()=>{
    const f=await library("agent"),other=await library("foreign");
    const {organizeOwnedProjectFile}=await import("./projectFileOrganization");
    const {commitDurableProjectFileCommand}=await import("./zoeProjectFileCommands");
    await expect(organizeOwnedProjectFile({...f.scope,ownerId:attacker},f.trash,prisma)).rejects.toThrow();
    await expect(other.organize(f.trash)).rejects.toThrow();
    const a=await agent(f);
    const cmd={action:"trashAsset",path:"hero.png"} as const;
    try{
      await expect(f.organize(f.trash)).rejects.toThrow("BUILD_PROJECT_FILE_SOURCE_BUSY");
      for(const scope of [{...a.scope,baseVersion:1},{...a.scope,ownerId:attacker},{...a.scope,executionId:randomUUID()}]){
        await expect(commitDurableProjectFileCommand(prisma,scope,a.scope.executionId,cmd,a.ownership.check)).rejects.toThrow();
      }
      await a.execution.check();
      const reply=await a.execution.commitProjectFileCommand(cmd);
      expect(reply.savedVersion).toBe(3);
      expect(await a.execution.commitProjectFileCommand(cmd)).toEqual(reply);
      await expect(a.execution.commitProjectFileCommand({action:"restoreAsset",path:cmd.path})).rejects.toThrow();
      expect(await prisma.zoeBuildChatMessage.count({where:{buildProjectId:f.scope.buildProjectId}})).toBe(1);
    }finally{await a.ownership.close();}
    const b=await agent(f,3);
    try{expect((await b.execution.commitProjectFileCommand({action:"restoreAsset",path:cmd.path})).savedVersion).toBe(4);}
    finally{await b.ownership.close();}
    expect(await f.version()).toBe(4);
    expect((await f.hydrate(4))?.nodes).toEqual((await f.hydrate(2))?.nodes);
  },20000);

  it("serializes independent browser retries of the same in-flight replacement",async()=>{
    const f=await library("concurrent_picker");
    const journal=await import("./managedImageReplacementJournal");
    const request={baseVersion:2,sourceAssetId:f.original.assetId,replacementAssetId:f.replacement.assetId};
    const pair=await Promise.allSettled([randomUUID(),randomUUID()].map(operationId=>
      journal.admitOwnedImageReplacement(f.scope,{...request,operationId})));
    expect(pair.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    const rows=await journal.listOwnedImageReplacementStatuses(f.scope);
    expect(rows).toHaveLength(1);
    expect(await journal.admitOwnedImageReplacement(f.scope,{...request,operationId:rows[0]!.operationId})).toEqual(rows[0]);
    await expect(journal.admitOwnedImageReplacement(f.scope,{...request,operationId:randomUUID()})).rejects.toThrow("MANAGED_REPLACEMENT_ALREADY_PENDING");
  });

  it("measures picker to durable replacement on the actual admitted journal",async()=>{
    const journal=await import("./managedImageReplacementJournal");
    const {readManagedReplacementAsset}=await import("./managedImageReplacementOrganization");
    const {prepareManagedNativeImageReplacement}=await import("./managedBinaryNativePlacement");
    const {prepareAndCommitManagedBinaryRevision}=await import("./managedBinaryCommit");
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const trials=process.env.ZOEBUILD_MEASURE_EDITOR==="1"?6:1;
    for(let i=0;i<trials;i++){
      const f=await library("speed_"+i),{scope}=f;
      const start=performance.now();
      const page=await journal.listOwnedImageReplacementCandidates(scope,{nodeId:"node_hero",baseVersion:2},null);
      const chosen=page.items.find(item=>item.id===f.replacement.assetId);
      if(!chosen)throw Error("Missing replacement choice");
      const picked=performance.now();
      const command={operationId:randomUUID(),baseVersion:2,sourceAssetId:page.sourceAssetId,replacementAssetId:chosen.id};
      const receipt=await journal.admitOwnedImageReplacement(scope,command);
      const admitted=performance.now();
      const {id}=await prisma.buildRun.findFirstOrThrow({where:{buildProjectId:scope.buildProjectId,status:"queued"}});
      const execution=await journal.claimOwnedImageReplacement(prisma,scope,id);
      if(!execution)throw Error("Not claimed");
      const source=await readManagedReplacementAsset(prisma,scope,f.original.assetId);
      const replacement=await readManagedReplacementAsset(prisma,scope,f.replacement.assetId);
      const previous={...scope,sourceVersion:2,bindings:f.initial};
      const variants=await prisma.buildMediaVariant.findMany({where:{...scope,sourceAssetId:replacement.id}});
      const candidate=prepareManagedNativeImageReplacement({scope,previous,baseVersion:2,workspace:(await f.hydrate(2))!,
        sourceAssetId:source.id,replacementAssetId:replacement.id,timestamp:2,
        original:{asset:f.replacement,bytes:f.objects.get(f.replacement.objectKey)!},
        variants:variants.map(row=>({variant:{...row,byteLength:Number(row.byteLength)},bytes:f.objects.get(row.objectKey)!}))});
      const result=await prepareAndCommitManagedBinaryRevision({
        scope,baseVersion:2,previous,...candidate,allowVerifiedOriginals:true,
        upload:async()=>{throw Error("unexpected upload");},journal:async()=>{throw Error("unexpected upload journal");},
        port:createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true,
          imageReplacement:{operationId:receipt.operationId,source,replacement,execution}}),
      });
      const done=performance.now();
      expect(result.sourceVersion).toBe(3);
      expect(await journal.admitOwnedImageReplacement(scope,command)).toMatchObject({state:"succeeded",sourceVersion:3});
      expect(await prisma.buildRun.count({where:{buildProjectId:scope.buildProjectId}})).toBe(1);
      if(trials>1)console.log("REPLACE_MEASURE",JSON.stringify({i,picker:picked-start,admit:admitted-picked,commit:done-admitted,total:done-start}));
    }
  },45000);

  for(const kind of ["image","video","file"] as const)it(`recovers an AI ${kind} replacement, preserves publication and reverses only unchanged aliases`,async()=>{
    const f=await library("replace_"+kind,kind,true),{scope}=f;
    const {buildProjectId}=scope;
    const {createPrismaManagedBinaryPort}=await import("./prismaManagedBinaryPort");
    const {readManagedReplacementAsset}=await import("./managedImageReplacementOrganization");
    const journal=await import("./managedImageReplacementJournal");
    const {IMAGE_REPLACEMENT_PROVIDER}=await import("./managedImageReplacementCommand");
    const artifact=await prisma.buildArtifact.create({data:{buildProjectId,sourceVersion:2,kind:"static",provider:"fixture",fileCount:1,totalBytes:png.length,
      artifactHash:sha,outputPath:"dist",files:{create:{content:png,path:"hero.png",sizeBytes:png.length}}},include:{files:true}});
    const site=await prisma.buildDeployment.create({data:{buildProjectId,buildArtifactId:artifact.id,kind:"static",provider:"fixture",status:"ready",sourceVersion:2,artifactHash:sha}});
    const a=await agent(f);
    vi.stubEnv("ZOEBUILD_MANAGED_REPLACEMENT","1");
    try{
      const cmd=kind==="image"?{action:"replaceImage",path:"source:public/alias.png",replacementPath:"new.png"} as const:
        kind==="video"?{action:"replaceVideo",path:"hero.mp4",replacementPath:"new.mp4"} as const:
        {action:"replaceFile",path:"source:public/hero.pdf",replacementPath:"new.pdf"} as const;
      const reply=await a.execution.commitProjectFileCommand(cmd);
      expect(reply.text).toContain("Replacement queued");
      expect(await a.execution.commitProjectFileCommand(cmd)).toEqual(reply);
    }finally{vi.unstubAllEnvs();await a.ownership.close();}
    const rows=await prisma.buildRun.findMany({where:{buildProjectId,provider:IMAGE_REPLACEMENT_PROVIDER}});
    expect(rows).toHaveLength(1);
    const runId=rows[0]!.id;
    const interrupted=await journal.claimOwnedImageReplacement(prisma,scope,runId);
    const resumed=await journal.claimOwnedImageReplacement(prisma,scope,runId);
    if(!resumed||!interrupted)throw Error("missing admitted replacement");
    const {operationId}=resumed.record;
    const source=await readManagedReplacementAsset(prisma,scope,f.original.assetId);
    const replacement=await readManagedReplacementAsset(prisma,scope,f.replacement.assetId);
    const {prepareManagedNativeImageReplacement}=await import("./managedBinaryNativePlacement");
    const {prepareAndCommitManagedBinaryRevision}=await import("./managedBinaryCommit");
    const previous={...scope,sourceVersion:2,bindings:f.initial};
    const variants=await prisma.buildMediaVariant.findMany({where:{...scope,sourceAssetId:replacement.id}});
    const candidate=prepareManagedNativeImageReplacement({scope,previous,baseVersion:2,workspace:(await f.hydrate(2))!,
      sourceAssetId:source.id,replacementAssetId:replacement.id,timestamp:2,
      original:{asset:f.replacement,bytes:f.objects.get(f.replacement.objectKey)!},
      variants:variants.map(row=>({variant:{...row,byteLength:Number(row.byteLength)},bytes:f.objects.get(row.objectKey)!}))});
    const promote=(execution:typeof resumed)=>prepareAndCommitManagedBinaryRevision({
      scope,baseVersion:2,previous,...candidate,allowVerifiedOriginals:true,
      upload:async()=>{throw Error("unexpected upload");},journal:async()=>{throw Error("unexpected upload journal");},
      port:createPrismaManagedBinaryPort(prisma,{general:true,allowCatalogVariants:true,imageReplacement:{operationId,source,replacement,execution}}),
    });
    await expect(promote(interrupted)).rejects.toThrow("MANAGED_REPLACEMENT_EXECUTION_LOST");
    expect(await promote(resumed)).toMatchObject({sourceVersion:3});
    expect(await journal.claimOwnedImageReplacement(prisma,scope,runId)).toBeNull();
    const command={operationId,baseVersion:2,sourceAssetId:source.id,replacementAssetId:replacement.id};
    expect(await journal.admitOwnedImageReplacement(scope,command)).toMatchObject({state:"succeeded",sourceVersion:3});
    await expect(journal.admitOwnedImageReplacement(scope,{...command,baseVersion:3})).rejects.toThrow("MANAGED_REPLACEMENT_JOURNAL_CONFLICT");
    expect((await f.readAsset()).sourceTrashVersion).toBe(2);
    expect((await f.catalog.readOwnedRevision({scope,sourceVersion:3}))).toMatchObject({revision:{bindings:f.next}});
    const restore=await f.restore();
    const promoted=(await strip({scope,revision:{...scope,sourceVersion:3,bindings:f.next},sourceVersion:3,workspace:candidate.workspace})).workspace;
    const later={...promoted,nodes:promoted.nodes.map(n=>n.id===promoted.entryFileId?{...n,content:"export default function NewPage(){return null}"}:n)};
    if(kind==="video"){
      const changed={...later,nodes:later.nodes.map(n=>n.id==="node_alias"?{...n,name:"newer.mp4"}:n)};
      await f.write(4,changed,f.next.map(b=>b.nodeId==="node_alias"?{...b,path:"public/newer.mp4"}:b));
      await expect(f.organize(restore)).rejects.toThrow("BUILD_PROJECT_FILE_CONFLICT");
      expect((await f.readAsset()).sourceTrashVersion).toBe(2);
      expect(await f.version()).toBe(4);
    }else{
      await f.write(4,later,f.next);
      await f.organize(restore);
      expect((await f.catalog.readOwnedRevision({scope,sourceVersion:5}))).toMatchObject({revision:{bindings:f.initial},snapshot:{workspace:later}});
      const content=async(version:number)=>(await f.hydrate(version))?.nodes.filter(n=>n.kind==="file"&&n.binary).map(n=>n.kind==="file"&&[n.id,n.name,n.binary]);
      expect(await content(5)).toEqual(await content(2));
    }
    expect(await prisma.buildArtifact.findUniqueOrThrow({where:{id:artifact.id},include:{files:true}})).toEqual(artifact);
    expect(await prisma.buildDeployment.findUniqueOrThrow({where:{id:site.id}})).toEqual(site);
  },20000);

  it("replays a private PDF replacement and restores the original without changing Code",async()=>{
    const f=await library("pdf","file"),id=randomUUID();
    const command={action:"replaceLibraryAsset",sourceAssetId:f.original.assetId,replacementAssetId:f.replacement.assetId,sourceExpected:f.expected,replacementExpected:f.expected};
    const receipt=await f.organize(command,id);
    expect(await f.organize(command,id)).toEqual(receipt);
    expect((await f.readAsset(f.replacement.assetId)).displayName).toBe("hero.pdf");
    await f.organize(await f.restore());
    expect(await f.readAsset()).toMatchObject({trashedAt:null,displayName:"hero (restored).pdf"});
    expect(await f.readAsset(f.replacement.assetId)).toMatchObject({trashedAt:null,displayName:"hero.pdf"});
    expect(await f.version()).toBe(2);
  });

  it("serializes purge against restore and retains accounting through a lost DELETE response",async()=>{
    const f=await library("purge","file"),before=await usage();
    const {requestOwnedCompletedOriginalPurge,advanceOwnedCompletedOriginalPurge}=await import("./ownedOriginalPurge");
    await f.organize(f.trash);
    const restore=await f.restore();
    const purge=()=>requestOwnedCompletedOriginalPurge(f.scope,f.original.assetId,restore.trashedAt,prisma);
    const race=await Promise.allSettled([purge(),f.organize(restore)]);
    expect(race.filter(r=>r.status==="fulfilled")).toHaveLength(1);
    if(race[1]!.status==="fulfilled"){
      await f.organize(f.trash);
      restore.trashedAt=(await f.restore()).trashedAt;
      await purge();
    }
    expect((await f.readAsset()).state).toBe("purging");
    await expect(f.organize(restore)).rejects.toThrow();
    await expect(prisma.codeProject.update({where:{id:f.codeProjectId},data:{description:"concurrent reference"}})).rejects.toThrow("BUILD_PROJECT_MEDIA_PURGE_PENDING");
    const removeNative=vi.fn(async(key:string)=>{expect(f.objects.delete(key)).toBe(true);throw Error("lost DELETE response");});
    const advance=()=>advanceOwnedCompletedOriginalPurge(async()=>{},prisma,()=>({
      async isUploadAbsent(){return true;},async recoverStartedUpload(){return null;},
      async committedIdentity({key}){return f.objects.has(key)?"matching":"absent";},removeNative,
    }));
    await expect(advance()).rejects.toThrow("lost DELETE response");
    expect(await usage()).toBe(before);
    await advance();await advance();
    expect(removeNative).toHaveBeenCalledTimes(1);
    expect(await usage()).toBe(before-BigInt(f.original.byteLength));
    expect(await purge()).toMatchObject({phase:"purged"});
    expect(await prisma.buildMediaAsset.count({where:{id:f.original.assetId}})).toBe(0);
    await expect(prisma.codeProject.update({where:{id:f.codeProjectId},data:{description:f.original.assetId}})).rejects.toThrow("BUILD_PROJECT_MEDIA_PURGED_REFERENCE");
  },20000);

  it("requires a confirmed exact AI deletion and fences the same original purge journal",async()=>{
    const f=await library("agent_purge","file");
    await f.organize(f.trash);
    const {parseExplicitProjectFileCommand}=await import("./zoeProjectFileCommandContract");
    const cmd=parseExplicitProjectFileCommand(`Confirm permanent deletion of trashed file "hero.pdf" trashed at "${(await f.restore()).trashedAt}"`);
    if(cmd?.action!=="purgeAsset")throw Error("invalid confirm");
    const a=await agent(f);
    vi.stubEnv("ZOEBUILD_MULTIPART_CUSTOMER_UPLOAD","1");
    try{
      await expect(a.execution.commitProjectFileCommand({...cmd,trashedAt:new Date(1).toISOString()})).rejects.toThrow();
      const reply=await a.execution.commitProjectFileCommand(cmd);
      expect(reply.text).toContain("Permanent deletion queued");
      expect(await a.execution.commitProjectFileCommand(cmd)).toEqual(reply);
      expect((await f.readAsset()).state).toBe("purging");
    }finally{vi.unstubAllEnvs();await a.ownership.close();}
  });
});
