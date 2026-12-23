/**
 * AI4B4E2A: server-only planning and staging for canonical FullIDE image nodes.
 *
 * No route calls this yet. The upload port MUST be an owner-authorized, private
 * staging store whose uncommitted objects do not appear in public media lists.
 * Its future caller must commit the resulting revision in the SAME transaction
 * as the source compare-and-swap, or discard staged objects on failure.
 * Do not serialize the returned R2 metadata into generated application source.
 */
import {isNativeAvMime,isWebsitePassiveAssetMime} from "@zoeskoul/build-executor-contracts";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import {exactPathMap} from "./managedBinaryWorkspace";
import {assertWebsitePassiveAssetStructure} from "./websitePassiveAssetStructure";
import {assertZipAvSignature} from "./quickImportAvSignature";
import {
  planNextManagedBinaryRevision,
  matchesManagedBinaryReference,
  validateManagedBinaryPath,
  validateManagedBinaryPrevious,
  validateServerVerifiedBinaryAsset,
  ManagedBinaryRevisionError,
  type ManagedBinaryRevision,
  type ManagedBinaryScope,
  type ServerVerifiedBinaryAsset,
  type ManagedBinaryRevisionFile,
} from "./managedBinaryRevision";

export type NativeBinaryNode = Readonly<{
  id: string;
  kind: "folder" | "file";
  name: string;
  parentId: string | null;
  content?: string;
  binary?: Readonly<{
    encoding: string;
    data: string;
    mimeType: string;
    sizeBytes: number;
  }>;
}>;

export type PrivateStagingUpload = (request: Readonly<{
  path: string;
  bytes: Uint8Array;
  mimeType: string;
}>) => Promise<ServerVerifiedBinaryAsset>;

const IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);
const MAX_IMAGE_BYTES = ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
const MAX_TOTAL_BYTES = ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes;
const MAX_FILES = ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles;


function fail(code: string): never { throw new ManagedBinaryRevisionError(code); }

function fullPath(nodeId: string, byId: Map<string, NativeBinaryNode>, visiting: Set<string>, cache: Map<string,string>): string {
  const existing = cache.get(nodeId);
  if (existing !== undefined) return existing;
  if (visiting.has(nodeId)) return fail("MANAGED_BINARY_PARENT_CYCLE");
  const node = byId.get(nodeId);
  if (!node) return fail("MANAGED_BINARY_PARENT_MISSING");
  if (!node.name || node.name === "." || node.name === ".." || node.name.includes("/") || node.name.includes("\\"))
    return fail("MANAGED_BINARY_NODE_NAME_INVALID");
  visiting.add(nodeId);
  let parent = "";
  if (node.parentId !== null) {
    const up = byId.get(node.parentId);
    if (!up || up.kind !== "folder") return fail("MANAGED_BINARY_PARENT_INVALID");
    parent = `${fullPath(up.id,byId,visiting,cache)}/`;
  }
  visiting.delete(nodeId);
  const path = parent + node.name;
  cache.set(nodeId,path);
  return path;
}

function assertImageHeader(bytes: Uint8Array, mimeType: string): void {
  const match=(at:number, sig:readonly number[])=>sig.every((v,i)=>bytes[at+i]===v);
  const valid=mimeType === "image/png"
    ? bytes.length >= 24 && match(0,[137,80,78,71,13,10,26,10])
    : mimeType === "image/jpeg"
      ? bytes.length >= 4 && match(0,[255,216,255])
      : mimeType === "image/webp"
        ? bytes.length >= 16 && match(0,[82,73,70,70]) && match(8,[87,69,66,80])
        : mimeType === "image/avif"
          ? bytes.length >= 16 && match(4,[102,116,121,112]) &&
            (match(8,[97,118,105,102]) || match(8,[97,118,105,115]))
          : false;
  if (!valid) fail("MANAGED_BINARY_SIGNATURE_INVALID");
}

const isNativeAsset=(mime:string)=>isNativeAvMime(mime)||isWebsitePassiveAssetMime(mime);

