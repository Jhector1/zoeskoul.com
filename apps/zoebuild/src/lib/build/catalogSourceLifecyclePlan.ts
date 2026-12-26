import {isDeepStrictEqual} from "node:util";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import type {ManagedBinaryAtomicCommit,ManagedBinaryCommittedRead} from "./managedBinaryCommit";
import {ManagedBinaryRevisionError,validateManagedBinaryRevision,type ManagedBinaryScope} from "./managedBinaryRevision";
import {managedSourceAssetIdentity} from "./managedSourceAssetLinks";
import {exactPathMap,projectVerifiedManagedBinaryWorkspace} from "./managedBinaryWorkspace";
import {parseBuildWorkspaceMutation} from "./buildWorkspaceMutation";

type Head=ManagedBinaryCommittedRead<WorkspaceStateV2>;
type Restore=Readonly<{assetId:string;record:Head;promotion?:{record:Head;replacementAssetId:string}}>;
const conflict=():never=>{throw new ManagedBinaryRevisionError("MANAGED_CATALOG_SOURCE_LIFECYCLE_CONFLICT");};
function verify(scope:ManagedBinaryScope,head:Head){
 return projectVerifiedManagedBinaryWorkspace({scope,sourceVersion:head.revision.sourceVersion,revision:head.revision,stored:head.snapshot});
}
/** Plan only from owner-authorized immutable manifests. Never infer an original
 * from a matching filename, checksum or variant ID. Preserve unrelated edits. */
export function planCatalogSourceLifecycle(scope:ManagedBinaryScope,head:Head,trashIds:ReadonlySet<string>,restores:readonly Restore[]):ManagedBinaryAtomicCommit<WorkspaceStateV2>{
 verify(scope,head);
 const baseVersion=head.revision.sourceVersion,sourceVersion=baseVersion+1;
 const before=head.snapshot.workspace;
 const removed=new Set(head.revision.bindings.filter(b=>trashIds.has(managedSourceAssetIdentity(b).assetId)).map(b=>b.nodeId));
 const bindings=head.revision.bindings.filter(b=>!removed.has(b.nodeId));
 const nodes=before.nodes.filter(n=>!removed.has(n.id));
 const byId=new Map(nodes.map(n=>[n.id,n]));
 if(removed.has(before.entryFileId))return conflict();
 for(const {assetId,record,promotion} of restores){
  if(trashIds.has(assetId)||record.revision.sourceVersion>=baseVersion)return conflict();
  verify(scope,record);
  const historical=record.snapshot.workspace.nodes,oldById=new Map(historical.map(n=>[n.id,n]));
  const oldPaths=exactPathMap(historical);
  const selected=record.revision.bindings.filter(b=>managedSourceAssetIdentity(b).assetId===assetId);
  if(!selected.length)return conflict();
  if(promotion){
   if(promotion.record.revision.sourceVersion!==record.revision.sourceVersion+1)return conflict();
   verify(scope,promotion.record);
  }
  for(const binding of selected){
   const old=oldById.get(binding.nodeId);if(!old||old.kind!=="file")return conflict();
   // Recreate missing historical ancestor folders, but never replace a newer
   // node or silently restore into a renamed/moved folder.
   const ensureParent=(id:string|null):void=>{
    if(id===null)return;
    const ancestor=oldById.get(id);if(!ancestor||ancestor.kind!=="folder")return conflict();
    ensureParent(ancestor.parentId);
    const existing=byId.get(id);
    if(existing){if(existing.kind!=="folder"||existing.name!==ancestor.name||existing.parentId!==ancestor.parentId)return conflict();return;}
    if(nodes.some(n=>n.parentId===ancestor.parentId&&n.name.toLocaleLowerCase("en-US")===ancestor.name.toLocaleLowerCase("en-US")))return conflict();
    nodes.push(ancestor);byId.set(id,ancestor);
   };
   ensureParent(old.parentId);
   // A replacement left the paths occupied. Only reverse the exact successor
   // bindings, never a later replacement, rename, removal or edited node.
   if(promotion){
    const successor=promotion.record.revision.bindings.find(b=>b.nodeId===old.id);
    const current=bindings.findIndex(b=>b.nodeId===old.id);
    const promotedNode=promotion.record.snapshot.workspace.nodes.find(n=>n.id===old.id);
    if(!successor||current<0||!promotedNode||successor.path!==binding.path||
       managedSourceAssetIdentity(successor).assetId!==promotion.replacementAssetId||
       successor.variant?.profileId!==binding.variant?.profileId||successor.mimeType!==binding.mimeType||
       !isDeepStrictEqual(bindings[current],successor)||!isDeepStrictEqual(byId.get(old.id),promotedNode))return conflict();
    bindings[current]=binding;
    continue;
   }
   if(byId.has(old.id)||nodes.some(n=>n.parentId===old.parentId&&n.name.toLocaleLowerCase("en-US")===old.name.toLocaleLowerCase("en-US"))||oldPaths.get(old.id)!==binding.path)return conflict();
   nodes.push(old);byId.set(old.id,old);bindings.push(binding);
  }
 }
 const fileIds=new Set(nodes.filter(n=>n.kind==="file").map(n=>n.id));
 const openTabs=before.openTabs.filter(id=>fileIds.has(id));
 const activeFileId=fileIds.has(before.activeFileId)?before.activeFileId:openTabs[0]??before.entryFileId;
 if(!openTabs.includes(activeFileId))openTabs.unshift(activeFileId);
 const workspace={...before,nodes,openTabs,activeFileId,expanded:before.expanded.filter(id=>byId.has(id))};
 const revision=validateManagedBinaryRevision({...scope,sourceVersion,bindings},scope,sourceVersion);
 const snapshot={format:"zoebuild-r2-binary-snapshot-v1" as const,sourceVersion,workspace};
 const projection=projectVerifiedManagedBinaryWorkspace({scope,sourceVersion,revision,stored:snapshot});
 parseBuildWorkspaceMutation(workspace,new Map(projection.references.map(r=>[r.nodeId,r])));
 return {scope,expectedBaseVersion:baseVersion,sourceVersion,revision,snapshot};
}
