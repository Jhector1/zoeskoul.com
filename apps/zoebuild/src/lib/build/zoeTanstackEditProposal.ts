import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";
import { canonicalRegisteredFullStackManifest } from "@zoeskoul/build-preparation";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";
import { posix } from "node:path";
import { applyZoeEditsToWorkspace, listZoeEditableFiles, previewZoeEdits, sha256,
  validateZoeEdits, ZoeEditInputError, type ZoeSourceEditProposal } from "./zoeTargetedSourceEdit";
import { isTanstackSourceWorkspace, isTanstackCreatableSource, tanstackPageUrl, tanstackLiteralPageSourcePath, type TanstackSourceScope } from "./zoeTanstackSourcePolicy";
import { sourceImports } from "./zoeProjectFileTools";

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

const LOCAL_MODULE_EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".css", ".json"] as const;
const LOCAL_MODULE_INDEX = ["index.tsx", "index.ts", "index.jsx", "index.js"] as const;

/** Resolve a project-local import specifier against the frozen workspace only.
 * External packages, unsupported paths and query-only virtual modules are not
 * part of the editable source dependency graph. */
function resolveTanstackLocalImport(from: string, specifier: string, available: ReadonlySet<string>): string | null {
  if (!specifier.startsWith("./") && !specifier.startsWith("../") && !specifier.startsWith("@/")) return null;
  const pathOnly = specifier.split(/[?#]/, 1)[0] ?? "";
  if (!pathOnly) return null;
  const base = specifier.startsWith("@/")
    ? posix.normalize("src/" + pathOnly.slice(2))
    : posix.normalize(posix.join(posix.dirname(from), pathOnly));
  if (!base.startsWith("src/") || base.includes("/node_modules/")) return null;
  if (available.has(base)) return base;
  for (const extension of LOCAL_MODULE_EXTENSIONS) {
    if (available.has(base + extension)) return base + extension;
  }
  for (const index of LOCAL_MODULE_INDEX) {
    if (available.has(base + "/" + index)) return base + "/" + index;
  }
  return null;
}

/** The reviewed dependency closure of an existing page: its own imported
 * components/stylesheets plus the shared root layout (`src/routes/__root.tsx`)
 * and its transitive imports. Existing-page edits may change any of these
 * without also rewriting the route file itself. New-page creation does not use
 * this closure and still requires the exact route file. */
export function tanstackExistingPageScope(workspace: WorkspaceStateV2, routePath: string): ReadonlySet<string> {
  const sources = new Map<string, string>();
  for (const node of workspace.nodes) {
    if (node.kind !== "file" || node.binary || typeof node.content !== "string") continue;
    const path = pathOf(workspace.nodes, node.id);
    if (path) sources.set(path, node.content);
  }
  const available = new Set(sources.keys());
  const closure = new Set<string>();
  const pending: string[] = [];
  for (const root of [routePath, "src/routes/__root.tsx"]) {
    if (available.has(root) && !closure.has(root)) { closure.add(root); pending.push(root); }
  }
  while (pending.length) {
    const current = pending.pop()!;
    for (const specifier of sourceImports(sources.get(current) ?? "")) {
      const target = resolveTanstackLocalImport(current, specifier, available);
      if (target && !closure.has(target)) { closure.add(target); pending.push(target); }
    }
  }
  return closure;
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
  /** Server result for these edits, informational only. Save rebinds the exact snapshot. */
  verification?:TanstackCandidateBuildVerification;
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
  if (target) {
    // A NEW page must still be created exactly. An EXISTING page may be changed
    // directly or through its imported components, stylesheets and the shared
    // root layout, without rewriting the route file itself.
    const satisfied = target.exists
      ? (() => { const scope = tanstackExistingPageScope(workspace, target.path);
                 return checked.some(e => !e.create && scope.has(e.path)); })()
      : checked.some(e => e.path === target.path && e.create === true);
    if (!satisfied) {
      throw new ZoeEditInputError("BUILD_EDIT_PAGE_NOT_CREATED", "The requested page must be included in the reviewed changes.");
    }
  }
  // Full workspace policy is checked in memory. No persistence, build, or preview is performed.
  applyZoeEditsToWorkspace(workspace, checked, input.sourceScope);
  const summary = input.summary.trim() || "Proposed TanStack source changes";
  const verified=input.verification;
  if(!verified || verified.state!=="passed" || verified.reason!=="runner-passed" || verified.sourceVersion!==baseVersion)
    return previewZoeEdits(baseVersion, workspace,
      `${summary} Production build and browser rendering are not verified.`, checked);
  const verifiedMessage=verified.outcome==="saved-with-warnings"
    ? "Build and required runtime checks passed. Browser verification is incomplete. Review warnings before publishing."
    : verified?.runtimeSmoke?.state==="passed" && verified.runtimeSmoke.functionalVerification
    ? `Isolated candidate build, HTTP runtime, browser smoke and ${verified.runtimeSmoke.functionalVerification.stepsPassed} selected functional steps passed. Other interactions are not verified.`
    : verified?.browser==="smoke-passed"
    ? "Isolated candidate build, HTTP runtime and home-page browser smoke passed. Functional interactions are not verified."
    : verified?.runtimeSmoke?.state==="passed"
    ? "Isolated candidate build and HTTP runtime smoke passed. Browser behavior is not verified."
    : "Isolated candidate build passed. Browser behavior is not verified.";
  // Reserve space for the server result even when the model supplied a long summary.
  return {...previewZoeEdits(baseVersion,workspace,`${summary.slice(0,599-verifiedMessage.length)} ${verifiedMessage}`,checked),
    buildVerification:{state:"passed",...(verified.outcome?{outcome:verified.outcome}:{}),sourceVersion:verified.sourceVersion,snapshotSha256:verified.snapshotSha256,
      artifactSha256:verified.artifactSha256,reason:verified.reason,message:verifiedMessage,browser:verified.browser}};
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
