import "server-only";

import { requireOwnedReactPreviewHead, ReactPreviewRequestError } from "@/lib/build/reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import { createNativePreviewAdmissionChallenge, NATIVE_PREVIEW_ADMISSION_PATH } from "./reactPreviewApplicationAdmission";
import { nativePreviewApplicationOrigin, resolveNativePreviewOriginConfig } from "./reactPreviewApplicationOrigin";
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";

/** Mint the one-time POST admission challenge for the project's stable native
 * application origin. No renderable URL contains a credential. */
export async function issueOwnedDevelopmentPreviewBrowserRead(input:Readonly<{
  access:Parameters<typeof requireOwnedReactPreviewHead>[0]["access"];
  buildProjectId:string;
  previewId:string;
  sourceVersion:number;
  requestId?:string;
}>) {
  if(!input.access.userId)
    throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  const project=await requireOwnedReactPreviewHead({access:input.access,buildProjectId:input.buildProjectId});
  if(!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion<1 || project.sourceVersion!==input.sourceVersion)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
  const config=resolveNativePreviewOriginConfig();
  const documentUrl=nativePreviewApplicationOrigin(input.buildProjectId,config)+"/";
  if(config.provider==="fly"){
    try {
      const {assertOwnedFlyPreviewOriginReady}=await import("./reactPreviewFlyOriginAuthority");
      const {requestOwnedFlyOrigin}=await import("./reactPreviewFlyProvision");
      if(await requestOwnedFlyOrigin(input.buildProjectId,input.access.userId)==="pending")
        throw new ReactPreviewRequestError("BUILD_PREVIEW_ORIGIN_PROVISIONING","Preparing isolated preview origin.",202);
      await assertOwnedFlyPreviewOriginReady(input.buildProjectId, new URL(documentUrl).hostname);
    } catch(error) {
      if(error instanceof ReactPreviewRequestError&&error.code==="BUILD_PREVIEW_ORIGIN_PROVISIONING")throw error;
      throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Development preview is not ready.",503);
    }
  }
  // A grant is renderable only after the exact lease answers an idempotent
  // HTTP probe under current runtime/database authority. This also converts a
  // stale ingress identity into the canonical bounded lifecycle recovery path
  // before the editor declares the document ready. Never probe by replaying an
  // application mutation.
  try{
    const host=new URL(documentUrl).hostname;
    const actorKey=await requireRunnerActorKey(input.access.userId);
    const probe=await proxyNativeDevelopmentApplicationAtRunner({actorKey,previewId:input.previewId,
      buildProjectId:input.buildProjectId,sourceVersion:input.sourceVersion,requestId:input.requestId,
      request:{operation:"native-application-http",path:"/",method:"HEAD",accept:"text/html",contentType:"",cookie:"",range:"",host,origin:new URL(documentUrl).origin,serverFn:false,bodyBase64:""}});
    if(probe.sourceVersion!==input.sourceVersion||probe.response.status<200||probe.response.status>=400)
      throw new Error("Preview unavailable.");
  }catch{
    throw new ReactPreviewRequestError("BUILD_PREVIEW_UNAVAILABLE","Development preview is not ready.",503);
  }
  const challengeToken=await createNativePreviewAdmissionChallenge({
    userId:input.access.userId,
    buildProjectId:input.buildProjectId,
    previewId:input.previewId,
    sourceVersion:input.sourceVersion,
    applicationHost:new URL(documentUrl).hostname,
    editorOrigin:config.editorOrigin,
    requestedPath:"/",
  });
  return {
    basePath:documentUrl,
    documentUrl,
    admissionUrl:`${documentUrl.slice(0,-1)}${NATIVE_PREVIEW_ADMISSION_PATH}`,
    challengeToken,
    challengeExpiresInMs:30_000,
  };
}
