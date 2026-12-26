import {recoverPublicMedia} from "./tanstackPublicMedia.js";
import {trustedTanstackDevelopmentSources} from "./tanstackDevelopmentSourceStore.js";
import {assertPreviewToolchainPath} from "./zoeToolchain.js";
import {sharedFullStackPreviews,type SharedFullStackPreviewRegistry} from "./sharedPreviewRegistry.js";
import {ZOEBUILD_TIMING} from "@zoeskoul/build-executor-contracts";
import {performance} from "node:perf_hooks";
import {fetchNativeApplicationHttpInsideSandbox,TanstackPreviewTransportError} from "./tanstackPreviewDockerTransport.js";
import {parseNativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp.js";
import {tanstackNativePreviewAllowedHost} from "./tanstackPreviewRuntimePolicy.js";
import {standaloneDatabasePreviewAvailability, StandaloneDatabasePreviewUnavailable} from "./standaloneDatabasePreviewBinding.js";

export async function fetchOwnedNativeDevelopmentApplication(input:Readonly<{
  ownerKey:string;previewId:string;buildProjectId:string;sourceVersion:number;request:unknown;deadlineAtMs?:number;
}>,deps:Readonly<{
  registry:Pick<SharedFullStackPreviewRegistry,"assertDevelopmentReadOpen"|"touch">;
  transport:typeof fetchNativeApplicationHttpInsideSandbox;
}>={registry:sharedFullStackPreviews,transport:fetchNativeApplicationHttpInsideSandbox}){
  // Convert the authenticated cross-host wall-clock deadline to a local
  // monotonic budget, capped even if the clocks disagree. Legacy callers
  // receive the same bounded default. The owner fence still precedes dispatch.
  const maximum=ZOEBUILD_TIMING.nativeHttp.runnerMs;
  const budget=input.deadlineAtMs===undefined?maximum:Math.min(maximum,input.deadlineAtMs-Date.now());
  const deadline=performance.now()+budget;
  const remaining=()=>{
    const ms=Math.floor(deadline-performance.now());
    if(!Number.isSafeInteger(ms)||ms<1)throw new TanstackPreviewTransportError("deadline");
    return ms;
  };
  const identity={ownerKey:input.ownerKey,previewId:input.previewId,buildProjectId:input.buildProjectId,sourceVersion:input.sourceVersion};
  const before=deps.registry.assertDevelopmentReadOpen(identity);
  const request=parseNativeApplicationHttpRequest(input.request);
  if(request.host!==tanstackNativePreviewAllowedHost(input.buildProjectId,process.env.ZOEBUILD_APPLICATION_PREVIEW_DOMAIN))throw new Error("NATIVE_APPLICATION_REQUEST_DENIED");
  assertPreviewToolchainPath(request.path,before.identity.toolchain);
  const databaseState=standaloneDatabasePreviewAvailability(before.containerId);
  if(databaseState==="retired"||databaseState==="suspended"&&(request.serverFn||request.path.startsWith("/_serverFn/")||(request.method==="HEAD"&&request.path==="/"&&request.cookie==="")))
    throw new StandaloneDatabasePreviewUnavailable();
  let response=await deps.transport(before.containerId,request,{requestBudgetMs:remaining()});
  remaining();
  const after=deps.registry.assertDevelopmentReadOpen(identity);
  if(after.containerId!==before.containerId||after.basePath!==before.basePath||
      after.identity.fingerprint!==before.identity.fingerprint)throw new Error("Preview not found.");
  // A concurrent successful request may have replaced the lease object
  // just to touch activity. Resolve the rechecked current object synchronously.
  if(response.status===404&&!response.setCookies.length&&!response.headers.location&&request.path.startsWith("/media/")){
    const source=trustedTanstackDevelopmentSources.resolve(after);
    if(source)response=recoverPublicMedia(request,source)??response;
    remaining();
  }
  // Background gateway heartbeats are liveness checks, not user activity.
  if(!(request.method==="HEAD"&&request.path==="/"&&!request.cookie))
    deps.registry.touch(input.previewId,Date.now());
  return {sourceVersion:after.sourceVersion,response};
}
