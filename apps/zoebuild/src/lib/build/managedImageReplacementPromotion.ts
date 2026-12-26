/** Trusted server-only replacement transaction contract. Not a browser payload. */
import {isDeepStrictEqual} from "node:util";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryRevision,type ManagedBinaryScope} from "./managedBinaryRevision";
import {replacementMediaKind} from "./managedImageReplacementCommand";
import {indexManagedSourceAssets,managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {readManagedImageReplacementBindings} from "./managedBinaryNativePlacement";
import type {FileOrganization} from "./projectFileOrganizationContract";

export type ManagedReplacementAsset = Readonly<FileOrganization & {id:string;sha256:string;mimeType:string;updatedAt:string;originalFileName:string|null;native?:true}>;
export type ManagedImageReplacementPromotion = Readonly<{operationId:string;source:ManagedReplacementAsset;replacement:ManagedReplacementAsset;verificationScope?:"media-only"|"runtime";execution?:import("./managedImageReplacementJournal").ImageReplacementExecution}>;
const fail=(code:string):never=>{throw new ManagedBinaryRevisionError(code);};

/** The stripped snapshot must be identical except for timestamps of the exact
 * linked nodes. The manifest must change ALL and ONLY those bindings. */
export function assertManagedImageReplacementDelta(input:Readonly<{scope:ManagedBinaryScope;baseVersion:number;previous:ManagedBinaryRevision;next:ManagedBinaryRevision;before:WorkspaceStateV2;after:WorkspaceStateV2;promotion:ManagedImageReplacementPromotion}>):void {
 const {scope,baseVersion,previous,before,after,promotion}=input;
 const {source,replacement,operationId}=promotion;
 if(!/^[A-Za-z0-9_-]{4,128}$/.test(operationId)||!/^asset_[a-f0-9]{32}$/.test(source.id)||!/^asset_[a-f0-9]{32}$/.test(replacement.id)||source.id===replacement.id||!/^([a-f0-9]{64})$/.test(source.sha256)||!/^([a-f0-9]{64})$/.test(replacement.sha256)||source.sha256===replacement.sha256||source.mimeType!==replacement.mimeType||!replacementMediaKind(source.mimeType))return fail("MANAGED_REPLACEMENT_PROMOTION_INVALID");
 const old=validateManagedBinaryRevision(previous,scope,baseVersion),next=validateManagedBinaryRevision(input.next,scope,baseVersion+1);
 const linked=readManagedImageReplacementBindings({scope,previous:old,baseVersion,sourceAssetId:source.id});
 if(linked.some(b=>managedSourceAssetIdentity(b).sha256!==source.sha256)||old.bindings.some(b=>managedSourceAssetIdentity(b).assetId===replacement.id)||replacement.native)return fail("MANAGED_REPLACEMENT_PROMOTION_ASSET_CHANGED");
 const linkedIds=new Set(linked.map(b=>b.nodeId)),byId=new Map(next.bindings.map(b=>[b.nodeId,b]));
 if(next.bindings.length!==old.bindings.length)return fail("MANAGED_REPLACEMENT_PROMOTION_DELTA_INVALID");
 for(const prior of old.bindings){
  const changed=byId.get(prior.nodeId);
  if(!changed)return fail("MANAGED_REPLACEMENT_PROMOTION_DELTA_INVALID");
  if(!linkedIds.has(prior.nodeId)){
   if(!isDeepStrictEqual(prior,changed))return fail("MANAGED_REPLACEMENT_PROMOTION_DELTA_INVALID");
  }else if(changed.path!==prior.path||changed.mimeType!==prior.mimeType||managedSourceAssetIdentity(changed).assetId!==replacement.id||managedSourceAssetIdentity(changed).sha256!==replacement.sha256||changed.variant?.profileId!==prior.variant?.profileId){
   return fail("MANAGED_REPLACEMENT_PROMOTION_DELTA_INVALID");
  }
 }
 const normalized={...after,nodes:after.nodes.map(n=>{
  if(!linkedIds.has(n.id))return n;
  const prior=before.nodes.find(p=>p.id===n.id);
  if(!prior||n.kind!=="file"||prior.kind!=="file"||n.binary!==undefined||prior.binary!==undefined||!Number.isSafeInteger(n.updatedAt)||n.updatedAt<prior.updatedAt)return fail("MANAGED_REPLACEMENT_PROMOTION_WORKSPACE_CHANGED");
  return {...n,updatedAt:prior.updatedAt};
 })};
 if(!isDeepStrictEqual(before,normalized))return fail("MANAGED_REPLACEMENT_PROMOTION_WORKSPACE_CHANGED");
}
