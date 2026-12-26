import { ZOE_EDIT_MAX_FILES, ZOE_PRESENTATION_AUTO_APPLY_MAX_FILES } from "./zoeSourceEditLimits";
import { isTanstackEditableSource } from "./zoeTanstackSourcePolicy";

/** Client opt-in is not an authorization boundary. Server validates exact owner source. */
type Candidate = Readonly<{
  baseVersion: number;
  edits: readonly Readonly<{path: string; create?: true; beforeSha256: string; content: string; beforePreview?:string}>[];
  buildVerification?: Readonly<{outcome?:import("@zoeskoul/build-executor-contracts").SourceVerificationOutcome;state: "passed" | "failed" | "not-run"; sourceVersion: number;
    snapshotSha256?:string|null; artifactSha256?:string|null; browser?:"not-run"|"smoke-passed"|"smoke-failed"}>;
}>;
type AutoApplyInput = Readonly<{
  enabled: boolean; fresh: boolean; stackId: string | null;
  sourceVersion: number; chatSourceVersion: number | undefined; dirty: boolean;
  proposal: Candidate;
}>;
function existingEdit(edit: Candidate["edits"][number] | undefined): boolean {
  return Boolean(edit && edit.create === undefined && typeof edit.beforeSha256 === "string" && /^[a-f0-9]{64}$/.test(edit.beforeSha256) &&
    typeof edit.content === "string" && edit.content.trim().length > 0);
}
/** Existing stylesheet policy remains available for the previous rollout. */
export function isSingleExistingZoeStylesheetEdit(edits: Candidate["edits"]): boolean {
  return edits.length === 1 && edits[0]?.path === "src/styles.css" && existingEdit(edits[0]);
}
/** Narrow local development pilot: existing presentation files only.
 * New files, architecture, protected paths and larger batches keep review/build gates.
 * This is a structural scope check, not proof of compilation or runtime safety.
 */
export function isExistingZoePresentationEdit(edits: Candidate["edits"]): boolean {
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > ZOE_PRESENTATION_AUTO_APPLY_MAX_FILES) return false;
  const paths = new Set<string>();
  for (const edit of edits) {
    if (!existingEdit(edit) || typeof edit.path !== "string" || paths.has(edit.path) ||
        !isTanstackEditableSource(edit.path, edit.content)) return false;
    const path = edit.path;
    if (!(path === "src/styles.css" || path.startsWith("src/routes/") ||
        /^src\/(?:components|layouts)\/.+\.(?:tsx|jsx|css)$/.test(path) ||
        /^src\/styles\/.+\.css$/.test(path) ||
        /^src\/data\/.+\.(?:ts|json)$/.test(path))) return false;
    paths.add(path);
  }
  return true;
}
function canAutoApply(input: AutoApplyInput, verifiedInitial=false): boolean {
  const p = input.proposal;
  return Boolean(input.enabled && input.fresh && !input.dirty && input.stackId === "tanstack-start-v1" &&
      Number.isSafeInteger(input.sourceVersion) && input.sourceVersion >= (verifiedInitial ? 0 : 1) &&
      p.baseVersion === input.sourceVersion && input.chatSourceVersion === input.sourceVersion &&
      (!p.buildVerification || (p.buildVerification.state !== "failed" &&
        p.buildVerification.sourceVersion === input.sourceVersion)));
}
export function mayAutoApplyStyleEdit(input: AutoApplyInput): boolean {
  return canAutoApply(input) && isSingleExistingZoeStylesheetEdit(input.proposal.edits);
}
export function mayAutoApplyPresentationEdit(input: AutoApplyInput): boolean {
  return canAutoApply(input) && isExistingZoePresentationEdit(input.proposal.edits);
}

const EMPTY_SOURCE_SHA256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
/** Automatic approval of fresh, bounded creation proposals. Server-owned
 * rollout and route-graph checks independently choose the development or
 * trusted Worker lane before the canonical CAS save. */
export function isZoePresentationCreation(edits: Candidate["edits"]): boolean {
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > ZOE_PRESENTATION_AUTO_APPLY_MAX_FILES) return false;
  const paths = new Set<string>();
  let creates = 0;
  for (const edit of edits) {
    if (!edit || typeof edit.path !== "string" || paths.has(edit.path)) return false;
    paths.add(edit.path);
    if (edit.create === true) {
      // Start with ordinary components and flat public pages, not route-tree,
      // nested layouts, dynamic routes, server handlers or infrastructure.
      if (edit.beforeSha256 !== EMPTY_SOURCE_SHA256 || typeof edit.content !== "string" ||
          !edit.content.trim() || !isTanstackEditableSource(edit.path, edit.content) ||
          !(/^src\/components\/(?:[A-Za-z][A-Za-z0-9_-]*\/)*[A-Za-z][A-Za-z0-9_-]*\.(?:tsx|jsx|css)$/.test(edit.path) ||
            /^src\/routes\/[a-z][a-z0-9-]{0,47}\.tsx$/.test(edit.path))) return false;
      creates++;
    } else if (!isExistingZoePresentationEdit([edit])) return false;
  }
  return creates > 0;
}
export function mayAutoApplyPresentationCreation(input: AutoApplyInput): boolean {
  return canAutoApply(input) && isZoePresentationCreation(input.proposal.edits);
}

/** Explicit session approval of a complete Worker-verified TanStack candidate.
 * The server still revalidates paths, source hashes, ownership, compilation and
 * the version CAS on PATCH. This is never a client attestation or funding grant. */
export function mayAutoApplyVerifiedTanstackEdit(input:AutoApplyInput):boolean {
  const receipt=input.proposal.buildVerification;
  return receipt?.state==="passed" && (receipt.browser==="smoke-passed"||receipt.browser==="smoke-failed"&&receipt.outcome==="saved-with-warnings") &&
    /^[a-f0-9]{64}$/.test(receipt.snapshotSha256??"") && /^[a-f0-9]{64}$/.test(receipt.artifactSha256??"") &&
    eligibleTanstackSaveScope(input);
}

/** Eligibility to enter the mandatory reviewed verifier, never authority to write.
 * beforePreview comes from previewZoeEdits on the owned base. validateZoeEdits
 * independently reads and checks the actual workspace again during commit. */
export function eligibleTanstackSaveScope(input:AutoApplyInput):boolean {
  if(!canAutoApply(input,true))return false;
  const {edits}=input.proposal;
  if(!Array.isArray(edits) || !edits.length || edits.length>ZOE_EDIT_MAX_FILES)return false;
  const paths=new Set<string>();
  for(const edit of edits){
    if(!edit || typeof edit.path!=="string" || paths.has(edit.path) || typeof edit.content!=="string" ||
       !edit.content.trim() || !isTanstackEditableSource(edit.path,edit.content,undefined,edit.create?"":edit.beforePreview??"") ||
       (edit.create===true?edit.beforeSha256!==EMPTY_SOURCE_SHA256:!existingEdit(edit)))return false;
    paths.add(edit.path);
  }
  return true;
}
