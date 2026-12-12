import "server-only";

import { requireOwnedReactPreviewHead, ReactPreviewRequestError } from "@/lib/build/reactPreviewServer";
import { createNativePreviewAdmissionChallenge, NATIVE_PREVIEW_ADMISSION_PATH } from "./reactPreviewApplicationAdmission";
import { nativePreviewApplicationOrigin, resolveNativePreviewOriginConfig } from "./reactPreviewApplicationOrigin";

/** Mint the one-time POST admission challenge for the project's stable native
 * application origin. No renderable URL contains a credential. */
export async function issueOwnedDevelopmentPreviewBrowserRead(input:Readonly<{
  access:Parameters<typeof requireOwnedReactPreviewHead>[0]["access"];
  buildProjectId:string;
  previewId:string;
  sourceVersion:number;
}>) {
  if(!input.access.userId)
    throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  const project=await requireOwnedReactPreviewHead({access:input.access,buildProjectId:input.buildProjectId});
  if(!Number.isSafeInteger(input.sourceVersion) || input.sourceVersion<1 || project.sourceVersion!==input.sourceVersion)
    throw new ReactPreviewRequestError("BUILD_PREVIEW_SOURCE_CONFLICT","Preview source is stale.",409);
  const config=resolveNativePreviewOriginConfig();
  const documentUrl=nativePreviewApplicationOrigin(input.buildProjectId,config)+"/";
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
