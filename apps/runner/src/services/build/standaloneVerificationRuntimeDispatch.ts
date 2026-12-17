import {parseStandaloneRuntimeChecks,STANDALONE_SKIPPED_READBACK_SHA256,isStandaloneRenderSmokeEvidence,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {TrustedProductionBuildStepFailure} from "./productionBuildStepFailure.js";
import {StandaloneRuntimeBrowserRejection,StandaloneRuntimeRelayFailure} from "./standaloneRuntimeBrowserRejection.js";
import {createHash} from "node:crypto";
import {type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {executeScopedStandaloneVerificationRuntime,standaloneVerificationRuntimeAllowed} from "./standaloneVerificationMigrationBinding.js";
import {requestStandaloneDatabaseVerificationAuthority} from "./tanstackSavedSourceAuthorityClient.js";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
import {authorizeTanstackBuildDependencies} from "./tanstackPreviewSourceAuthorization.js";
import type {StandaloneVerificationExecutionScope} from "./standaloneDatabaseSandbox.js";
function need(ok:unknown):asserts ok {if(!ok)throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");}
const SHA=/^[a-f0-9]{64}$/;
type RunnerScope=Parameters<typeof executeScopedStandaloneVerificationRuntime>[2];
type Deps=Readonly<{env?:Readonly<Record<string,string|undefined>>;execute?:typeof executeScopedStandaloneVerificationRuntime;authority?:typeof requestStandaloneDatabaseVerificationAuthority;authorize?:typeof authorizeTanstackBuildDependencies;reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void}>;
/** Service-only browser verification. The authority consumes a durable claim
 * before granting the runtime credential; a browser pass alone is not success.
 * Independent SQL readback is mandatory. */
export async function dispatchScopedVerificationRuntime(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,deps:Deps={}){
 const env=deps.env??process.env;
 need(standaloneVerificationRuntimeAllowed(scope,env)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request)&&runner.filesystemPolicy==="shared-group-v1"&&runner.sandboxUser==="1000:0");
 const {checks:browser,renderSmoke}=parseStandaloneRuntimeChecks(request.browserChecks),browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 (deps.authorize??authorizeTanstackBuildDependencies)(request);
 const result=await (async()=>{
  try{return await (deps.execute??executeScopedStandaloneVerificationRuntime)(request,scope,runner,undefined,deps.reportProgress);}
  catch(error){
   // The canonical build step runs before any runtime credential claim.
   if(error instanceof TrustedProductionBuildStepFailure)throw error;
   if(error instanceof StandaloneRuntimeRelayFailure){
    const failure=error.evidence;
    need(SHA.test(failure.artifactSha256)&&failure.browserSha256===browserSha256&&failure.code==="BROWSER_RELAY_FAILURE");
    const ack=await (deps.authority??requestStandaloneDatabaseVerificationAuthority)(scope.ownerKey,{action:"runtime-relay-failure",projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,failure});
    need(!!ack&&typeof ack==="object"&&"ok" in ack&&ack.ok===true);
   }
   if(!renderSmoke&&error instanceof StandaloneRuntimeBrowserRejection){
    const rejection=error.evidence;
    need(SHA.test(rejection.artifactSha256)&&rejection.browserSha256===browserSha256&&Number.isSafeInteger(rejection.failedStep)&&rejection.failedStep>=0&&rejection.failedStep<browser.length);
    const ack=await (deps.authority??requestStandaloneDatabaseVerificationAuthority)(scope.ownerKey,{action:"runtime-reject",projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,rejection});
    need(!!ack&&typeof ack==="object"&&"ok" in ack&&ack.ok===true);
   }
   // No success receipt and no retry, even if the failure journal was retained.
   throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
  }
 })();
 if(renderSmoke){
  need(result.state==="database-runtime-smoke-verified-unpromoted"&&result.projectId===scope.projectId&&result.sourceVersion===scope.sourceVersion&&result.attemptId===scope.attemptId&&result.snapshotSha256===scope.snapshotSha256&&SHA.test(result.artifactSha256)&&result.functionalVerification===null&&!("privateApiVerification" in result)&&isStandaloneRenderSmokeEvidence(result.smokeEvidence)&&Object.keys(result.smokeEvidence).length===4);
  const evidence={artifactSha256:result.artifactSha256,browserSha256,browserSteps:0,apiSha256:null,apiSteps:0,...standaloneRenderSmokeEvidence()};
  deps.reportProgress?.("database-readback");
  const reply=await (deps.authority??requestStandaloneDatabaseVerificationAuthority)(scope.ownerKey,{action:"runtime-complete",projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,evidence});
  const ack=reply as {ok?:unknown;readback?:{readbackSha256?:unknown;checksPassed?:unknown;state?:unknown}}|null;
  need(ack?.ok===true&&ack.readback?.readbackSha256===STANDALONE_SKIPPED_READBACK_SHA256&&ack.readback?.checksPassed===0&&ack.readback?.state==="skipped");
  return Object.freeze({...result,privateApiVerification:null,readback:{readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped" as const}});
 }
 const functional=result.functionalVerification,privateApi="privateApiVerification" in result?result.privateApiVerification:undefined;
 need(result.state==="database-runtime-browser-verified-unpromoted"&&result.projectId===scope.projectId&&result.sourceVersion===scope.sourceVersion&&result.attemptId===scope.attemptId&&result.snapshotSha256===scope.snapshotSha256&&SHA.test(result.artifactSha256)&&functional&&"stepsPassed" in functional&&functional.planSha256===browserSha256&&functional.stepsPassed===browser.length&&privateApi===undefined);
 const evidence={artifactSha256:result.artifactSha256,browserSha256,browserSteps:browser.length,apiSha256:null,apiSteps:0};
 deps.reportProgress?.("database-readback");
 const reply=await (deps.authority??requestStandaloneDatabaseVerificationAuthority)(scope.ownerKey,{action:"runtime-complete",projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId:scope.attemptId,snapshotSha256:scope.snapshotSha256,evidence});
 const ack=reply as {ok?:unknown;readback?:{readbackSha256?:unknown;checksPassed?:unknown}}|null;
 need(ack?.ok===true&&ack.readback&&typeof ack.readback.readbackSha256==="string"&&SHA.test(ack.readback.readbackSha256)&&typeof ack.readback.checksPassed==="number"&&Number.isSafeInteger(ack.readback.checksPassed)&&ack.readback.checksPassed>=1&&ack.readback.checksPassed<=4);
 return Object.freeze({...result,privateApiVerification:null,state:"database-runtime-readback-verified-unpromoted" as const,readback:{readbackSha256:ack.readback.readbackSha256,checksPassed:ack.readback.checksPassed}});
}
