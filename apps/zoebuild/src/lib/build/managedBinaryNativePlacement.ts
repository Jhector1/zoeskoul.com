/** Server-side preparation of ordinary FullIDE nodes. No database or R2 writes. */
import {createHash} from "node:crypto";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {managedAssetFromVerifiedVariant} from "./managedBinaryVariantBinding";
import {ManagedBinaryRevisionError,type ManagedBinaryScope} from "./managedBinaryRevision";
import type {VerifiedManagedVariantNode} from "./managedBinaryStaging";
import {parseZoeMediaPreviewReference,ZOE_MEDIA_PREVIEW_NAMESPACE,type ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";

type VerifiedInput=Parameters<typeof managedAssetFromVerifiedVariant>[0];
function fail(code:string):never {throw new ManagedBinaryRevisionError(code);}
const literal=/("|'|`)(__zoebuild_media\/v1\/[A-Za-z0-9_./-]+)\1/g;
/** Enumerate exact saved literals only. Unrecognized reserved references block migration. */
export function readNativePlacementReferences(workspace:WorkspaceStateV2):ZoeMediaPreviewReference[] {
  const refs=new Map<string,ZoeMediaPreviewReference>();
  for(const node of workspace.nodes){
    if(node.kind!=="file"||node.binary)continue;
    const remaining=node.content.replace(literal,(_match:string,_quote:string,path:string)=>{
      const ref=parseZoeMediaPreviewReference(path);if(!ref)return fail("MANAGED_NATIVE_REFERENCE_INVALID");
      refs.set(path,ref);return "";
    });
    if(remaining.includes(ZOE_MEDIA_PREVIEW_NAMESPACE))fail("MANAGED_NATIVE_REFERENCE_INVALID");
  }
  if(refs.size>150)fail("MANAGED_BINARY_FILE_LIMIT");
  return [...refs.values()];
}
export function nativePlacementRelativePath(ref:ZoeMediaPreviewReference):string {
  const ext=ref.path.split(".").at(-1);
  return `${ext==="mp4"?"videos":"images"}/${ref.assetId}-${ref.profileId}-${ref.sha256.slice(0,12)}.${ext}`;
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
  const total=nodes.reduce((sum,n)=>sum+(n.kind==="file"?(n.binary?.sizeBytes??Buffer.byteLength(n.content,"utf8")):0),0);
  if(total+input.variants.reduce((sum,v)=>sum+v.bytes.length,0)>8*1024*1024)fail("MANAGED_NATIVE_WORKSPACE_LIMIT");
  for(const ref of refs){
    const selected=supplied.get(ref.path);if(!selected)return fail("MANAGED_NATIVE_VARIANTS_INCOMPLETE");
    const asset=managedAssetFromVerifiedVariant({scope:input.scope,variant:selected.variant,bytes:selected.bytes});
    if(asset.variant?.sourceAssetId!==ref.assetId||asset.variant.profileId!==ref.profileId||asset.sha256!==ref.sha256)fail("MANAGED_NATIVE_REFERENCE_MISMATCH");
    const relative=nativePlacementRelativePath(ref),[directory,name]=relative.split("/") as [string,string];
    const publicId=folder(null,"public","public"),parentId=folder(publicId,directory,`public/${directory}`);
    const path=`public/${relative}`,id=stableId(input.scope,path);
    // Never overwrite any ordinary existing file; reuse is a future explicit operation.
    if(ids.has(id)||nodes.some(n=>n.parentId===parentId&&n.name.toLowerCase()===name.toLowerCase()))fail("MANAGED_NATIVE_PATH_CONFLICT");
    ids.add(id);
    nodes.push({id,kind:"file",name,parentId,content:"",createdAt:input.timestamp,updatedAt:input.timestamp,binary:{encoding:"base64",data:Buffer.from(selected.bytes).toString("base64"),mimeType:asset.mimeType,sizeBytes:asset.byteLength,checksum:`sha256:${asset.sha256}`}});
    bindings.push({nodeId:id,asset});paths.set(ref.path,relative);
  }
  const rewritten=nodes.map(n=>{
    if(n.kind!=="file"||n.binary)return n;
    const content=n.content.replace(literal,(_match:string,q:string,path:string)=>`${q}${paths.get(path)??fail("MANAGED_NATIVE_REFERENCE_INVALID")}${q}`);
    return content===n.content?n:{...n,content,updatedAt:input.timestamp};
  });
  if(rewritten.length>500)fail("MANAGED_BINARY_WORKSPACE_INVALID");
  return {workspace:{...input.workspace,nodes:rewritten},verifiedVariants:bindings};
}
