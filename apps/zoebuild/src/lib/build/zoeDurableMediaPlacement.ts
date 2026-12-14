import {isZoeReferencePlacementUsage,readZoeReferencePlacementReferences,assertZoeReferencePlacementReferences} from "./zoeVideoReferencePlacement";
import type {ZoeMediaPlacementReceipt} from "./zoeMediaPlacement";
import type {ZoeAgentCheckpointDraft} from "./zoeAgentCheckpointState";

/** A frozen receipt is a selection, not authority. Only exact native variant
 * identities are accepted; every execution and save must re-read owner bytes. */
export type DurablePlacementReceipt=ZoeMediaPlacementReceipt&Readonly<{usage:NonNullable<ZoeMediaPlacementReceipt["usage"]>;references:readonly string[]}>;
export function readDurablePlacementReceipt(value:unknown):DurablePlacementReceipt {
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("AGENT_MEDIA_PLACEMENT_INVALID");
  const v=value as Record<string,unknown>;
  if(Object.keys(v).sort().join(",")!=="assetId,checksum,path,references,usage"||typeof v.assetId!=="string"||!/^asset_[a-f0-9]{32}$/.test(v.assetId)||!isZoeReferencePlacementUsage(v.usage))throw Error("AGENT_MEDIA_PLACEMENT_INVALID");
  const refs=readZoeReferencePlacementReferences(v.assetId,v.usage,v.references);
  if(v.path!==refs[0]!.path||v.checksum!==`sha256:${refs[0]!.sha256}`)throw Error("AGENT_MEDIA_PLACEMENT_INVALID");
  return {assetId:v.assetId,path:refs[0]!.path,checksum:`sha256:${refs[0]!.sha256}`,usage:v.usage,references:refs.map(ref=>ref.path)};
}
export function sameDurablePlacementReceipt(a:unknown,b:unknown):boolean {
  try{return JSON.stringify(readDurablePlacementReceipt(a))===JSON.stringify(readDurablePlacementReceipt(b));}catch{return false;}
}
/** The caller supplies the canonical owner-scoped catalog read. No alternate
 * asset or variant may silently replace a retained selection. */
export async function revalidateDurablePlacement<T extends {receipt:ZoeMediaPlacementReceipt}>(value:unknown,read:(receipt:DurablePlacementReceipt)=>Promise<T>):Promise<T> {
  const frozen=readDurablePlacementReceipt(value);
  const current=await read(frozen);
  if(!sameDurablePlacementReceipt(frozen,current.receipt))throw Error("AGENT_MEDIA_PLACEMENT_CHANGED");
  return current;
}
export function assertDurablePlacementEdits(receipt:ZoeMediaPlacementReceipt,edits:readonly {content:string}[]) {
  const r=readDurablePlacementReceipt(receipt);
  assertZoeReferencePlacementReferences({nodes:edits.map(edit=>({kind:"file",content:edit.content}))},readZoeReferencePlacementReferences(r.assetId,r.usage,r.references));
}
export function assertDurablePlacementDraft(draft:ZoeAgentCheckpointDraft) {
  if(draft.placementReceipt===undefined)return;
  const r=readDurablePlacementReceipt(draft.placementReceipt);
  if((draft.funding!=="paid"&&draft.funding!=="free_generation")||draft.requestedPage!==null||draft.state.sourceScope||draft.state.mediaReuse||draft.state.mediaGeneration||draft.state.mediaOptimization||draft.state.shopifyDiscoveryBinding)throw Error("AGENT_MEDIA_PLACEMENT_INVALID");
  if(draft.state.phase==="proposal-ready")assertDurablePlacementEdits(r,draft.state.stagedEdits);
}
export function placementCheckpointRequestParts(draft:Pick<ZoeAgentCheckpointDraft,"userRequest"|"conversation"|"requestedPage"|"placementReceipt">):unknown[] {
  const parts:unknown[]=[draft.userRequest,draft.conversation,draft.requestedPage];
  if(draft.placementReceipt!==undefined)parts.push(readDurablePlacementReceipt(draft.placementReceipt));
  return parts;
}