function extractImageNodes(nodes: readonly NativeBinaryNode[], managedAvIds: ReadonlySet<string>): readonly Readonly<{
  nodeId: string;
  path: string;
  bytes: Uint8Array;
  mimeType: string;
}>[] {
  if (!Array.isArray(nodes) || nodes.length > ZOEBUILD_PROJECT_LIMITS.maxNodes) return fail("MANAGED_BINARY_WORKSPACE_INVALID");
  const byId = new Map<string,NativeBinaryNode>();
  for (const node of nodes) {
    if (!node || typeof node.id !== "string" || !node.id || byId.has(node.id))
      return fail("MANAGED_BINARY_NODE_INVALID");
    byId.set(node.id,node);
  }
  const cache = new Map<string,string>();
  const images: {nodeId:string;path:string;bytes:Uint8Array;mimeType:string}[] = [];
  const seenPaths = new Set<string>();
  let totalBytes = 0;
  for (const node of nodes) {
    if (node.kind !== "file" || !node.binary || !(IMAGE_MIMES.has(node.binary.mimeType) || (isNativeAsset(node.binary.mimeType) && managedAvIds.has(node.id)))) continue;
    const path = validateManagedBinaryPath(fullPath(node.id,byId,new Set<string>(),cache),node.binary.mimeType);
    const folded = path.toLocaleLowerCase("en-US");
    if (seenPaths.has(folded)) return fail("MANAGED_BINARY_PATH_CONFLICT");
    seenPaths.add(folded);
    const b = node.binary;
    if (b.encoding !== "base64" || typeof b.data !== "string" ||
        b.data.length === 0 || b.data.length > 4*Math.ceil(MAX_IMAGE_BYTES/3) || !Number.isSafeInteger(b.sizeBytes) || b.sizeBytes < 1 ||
        b.sizeBytes > MAX_IMAGE_BYTES || node.content !== "") return fail("MANAGED_BINARY_INPUT_INVALID");
    const bytes = Buffer.from(b.data,"base64");
    if (bytes.byteLength !== b.sizeBytes || bytes.toString("base64") !== b.data)
      return fail("MANAGED_BINARY_BASE64_INVALID");
    // MP4 is admitted only by a prior pinned binding or a verified catalog derivative.
    if (isWebsitePassiveAssetMime(b.mimeType)) assertWebsitePassiveAssetStructure(bytes,b.mimeType);
    else if (!isNativeAvMime(b.mimeType)) assertImageHeader(bytes,b.mimeType);
    totalBytes += bytes.byteLength;
    if (totalBytes > MAX_TOTAL_BYTES) return fail("MANAGED_BINARY_TOTAL_LIMIT");
    images.push({nodeId:node.id,path,bytes:Uint8Array.from(bytes),mimeType:b.mimeType});
    if (images.length > MAX_FILES) return fail("MANAGED_BINARY_FILE_LIMIT");
  }
  return images;
}

async function digest(bytes: Uint8Array): Promise<string> {
  const copy=Uint8Array.from(bytes);
  const hash=await crypto.subtle.digest("SHA-256",copy.buffer);
  return Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}

/** Server-owned catalog admission, never a browser/request-supplied R2 key. */
export type VerifiedManagedVariantNode = Readonly<{nodeId:string;asset:ServerVerifiedBinaryAsset}>;

export type ManagedBinaryStagingResult = Readonly<{
  revision: ManagedBinaryRevision;
  /** Assets successfully staged but NOT committed; caller must journal/GC them. */
  newlyStored: readonly ServerVerifiedBinaryAsset[];
}>;

/**
 * Returns a candidate revision, not a committed source. Upload port MUST be
 * separate from the existing ready-state gallery catalog. The caller commits
 * the candidate through the managed-binary source commit port; this staging
 * service itself never updates source, index, current version or preview.
 */
