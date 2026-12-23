import type {WorkspaceBinaryReferences} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { exportWorkspaceEntries, createWorkspacePathResolver } from "@zoeskoul/learner-workspace/ide/fsTree";
import { workspaceSyncEntriesEqual } from "@zoeskoul/learner-workspace/lib/projects/workspaceSyncEntries";

/**
 * Source-only comparison: focus, tabs, node timestamps and other editor metadata
 * must not create a phantom unsaved-change warning. All source file contents,
 * binary entries and even empty directory paths remain write-sensitive.
 * Reuse the established live-preview source equality rather than duplicating it.
 */
export function hasUnsavedZoeWorkspaceSource(
  saved: WorkspaceStateV2,
  current: WorkspaceStateV2,
  references?:WorkspaceBinaryReferences,
): boolean {
  const projection=(workspace:WorkspaceStateV2)=>{
    const resolve=createWorkspacePathResolver(workspace.nodes);
    const retained=workspace.nodes.flatMap(node=>{
      const ref=references?.get(node.id);
      return node.kind==="file"&&!node.binary&&ref?[[resolve(node.id),node.id,ref.mimeType,ref.sizeBytes,ref.checksum,node.content]]:[];
    }).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    const inline=workspace.nodes.filter(node=>!(node.kind==="file"&&!node.binary&&references?.has(node.id)));
    return {retained,inline};
  };
  const aProjection=projection(saved),bProjection=projection(current);
  if(JSON.stringify(aProjection.retained)!==JSON.stringify(bProjection.retained))return true;
  try {
    if (!workspaceSyncEntriesEqual(exportWorkspaceEntries(aProjection.inline),exportWorkspaceEntries(bProjection.inline))) return true;
  } catch { return true; } // an incomplete reference projection is never considered clean

  const folderPaths = (workspace: WorkspaceStateV2): string[] => {
    const resolvePath=createWorkspacePathResolver(workspace.nodes);
    return workspace.nodes.filter(node=>node.kind==="folder").map(node=>resolvePath(node.id)).sort();
  };
  const a = folderPaths(saved);
  const b = folderPaths(current);
  return a.length !== b.length || a.some((path, index) => path !== b[index]);
}
