import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import type { createRegisteredProductionBuildJob } from "@zoeskoul/build-preparation";
import {
  applyZoeEditsToWorkspace,
  validateZoeEdits,
  ZoeEditInputError,
} from "./zoeTargetedSourceEdit";
import type {
  verifyTanstackWorkerEditCandidate,
  TanstackCandidateBuildVerification,
} from "./zoeTanstackWorkerCandidate";

import { isSingleExistingZoeStylesheetEdit, isExistingZoePresentationEdit, isZoePresentationCreation } from "./zoeAutoApplyStyleEdit";
import { isTanstackSourceWorkspace, tanstackPageUrl } from "./zoeTanstackSourcePolicy";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";

type Specification = Parameters<typeof createRegisteredProductionBuildJob>[0]["specification"];
type VerifyInput = Parameters<typeof verifyTanstackWorkerEditCandidate>[0];
type PersistInput = Readonly<{workspace: WorkspaceStateV2; baseVersion: number}>;

export type TanstackReviewedCommitOutcome =
  | Readonly<{kind:"saved"; sourceVersion:number; verification:TanstackCandidateBuildVerification|null}>
  | Readonly<{kind:"not-verified"; verification:TanstackCandidateBuildVerification}>
  | Readonly<{kind:"not-found"; verification:TanstackCandidateBuildVerification|null}>;

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A flat new route may take the ordinary development lane only when the
 * current canonical source tree has an unambiguous static route graph.
 * Unknown/dynamic route conventions and overlapping route branches retain
 * the existing Worker gate. Component-only creation needs no route change.
 * This is not a compiler or a runtime safety attestation. */
type CreationRouteGate = "clear" | "unsupported-existing-route" | "duplicate-existing-route" | "overlapping-new-route";
function assessCreationRoutes(paths: ReadonlySet<string>, edits: ReturnType<typeof validateZoeEdits>): CreationRouteGate {
  const newRoutes = edits.filter(edit => edit.create === true && edit.path.startsWith("src/routes/"));
  if (newRoutes.length === 0) return "clear";
  const urls = new Set<string>();
  for (const path of paths) {
    if (!path.startsWith("src/routes/") || path === "src/routes/__root.tsx") continue;
    // The canonical health endpoint occupies a fixed, protected API URL.
    // Account for it in collision checks without making it a UI edit target.
    // Other unknown/server/dynamic route conventions still require the Worker.
    const url = path === "src/routes/api.health.ts" ? "/api/health" : tanstackPageUrl(path);
    if (url === null) return "unsupported-existing-route";
    if (urls.has(url)) return "duplicate-existing-route";
    urls.add(url);
  }
  for (const route of newRoutes) {
    const url = tanstackPageUrl(route.path);
    if (url === null || Array.from(urls).some(existing => existing === url ||
        (existing !== "/" && (existing.startsWith(`${url}/`) || url.startsWith(`${existing}/`))))) return "overlapping-new-route";
    urls.add(url);
  }
  return "clear";
}

/**
 * Validate the reviewed, browser-submitted edits against the current owner-read
 * source and assemble the exact candidate. Eligible local-development presentation
 * saves share manual editing semantics; all other edits require trusted compilation.
 * Both use the same owner- and baseVersion-scoped persistence port. No AI call here.
 *
 * Persist MUST use an atomic, baseVersion-CAS writer: a successful compilation
 * is not a reservation of the project version. If another edit wins during
 * compilation, that transaction must reject the stale candidate.
 */
