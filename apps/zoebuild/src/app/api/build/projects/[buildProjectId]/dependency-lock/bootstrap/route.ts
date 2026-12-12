import {hasRetainedInitialStarter} from "@/lib/build/initialBuildGenerationAuthority";
import { NextResponse } from "next/server";

import {
  BuildAccessError,
  BuildSourceConflictError,
  getBuildProjectCommand,
} from "@zoeskoul/build-application";

import {
  BuildBootstrapOutputError,
  BuildDependencyLockExecutionError,
  BuildPreparationError,
  bootstrapOwnedBuildProjectDependencyLock,
} from "@/lib/build/bootstrapBuildProjectLockfile";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { executeTrustedDependencyLockBootstrapAtRunner, executeTrustedProductionBuildAtRunner } from "@/lib/build/buildExecutorValidation";
import { createPrismaBuildProjectReader } from "@/lib/build/readBuildProjects";
import { createPrismaBuildProjectSourceWriter } from "@/lib/build/saveBuildProjectSource";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { adoptRestoredReactDependencyLock, AutoRestoreDependenciesError } from "@/lib/build/adoptRestoredReactDependencyLock";
import { Prisma } from "@zoeskoul/db";
import {
  inspectProjectOwnedDependencyPreparation,
  createRegisteredWorkerVerificationJob,
  ProjectDependencyApprovalError,
} from "@zoeskoul/build-preparation";
import {verifyTanstackWorkerBuildReceipt, TanstackWorkerReceiptError} from "@/lib/build/zoeTanstackWorkerReceipt";
import {requiresDetachedWorkerTransport} from "@zoeskoul/build-executor-contracts";
import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";
import { pathOf } from "@zoeskoul/learner-workspace/ide/fsTree";

/** Runner capacity is transient, not an invalid artifact or a failed executor.
 * Only recognize an actual HTTP status carried by the trusted runner client.
 */
function isRunnerCapacityError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error &&
    error.status === 429;
}

