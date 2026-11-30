import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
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
export async function verifyZoeMediaPlacement(workspace:WorkspaceStateV2,receipt:ZoeMediaPlacementReceipt):Promise<void> {
  const checked=readZoeMediaPlacementReceipt(receipt,receipt.assetId);
  if(checked.usage){assertZoeReferencePlacementReferences(workspace,readZoeReferencePlacementReferences(checked.assetId,checked.usage,checked.references));return;}
  const matches=workspace.nodes.filter(node=>node.kind==="file" && pathOf(workspace.nodes,node.id)===checked.path);
  const node=matches[0];
  if(matches.length!==1 || node?.kind!=="file" || node.binary?.mimeType!=="image/png" || node.binary.checksum!==checked.checksum || node.binary.sizeBytes<1 || node.binary.sizeBytes>5*1024*1024 || node.binary.data.length!==4*Math.ceil(node.binary.sizeBytes/3))throw Error("MEDIA_PLACEMENT_SAVED_ASSET_MISMATCH");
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
