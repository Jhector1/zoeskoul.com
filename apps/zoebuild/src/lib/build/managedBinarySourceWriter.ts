import "server-only";
import {WebsitePassiveAssetError} from "./websitePassiveAssetStructure";
import {isNativeAvMime,isWebsitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";

import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {
  BuildSourceConflictError, BuildSourceInputError,
  type BuildSourceSavePersistenceInput, type BuildSourceSavePersistenceResult,
  type BuildMediaPrivateObjectStore,
} from "@zoeskoul/build-application";
import type {PrismaClient} from "@zoeskoul/db";
import {parseBuildWorkspaceMutation, BuildWorkspaceMutationError} from "./buildWorkspaceMutation";
import {prepareSavedTanstackRuntimeCutover} from "@zoeskoul/build-preparation";
import {invalidateManagedDependenciesOnManifestEdit} from "./invalidateManagedDependenciesOnManifestEdit";
import {readOwnedUncommittedBuildWorkspace} from "./prismaManagedBinaryRead";
import {createPrismaManagedBinaryPort} from "./prismaManagedBinaryPort";
import {prepareAndCommitManagedBinaryRevision} from "./managedBinaryCommit";
import {createDurableManagedBinaryUploader} from "./managedBinaryUploadJournal";
import {createZoeBuildPrivateR2ObjectStore} from "./cloudflareR2MediaServer";
import {readManagedBinaryR2Object} from "./managedBinaryR2Read";
import {inspectPrivatePng} from "./privatePngInspector";
import {canAdmitManagedNativeRaster} from "./managedNativeRasterPolicy";
import {hydrateVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {reuseVerifiedRetainedBinaryBase,type VerifiedRetainedBinaryBase} from "./resolveRetainedBinarySource";
import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
import {generalManagedProjectEligible,managedBinaryWriteLane,managedBinaryCatalogProjectEnabled,managedBinaryCatalogWritesEnabled} from "./managedBinaryPrismaPolicy";

import {assertQuickSupportActor,type QuickSupportActor} from "./quickSupport";
import type {ZoeAgentCommitScope} from "./zoeAgentCommitOutcome";
import type {ManagedImageReplacementPromotion} from "./managedImageReplacementPromotion";
import type {VerifiedManagedVariantNode} from "./managedBinaryStaging";

/** Trusted server constructor options, never serialized into an API request. */
export type ManagedSourceWriterOptions = Readonly<{createRevision?:boolean; verifiedManagedVariants?:readonly VerifiedManagedVariantNode[];agentCommit?:ZoeAgentCommitScope;sourceVerification?:import("./zoeVerifiedCandidateEvidence").SourceVerificationRecord;imageReplacement?:ManagedImageReplacementPromotion;supportActor?:QuickSupportActor;retainedBinaryBase?:VerifiedRetainedBinaryBase}>;

async function requireManagedWriteLane(client:PrismaClient,projectId:string,ownerId:string) {
  void client;
  void ownerId;
  const lane=managedBinaryWriteLane(projectId);
  if (!lane) throw new BuildSourceInputError("Managed source writes are disabled.");
  return lane;
}

/** Reuse the actual source-save writer, validator and dependency invalidation.
 * Undefined means the selected legacy project has no managed PNGs and can use
 * the ordinary source writer. A failed managed operation NEVER falls back.
 * Ordinary eligible source saves can establish a first managed revision using
 * the same verified native raster/AV upload path as ZIP import. Catalog
 * derivatives remain pinned; trusted promotions keep their existing rules.
 */
export async function saveManagedBinarySource(
  client: PrismaClient,
  input: BuildSourceSavePersistenceInput,
  options: ManagedSourceWriterOptions = {},
  trustedDependencyMode?: "automatic" | "explicit" | "canonical-cutover",
): Promise<BuildSourceSavePersistenceResult | null | undefined> {
  const general = (await requireManagedWriteLane(client,input.buildProjectId,input.ownerId)) === "general";
  const scope = {ownerId: input.ownerId.trim(), buildProjectId: input.buildProjectId.trim()};
  const initialPromotion=input.baseVersion===0;
  if (!scope.ownerId || !scope.buildProjectId || !Number.isSafeInteger(input.baseVersion) || input.baseVersion < 0 ||
      (initialPromotion && (!(options.agentCommit?.standalonePromotion||options.agentCommit?.initialWorkerPromotion) || !options.agentCommit.executionId || trustedDependencyMode || options.createRevision===false))) {
    throw new BuildSourceInputError("Invalid managed source scope or version.");
  }
  async function readHead() {
    return client.buildProject.findFirst({
      where:{id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null}},
      select:{stackId:true,codeProject:{select:{id:true,title:true,language:true,currentVersion:true,updatedAt:true,workspace:true,visibility:true,shareToken:true}}},
    });
  }
  function conflict(head: NonNullable<Awaited<ReturnType<typeof readHead>>>): never {
    throw new BuildSourceConflictError({serverVersion:head.codeProject.currentVersion,
      serverUpdatedAt:head.codeProject.updatedAt.toISOString(),title:head.codeProject.title});
  }
  const head = await readHead();
  if (!head) return null;
  if (head.codeProject.currentVersion !== input.baseVersion) return conflict(head);
  const catalogSelected = managedBinaryCatalogProjectEnabled(scope.buildProjectId);
  const allowCatalogVariants = general && managedBinaryCatalogWritesEnabled(scope);
  if (catalogSelected && (!allowCatalogVariants || !generalManagedProjectEligible(head))) {
    throw new BuildSourceInputError("Managed catalog project scope is not eligible.");
  }
  if (options.verifiedManagedVariants !== undefined && (!allowCatalogVariants || trustedDependencyMode || !options.verifiedManagedVariants.length)) {
    throw new BuildSourceInputError("Managed catalog selection requires a trusted enabled source writer.");
  }
  if(options.imageReplacement && (!allowCatalogVariants||!options.verifiedManagedVariants?.length||trustedDependencyMode||initialPromotion||options.createRevision===false||!generalManagedProjectEligible(head)))throw new BuildSourceInputError("Managed image replacement requires an exact eligible managed source.");
  if (general && !generalManagedProjectEligible(head)) return undefined; // legacy writer independently rejects a managed head
  if (head.codeProject.visibility !== "private") throw new BuildSourceInputError("Managed source requires a private project.");
  if(options.retainedBinaryBase&&(initialPromotion||trustedDependencyMode||options.agentCommit||options.imageReplacement||options.verifiedManagedVariants!==undefined||options.createRevision===false))throw new BuildSourceInputError("Retained media requires an ordinary managed source save.");
  const retainedReferences=options.retainedBinaryBase?.references;
  const parsed = parseBuildWorkspaceMutation(input.workspace,retainedReferences);
  if(options.agentCommit?.standalonePromotion){
    if(trustedDependencyMode||options.createRevision===false||options.verifiedManagedVariants!==undefined)throw new BuildSourceInputError("Standalone promotion requires the exact verified source revision.");
    (await import("./standaloneVerifiedSourcePromotion")).assertStandalonePromotionWorkspace(options.agentCommit,parsed);
  }
  if(options.agentCommit?.initialWorkerPromotion)(await import("./initialWorkerPromotion")).assertInitialWorkerPromotionWorkspace(options.agentCommit,parsed);
  if (parsed.language !== head.codeProject.language) throw new BuildWorkspaceMutationError([
    "Workspace language cannot change during a ZoeBuild source save.",
  ]);
  const port = createPrismaManagedBinaryPort(client, {internalDependencyPreparation: trustedDependencyMode === "automatic", general,allowCatalogVariants,...(options.sourceVerification?{sourceVerification:options.sourceVerification}:{}),...(options.agentCommit?{agentCommit:options.agentCommit}:{}),...(options.imageReplacement?{imageReplacement:options.imageReplacement}:{}),...(options.supportActor?{supportActor:options.supportActor}:{})});
  const initialWorkspace=initialPromotion?await readOwnedUncommittedBuildWorkspace({client,...scope}):null;
  const existing = initialPromotion ? (initialWorkspace ? {kind:"legacy" as const,workspace:initialWorkspace} : null) : await port.readOwnedRevision({scope,sourceVersion:input.baseVersion});
  if (!existing) throw Error("MANAGED_PILOT_BASE_NOT_FOUND");
  if(options.retainedBinaryBase&&existing.kind!=="managed")throw new BuildSourceInputError("Retained media requires the exact managed source revision.");
  if(options.imageReplacement&&existing.kind!=="managed")throw new BuildSourceInputError("Managed image replacement requires a verified managed revision.");
  // Only an ordinary revision-producing save may introduce raw native media.
  // Do not change agent verification, catalog selections or dependency preparation.
  const ordinarySourceImport = allowCatalogVariants && !initialPromotion &&
    !trustedDependencyMode && !options.agentCommit && !options.imageReplacement &&
    options.verifiedManagedVariants === undefined && options.createRevision !== false;
  const supportImporter = ordinarySourceImport ? options.supportActor : undefined;
  if (supportImporter) {
    if (supportImporter.targetId !== scope.ownerId) throw Error("SUPPORT_ACCESS_DENIED");
    await assertQuickSupportActor(client,supportImporter);
  }
  const hasPng = parsed.nodes.some(node => node.kind === "file" && node.binary?.mimeType === "image/png");
  const hasCatalogFormat = parsed.nodes.some(node => node.kind === "file" && node.binary && (["image/jpeg","image/webp","image/avif","video/mp4"].includes(node.binary.mimeType) ||
    (ordinarySourceImport && (isNativeAvMime(node.binary.mimeType)||isWebsitePassiveAssetMime(node.binary.mimeType)))));
  // Bootstrap must use a server-selected mode, not a browser-controlled clientInstanceId.
  const bootstrap = input.clientInstanceId === "zoebuild-lock-bootstrap";
  // The same catalog-verified selection can extend an existing managed head.
  // The staging service and serializable CAS still revalidate every binding.
  if (existing.kind === "managed" && existing.revision.bindings.some(b=>b.variant) && !allowCatalogVariants) {
    throw new BuildSourceInputError("Managed catalog source writes are disabled.");
  }
  if (!initialPromotion && existing.kind === "legacy" && (trustedDependencyMode || (!hasPng && !(allowCatalogVariants && hasCatalogFormat) && options.verifiedManagedVariants === undefined))) return undefined;
  if (bootstrap !== Boolean(trustedDependencyMode) ||
      (options.createRevision === false) !== (trustedDependencyMode === "automatic")) {
    throw new BuildSourceInputError("Managed dependency preparation requires a trusted server writer.");
  }
  const unsupported = new Set(["image/jpeg","image/webp","image/avif","video/mp4"]);
  const prior = new Map(existing.kind === "managed" ? existing.revision.bindings.map(b=>[b.nodeId,b] as const) : []);
  const selected = new Map((options.verifiedManagedVariants ?? []).map(v=>[v.nodeId,v.asset] as const));
  // Check candidate checksums and catalog identity before any upload. New
  // JPEG/WebP bytes require the scoped native decoder and durable journal.
  for (const node of parsed.nodes) {
    if (node.kind!=="file" || !node.binary) continue;
    const binary=node.binary;
    const old=prior.get(node.id);
    // Non-ordinary callers may retain exact native AV, but cannot introduce new bytes.
    if(isNativeAvMime(binary.mimeType)&&old&&!old.variant&&!ordinarySourceImport)continue;
    if(isWebsitePassiveAssetMime(binary.mimeType)&&!ordinarySourceImport)continue;
    if (binary.mimeType !== "image/png" && !unsupported.has(binary.mimeType) &&
        !(ordinarySourceImport && (isNativeAvMime(binary.mimeType)||isWebsitePassiveAssetMime(binary.mimeType)))) continue;
    // Preserve the previous non-catalog MP4 admission behavior.
    if (binary.mimeType === "video/mp4" && !allowCatalogVariants) continue;
    if (binary.mimeType !== "image/png" && !allowCatalogVariants) {
      throw new BuildSourceInputError("Managed source supports PNG only; other eligible image formats are not yet enabled.");
    }
    const digest=createHash("sha256").update(Buffer.from(binary.data,"base64")).digest("hex");
    if (binary.checksum!==`sha256:${digest}`) {
      throw new BuildSourceInputError(binary.mimeType === "image/png" ? "Managed PNG import requires a matching SHA-256 checksum. Re-import using the FullIDE editor." : "Managed binary requires a matching SHA-256 checksum. Re-import using the FullIDE editor.");
    }
    if (binary.mimeType === "image/png") continue;
    const binding=selected.get(node.id) ?? prior.get(node.id);
    if (ordinarySourceImport && ((isNativeAvMime(binary.mimeType) && !binding?.variant)||
      (isWebsitePassiveAssetMime(binary.mimeType)&&!binding?.variant))) continue;
    if (canAdmitManagedNativeRaster({mimeType:binary.mimeType,
        scopedCatalog:allowCatalogVariants, managedHead:existing.kind === "managed", ordinarySourceImport,
        hasCatalogBinding:Boolean(binding?.variant), serverSelected:selected.has(node.id)})) continue;
    // Original selections are accepted only by the trusted durable replacement
    // writer. Exact retained originals also remain valid on unrelated edits.
    const exactOriginal = binding && !binding.variant &&
      (selected.has(node.id) ? Boolean(options.imageReplacement) : prior.has(node.id));
    if (!allowCatalogVariants || (!binding?.variant && !exactOriginal) || binding?.sha256!==digest ||
        binding.mimeType!==binary.mimeType || binding.byteLength!==binary.sizeBytes) {
      throw new BuildSourceInputError("Managed source requires an exact verified catalog variant for non-PNG media.");
    }
  }
  // Lazily resolve the trusted object store; no R2 secret access for legacy/no-op paths.
  let objectStore: BuildMediaPrivateObjectStore | undefined;
  const store: BuildMediaPrivateObjectStore = {
    putIfAbsent: request => (objectStore ??= createZoeBuildPrivateR2ObjectStore()).putIfAbsent(request),
    read: key => (objectStore ??= createZoeBuildPrivateR2ObjectStore()).read(key),
  };
  const before = existing.kind === "legacy" ? parseBuildWorkspaceMutation(initialPromotion ? existing.workspace : head.codeProject.workspace)
    : options.retainedBinaryBase ? reuseVerifiedRetainedBinaryBase(options.retainedBinaryBase,existing,scope,input.baseVersion)
    : await hydrateVerifiedManagedBinaryWorkspace({scope,sourceVersion:input.baseVersion,
      revision:existing.revision,stored:existing.snapshot,readObject:readManagedBinaryR2Object});
  if (!before) throw Error("MANAGED_PILOT_BASE_NOT_FOUND");
  const previousReferences=options.retainedBinaryBase&&existing.kind==="managed"?new Map(existing.revision.bindings.map(binding=>[binding.nodeId,{mimeType:binding.mimeType,sizeBytes:binding.byteLength,checksum:`sha256:${binding.sha256}`}])):undefined;
  const previousWorkspace = parseBuildWorkspaceMutation(before,previousReferences);
  if (trustedDependencyMode) {
    // Trusted preparation may only change root dependency controls. In particular it
    // may not write new image bytes, remove images, or change any application file.
    const controls = new Set(["package.json", "pnpm-lock.yaml", "zoebuild-dependency-approval.json"]);
    const isControl = (node: typeof parsed.nodes[number]) => node.kind === "file" &&
      node.parentId === null && !node.binary && controls.has(node.name);
    const ordinary = (value: typeof parsed) => value.nodes.filter(node => !isControl(node))
      .sort((a,b) => a.id.localeCompare(b.id));
    const manifest = (value: typeof parsed) => value.nodes.find(node => node.kind === "file" &&
      node.parentId === null && node.name === "package.json");
    const oldPackage = manifest(previousWorkspace), newPackage = manifest(parsed);
    let expected = previousWorkspace;
    if (trustedDependencyMode === "canonical-cutover") {
      if (head.stackId !== "tanstack-start-v1" || newPackage?.kind !== "file") throw new BuildSourceInputError("Invalid managed runtime cutover.");
      try { expected = prepareSavedTanstackRuntimeCutover(previousWorkspace,newPackage.updatedAt); }
      catch { throw new BuildSourceInputError("Managed runtime cutover requires recognized starter controls."); }
    }
    if (!isDeepStrictEqual(ordinary(expected), ordinary(parsed)) ||
        oldPackage?.kind !== "file" || newPackage?.kind !== "file" ||
        (trustedDependencyMode === "automatic" && oldPackage.content !== newPackage.content) ||
        (trustedDependencyMode === "canonical-cutover" && manifest(expected)?.kind === "file" &&
          !isDeepStrictEqual(manifest(expected),newPackage))) {
      throw new BuildSourceInputError("Managed dependency preparation cannot modify application files or automatic package selections.");
    }
  }
  const workspace = (trustedDependencyMode||options.agentCommit?.standalonePromotion||options.agentCommit?.initialWorkerPromotion) ? parsed :
    invalidateManagedDependenciesOnManifestEdit(previousWorkspace,parsed);
  // For a stripped base, equality is meaningful only when every prior binding
  // is explicitly retained. Never treat an omitted or replaced binding as a no-op.
  const sameBindings=!options.retainedBinaryBase||retainedReferences?.size===previousReferences?.size;
  if (existing.kind === "managed" && options.verifiedManagedVariants === undefined && sameBindings && isDeepStrictEqual(before, workspace)) {
    if(options.agentCommit)throw new BuildSourceInputError("The verified proposal no longer changes source. No new revision was saved.");
    // Re-read head before returning a no-op, also refusing a concurrent replacement.
    const current = await readHead();
    if (!current) return null;
    if (current.codeProject.currentVersion !== input.baseVersion) return conflict(current);
    return {sourceVersion: input.baseVersion,changed:false,workspaceChanged:false,updatedAt:current.codeProject.updatedAt.toISOString()};
  }
  const uploader = createDurableManagedBinaryUploader({scope,baseVersion:input.baseVersion,client,store,initialPromotion,
    inspectPng:async bytes=>inspectPrivatePng(bytes),general,
    inspectPassiveAsset:ordinarySourceImport ? async(bytes,mimeType)=>{
      try{return await (await import("./privateWebsitePassiveAssetInspector")).inspectPrivateWebsitePassiveAsset(bytes,mimeType);}
      catch{throw new BuildSourceInputError("Imported font or image failed safe asset validation. Existing source is unchanged.");}
    }:undefined,
    inspectAv:ordinarySourceImport ? async (bytes,mimeType) => {
      try { return await (await import("./quickImportAvInspector")).inspectQuickImportAv(bytes,mimeType); }
      catch { throw new BuildSourceInputError("Imported audio or video failed safe decoding. Existing source is unchanged."); }
    } : undefined,
    inspectRaster:allowCatalogVariants && (existing.kind === "managed" || ordinarySourceImport)
      ? async (bytes,mimeType) => (await import("./privateNativeRasterInspector")).inspectPrivateNativeRaster(bytes,mimeType)
      : undefined});
  let committed: Awaited<ReturnType<typeof prepareAndCommitManagedBinaryRevision>>;
  try {
    committed = await prepareAndCommitManagedBinaryRevision({scope,baseVersion:input.baseVersion,
      previous:existing.kind === "managed" ? existing.revision : {...scope,sourceVersion:input.baseVersion,bindings:[]},
      workspace,retainedReferences,verifiedVariants:options.verifiedManagedVariants,allowVerifiedOriginals:Boolean(options.imageReplacement),allowNativeAvImports:ordinarySourceImport,
      upload:async request=>{
        if(supportImporter)await assertQuickSupportActor(client,supportImporter);
        return uploader.upload(request);
      },journal:uploader.journal,port});
  } catch (error) {
    // R2 staging may see a stale base before the DB CAS, or the DB may reject
    // concurrent Serializable writes. Preserve the domain's conflict response.
    const current = await readHead();
    if (current && current.codeProject.currentVersion !== input.baseVersion) return conflict(current);
    if (error instanceof WebsitePassiveAssetError)
      throw new BuildSourceInputError("Imported font or image failed safe asset validation. Existing source is unchanged.");
    if (error instanceof ManagedBinaryRevisionError && error.code === "MANAGED_NATIVE_RASTER_DECODE_INVALID")
      throw new BuildSourceInputError("JPEG, WebP or AVIF image failed safe decoding. Existing source is unchanged.");
    throw error;
  }
  const saved = await readHead();
  if (!saved) throw Error("MANAGED_PILOT_COMMITTED_PROJECT_NOT_FOUND");
  const revisionTime = saved.codeProject.currentVersion === committed.sourceVersion
    ? saved.codeProject.updatedAt
    : (await client.codeProjectRevision.findUnique({where:{projectId_version:{projectId:head.codeProject.id,version:committed.sourceVersion}},select:{createdAt:true}}))?.createdAt;
  if (!revisionTime) throw Error("MANAGED_PILOT_COMMITTED_REVISION_NOT_FOUND");
  return {sourceVersion:committed.sourceVersion,changed:true,workspaceChanged:true,updatedAt:revisionTime.toISOString()};
}

/** A selected, immutable managed revision can become the new source head
 * without another object PUT. Same-stack and unchanged settings only; the
 * database transaction independently checks the source and manifest again.
 * Uses the same server-owned managed-write lane as normal saves.
 */
export async function restoreManagedBinaryHistory(client: PrismaClient, args: Readonly<{
  ownerId:string; buildProjectId:string; expectedVersion:number; restoreVersion:number;
}>): Promise<{sourceVersion:number; changed:boolean} | null> {
  const general = (await requireManagedWriteLane(client,args.buildProjectId,args.ownerId)) === "general";
  const scope={ownerId:args.ownerId,buildProjectId:args.buildProjectId};
  if (!Number.isSafeInteger(args.expectedVersion) || !Number.isSafeInteger(args.restoreVersion) ||
      args.restoreVersion<1 || args.restoreVersion>=args.expectedVersion) {
    throw new ManagedBinaryRevisionError("MANAGED_HISTORY_RESTORE_INVALID");
  }
  const head=await client.buildProject.findFirst({where:{id:scope.buildProjectId,stackId:"tanstack-start-v1",
    status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null,visibility:"private"}},
    select:{codeProject:{select:{currentVersion:true}}}});
  if (!head) return null;
  if (head.codeProject.currentVersion!==args.expectedVersion) throw new ManagedBinaryRevisionError("MANAGED_HISTORY_RESTORE_STALE");
  const port=createPrismaManagedBinaryPort(client,{historicalRestoreVersion:args.restoreVersion,general});
  const [current,target]=await Promise.all([
    port.readOwnedRevision({scope,sourceVersion:args.expectedVersion}),
    port.readOwnedRevision({scope,sourceVersion:args.restoreVersion}),
  ]);
  if (current?.kind!=="managed" || target?.kind!=="managed") throw new ManagedBinaryRevisionError("MANAGED_HISTORY_RESTORE_MANAGED_ONLY");
  // Verify that the selected immutable object bytes still exist and are correct
  // before any source mutation. The returned workspace is not persisted inline.
  const hydrated=await hydrateVerifiedManagedBinaryWorkspace({scope,revision:target.revision,
    sourceVersion:args.restoreVersion,stored:target.snapshot,
    readObject:readManagedBinaryR2Object});
  parseBuildWorkspaceMutation(hydrated);
  const sourceVersion=args.expectedVersion+1;
  const restored=await port.commitOwnedRevision({scope,expectedBaseVersion:args.expectedVersion,sourceVersion,
    snapshot:{...target.snapshot,sourceVersion},revision:{...target.revision,sourceVersion}});
  if (restored.kind!=="committed") throw new ManagedBinaryRevisionError("MANAGED_HISTORY_RESTORE_STALE");
  return {sourceVersion:restored.sourceVersion,changed:true};
}
