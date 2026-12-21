import {PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import {parseStandaloneRuntimeChecks,STANDALONE_SKIPPED_READBACK_SHA256,isStandaloneRenderSmokeEvidence,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {TrustedProductionBuildStepFailure} from "./productionBuildStepFailure.js";
import {StandaloneRuntimeBrowserRejection,StandaloneRuntimeRelayFailure} from "./standaloneRuntimeBrowserRejection.js";
import {createHash} from "node:crypto";
import {type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import {executeScopedStandaloneVerificationRuntime,executeScopedStandalonePublicationRuntime,standaloneVerificationRuntimeAllowed} from "./standaloneVerificationMigrationBinding.js";
import {requestStandaloneDatabaseVerificationAuthority} from "./tanstackSavedSourceAuthorityClient.js";
import {mintDependencyExportTicket} from "./runtimeDependencyExport.js";
import {env as runnerEnv} from "../../lib/env.js";
import {workerVerificationSnapshot} from "./tanstackWorkerRuntimePolicy.js";
import {authorizeTanstackBuildDependencies} from "./tanstackPreviewSourceAuthorization.js";
import type {StandaloneVerificationExecutionScope} from "./standaloneDatabaseSandbox.js";
function need(ok:unknown):asserts ok {if(!ok)throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");}
const SHA=/^[a-f0-9]{64}$/;
type RunnerScope=Parameters<typeof executeScopedStandaloneVerificationRuntime>[2];
type Deps=Readonly<{env?:Readonly<Record<string,string|undefined>>;execute?:typeof executeScopedStandaloneVerificationRuntime;publication?:true;executePublication?:typeof executeScopedStandalonePublicationRuntime;authority?:typeof requestStandaloneDatabaseVerificationAuthority;authorize?:typeof authorizeTanstackBuildDependencies;reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void}>;
/** Service-only browser verification. The authority consumes a durable claim
 * before granting the runtime credential; a browser pass alone is not success.
 * Independent SQL readback is mandatory. */
export async function dispatchScopedVerificationRuntime(request:ProductionBuildJobRequestV1,scope:StandaloneVerificationExecutionScope,runner:RunnerScope,deps:Deps={}){
 const env=deps.env??process.env;
 need(standaloneVerificationRuntimeAllowed(scope,env)&&scope.projectId===request.buildProjectId&&scope.sourceVersion===request.sourceVersion&&scope.snapshotSha256===workerVerificationSnapshot(request)&&runner.filesystemPolicy==="shared-group-v1"&&runner.sandboxUser==="1000:0");
 const {checks:browser,renderSmoke}=parseStandaloneRuntimeChecks(request.browserChecks),browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 need(!deps.publication||(renderSmoke&&scope.sourceVersion>0));
 (deps.authorize??authorizeTanstackBuildDependencies)(request);
 const capture:{build?:import("@zoeskoul/build-executor-contracts").TanstackWorkerBuildExecutionResponseV1["result"]}={};
 const result=await (async()=>{
  try{
   if(deps.publication){const candidate=await (deps.executePublication??executeScopedStandalonePublicationRuntime)(request,scope,runner,deps.reportProgress);capture.build=candidate.build;return candidate.receipt;}
   return await (deps.execute??executeScopedStandaloneVerificationRuntime)(request,scope,runner,undefined,deps.reportProgress);
  }
  catch(error){
   // The canonical build step runs before any runtime credential claim.
   if(error instanceof TrustedProductionBuildStepFailure||deps.publication&&error instanceof PublicationRuntimeAuthorityTimeout)throw error;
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
  const ack=reply as {ok?:unknown;readback?:{readbackSha256?:unknown;checksPassed?:unknown;state?:unknown};publicationExport?:{operationId?:unknown;snapshotSha256?:unknown;artifactSha256?:unknown}}|null;
  need(ack?.ok===true&&ack.readback?.readbackSha256===STANDALONE_SKIPPED_READBACK_SHA256&&ack.readback?.checksPassed===0&&ack.readback?.state==="skipped");
  if(deps.publication){
   const grant=ack.publicationExport,build=capture.build,receipt=build?.runtimeDependencies;
   need(grant?.operationId===scope.attemptId&&grant.snapshotSha256===scope.snapshotSha256&&grant.artifactSha256===result.artifactSha256&&Object.keys(grant).length===3&&build&&receipt&&build.buildProjectId===scope.projectId&&build.sourceVersion===scope.sourceVersion&&build.snapshotSha256===scope.snapshotSha256&&build.artifact.sha256===result.artifactSha256&&receipt.artifactSha256===result.artifactSha256&&receipt.snapshotSha256===scope.snapshotSha256&&build.runtimeSmoke?.state==="passed"&&build.runtimeSmoke.artifactSha256===result.artifactSha256&&build.runtimeSmoke.homeStatus===200&&build.runtimeSmoke.healthStatus===200&&build.runtimeSmoke.verifiedClientAssets===2&&build.runtimeSmoke.browserSmoke==="passed"&&!build.dependencyExportTicket);
   const dependencyExportTicket=mintDependencyExportTicket(scope.ownerKey,{buildProjectId:scope.projectId,sourceVersion:scope.sourceVersion,receipt},runnerEnv.runnerSharedSecret);
   return Object.freeze({...result,privateApiVerification:null,readback:{readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped" as const},publicationBuild:{...build,dependencyExportTicket}});
  }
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