export async function stageCanonicalFullIDEImages(input: Readonly<{
  scope: ManagedBinaryScope;
  previous: ManagedBinaryRevision;
  baseVersion: number;
  nodes: readonly NativeBinaryNode[];
  verifiedVariants?: readonly VerifiedManagedVariantNode[];
  /** Trusted, exact previous-revision descriptors; never raw request JSON. */
  retainedReferences?: WorkspaceBinaryReferences;
  /** Only the trusted replacement writer may select an existing original. */
  allowVerifiedOriginals?: boolean;
  /** Trusted ZIP or ordinary eligible source ingress; existing AV retains its exact digest. */
  allowNativeAvImports?: boolean;
  upload: PrivateStagingUpload;
  /** Called immediately for every newly staged R2 object, including when a subsequent stage fails. */
  journal: (asset: ServerVerifiedBinaryAsset) => Promise<void>;
}>): Promise<ManagedBinaryStagingResult> {
  const previous=validateManagedBinaryPrevious(input.previous,input.scope,input.baseVersion);
  const prior=new Map(previous.bindings.map(binding=>[binding.nodeId,binding]));
  const selected=new Map<string,ServerVerifiedBinaryAsset>();
  if ((input.verifiedVariants?.length ?? 0)>MAX_FILES) fail("MANAGED_BINARY_FILE_LIMIT");
  for (const item of input.verifiedVariants ?? []) {
    const asset=validateServerVerifiedBinaryAsset(item.asset,input.scope);
    if ((!asset.variant && !input.allowVerifiedOriginals) || selected.has(item.nodeId)) fail("MANAGED_BINARY_VARIANT_SELECTION_INVALID");
    selected.set(item.nodeId,asset);
  }
  const retainedFiles:ManagedBinaryRevisionFile[]=[];
  let retainedBytes=0;
  if(input.retainedReferences?.size){
    const paths=exactPathMap(input.nodes);
    const byId=new Map(input.nodes.map(node=>[node.id,node]));
    for(const [nodeId,ref] of input.retainedReferences){
      const binding=prior.get(nodeId),node=byId.get(nodeId);
      if(!binding||!matchesManagedBinaryReference(binding,ref)||!node||node.kind!=="file"||node.binary!==undefined||node.content!==""||selected.has(nodeId))fail("MANAGED_BINARY_RETAINED_REFERENCE_INVALID");
      const path=validateManagedBinaryPath(paths.get(nodeId)!,binding.mimeType);
      retainedFiles.push({nodeId,path,assetId:binding.assetId});
      retainedBytes+=binding.byteLength;
    }
  }
  const managedAvIds=new Set([...prior.values()].filter(b=>isNativeAsset(b.mimeType)).map(b=>b.nodeId));
  for (const [id,a] of selected) if (isNativeAsset(a.mimeType)) managedAvIds.add(id);
  if(input.allowNativeAvImports)for(const n of input.nodes)if(n.kind==="file"&&n.binary&&isNativeAsset(n.binary.mimeType))managedAvIds.add(n.id);
  // Validate every eligible node and selected digest BEFORE any private upload.
  const files=extractImageNodes(input.nodes,managedAvIds);
  if(files.length+retainedFiles.length>MAX_FILES)fail("MANAGED_BINARY_FILE_LIMIT");
  if(files.reduce((total,file)=>total+file.bytes.length,retainedBytes)>MAX_TOTAL_BYTES)fail("MANAGED_BINARY_TOTAL_LIMIT");
  const hashes=new Map<string,string>();
  const seen=new Set<string>();
  for (const file of files) {
    const hash=await digest(file.bytes);hashes.set(file.nodeId,hash);
    const chosen=selected.get(file.nodeId), old=prior.get(file.nodeId);
    if (chosen) {
      if (chosen.sha256!==hash || chosen.mimeType!==file.mimeType || chosen.byteLength!==file.bytes.length) fail("MANAGED_BINARY_VARIANT_BYTES_MISMATCH");
      seen.add(file.nodeId);
    } else if (isWebsitePassiveAssetMime(file.mimeType)) {
      const retained=old&&old.sha256===hash&&old.mimeType===file.mimeType&&old.byteLength===file.bytes.length;
      if(!retained&&(!input.allowNativeAvImports||old?.variant))fail("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");
    } else if (isNativeAvMime(file.mimeType)) {
      const retained=old&&old.sha256===hash&&old.mimeType===file.mimeType&&old.byteLength===file.bytes.length;
      if(!retained){
        if(!input.allowNativeAvImports||old?.variant)fail("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");
        assertZipAvSignature(file.bytes,file.mimeType);
      }
    }
  }
  // A former managed node may be removed, but cannot silently become an inline
  // unbound video or other binary when its data/type changes.
  for (const node of input.nodes) if ((prior.get(node.id)?.variant || isNativeAsset(prior.get(node.id)?.mimeType??"")) && node.kind==="file" && node.binary && !hashes.has(node.id)) fail("MANAGED_BINARY_VARIANT_REPLACEMENT_UNVERIFIED");
  if (seen.size!==selected.size) fail("MANAGED_BINARY_VARIANT_SELECTION_UNUSED");
  const nextFiles: ManagedBinaryRevisionFile[]=[...retainedFiles];
  const newlyStored: ServerVerifiedBinaryAsset[]=[];
  // Dedup is scoped to this one private project. Never reuse cross-project keys.
  const stagedByDigest=new Map<string,ServerVerifiedBinaryAsset>();
  const catalogAssets=new Map<string,ServerVerifiedBinaryAsset>();
  for (const file of files) {
    const hash=hashes.get(file.nodeId)!;
    const chosen=selected.get(file.nodeId);
    const retained=prior.get(file.nodeId);
    if (retained?.sha256===hash && retained.mimeType===file.mimeType && retained.byteLength===file.bytes.length && (!chosen || retained.assetId===chosen.assetId)) {
      nextFiles.push({nodeId:file.nodeId,path:file.path,assetId:retained.assetId});
      continue;
    }
    if (chosen) {
      catalogAssets.set(chosen.assetId,chosen);
      nextFiles.push({nodeId:file.nodeId,path:file.path,assetId:chosen.assetId});
      continue;
    }
    const key=`${file.mimeType}:${file.bytes.length}:${hash}`;
    let staged=stagedByDigest.get(key);
    if (!staged) {
      const response=await input.upload({path:file.path,bytes:Uint8Array.from(file.bytes),mimeType:file.mimeType});
      staged=validateServerVerifiedBinaryAsset(response,input.scope);
      if (staged.sha256!==hash || staged.byteLength!==file.bytes.length || staged.mimeType!==file.mimeType)
        return fail("MANAGED_BINARY_STAGED_HASH_MISMATCH");
      // The journal must persist durable cleanup evidence. If this throws, fail closed.
      await input.journal(staged);
      newlyStored.push(staged);
      stagedByDigest.set(key,staged);
    }
    nextFiles.push({nodeId:file.nodeId,path:file.path,assetId:staged.assetId});
  }
  const revision=planNextManagedBinaryRevision({
    scope:input.scope,previous,baseVersion:input.baseVersion,nextVersion:input.baseVersion+1,
    files:nextFiles,newlyStored:[...newlyStored,...catalogAssets.values()],
  });
  return {revision,newlyStored};
}