export async function commitVerifiedTanstackReviewedEdit(
  input: Readonly<{
    userId:string;
    buildProjectId:string;
    workspace:WorkspaceStateV2;
    edits:unknown;
    specification:Specification;
    sourceVersion:number;
    baseVersion:number;
    verificationId:string;
    /** Trusted server rollout policy, never a browser request field. */
    allowDevelopmentStylesheetSave?:boolean;
    /** Independent server-owned local presentation rollout. */
    allowDevelopmentPresentationSave?:boolean;
    /** Server-owned local development rollout; never a browser request field. */
    allowDevelopmentCreationSave?:boolean;
  }>,
  dependencies: Readonly<{
    verify:(request:VerifyInput)=>Promise<TanstackCandidateBuildVerification>;
    persist:(request:PersistInput)=>Promise<{sourceVersion:number}|null>;
  }>,
):Promise<TanstackReviewedCommitOutcome> {
  if (!Number.isSafeInteger(input.baseVersion) || input.baseVersion < 1 ||
      input.baseVersion !== input.sourceVersion) {
    throw new ZoeEditInputError("BUILD_EDIT_STALE", "A newer source version exists. No source was saved.");
  }
  const started = performance.now();
  const validatedEdits = validateZoeEdits(input.workspace, input.edits);
  const candidate = applyZoeEditsToWorkspace(input.workspace, validatedEdits);
  const paths = new Set(input.workspace.nodes.filter(node => node.kind === "file" && !node.binary)
    .map(node => pathOf(input.workspace.nodes, node.id)));
  const tanstack = isTanstackSourceWorkspace(paths);
  const creationGate = !validatedEdits.some(edit => edit.create === true) ? "not-creation" :
    !tanstack ? "unsupported-workspace" :
    input.allowDevelopmentCreationSave !== true ? "disabled" :
    !isZoePresentationCreation(validatedEdits) ? "outside-presentation-policy" :
    assessCreationRoutes(paths, validatedEdits);
  const developmentCreation = creationGate === "clear";
  const developmentSave = tanstack && (developmentCreation ||
    (input.allowDevelopmentStylesheetSave === true && isSingleExistingZoeStylesheetEdit(validatedEdits)) ||
    (input.allowDevelopmentPresentationSave === true && isExistingZoePresentationEdit(validatedEdits)));
  const validatedAt = performance.now();
  const lane = developmentCreation ? "development-creation" : developmentSave ? "development-edit" : "worker";
  let verifiedAt = validatedAt;
  function report(success: boolean) {
    if (process.env.NODE_ENV === "development") console.info("[ZOE-AI-SAVE]", JSON.stringify({
      sourceVersion:input.sourceVersion, lane, creationGate, success, files:validatedEdits.length,
      validationMs:Math.round(validatedAt-started), verificationMs:Math.round(verifiedAt-validatedAt),
      persistenceMs:Math.round(performance.now()-verifiedAt), totalMs:Math.round(performance.now()-started),
    }));
  }
  let verifiedReceipt: TanstackCandidateBuildVerification | null = null;
  if (!developmentSave) {
    const verification = await dependencies.verify({
      userId:input.userId,
      buildProjectId:input.buildProjectId,
      workspace:input.workspace,
      edits:validatedEdits,
      specification:input.specification,
      sourceVersion:input.sourceVersion,
      verificationId:input.verificationId,
    });
    verifiedAt = performance.now();
    // A mere "passed" flag (including one from a future incorrectly wired
    // verifier) cannot authorize the write. Require full matching provenance.
    if (verification.state !== "passed" || verification.reason !== "runner-passed" ||
        verification.sourceVersion !== input.sourceVersion ||
        verification.verificationId !== input.verificationId ||
        verification.browser !== "not-run" ||
        !verification.snapshotSha256 || !SHA256_HEX.test(verification.snapshotSha256) ||
        !verification.artifactSha256 || !SHA256_HEX.test(verification.artifactSha256)) {
      // A malformed success-shaped receipt must never surface as a "passed"
      // verification in the HTTP response, even though persistence is blocked.
      report(false);
      return {kind:"not-verified",verification: verification.state === "passed"
        ? {...verification,state:"not-run",reason:"runner-response-mismatch",artifactSha256:null}
        : verification};
    }
    verifiedReceipt = verification;
  }
  // Only the server-computed candidate is passed to the existing transaction;
  // untrusted verification and source objects are not HTTP inputs to persist.
  const saved = await dependencies.persist({workspace:candidate,baseVersion:input.baseVersion});
  if (!saved) { report(false); return {kind:"not-found",verification:verifiedReceipt}; }
  if (!Number.isSafeInteger(saved.sourceVersion) || saved.sourceVersion < input.sourceVersion) {
    throw new Error("Verified source persistence returned an invalid version.");
  }
  report(true);
  return {kind:"saved",sourceVersion:saved.sourceVersion,verification:verifiedReceipt};
}
