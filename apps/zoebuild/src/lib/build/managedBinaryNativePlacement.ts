/** Server-side preparation of ordinary FullIDE nodes. No database or R2 writes. */
import {createHash} from "node:crypto";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {managedAssetFromVerifiedVariant} from "./managedBinaryVariantBinding";
import {ManagedBinaryRevisionError,validateServerVerifiedBinaryAsset,type ServerVerifiedBinaryAsset,type ManagedBinaryScope,type ManagedBinaryRevision} from "./managedBinaryRevision";
import {indexManagedSourceAssets} from "./managedSourceAssetLinks";
import {supportsOriginalMediaReplacement,replacementMediaKind} from "./managedImageReplacementCommand";
import {buildMediaOptimizationProfile} from "@zoeskoul/build-application";
import {applicationBinaryPath,replaceApplicationBinaryNodes,type ApplicationBinaryReplacement} from "./projectApplicationBinary";
import {ZOE_BUILD_SOURCE_MAX_BYTES} from "./zoeSourceEditLimits";
import type {VerifiedManagedVariantNode} from "./managedBinaryStaging";
import {nativePlacementRelativePath,type ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";
import {rewriteZoeNativeMediaLiterals} from "./zoeNativeMediaLiterals";
export {nativePlacementRelativePath} from "./zoeMediaPreviewReference";

type VerifiedInput=Parameters<typeof managedAssetFromVerifiedVariant>[0];
function fail(code:string):never {throw new ManagedBinaryRevisionError(code);}
/** Enumerate exact saved literals only. Unrecognized reserved references block migration. */
export function readNativePlacementReferences(workspace:WorkspaceStateV2):ZoeMediaPreviewReference[] {
  const refs=new Map<string,ZoeMediaPreviewReference>();
  for(const node of workspace.nodes){
    if(node.kind!=="file"||node.binary)continue;
    rewriteZoeNativeMediaLiterals(node.content,ref=>{refs.set(ref.path,ref);return ref.path;},()=>fail("MANAGED_NATIVE_REFERENCE_INVALID"));
  }
  if(refs.size>ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles)fail("MANAGED_BINARY_FILE_LIMIT");
  return [...refs.values()];
}
const stableId=(scope:ManagedBinaryScope,path:string)=>`native_${createHash("sha256").update(JSON.stringify([scope.ownerId,scope.buildProjectId,path])).digest("hex")}`;
/** Pure candidate for the existing source writer. No synthetic nodes in Explorer. */
export function prepareManagedNativePlacement(input:Readonly<{scope:ManagedBinaryScope;workspace:WorkspaceStateV2;variants:readonly Readonly<{reference:ZoeMediaPreviewReference;variant:VerifiedInput["variant"];bytes:Uint8Array}>[];timestamp:number}>):Readonly<{workspace:WorkspaceStateV2;verifiedVariants:readonly VerifiedManagedVariantNode[]}> {
  const refs=readNativePlacementReferences(input.workspace), supplied=new Map(input.variants.map(v=>[v.reference.path,v]));
  if(supplied.size!==refs.length||supplied.size!==input.variants.length)fail("MANAGED_NATIVE_VARIANTS_INCOMPLETE");
  const nodes=[...input.workspace.nodes],ids=new Set(nodes.map(n=>n.id));
  const bindings:VerifiedManagedVariantNode[]=[];
  const paths=new Map<string,string>();
  function folder(parentId:string|null,name:string,path:string):string {
    const matches=nodes.filter(n=>n.parentId===parentId&&n.name.toLowerCase()===name.toLowerCase());
    if(matches.length){if(matches.length!==1||matches[0]!.kind!=="folder"||matches[0]!.name!==name)return fail("MANAGED_NATIVE_PATH_CONFLICT");return matches[0]!.id;}
    const id=stableId(input.scope,path);if(ids.has(id))return fail("MANAGED_NATIVE_PATH_CONFLICT");ids.add(id);
    nodes.push({id,parentId,name,kind:"folder",createdAt:input.timestamp,updatedAt:input.timestamp});return id;
  }
  // Retain canonical file and aggregate limits before any base64 expansion.
  let total=nodes.reduce((sum,n)=>sum+(n.kind==="file"?(n.binary?.sizeBytes??Buffer.byteLength(n.content,"utf8")):0),0);
  if(total>ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes)fail("MANAGED_NATIVE_WORKSPACE_LIMIT");
  for(const ref of refs){
    const selected=supplied.get(ref.path);if(!selected)return fail("MANAGED_NATIVE_VARIANTS_INCOMPLETE");
    const asset=managedAssetFromVerifiedVariant({scope:input.scope,variant:selected.variant,bytes:selected.bytes});
    if(asset.variant?.sourceAssetId!==ref.assetId||asset.variant.profileId!==ref.profileId||asset.sha256!==ref.sha256)fail("MANAGED_NATIVE_REFERENCE_MISMATCH");
    const relative=nativePlacementRelativePath(ref),[directory,name]=relative.split("/") as [string,string];
    const publicId=folder(null,"public","public"),parentId=folder(publicId,directory,`public/${directory}`);
    const path=`public/${relative}`,id=stableId(input.scope,path);
    const occupied=nodes.filter(n=>n.id===id||(n.parentId===parentId&&n.name.toLowerCase()===name.toLowerCase()));
    if(occupied.length){
      const existing=occupied[0];
      // Reuse only our exact deterministic native node and the newly owner-read
      // bytes. An ordinary file or different digest is never overwritten.
      if(occupied.length!==1||existing?.kind!=="file"||existing.id!==id||existing.parentId!==parentId||existing.name!==name||existing.content!==""||
        existing.binary?.encoding!=="base64"||existing.binary.mimeType!==asset.mimeType||existing.binary.sizeBytes!==asset.byteLength||
        existing.binary.checksum!==`sha256:${asset.sha256}`||existing.binary.data!==Buffer.from(selected.bytes).toString("base64"))fail("MANAGED_NATIVE_PATH_CONFLICT");
    }else{
      total+=asset.byteLength;if(total>ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes)fail("MANAGED_NATIVE_WORKSPACE_LIMIT");
      ids.add(id);
      nodes.push({id,kind:"file",name,parentId,content:"",createdAt:input.timestamp,updatedAt:input.timestamp,binary:{encoding:"base64",data:Buffer.from(selected.bytes).toString("base64"),mimeType:asset.mimeType,sizeBytes:asset.byteLength,checksum:`sha256:${asset.sha256}`}});
    }
    bindings.push({nodeId:id,asset});paths.set(ref.path,relative);
  }
  const rewritten=nodes.map(n=>{
    if(n.kind!=="file"||n.binary)return n;
    const content=rewriteZoeNativeMediaLiterals(n.content,ref=>paths.get(ref.path)??fail("MANAGED_NATIVE_REFERENCE_INVALID"),()=>fail("MANAGED_NATIVE_REFERENCE_INVALID"));
    return content===n.content?n:{...n,content,updatedAt:input.timestamp};
  });
  if(rewritten.length>ZOEBUILD_PROJECT_LIMITS.maxNodes)fail("MANAGED_BINARY_WORKSPACE_INVALID");
  return {workspace:{...input.workspace,nodes:rewritten},verifiedVariants:bindings};
}

/** Identify library-to-source links only from the authoritative version manifest.
 * Filename guesses and digest-only matching cannot establish provenance. */
export function readManagedImageReplacementBindings(input:Readonly<{scope:ManagedBinaryScope;previous:ManagedBinaryRevision;baseVersion:number;sourceAssetId:string}>) {
 return indexedReplacementBindings(indexManagedSourceAssets(input),input.sourceAssetId);
}

export function indexedReplacementBindings(index:ReturnType<typeof indexManagedSourceAssets>,sourceAssetId:string) {
 if(!/^asset_[a-f0-9]{32}$/.test(sourceAssetId))return fail("MANAGED_REPLACEMENT_ASSET_INVALID");
 const bindings=index.byAssetId.get(sourceAssetId)?.bindings??[];
 if(!bindings.length)return fail("MANAGED_REPLACEMENT_LINKS_UNAVAILABLE");
 const kinds=new Set(bindings.map(b=>b.variant?buildMediaOptimizationProfile(b.variant.profileId).sourceKind:replacementMediaKind(b.mimeType)));
 if(kinds.size!==1||kinds.has(null)||bindings.some(b=>(b.variant?buildMediaOptimizationProfile(b.variant.profileId).mimeType!==b.mimeType:!supportsOriginalMediaReplacement(b.mimeType))||!b.path.startsWith("public/")))
  return fail("MANAGED_REPLACEMENT_LINKS_INVALID");
 return bindings;
}

/** Prepare the complete linked image replacement for the existing verified
 * source writer. Only trusted, owner-read, immutable originals and variants enter
 * this function. No upload, commit, provider dispatch, or metadata mutation.
 * A path is revision-local: retain its old name and node ID even if the new
 * immutable content has a different digest. The version's pin is authoritative.
 * Original source bindings are explicit, never inferred from a filename. */
export function prepareManagedNativeImageReplacement(input:Readonly<{
 scope:ManagedBinaryScope;previous:ManagedBinaryRevision;baseVersion:number;workspace:WorkspaceStateV2;
 sourceAssetId:string;replacementAssetId:string;variants:readonly Readonly<{variant:VerifiedInput["variant"];bytes:Uint8Array}>[];
 original?:Readonly<{asset:ServerVerifiedBinaryAsset;bytes:Uint8Array}>;timestamp:number;
}>):Readonly<{workspace:WorkspaceStateV2;verifiedVariants:readonly VerifiedManagedVariantNode[]}> {
 if(!/^asset_[a-f0-9]{32}$/.test(input.replacementAssetId)||input.sourceAssetId===input.replacementAssetId)return fail("MANAGED_REPLACEMENT_ASSET_INVALID");
 const bindings=readManagedImageReplacementBindings(input);
 const required=new Set(bindings.flatMap(b=>b.variant?[b.variant.profileId]:[]));
 const requiresOriginal=bindings.some(b=>!b.variant);
 if(requiresOriginal!==Boolean(input.original))return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
 if(input.variants.length!==required.size||input.variants.length>ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles)return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
 const chosen=new Map<string,{asset:ReturnType<typeof managedAssetFromVerifiedVariant>;bytes:Uint8Array}>();
 let sourceDigest:string|undefined;
 for(const selected of input.variants){
  const asset=managedAssetFromVerifiedVariant({scope:input.scope,...selected});
  const variant=asset.variant!;
  if(variant.sourceAssetId!==input.replacementAssetId||!required.has(variant.profileId)||chosen.has(variant.profileId)||(sourceDigest!==undefined&&sourceDigest!==variant.sourceSha256))return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
  sourceDigest=variant.sourceSha256;chosen.set(variant.profileId,{asset,bytes:selected.bytes});
 }
 if(input.original){
  const {bytes}=input.original,asset=validateServerVerifiedBinaryAsset(input.original.asset,input.scope);
  if(asset.variant||asset.assetId!==input.replacementAssetId||asset.byteLength!==bytes.byteLength||createHash("sha256").update(bytes).digest("hex")!==asset.sha256||(sourceDigest!==undefined&&sourceDigest!==asset.sha256))return fail("MANAGED_REPLACEMENT_VARIANTS_INCOMPLETE");
  chosen.set("",{asset,bytes});
 }
 const byId=new Map(input.workspace.nodes.map(n=>[n.id,n]));
 if(byId.size!==input.workspace.nodes.length)return fail("MANAGED_REPLACEMENT_WORKSPACE_MISMATCH");
 let total=input.workspace.nodes.reduce((sum,n)=>sum+(n.kind==="file"?(n.binary?.sizeBytes??Buffer.byteLength(n.content,"utf8")):0),0);
 const changes:ApplicationBinaryReplacement[]=[],verifiedVariants:VerifiedManagedVariantNode[]=[];
 for(const binding of bindings){
  const node=byId.get(binding.nodeId),selected=chosen.get(binding.variant?.profileId??"");
  if(node?.kind!=="file"||!node.binary||node.content!==""||node.binary.encoding!=="base64"||applicationBinaryPath(input.workspace,node.id)!==binding.path||
    node.binary.mimeType!==binding.mimeType||node.binary.sizeBytes!==binding.byteLength||node.binary.checksum!==`sha256:${binding.sha256}`||!selected||selected.asset.mimeType!==binding.mimeType)
   return fail("MANAGED_REPLACEMENT_WORKSPACE_MISMATCH");
  const bytes=Buffer.from(node.binary.data,"base64");
  if(bytes.length!==binding.byteLength||bytes.toString("base64")!==node.binary.data||createHash("sha256").update(bytes).digest("hex")!==binding.sha256)return fail("MANAGED_REPLACEMENT_WORKSPACE_MISMATCH");
  total+=selected.asset.byteLength-binding.byteLength;
  changes.push({nodeId:node.id,expectedPath:binding.path,expected:node.binary,next:{encoding:"base64",data:Buffer.from(selected.bytes).toString("base64"),mimeType:selected.asset.mimeType,sizeBytes:selected.asset.byteLength,checksum:`sha256:${selected.asset.sha256}`}});
  verifiedVariants.push({nodeId:node.id,asset:selected.asset});
 }
 if(total>ZOE_BUILD_SOURCE_MAX_BYTES)return fail("MANAGED_NATIVE_WORKSPACE_LIMIT");
 return {workspace:replaceApplicationBinaryNodes(input.workspace,changes,input.timestamp),verifiedVariants};
}