// Only closed, source-free evidence from the already validated receipt.
const CUTOVER_RECEIPT_STAGES = new Set<string>(["artifact-byte-budget","artifact-digest","artifact-digest-shape","artifact-file-budget","artifact-layout","artifact-type","binary-input-budget","binary-input-checksum","binary-input-checksum-format","binary-input-count","browser-evidence-missing","client-assets","detached-input-contract","detached-public-asset-output","envelope-ok","file-bytes-or-base64","file-order","file-shape-path-or-duplicate","functional-evidence-binding","functional-evidence-missing-or-unsolicited","functional-failure-binding","functional-plan-contract","legacy-worker-artifact","operation","project-binding","protocol-version","request-contract","required-public-asset-input","required-public-asset-output","result-object","revision-binding","runtime-artifact-binding","runtime-dependency-binding","runtime-dependency-source","runtime-evidence-missing","runtime-evidence-shape","runtime-ssr-evidence-shape","server-entry","snapshot-binding","total-bytes"]);
function cutoverFailureEvidence(error: unknown) {
  if (error instanceof TanstackWorkerReceiptError) return {
    kind:"receipt-rejected", receiptStage:CUTOVER_RECEIPT_STAGES.has(error.stage)?error.stage:"unknown",
  };
  if (error instanceof RunnerHttpError) return {
    kind:"runner-http-error", status:Number.isSafeInteger(error.status)&&error.status>=100&&error.status<=599?error.status:null,
    ...(error.buildDiagnostic?{buildStage:error.buildDiagnostic.stage,buildCategory:error.buildDiagnostic.category,
      oomKilled:error.buildDiagnostic.oomKilled,timedOut:error.buildDiagnostic.timedOut}:{}),
  };
  if (error instanceof BuildPreparationError) return {kind:"preparation-rejected",code:error.code};
  return {kind:error instanceof Error && ["AbortError","TimeoutError"].includes(error.name)?"transport-timeout":"unclassified"};
}
function cutoverSmokeEvidence(smoke: ReturnType<typeof verifyTanstackWorkerBuildReceipt>["runtimeSmoke"]) {
  if (!smoke) return {state:"missing"};
  if (smoke.state === "passed") return {state:smoke.state,browserSmoke:smoke.browserSmoke??"not-run"};
  return {state:smoke.state,stage:smoke.stage,
    ...(smoke.homeStatus===500?{homeStatus:500}:{}),
    ...(smoke.ssrDiagnostic?{ssrDiagnostic:smoke.ssrDiagnostic}:{}),
    ...(smoke.browserDiagnostic?{browserDiagnostic:smoke.browserDiagnostic}:{})};
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function json(
  requestId: string,
  body: Record<string, unknown>,
  status = 200,
) {
  const response = NextResponse.json({ ...body, requestId }, { status });
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.headers.set("X-Request-Id", requestId);
  return response;
}

export async function POST(
  req: Request,
  ctx: { params: Promise<{ buildProjectId: string }> },
) {
  const requestId = crypto.randomUUID();

  if (!enforceSameOriginPost(req)) {
    return json(
      requestId,
      { ok: false, code: "BUILD_FORBIDDEN", message: "Forbidden." },
      403,
    );
  }

  const access = await loadCurrentBuildAccessSnapshot();
  const userId = access.userId ?? "";
  if (!userId) {
    return json(
      requestId,
      { ok: false, code: "BUILD_AUTH_REQUIRED", message: "Unauthorized." },
      401,
    );
  }

  const { buildProjectId } = await ctx.params;
  const limited = await rateLimit(
    `zoebuild-lock-bootstrap:${userId}:${buildProjectId}`,
    {
      bucket: "zoebuild-lock-bootstrap",
      limit: 12,
      window: "1 h",
    },
  ).catch((error) => {
    console.error(
      "[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] rate limit unavailable",
      { requestId, buildProjectId, error },
    );
    return null;
  });

  if (!limited) {
    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_SERVICE_UNAVAILABLE",
        message: "Service unavailable.",
      },
      503,
    );
  }

  if (!limited.ok) {
    const response = json(
      requestId,
      {
        ok: false,
        code: "BUILD_RATE_LIMITED",
        message: "Too many dependency bootstrap requests.",
      },
      429,
    );
    response.headers.set(
      "Retry-After",
      String(Math.max(1, Math.ceil((limited.resetMs - Date.now()) / 1000))),
    );
    return response;
  }

  let cutoverPhase: "bootstrap"|"prepare"|"execute"|"receipt"|"verify-failed"|"save"|null = null;
  try {
    if(await hasRetainedInitialStarter(prisma,{ownerId:userId,buildProjectId})){
      return json(requestId,{ok:false,code:"BUILD_INITIAL_GENERATION_PENDING",message:"Initial generation owns dependency preparation. Saved-source preview preparation cannot change its base revision."},409);
    }
    const actorKey = await requireRunnerActorKey(userId);

    const body: unknown = await req.json().catch(() => ({}));
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json(requestId, { ok: false, code: "BUILD_PREPARATION_INVALID", message: "Invalid dependency request." }, 400);
    }
    const options = body as Record<string, unknown>;
    if (options.approveCanonicalRuntimeCutover !== undefined) {
      // Development-only, explicit operation; cannot combine with automatic repair,
      // browser-supplied dependencies or arbitrary source/command options.
      if (options.approveCanonicalRuntimeCutover !== true || options.reconcileExisting !== true ||
          !Number.isSafeInteger(options.baseVersion) || (options.baseVersion as number) < 1 ||
          Object.keys(options).some(k => !["approveCanonicalRuntimeCutover","reconcileExisting","baseVersion"].includes(k))) {
        return json(requestId,{ok:false,code:"BUILD_PREPARATION_INVALID"},400);
      }
      if (process.env.NODE_ENV !== "development") return json(requestId,{ok:false,code:"BUILD_FORBIDDEN"},403);
      cutoverPhase = "bootstrap";
      const cutoverEvidence = (event: string, evidence: Record<string,unknown> = {}) => {
        console.info("[ZOE-CANONICAL-CUTOVER]", JSON.stringify({requestId,event,phase:cutoverPhase,baseVersion:options.baseVersion,...evidence}));
      };
      cutoverEvidence("started");
      const result = await bootstrapOwnedBuildProjectDependencyLock({
        reconcileExisting:true,expectedSourceVersion:options.baseVersion as number,
        access,buildProjectId,actorKey,
        reader:createPrismaBuildProjectReader(prisma),
        writer:createPrismaBuildProjectSourceWriter(prisma, {}, "canonical-cutover"),
        execute:executeTrustedDependencyLockBootstrapAtRunner,
        nodeId:crypto.randomUUID(),now:Date.now(),
        canonicalRuntimeCutover:{verify:async candidate => {
          cutoverPhase="prepare";
          if (!candidate.specification) {cutoverEvidence("verification-rejected",{kind:"missing-specification"});cutoverPhase="verify-failed";return false;}
          try {
            const request=createRegisteredWorkerVerificationJob({workspace:candidate.workspace,
              specification:candidate.specification,sourceVersion:candidate.sourceVersion,buildProjectId:candidate.buildProjectId});
            cutoverPhase="execute";
            cutoverEvidence("verification-dispatched");
            const execution=await executeTrustedProductionBuildAtRunner({actorKey:candidate.actorKey,request,requestId});
            cutoverPhase="receipt";
            const receipt=verifyTanstackWorkerBuildReceipt({request,execution,inspectBinaryAssets:true,requirePublicBinaryAssets:true,
              requireRuntimeReceipt:true,requireBrowserReceipt:true,
              requireDetachedSnapshot:requiresDetachedWorkerTransport(request)});
            cutoverEvidence("verified-receipt",{runtime:cutoverSmokeEvidence(receipt.runtimeSmoke),runtimeDependencies:!!receipt.runtimeDependencies});
            cutoverPhase=receipt.runtimeSmoke?.state === "passed"?"save":"verify-failed";
            return receipt.runtimeSmoke?.state === "passed";
          } catch (error) {
            cutoverEvidence("verification-rejected",cutoverFailureEvidence(error));
            cutoverPhase="verify-failed";
            return false;
          }
        }},
      });
      if (!result) return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      cutoverEvidence("saved",{sourceVersion:result.source.sourceVersion});
      return json(requestId,{ok:true,bootstrap:result});
    }
    const reconcileExisting = options.reconcileExisting === true;
    const approveRestoredDependencyRepair = options.approveRestoredDependencyRepair === true;
    const autoRestoreRequested = options.autoRestoreDependencies === true;
    const autoPrepareRequested = options.autoPrepareProjectDependencies === true;
    if (options.autoPrepareProjectDependencies !== undefined &&
        typeof options.autoPrepareProjectDependencies !== "boolean") {
      return json(requestId, {ok:false,code:"BUILD_PREPARATION_INVALID"},400);
    }
    if (options.autoRestoreDependencies !== undefined &&
        typeof options.autoRestoreDependencies !== "boolean") {
      return json(requestId, {ok:false, code:"BUILD_PREPARATION_INVALID"}, 400);
    }
    // Provenance is persistent. Browser reloads must not turn the original
    // V2 restore back into a manual dependency task.
    const restoredHead = options.reconcileExisting === true &&
      Number.isSafeInteger(options.baseVersion) && !approveRestoredDependencyRepair
      ? await prisma.buildProject.findFirst({
          where:{id:buildProjectId,codeProject:{ownerId:userId,archivedAt:null}},
          select:{codeProject:{select:{id:true,currentVersion:true,meta:true}}},
        }) : null;
    const headMetaValue = restoredHead?.codeProject.meta;
    const headMeta = headMetaValue && typeof headMetaValue === "object" && !Array.isArray(headMetaValue)
      ? headMetaValue as Record<string,unknown> : null;
    const pinnedHead = restoredHead?.codeProject.currentVersion === options.baseVersion &&
      headMeta?.lastMutation === "history-restore" &&
      headMeta?.restoredSnapshotVersion === options.baseVersion &&
      Number.isSafeInteger(headMeta?.restoredFromVersion);
    const autoRestoreDependencies = autoRestoreRequested || pinnedHead;
    if (autoRestoreDependencies) {
      // Only a CAS-bound, owner-authenticated saved history selection may
      // automatically recover dependencies. Never overwrite a signed lock.
      if (options.reconcileExisting !== true ||
          !Number.isSafeInteger(options.baseVersion) ||
          approveRestoredDependencyRepair || options.desiredDependencies !== undefined) {
        return json(requestId, {ok:false,code:"BUILD_PREPARATION_INVALID"},400);
      }
      const baseVersion = options.baseVersion as number;
      const adopted = await adoptRestoredReactDependencyLock(prisma, {
        ownerId: userId, buildProjectId, expectedVersion: baseVersion,
      });
      if (!adopted) return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      if (adopted.status === "adopted") {
        return json(requestId,{ok:true,bootstrap:{source:{sourceVersion:adopted.sourceVersion},
          restoredExactLock: true}},200);
      }
      // Missing historical lock: runner resolves exact pinned manifest into a
      // NEW revision; never claim byte-for-byte preservation in this case.
      const resolved = await bootstrapOwnedBuildProjectDependencyLock({
        reconcileExisting: true, expectedSourceVersion: baseVersion,
        access, buildProjectId, actorKey,
        reader: createPrismaBuildProjectReader(prisma),
        // Missing-lock recovery is derived from the saved snapshot,
        // never a duplicate saved history entry.
        writer: createPrismaBuildProjectSourceWriter(prisma, {createRevision:false}),
        execute: executeTrustedDependencyLockBootstrapAtRunner,
        nodeId: crypto.randomUUID(), now: Date.now(),
      });
      if (!resolved) return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      // Preserve the UI's selected history version after this versioned repair.
      const prior = headMeta ?? {};
      const sourceVersion = resolved.source.sourceVersion;
      if (prior.lastMutation === "history-restore" &&
          prior.restoredSnapshotVersion === baseVersion &&
          Number.isSafeInteger(prior.restoredFromVersion)) {
        await prisma.codeProject.updateMany({
          where:{id:restoredHead!.codeProject.id,ownerId:userId,archivedAt:null,currentVersion:sourceVersion},
          data:{meta:JSON.parse(JSON.stringify({...prior,restoredSnapshotVersion:sourceVersion,
            activeHistoryVersion:prior.restoredFromVersion,
            activeHistorySourceVersion:sourceVersion})) as Prisma.InputJsonValue},
        });
      }
      return json(requestId,{ok:true,bootstrap:{...resolved,restoredExactLock:false}},200);
    }
    // Every project owns its pinned manifest. Saved, owner-authenticated source
    // can be prepared automatically without matching the current starter.
    // This is a CAS-bound internal preparation, not a user-visible source save.
    if (autoPrepareRequested) {
      if (!reconcileExisting || !Number.isSafeInteger(options.baseVersion) ||
          approveRestoredDependencyRepair || options.desiredDependencies !== undefined) {
        return json(requestId, {ok:false,code:"BUILD_PREPARATION_INVALID"},400);
      }
      const baseVersion = options.baseVersion as number;
      const saved = await getBuildProjectCommand({
        access, buildProjectId, reader: createPrismaBuildProjectReader(prisma),
      });
      if (!saved) return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      if (saved.sourceVersion !== baseVersion) {
        return json(requestId,{ok:false,code:"BUILD_HISTORY_STALE",
          message:"The saved source changed during preview preparation."},409);
      }
      if (saved.stackId !== "tanstack-start-v1" ||
          saved.specification?.stackId !== "tanstack-start-v1") {
        return json(requestId,{ok:false,code:"BUILD_PREPARATION_INVALID",
          message:"Automatic dependency preparation requires a registered TanStack Start project."},409);
      }
      // Construct complete paths so nested workspace install controls cannot
      // bypass the canonical dependency policy.
      const files = new Map<string,string>();
      for (const node of saved.workspace.nodes) {
        if (node.kind !== "file") continue;
        const filePath = pathOf(saved.workspace.nodes, node.id);
        if (files.has(filePath)) {
          return json(requestId,{ok:false,code:"BUILD_PREPARATION_INVALID",
            message:"Duplicate workspace path."},409);
        }
        files.set(filePath,node.content);
      }
      try {
        const decision = inspectProjectOwnedDependencyPreparation({
          projectId: buildProjectId, files,
          secret: process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET,
        });
        if (decision === "already-approved") {
          // Do not rewrite a verified lock just because a client asked again.
          return json(requestId,{ok:false,code:"BUILD_DEPENDENCY_ALREADY_APPROVED",
            message:"Dependencies are already approved; no repair was made."},409);
        }
      } catch (error) {
        if (!(error instanceof ProjectDependencyApprovalError)) throw error;
        return json(requestId,{ok:false,code:"BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED",
          message:error.message},409);
      }
      // A signed manifest with no lock, an unsigned pinned manifest, or an
      // unsigned old lock is resolved through the SAME scriptless runner job.
      // Untrusted old lock bytes are discarded, not signed in place.
      const prepared = await bootstrapOwnedBuildProjectDependencyLock({
        reconcileExisting: true, expectedSourceVersion: baseVersion,
        access, buildProjectId, actorKey,
        reader: createPrismaBuildProjectReader(prisma),
        writer: createPrismaBuildProjectSourceWriter(prisma, {createRevision:false}, "automatic"),
        execute: executeTrustedDependencyLockBootstrapAtRunner,
        nodeId: crypto.randomUUID(), now: Date.now(),
      });
      if (!prepared) return json(requestId,{ok:false,code:"BUILD_PROJECT_NOT_FOUND"},404);
      return json(requestId,{ok:true,bootstrap:{...prepared,projectOwnedDependencies:true}},200);
    }
    if (options.approveRestoredDependencyRepair !== undefined &&
        typeof options.approveRestoredDependencyRepair !== "boolean") {
      return json(requestId, {ok:false, code:"BUILD_PREPARATION_INVALID",
        message:"Invalid restore dependency approval."}, 400);
    }
    // An exact history restore is a pinned saved state. Dependency recovery
    // must not silently turn it into yet another source revision after reload.
    // A later deliberate source save advances the version and lifts this guard.
    if (reconcileExisting) {
      const owned = await prisma.buildProject.findFirst({
        where: {id: buildProjectId, codeProject: {ownerId: userId, archivedAt: null}},
        select: {codeProject: {select: {currentVersion: true, meta: true}}},
      });
      const meta = owned?.codeProject.meta;
      if (meta && typeof meta === "object" && !Array.isArray(meta) &&
          meta.lastMutation === "history-restore" &&
          meta.restoredSnapshotVersion === owned?.codeProject.currentVersion) {
        // Never regenerate a restored lock as a silent preview side effect.
        // A separate user click explicitly approves the CAS-guarded new revision.
        if (!approveRestoredDependencyRepair ||
            options.baseVersion !== owned?.codeProject.currentVersion) {
          return json(requestId, {ok: false, code: "BUILD_RESTORE_DEPENDENCIES_PINNED",
            message: "The restored files are saved. Their dependency lock needs explicit preparation before preview; the historical snapshot remains unchanged."}, 409);
        }
      } else if (approveRestoredDependencyRepair) {
        return json(requestId, {ok:false, code:"BUILD_PREPARATION_INVALID",
          message:"This source is not a freshly restored saved version."}, 409);
      }
    }
    if (approveRestoredDependencyRepair && !reconcileExisting) {
      return json(requestId, {ok:false, code:"BUILD_PREPARATION_INVALID",
        message:"Restored dependency repair requires owner-approved reconciliation."}, 400);
    }
    if (options.reconcileExisting !== undefined && typeof options.reconcileExisting !== "boolean") {
      return json(requestId, { ok: false, code: "BUILD_PREPARATION_INVALID", message: "Invalid dependency action." }, 400);
    }
    const expectedSourceVersion = options.baseVersion;
    const desired = options.desiredDependencies;
    if (desired !== undefined && (!desired || typeof desired !== "object" || Array.isArray(desired))) {
      return json(requestId, { ok: false, code: "BUILD_PREPARATION_INVALID", message: "Invalid dependency selection." }, 400);
    }
    const chosen = desired as Record<string, unknown> | undefined;
    if (chosen && (!chosen.dependencies || typeof chosen.dependencies !== "object" || Array.isArray(chosen.dependencies) ||
      !chosen.devDependencies || typeof chosen.devDependencies !== "object" || Array.isArray(chosen.devDependencies))) {
      return json(requestId, { ok: false, code: "BUILD_PREPARATION_INVALID", message: "Expected complete pinned dependency groups." }, 400);
    }
    const result = await bootstrapOwnedBuildProjectDependencyLock({
      reconcileExisting,
      expectedSourceVersion: typeof expectedSourceVersion === "number" ? expectedSourceVersion : undefined,
      desiredDependencies: chosen ? {
        dependencies: chosen.dependencies as Record<string, string>,
        devDependencies: chosen.devDependencies as Record<string, string>,
      } : undefined,
      access,
      buildProjectId,
      actorKey,
      reader: createPrismaBuildProjectReader(prisma),
      writer: createPrismaBuildProjectSourceWriter(prisma, {}, "explicit"),
      execute: executeTrustedDependencyLockBootstrapAtRunner,
      nodeId: crypto.randomUUID(),
      now: Date.now(),
    });

    if (!result) {
      return json(
        requestId,
        {
          ok: false,
          code: "BUILD_PROJECT_NOT_FOUND",
          message: "Project not found.",
        },
        404,
      );
    }

    return json(requestId, {
      ok: true,
      bootstrap: result,
    });
  } catch (error) {
    if (cutoverPhase !== null) {
      console.info("[ZOE-CANONICAL-CUTOVER]",JSON.stringify({requestId,event:"stopped",phase:cutoverPhase,
        ...(error instanceof BuildSourceConflictError?{kind:"source-conflict"}:cutoverFailureEvidence(error))}));
    }
    // P2028 "Unable to start a transaction" means Prisma could not obtain a
    // PostgreSQL transaction connection in time. This is transient service
    // contention, not a corrupt history lock or a runner bootstrap failure.
    // Never retry the mutating request automatically; the owner may retry
    // with its original source-version fence once capacity recovers.
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2028" &&
        error.message.includes("Unable to start a transaction in the given time")) {
      console.warn("[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] database transaction busy", {
        requestId, buildProjectId, code: error.code,
      });
      const response = json(requestId, {
        ok: false, code: "BUILD_DATABASE_BUSY",
        message: "Project storage is busy. Your saved version is unchanged; retry the preview.",
      }, 503);
      response.headers.set("Retry-After", "10");
      return response;
    }
    if (error instanceof AutoRestoreDependenciesError) {
      return json(requestId, {ok:false,code:error.code,
        message:"The saved historical dependency lock could not be reused automatically. No historical files were changed; inspect the saved package and lock before retrying."},409);
    }
    if (error instanceof BuildSourceConflictError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
          conflict: error.conflict,
        },
        409,
      );
    }

    if (error instanceof BuildPreparationError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        409,
      );
    }

    if (error instanceof BuildBootstrapOutputError) {
      console.error(
        "[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] invalid runner output",
        { requestId, buildProjectId, userId, error },
      );
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: "Dependency bootstrap returned an invalid result.",
        },
        502,
      );
    }

    if (error instanceof BuildDependencyLockExecutionError) {
      if (isRunnerCapacityError(error.cause)) {
        // Backpressure is not a 502. Advise the client to wait without
        // bypassing runner capacity, per-user throttling or source-version CAS.
        console.warn("[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] runner busy", {
          requestId, buildProjectId,
        });
        const response = json(requestId, {
          ok: false,
          code: "BUILD_RUNNER_CAPACITY_REACHED",
          message: "The preview service is busy. Your saved files are safe.",
        }, 429);
        response.headers.set("Retry-After", "45");
        return response;
      }
      console.error(
        "[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] runner failed",
        { requestId, buildProjectId, userId, error },
      );
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: "Dependency bootstrap service failed.",
        },
        502,
      );
    }

    if (error instanceof BuildAccessError) {
      return json(
        requestId,
        {
          ok: false,
          code: error.code,
          message: error.message,
        },
        error.code === "BUILD_AUTH_REQUIRED" ? 401 : 403,
      );
    }

    console.error(
      "[/api/build/projects/:buildProjectId/dependency-lock/bootstrap] failed",
      { requestId, buildProjectId, userId, error },
    );

    return json(
      requestId,
      {
        ok: false,
        code: "BUILD_DEPENDENCY_LOCK_BOOTSTRAP_FAILED",
        message: "Dependency lock could not be bootstrapped.",
      },
      500,
    );
  }
}
