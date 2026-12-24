import { canonicalRegisteredFullStackManifest } from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { applyZoeEditsToWorkspace, listZoeEditableFiles, previewZoeEdits, sha256,
  validateZoeEdits, ZoeEditInputError, type ZoeSourceEditProposal } from "./zoeTargetedSourceEdit";
import { isTanstackSourceWorkspace, isTanstackCreatableSource, tanstackPageUrl, tanstackLiteralPageSourcePath, type TanstackSourceScope } from "./zoeTanstackSourcePolicy";

/** Only literal public routes are selected by the model; the server resolves real files. */

export function resolveTanstackRequestedPage(workspace: WorkspaceStateV2, url: string): Readonly<{
  path: string; url: string; exists: boolean;
}> {
  const candidate = tanstackLiteralPageSourcePath(url);
  if (candidate === null) {
    throw new ZoeEditInputError("BUILD_EDIT_PAGE_UNSUPPORTED", "Only literal public TanStack page routes may be edited.");
  }
  const editable = listZoeEditableFiles(workspace, null);
  const matches = editable.filter(f => tanstackPageUrl(f.path) === url);
  if (matches.length > 1) {
    throw new ZoeEditInputError("BUILD_EDIT_PAGE_AMBIGUOUS", "Multiple page files claim the same public route.");
  }
  if (matches.length === 1) return {path: matches[0]!.path, url, exists: true};
  // Do not permit creation over a private, server-only, or otherwise non-editable file.
  const occupied = workspace.nodes.some(node => node.kind === "file" &&
    pathOf(workspace.nodes, node.id) === candidate);
  if (occupied) {
    throw new ZoeEditInputError("BUILD_EDIT_PAGE_UNSUPPORTED", "The target path is already in use.");
  }
  return {path: candidate, url, exists: false};
}

/** A semantic URL is only a hard route-creation target when creation was
 * explicitly requested. Ordinary edits may refer to sections rendered by an
 * existing route or component. Keep the original request for source inspection;
 * never invent a required file from a guessed URL. Explicit creation still
 * passes the unchanged reviewed-proposal route guard. */
export function resolveTanstackIntentPagePath(workspace: WorkspaceStateV2, url: string, createPage: boolean): string {
  if (url === "none") return url;
  const target = resolveTanstackRequestedPage(workspace, url);
  return target.exists || createPage ? url : "none";
}

export type TanstackDraftEdit = Readonly<{path: string; content: string; create: boolean}>;

/**
 * Authoritative assembly of an agent proposal. The model never supplies hashes,
 * target permissions, project files, source version, or build evidence.
 * This does not save source and must not be used as a substitute for Runner build verification.
 */
export function prepareTanstackReviewedEdit(input: Readonly<{
  workspace: WorkspaceStateV2;
  baseVersion: number;
  summary: string;
  drafts: readonly TanstackDraftEdit[];
  fullyInspectedPaths: readonly string[];
  requestedPage?: string | null;
  /** Internal draft assembly only; ordinary reviewed apply never supplies it. */
  sourceScope?:TanstackSourceScope;
}>): ZoeSourceEditProposal {
  const { workspace, drafts, baseVersion } = input;
  if (!Number.isSafeInteger(baseVersion) || baseVersion < 0 || !Array.isArray(drafts) || drafts.length === 0) {
    throw new ZoeEditInputError("BUILD_EDIT_INVALID", "A current source version and at least one change are required.");
  }
  const paths = new Set(workspace.nodes.filter(n => n.kind === "file")
    .map(n => pathOf(workspace.nodes, n.id)));
  if (!isTanstackSourceWorkspace(paths)) {
    throw new ZoeEditInputError("BUILD_EDIT_STACK_UNSUPPORTED", "Only TanStack Start source is supported.");
  }
  const existing = new Map(listZoeEditableFiles(workspace, null, input.sourceScope).map(f => [f.path, f.content] as const));
  const inspected = new Set(input.fullyInspectedPaths);
  if (![...inspected].some(p => existing.has(p))) {
    throw new ZoeEditInputError("BUILD_EDIT_INSPECTION_REQUIRED", "Inspect authorized source before proposing changes.");
  }
  const target = input.requestedPage == null ? null : resolveTanstackRequestedPage(workspace, input.requestedPage);
  const edits = drafts.map(draft => {
    if (!draft || typeof draft.path !== "string" || typeof draft.content !== "string" ||
        typeof draft.create !== "boolean") {
      throw new ZoeEditInputError("BUILD_EDIT_INVALID", "Invalid proposed file change.");
    }
    // The model's create flag describes intent, not filesystem authority.
    // Resolve the operation against the frozen owned source, including files
    // excluded from editable source. Never turn a protected collision into a create.
    const create = !paths.has(draft.path);
    if (create) {
      if (!isTanstackCreatableSource(draft.path, draft.content, input.sourceScope)) {
        throw new ZoeEditInputError("BUILD_TANSTACK_SOURCE_UNSAFE", "New files must be safe presentation source.");
      }
    } else {
      if (!existing.has(draft.path)) {
        throw new ZoeEditInputError("BUILD_TANSTACK_SOURCE_UNSAFE", "The existing target is not editable source.");
      }
      if (!inspected.has(draft.path)) {
        throw new ZoeEditInputError("BUILD_EDIT_INSPECTION_REQUIRED", "Every changed existing file must be fully inspected.");
      }
    }
    return {path: draft.path, content: draft.content, beforeSha256: sha256(
      create ? "" : existing.get(draft.path) ?? ""), ...(create ? {create: true as const} : {})};
  });
  const checked = validateZoeEdits(workspace, edits, input.sourceScope).map(edit=>{
    // The exact generated profile is normalized at the existing reviewed
    // candidate boundary, before all candidate digests and signed locks.
    // Never rewrite saved source or replace a custom dependency choice.
    if(input.sourceScope!=="standalone-draft"||edit.path!=="package.json")return edit;
    const canonical=canonicalRegisteredFullStackManifest(edit.content);
    return canonical!==null&&canonical!==existing.get(edit.path)?{...edit,content:canonical}:edit;
  });
  if (target && !checked.some(e => e.path === target.path && Boolean(e.create) === !target.exists)) {
    throw new ZoeEditInputError("BUILD_EDIT_PAGE_NOT_CREATED", "The requested page must be included in the reviewed changes.");
  }
  // Full workspace policy is checked in memory. No persistence, build, or preview is performed.
  applyZoeEditsToWorkspace(workspace, checked, input.sourceScope);
  const summary = input.summary.trim() || "Proposed TanStack source changes";
  return previewZoeEdits(baseVersion, workspace,
    `${summary} Production build and browser rendering are not verified.`, checked);
}

/** Reject retired stacks. TanStack proposal POST and verified reviewed PATCH
 * now each own their execution-specific gate; an inactive verifier is never a
 * reason to charge AI credits or save a source change. */
export function zoeTanstackEditRuntimeGate(stackId: string | null): Readonly<{
  code: string; message: string; status: number;
}> | null {
  if (stackId === "tanstack-start-v1") return null;
  return {code:"BUILD_EDIT_STACK_UNSUPPORTED",status:422,
    message:"This project is not registered as TanStack Start. No AI request was executed or source changed."};
}
