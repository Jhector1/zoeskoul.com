import "server-only";

import {requireOwnedReactPreviewHead,ReactPreviewRequestError} from "@/lib/build/reactPreviewServer";
import {revokeDurablePreviewGrants} from "./reactPreviewDevelopmentDurableGrant";

type Access=Parameters<typeof requireOwnedReactPreviewHead>[0]["access"];

/** Revoke every native application session for a stopped preview. */
export async function revokeOwnedDevelopmentPreviewGrants(input:Readonly<{
  access:Access;
  buildProjectId:string;
  previewId:string;
}>):Promise<void> {
  if(!input.access.userId)
    throw new ReactPreviewRequestError("BUILD_AUTH_REQUIRED","Unauthorized.",401);
  await requireOwnedReactPreviewHead({revokeOnly:true,access:input.access,buildProjectId:input.buildProjectId});
  await revokeDurablePreviewGrants({
    userId:input.access.userId,
    buildProjectId:input.buildProjectId,
    previewId:input.previewId,
  });
}
