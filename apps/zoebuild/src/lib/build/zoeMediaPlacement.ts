import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import { ZOEBUILD_PROJECT_LIMITS } from "@zoeskoul/build-executor-contracts";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {hasExactZoeMediaSourceLiteral,nativePlacementRelativePath,type ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";
import {rewriteZoeNativeMediaLiterals} from "./zoeNativeMediaLiterals";
import {copyPrivatePngIntoApplication} from "../../components/builder/projectMediaApplicationImport";
import {assertZoeReferencePlacementReferences,readZoeReferencePlacementReferences,isZoeReferencePlacementUsage,type ZoeReferencePlacementUsage} from "./zoeVideoReferencePlacement";
export type ZoeMediaPlacementReceipt=Readonly<{assetId:string;path:string;checksum:string;usage?:ZoeReferencePlacementUsage;references?:readonly string[]}>;
export function zoeMediaPlacementPath(assetId:string):string {
  if(!/^asset_[a-f0-9]{32}$/.test(assetId))throw Error("MEDIA_PLACEMENT_ASSET_INVALID");
  return `public/images/${assetId}.png`;
}
export function assertZoeMediaPlacementReference(edits:readonly {content:string}[],assetId:string):void {
  const path=zoeMediaPlacementPath(assetId).slice("public/".length);
  if(!edits.some(edit=>edit.content.includes(path)))throw Error("MEDIA_PLACEMENT_REFERENCE_MISSING");
}
export function readZoeMediaPlacementReceipt(value:unknown,assetId:string):ZoeMediaPlacementReceipt {
  const v=value as Partial<ZoeMediaPlacementReceipt>|null;
  if(v && (v.usage!==undefined||v.references!==undefined)){
    if(v.assetId!==assetId||!isZoeReferencePlacementUsage(v.usage))throw Error("MEDIA_PLACEMENT_RECEIPT_INVALID");
    const refs=readZoeReferencePlacementReferences(assetId,v.usage,v.references);
    if(v.path!==refs[0]!.path||v.checksum!==`sha256:${refs[0]!.sha256}`)throw Error("MEDIA_PLACEMENT_RECEIPT_INVALID");
    return {assetId,path:v.path,checksum:v.checksum,usage:v.usage,references:refs.map(ref=>ref.path)};
  }
  if(!v || v.assetId!==assetId || v.path!==zoeMediaPlacementPath(assetId) || typeof v.checksum!=="string" || !/^sha256:[a-f0-9]{64}$/.test(v.checksum))throw Error("MEDIA_PLACEMENT_RECEIPT_INVALID");
  return {assetId,path:v.path,checksum:v.checksum};
}
async function verifySavedNativeMediaReference(workspace:WorkspaceStateV2,ref:ZoeMediaPreviewReference):Promise<void>{
  const relative=nativePlacementRelativePath(ref),path=`public/${relative}`;
  const referenced=workspace.nodes.some(n=>n.kind==="file"&&!n.binary&&hasExactZoeMediaSourceLiteral(n.content,relative));
  const matches=workspace.nodes.filter(n=>n.kind==="file"&&pathOf(workspace.nodes,n.id)===path);
  const node=matches[0];
  const mime=relative.endsWith(".mp4")?"video/mp4":relative.endsWith(".jpg")?"image/jpeg":"image/webp";
  if(!referenced||matches.length!==1||node?.kind!=="file"||node.binary?.mimeType!==mime||node.binary.checksum!==`sha256:${ref.sha256}`||node.binary.sizeBytes<1||node.binary.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes||node.binary.data.length!==4*Math.ceil(node.binary.sizeBytes/3))throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
  const bytes=Uint8Array.from(atob(node.binary.data),c=>c.charCodeAt(0));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
  if(bytes.length!==node.binary.sizeBytes||digest!==ref.sha256)throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
}
/** A trusted save may rewrite logical media literals to canonical public paths.
 * Recompute the only permitted transformation from the approved source and
 * verify every referenced native binary from the authoritative reloaded workspace.
 * The caller still performs the ordinary exact edited-file comparison. */
export async function verifyAppliedZoeNativeMediaEdits<T extends Readonly<{content:string}>>(workspace:WorkspaceStateV2,edits:readonly T[]):Promise<readonly T[]>{
  const refs=new Map<string,ZoeMediaPreviewReference>();
  const expected=edits.map(edit=>({...edit,content:rewriteZoeNativeMediaLiterals(edit.content,ref=>{refs.set(ref.path,ref);return nativePlacementRelativePath(ref);},()=>{throw Error("MEDIA_PLACEMENT_REFERENCE_INVALID");})}));
  for(const ref of refs.values())await verifySavedNativeMediaReference(workspace,ref);
  return expected;
}
export async function verifyZoeMediaPlacement(workspace:WorkspaceStateV2,receipt:ZoeMediaPlacementReceipt):Promise<void> {
  const checked=readZoeMediaPlacementReceipt(receipt,receipt.assetId);
  if(checked.usage){
    const refs=readZoeReferencePlacementReferences(checked.assetId,checked.usage,checked.references);
    try{assertZoeReferencePlacementReferences(workspace,refs);return;}catch{}
    // The same receipt also attests a native conversion of every exact ref.
    // Verify the reloaded canonical bytes, not just a filename or catalog ID.
    for(const ref of refs)await verifySavedNativeMediaReference(workspace,ref);
    return;
  }
  const matches=workspace.nodes.filter(node=>node.kind==="file" && pathOf(workspace.nodes,node.id)===checked.path);
  const node=matches[0];
  if(matches.length!==1 || node?.kind!=="file" || node.binary?.mimeType!=="image/png" || node.binary.checksum!==checked.checksum || node.binary.sizeBytes<1 || node.binary.sizeBytes>ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes || node.binary.data.length!==4*Math.ceil(node.binary.sizeBytes/3))throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
  const bytes=Uint8Array.from(atob(node.binary.data),c=>c.charCodeAt(0));
  if(bytes.length!==node.binary.sizeBytes)throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),n=>n.toString(16).padStart(2,"0")).join("");
  if(`sha256:${digest}`!==checked.checksum)throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
}

/** Pure stage from already verified owner-read bytes; never grants access or saves. */
export function stageVerifiedZoeMediaPlacement(input:Parameters<typeof copyPrivatePngIntoApplication>[0]):WorkspaceStateV2 {
  const {source,asset,base64,checksum}=input;
  const path=zoeMediaPlacementPath(asset.id);
  const occupied=source.nodes.filter(node=>node.id===`zoebuild_app_media_${asset.id}` || pathOf(source.nodes,node.id)===path);
  if(occupied.length){
    const n=occupied[0];
    if(occupied.length!==1 || n?.kind!=="file" || pathOf(source.nodes,n.id)!==path || n.binary?.mimeType!=="image/png" || n.binary.checksum!==checksum || n.binary.data!==base64 || n.binary.sizeBytes!==asset.byteLength)throw Error("MEDIA_PLACEMENT_PATH_CONFLICT");
    return source;
  }
  const next=copyPrivatePngIntoApplication({...input,replaceSelected:false});
  return {...source,nodes:next.nodes};
}
