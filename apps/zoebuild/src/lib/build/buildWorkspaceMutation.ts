import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { invalidZoeReactPageSource } from "./zoeReactPageGraphValidation";
import {
  type IdeWorkspacePolicy,
  type WorkspaceBinaryReferences,
  validateWorkspaceState,
} from "@zoeskoul/learner-workspace/lib/ide/workspacePolicy";
import { getIdeProductWorkspaceConfig } from "@zoeskoul/learner-workspace/lib/ide/ideProductConfig";
import {
  WORKSPACE_DENIED_PATH_SEGMENTS,
  isSafeWorkspaceRelativePath,
  resolveWorkspaceFileCapability,
} from "@zoeskoul/code-contracts";

export const BUILD_SOURCE_WORKSPACE_POLICY: IdeWorkspacePolicy = {
  ...getIdeProductWorkspaceConfig("zoebuild").multiFile,
};

export class BuildWorkspaceMutationError extends Error {
  readonly code = "BUILD_WORKSPACE_INVALID" as const;

  constructor(readonly issues: readonly string[]) {
    super(
      issues.length
        ? issues.join(" ")
        : "Invalid ZoeBuild workspace payload.",
    );
    this.name = "BuildWorkspaceMutationError";
  }
}

type RawNode = Record<string, unknown>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pathSegmentIssue(name: unknown): string | null {
  if (typeof name !== "string") return "Workspace node name must be a string.";
  if (!name || name !== name.trim()) {
    return "Workspace node names must be non-empty and trimmed.";
  }
  if (
    name === "." ||
    name === ".." ||
    name.includes("/") ||
    name.includes("\\") ||
    name.includes("\0")
  ) {
    return `Unsafe workspace node name: ${JSON.stringify(name)}.`;
  }
  return null;
}

function validateParentGraph(nodes: RawNode[]): string[] {
  if (nodes.length > BUILD_SOURCE_WORKSPACE_POLICY.maxNodes) {
    return [
      `Workspace limit reached: max ${BUILD_SOURCE_WORKSPACE_POLICY.maxNodes} nodes.`,
    ];
  }

  const byId = new Map<string, RawNode>();
  const siblingKeys = new Set<string>();

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const id = typeof node.id === "string" ? node.id : "";
    if (!id) return [`Workspace node ${index} is missing a valid id.`];
    if (byId.has(id)) return [`Workspace node id "${id}" is duplicated.`];

    const nameIssue = pathSegmentIssue(node.name);
    if (nameIssue) return [nameIssue];

    const parentId =
      node.parentId == null
        ? null
        : typeof node.parentId === "string"
          ? node.parentId
          : "__invalid_parent__";

    if (parentId === "__invalid_parent__") {
      return [`Workspace node "${id}" has an invalid parentId.`];
    }

    const siblingKey = `${parentId ?? "<root>"}\u001f${String(node.name).toLocaleLowerCase()}`;
    if (siblingKeys.has(siblingKey)) {
      return [
        `Workspace siblings may not share the same name: ${String(node.name)}.`,
      ];
    }
    siblingKeys.add(siblingKey);
    byId.set(id, node);
  }

  const visiting = new Set<string>();
  const complete = new Map<string, number>();
  const maxDepth = BUILD_SOURCE_WORKSPACE_POLICY.maxDepth;
  const depthIssue = `Workspace limit reached: max depth ${maxDepth}.`;

  const visit = (id: string): string | null => {
    if (complete.has(id)) return null;
    if (visiting.has(id)) {
      return `Workspace parent cycle detected at node "${id}".`;
    }

    const node = byId.get(id);
    if (!node) return null;

    // Bound recursion before descending, even for a malicious reversed chain.
    if (visiting.size >= maxDepth) return depthIssue;
    visiting.add(id);
    let depth = 1;
    const parentId =
      typeof node.parentId === "string" ? node.parentId : null;

    if (parentId) {
      const parent = byId.get(parentId);
      if (!parent) {
        return `Workspace node "${id}" references a missing parent.`;
      }
      if (parent.kind !== "folder") {
        return `Workspace node "${id}" parent must be a folder.`;
      }

      const issue = visit(parentId);
      if (issue) return issue;
      depth += complete.get(parentId) ?? 0;
    }

    if (depth > maxDepth) return depthIssue;
    visiting.delete(id);
    complete.set(id, depth);
    return null;
  };

  for (const id of byId.keys()) {
    const issue = visit(id);
    if (issue) return [issue];
  }

  return [];
}

function buildNodePaths(nodes: RawNode[]): Map<string, string> {
  const byId = new Map<string, RawNode>();
  for (const node of nodes) {
    if (typeof node.id === "string") byId.set(node.id, node);
  }

  const memo = new Map<string, string>();

  const pathOf = (id: string): string => {
    const cached = memo.get(id);
    if (cached) return cached;

    const node = byId.get(id);
    if (!node) return "";

    const name = String(node.name);
    const parentId =
      typeof node.parentId === "string" ? node.parentId : null;
    const path = parentId ? `${pathOf(parentId)}/${name}` : name;
    memo.set(id, path);
    return path;
  };

  for (const id of byId.keys()) pathOf(id);
  return memo;
}

