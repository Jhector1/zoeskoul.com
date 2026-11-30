import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";

/** Never let retired private-library projection nodes become real app source. */
const PRIVATE_MEDIA_PREFIX="__zoebuild_private_media_v1__";
export function hasRetiredPrivateMediaProjection(workspace:WorkspaceStateV2):boolean {
  const reserved=(id:string|null|undefined)=>typeof id==="string" && id.startsWith(PRIVATE_MEDIA_PREFIX);
  return workspace.nodes.some(node=>reserved(node.id)||reserved(node.parentId)) ||
    reserved(workspace.activeFileId) || reserved(workspace.entryFileId) ||
    workspace.openTabs.some(reserved) || workspace.expanded.some(reserved);
}
