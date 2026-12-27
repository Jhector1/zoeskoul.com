import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {previewSetupFailures} from "@zoeskoul/build-executor-contracts";

import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";

import type { getBuildProjectCommand } from "@zoeskoul/build-application";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import { parseReactPreviewId,createOwnedDetachedReactPreviewSourceFromSavedSource,
  ReactPreviewRequestError } from "@/lib/build/reactPreviewServer";
import { startTrustedReactDevelopmentPreviewAtRunner } from
  "@/lib/build/reactPreviewRunnerClient";

/** Non-routed Phase 4D control-plane helper. Never accepts browser source
 * bytes. The given access must come from freshly authenticated ZoeBuild Web
 * session context; no browser actorKey/owner is accepted.
 */
export async function startOwnedReactDevelopmentPreviewFromSavedSource(input: Readonly<{
  access: Parameters<typeof getBuildProjectCommand>[0]["access"];
  buildProjectId: string;
  sourceVersion: unknown;
  requestId?: string;
}>) {
  const started=performance.now();
  let prepared:number | null=null;
  let actorReady:number | null=null;
  let stage:"configuration"|"owner_source"|"actor"|"runner"="configuration";
  let success=false;
  let failureStatus:number|null=null;
  let failureCode:string|null=null;
  const knownCodes=new Set([
    "BUILD_PREVIEW_UNAVAILABLE", "BUILD_AUTH_REQUIRED", "BUILD_PREVIEW_NOT_FOUND",
    "BUILD_PREVIEW_SOURCE_CONFLICT", "BUILD_PREVIEW_INVALID", "BUILD_FORBIDDEN",
    "BUILD_PROJECT_NOT_FOUND", "BUILD_PREVIEW_UNSUPPORTED", "BUILD_DEPENDENCY_LOCK_INVALID",
    "DEVELOPMENT_START_UNAVAILABLE", "PREVIEW_PROJECT_DRAINING",
    ...previewSetupFailures, "PREVIEW_CAPACITY", "PREVIEW_MAINTENANCE", "PREVIEW_USER_PAUSED", "PREVIEW_OWNER_LIMIT", "RUNNER_DISK_LOW", "RUNNER_WORKSPACE_STORAGE_LIMIT",
    "INVALID_REQUEST", "NOT_FOUND", "UNAUTHORIZED", "FORBIDDEN",
  ]);
  try {
    const userId = input.access.userId;
    if (!userId) throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED", "Unauthorized.", 401);
    stage="owner_source";
    // Canonical detached transport; never fall back to sending hydrated binary
    // bytes from the browser to Runner.
    const request=(await createOwnedDetachedReactPreviewSourceFromSavedSource(input)).request;
    prepared=performance.now();
    stage="actor";
    const actorKey = await requireRunnerActorKey(userId);
    actorReady=performance.now();
    stage="runner";
    const result=await startTrustedReactDevelopmentPreviewAtRunner({actorKey, request,
      ...(input.requestId === undefined ? {} : {requestId:input.requestId})});
    if(isWorkingPreviewCursor(request.sourceVersion)){
      if(result.buildProjectId!==input.buildProjectId||result.sourceVersion!==request.sourceVersion)throw Error("WORKING_PREVIEW_STALE");
      const {acknowledgeWorkingPreview}=await import("./zoeWorkingPreview");
      try{await acknowledgeWorkingPreview({userId,buildProjectId:input.buildProjectId},parseReactPreviewId(result.previewId),request.sourceVersion);}
      catch(error){
        if(error instanceof Error&&error.message==="WORKING_PREVIEW_STALE")throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Working checkpoint changed.",409);
        throw error;
      }
    }
    success=true;
    return result;
  } catch(error) {
    if(error instanceof RunnerHttpError || error instanceof ReactPreviewRequestError) {
      failureStatus=Number.isInteger(error.status)&&error.status>=400&&error.status<=599?error.status:null;
      failureCode=error.code && knownCodes.has(error.code)?error.code:"OTHER_HTTP_ERROR";
    } else failureCode="UNCLASSIFIED_ERROR";
    throw error;
  } finally {
    if(input.requestId || process.env.NODE_ENV==="development" || (!success && stage==="runner")) {
      const finished=performance.now();
      const sourceVersion=typeof input.sourceVersion==="number"&&Number.isSafeInteger(input.sourceVersion)&&input.sourceVersion>0?input.sourceVersion:null;
      const requestId=typeof input.requestId==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)?input.requestId:null;
      const elapsed=(time:number)=>Math.round(time-started);
      console.info("[ZOE-HMR-START]",JSON.stringify({requestId,sourceVersion,success,stage,failureStatus,failureCode,
        preparationMs:stage==="configuration"?null:elapsed(prepared??finished),
        actorMs:prepared===null?null:elapsed(actorReady??finished)-elapsed(prepared),
        runnerMs:actorReady===null?null:elapsed(finished)-elapsed(actorReady),totalMs:elapsed(finished)}));
    }
  }
}