function validateFullPaths(nodes: RawNode[]): string[] {
  const paths = buildNodePaths(nodes);
  const denied = new Set(
    WORKSPACE_DENIED_PATH_SEGMENTS.map((value) => value.toLocaleLowerCase()),
  );

  for (const node of nodes) {
    const id = String(node.id ?? "");
    const path = paths.get(id) ?? "";
    if (!isSafeWorkspaceRelativePath(path)) {
      return [`Unsafe workspace path: ${path || id}.`];
    }

    const segments = path.split("/").map((part) => part.toLocaleLowerCase());
    if (segments.some((segment) => denied.has(segment))) {
      return [`Workspace control path is not allowed: ${path}.`];
    }

    if (node.kind === "file" && !resolveWorkspaceFileCapability(path)) {
      return [`Unsupported or unsafe workspace file path: ${path}.`];
    }
  }

  return [];
}

/** Explicit replacement keeps the existing source identity and uses the same
 * workspace validator as the server save. Never creates or overwrites a binary. */
export function replaceSelectedApplicationTextFile(workspace:WorkspaceStateV2,nodeId:string,bytes:Uint8Array,timestamp:number,references?:WorkspaceBinaryReferences):WorkspaceStateV2 {
  const target=workspace.nodes.find(node=>node.id===nodeId);
  if(target?.kind!=="file"||target.binary||references?.has(nodeId)||workspace.activeFileId!==nodeId||
      resolveWorkspaceFileCapability(target.name)?.storage!=="text")
    throw new BuildWorkspaceMutationError(["Select a supported text source file before replacing it."]);
  if(bytes.byteLength>BUILD_SOURCE_WORKSPACE_POLICY.maxFileContentBytes)
    throw new BuildWorkspaceMutationError(["Replacement exceeds the source text-file size limit."]);
  let content:string;
  try{content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{
    throw new BuildWorkspaceMutationError(["Replacement is not valid UTF-8."]);
  }
  if(content.includes("\0")||new TextEncoder().encode(content).byteLength!==bytes.byteLength)
    throw new BuildWorkspaceMutationError(["Replacement contains unsupported text bytes."]);
  if(!Number.isSafeInteger(timestamp)||timestamp<0)throw new BuildWorkspaceMutationError(["Invalid edit timestamp."]);
  return parseBuildWorkspaceMutation({...workspace,nodes:workspace.nodes.map(node=>node.id===nodeId?{...target,content,updatedAt:timestamp}:node)},references);
}

/** Reference-aware callers must retain the trusted descriptor map through commit. */
export function parseBuildWorkspaceMutation(value:unknown,references?:WorkspaceBinaryReferences):WorkspaceStateV2 {
  assertBuildWorkspaceShape(value,references);
  return value as WorkspaceStateV2;
}

/** For an already owner-scoped immutable manifest only. Does not return a
 * canonical WorkspaceStateV2: consumers must keep the references attached. */
export function assertBuildWorkspaceShape(value:unknown,references?:WorkspaceBinaryReferences):void {
  const workspace = asRecord(value);
  if (!workspace) {
    throw new BuildWorkspaceMutationError(["Workspace must be an object."]);
  }

  if (!Array.isArray(workspace.nodes)) {
    throw new BuildWorkspaceMutationError([
      "Workspace nodes must be an array.",
    ]);
  }

  const nodes = workspace.nodes
    .map((node) => asRecord(node))
    .filter((node): node is RawNode => Boolean(node));

  if (nodes.length !== workspace.nodes.length) {
    throw new BuildWorkspaceMutationError([
      "Every workspace node must be an object.",
    ]);
  }

  const graphIssues = validateParentGraph(nodes);
  if (graphIssues.length) {
    throw new BuildWorkspaceMutationError(graphIssues);
  }

  const pathIssues = validateFullPaths(nodes);
  if (pathIssues.length) {
    throw new BuildWorkspaceMutationError(pathIssues);
  }

  // Manual source saves and AI-approved edits share the same route graph guard.
  // Reject a page importing itself or accidentally containing the generated router.
  const mappedPaths = buildNodePaths(nodes);
  for (const node of nodes) {
    if (node.kind !== "file" || typeof node.content !== "string") continue;
    const filePath = mappedPaths.get(String(node.id)) ?? "";
    const issue = invalidZoeReactPageSource(filePath,node.content);
    if (issue) throw new BuildWorkspaceMutationError([issue]);
  }

  const sharedIssues = validateWorkspaceState(
    workspace,
    BUILD_SOURCE_WORKSPACE_POLICY,
    references,
  );
  if (sharedIssues.length) {
    throw new BuildWorkspaceMutationError(sharedIssues);
  }

  if (
    typeof workspace.leftPct !== "number" ||
    !Number.isFinite(workspace.leftPct) ||
    workspace.leftPct < 0 ||
    workspace.leftPct > 100
  ) {
    throw new BuildWorkspaceMutationError([
      "Workspace leftPct must be a finite percentage between 0 and 100.",
    ]);
  }

}
