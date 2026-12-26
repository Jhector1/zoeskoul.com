import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";
import "server-only";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";

import { requireOwnedReactPreviewHead, ReactPreviewRequestError } from "@/lib/build/reactPreviewServer";
import {RunnerHttpError} from "@zoeskoul/platform-server/server/runnerClient";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import { createNativePreviewAdmissionChallenge, NATIVE_PREVIEW_ADMISSION_PATH } from "./reactPreviewApplicationAdmission";
import { nativePreviewApplicationOrigin, tryResolveNativePreviewOriginConfig } from "./reactPreviewApplicationOrigin";
import {isExternalPreviewRoute} from "./reactPreviewExternalTab";
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";

/** Mint the one-time POST admission challenge for the project's stable native
 * application origin. No renderable URL contains a credential. */
export async function issueOwnedDevelopmentPreviewBrowserRead(input:Readonly<{
  access:Parameters<typeof requireOwnedReactPreviewHead>[0]["access"];
  buildProjectId:string;
  previewId:string;
  sourceVersion:number;
  requestId?:string;
  requestedPath?:string;
}>) {
  const requestedPath=input.requestedPath??"/";
  if(!isExternalPreviewRoute(requestedPath))
    throw new ReactPreviewRequestError("BUILD_PREVIEW_INVALID","Invalid preview route.",400);
  if(!input.access.userId)
    throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  const project=await requireOwnedReactPreviewHead({...(isWorkingPreviewCursor(input.sourceVersion)?{working:{previewId:input.previewId,cursor:input.sourceVersion}}:{}),access:input.access,buildProjectId:input.buildProjectId});
  if(!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion<1 || project.sourceVersion!==input.sourceVersion)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
  const config=tryResolveNativePreviewOriginConfig();
  if(!config)throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Development preview is not ready.",503);
  const documentUrl=nativePreviewApplicationOrigin(input.buildProjectId,config)+"/";
  if(config.provider==="cloudflare-pages"){
    try {
      const {requestOwnedPagesOrigin,assertOwnedPagesPreviewOriginReady}=await import("./reactPreviewPagesProvision");
      const admission=await requestOwnedPagesOrigin(input.buildProjectId,input.access.userId);
      if(admission==="capacity")
        throw new ReactPreviewRequestError("BUILD_PREVIEW_ORIGIN_CAPACITY","Preview capacity is temporarily full. Your saved project is unchanged.",503);
      if(admission==="pending")
        throw new ReactPreviewRequestError("BUILD_PREVIEW_ORIGIN_PROVISIONING","Preparing isolated preview origin.",202);
      await assertOwnedPagesPreviewOriginReady(input.buildProjectId, new URL(documentUrl).hostname);
    } catch(error) {
      if(error instanceof ReactPreviewRequestError&&["BUILD_PREVIEW_ORIGIN_PROVISIONING","BUILD_PREVIEW_ORIGIN_CAPACITY"].includes(error.code))throw error;
      console.warn("[zoebuild preview admission]",{requestId:input.requestId,stage:"preview-origin"});
      throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Development preview is not ready.",503);
    }
  }
  // A grant is renderable only after the exact lease answers an idempotent
  // HTTP probe under current runtime/database authority. This also converts a
  // stale ingress identity into the canonical bounded lifecycle recovery path
  // before the editor declares the document ready. Never probe by replaying an
  // application mutation.
  try{
    const probeStarted=performance.now();
    const host=new URL(documentUrl).hostname;
    const actorKey=await requireRunnerActorKey(input.access.userId);
    const probe=await proxyNativeDevelopmentApplicationAtRunner({actorKey,previewId:input.previewId,
      buildProjectId:input.buildProjectId,sourceVersion:input.sourceVersion,requestId:input.requestId,
      remainingRunnerMs:timing.nativeHttp.runnerMs-(performance.now()-probeStarted),
      request:{operation:"native-application-http",path:"/",method:"HEAD",accept:"text/html",contentType:"",cookie:"",range:"",host,origin:new URL(documentUrl).origin,serverFn:false,bodyBase64:""}});
    if(probe.sourceVersion!==input.sourceVersion||probe.response.status<200||probe.response.status>=400)
      throw new Error("Preview unavailable.");
  }catch(error){
    // Only the service-authenticated stale-route class proves the old lease
    // cannot be used. An application HEAD 404 or a transport 503 does not.
    if(error instanceof RunnerHttpError&&error.status===410&&error.code==="PREVIEW_ROUTE_STALE")
      throw new ReactPreviewRequestError("BUILD_PREVIEW_NOT_FOUND","The previous preview lease is no longer available.",404);
    console.warn("[zoebuild preview admission]",{requestId:input.requestId,stage:"runner-head-probe"});
    throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Development preview is not ready.",503);
  }
  const challengeToken=await createNativePreviewAdmissionChallenge({
    userId:input.access.userId,
    buildProjectId:input.buildProjectId,
    previewId:input.previewId,
    sourceVersion:input.sourceVersion,
    applicationHost:new URL(documentUrl).hostname,
    editorOrigin:config.editorOrigin,
    requestedPath,
  });
  return {
    basePath:documentUrl,
    documentUrl,
    admissionUrl:`${documentUrl.slice(0,-1)}${NATIVE_PREVIEW_ADMISSION_PATH}`,
    challengeToken,
    challengeExpiresInMs:timing.authorization.admissionChallengeMs,
  };
}
