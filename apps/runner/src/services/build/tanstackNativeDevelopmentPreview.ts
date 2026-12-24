import {assertPreviewToolchainPath} from "./zoeToolchain.js";
import {sharedFullStackPreviews,type SharedFullStackPreviewRegistry} from "./sharedPreviewRegistry.js";
import {fetchNativeApplicationHttpInsideSandbox} from "./tanstackPreviewDockerTransport.js";
import {parseNativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp.js";
import {tanstackNativePreviewAllowedHost} from "./tanstackPreviewRuntimePolicy.js";
import {standaloneDatabasePreviewAvailability, StandaloneDatabasePreviewUnavailable} from "./standaloneDatabasePreviewBinding.js";

export async function fetchOwnedNativeDevelopmentApplication(input:Readonly<{
  ownerKey:string;previewId:string;buildProjectId:string;sourceVersion:number;request:unknown;
}>,deps:Readonly<{
  registry:Pick<SharedFullStackPreviewRegistry,"assertDevelopmentReadOpen"|"touch">;
  transport:typeof fetchNativeApplicationHttpInsideSandbox;
}>={registry:sharedFullStackPreviews,transport:fetchNativeApplicationHttpInsideSandbox}){
  const identity={ownerKey:input.ownerKey,previewId:input.previewId,buildProjectId:input.buildProjectId,sourceVersion:input.sourceVersion};
  const before=deps.registry.assertDevelopmentReadOpen(identity);
  const request=parseNativeApplicationHttpRequest(input.request);
  if(request.host!==tanstackNativePreviewAllowedHost(input.buildProjectId,process.env.ZOEBUILD_APPLICATION_PREVIEW_DOMAIN))throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  assertPreviewToolchainPath(request.path,before.identity.toolchain);
  const databaseState=standaloneDatabasePreviewAvailability(before.containerId);
  if(databaseState==="retired"||databaseState==="suspended"&&(request.serverFn||request.path.startsWith("/_serverFn/")||(request.method==="HEAD"&&request.path==="/"&&request.cookie==="")))
    throw new StandaloneDatabasePreviewUnavailable();
  const response=await deps.transport(before.containerId,request);
  const after=deps.registry.assertDevelopmentReadOpen(identity);
  if(after.containerId!==before.containerId||after.basePath!==before.basePath||
      after.identity.fingerprint!==before.identity.fingerprint)throw new Error("Preview not found.");
  deps.registry.touch(input.previewId,Date.now());
  return {sourceVersion:after.sourceVersion,response};
}
