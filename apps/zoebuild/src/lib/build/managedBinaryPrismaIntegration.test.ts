/**
 * AI4B4E2E: REAL Prisma data-port integration in a dedicated, ephemeral PostgreSQL
 * database. This file is disabled during normal test runs and MUST NEVER run
 * against the application DB. The runner seeds only its private test DB.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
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
      expect((await prisma.buildMediaAsset.findUniqueOrThrow({where:{id:source.id}})).trashedAt).not.toBeNull();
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
});
