import {verificationFailure} from "./verificationFailure";
import type {ZoeAgentVerificationInterruption} from "./zoeAgentCheckpointState";
import {exactFunctionalPass,functionalFailedStep} from "./zoeAgentFunctionalVerification";
import {isHealthHttpEvidence,type HealthHttpEvidence,type TanstackWorkerHealthDiagnosticV1,isTanstackWorkerBrowserDiagnostic,type BrowserFunctionalChecks, type TanstackWorkerBrowserDiagnosticV1} from "@zoeskoul/build-executor-contracts";
import type { RunnerBuildFeedback } from "@zoeskoul/platform-server/server/runnerClient";
import type { TanstackCandidateBuildVerification } from "./zoeTanstackWorkerCandidate";

export type ZoeAgentBuildFeedback = Readonly<
  {state:"passed"} |
  {state:"functional-repair";failedStep:number} |
  {state:"repair"; diagnostics:readonly Readonly<{code:string;path:string;line:number;column:number}>[]} |
  {state:"build-investigation"; evidence:RunnerBuildFeedback; globalCompilerCodes:readonly string[]} |
  {state:"runtime-repair"; diagnostic:Readonly<{code:"SSR_HTTP_500";route:"/";status:500}>} |
  {state:"browser-repair"; diagnostic:Readonly<{code:"BROWSER_PAGE_EXCEPTION";route:"/"} | {code:"BROWSER_HYDRATION_MISMATCH"}>} |
  {state:"source-investigation"; diagnostic:Readonly<{code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"|"SSR_DOCUMENT_INCOMPLETE";route:"/"} | {code:TanstackWorkerHealthDiagnosticV1;route:"/api/health";http?:HealthHttpEvidence}>} |
  {state:"paused"; verificationPause?:Exclude<TanstackWorkerBrowserDiagnosticV1,"BROWSER_PAGE_EXCEPTION"|"BROWSER_HYDRATION_MISMATCH">;verificationInterruption?:ZoeAgentVerificationInterruption}
>;

/** Bounded artifact-bound evidence. Browser smoke does not establish functional correctness. */
export function hasPassedZoeAgentRuntime(value:TanstackCandidateBuildVerification):boolean {
  const smoke=value.runtimeSmoke;
  return !!value.artifactSha256 && /^[a-f0-9]{64}$/.test(value.artifactSha256) &&
    smoke?.state==="passed" && smoke.artifactSha256===value.artifactSha256 &&
    smoke.homeStatus===200 && smoke.healthStatus===200 && smoke.verifiedClientAssets===2 &&
    smoke.browserSmoke==="passed" && value.browser==="smoke-passed";
}

/** Only source-scoped evidence from the existing authenticated Runner verifier.
 * Never give arbitrary compiler prose, stdout, environment values or protected
 * source paths to the model. Infrastructure failures are not code diagnoses. */
export function classifyZoeAgentBuildFeedback(value:TanstackCandidateBuildVerification,
  sourceVersion:number,editablePaths:ReadonlySet<string>,requireRuntimeReceipt=false,allowSourceInvestigation=false,browserChecks?:BrowserFunctionalChecks):ZoeAgentBuildFeedback {
  if(value.sourceVersion!==sourceVersion)return {state:"paused"};
  const smoke=value.runtimeSmoke;
  if(value.state!=="passed"&&["platform-contract","transport","infrastructure","storage","media-integrity","capacity"].includes(verificationFailure(value)))
    return {state:"paused"};
  const digestBound=!!value.artifactSha256 && /^[a-f0-9]{64}$/.test(value.artifactSha256) &&
    !!value.snapshotSha256 && /^[a-f0-9]{64}$/.test(value.snapshotSha256) && smoke?.artifactSha256===value.artifactSha256;
  if(browserChecks){
    const failedStep=functionalFailedStep(value,browserChecks);
    if(failedStep!==null)return {state:"functional-repair",failedStep};
    if(value.state==="passed" && !exactFunctionalPass(value,browserChecks))return {state:"paused"};
  }
  // The required HTTP health contract is not optional functional testing.
  // Investigate only exact artifact-bound route/payload evidence. Transport,
  // database, ambiguous 5xx and other uncertain outcomes are not source diagnoses.
  if(requireRuntimeReceipt && value.state==="not-run" && value.reason==="runner-runtime-unverified" &&
    value.browser==="not-run" && digestBound && smoke?.state==="failed" && smoke.stage==="health" &&
    smoke.healthDiagnostic?.startsWith("HEALTH_ENDPOINT_")){
    if(smoke.healthHttp!==undefined){
      if(isHealthHttpEvidence(smoke.healthHttp,smoke.healthDiagnostic)&&
          [200,301,302,303,307,308,401,403,404,405,500].includes(smoke.healthHttp.status))
        return {state:"source-investigation",diagnostic:{code:smoke.healthDiagnostic,route:"/api/health",http:smoke.healthHttp}};
      return {state:"paused"};
    }
    if(smoke.healthDiagnostic==="HEALTH_ENDPOINT_NOT_FOUND"||smoke.healthDiagnostic==="HEALTH_ENDPOINT_CONTENT_TYPE"||smoke.healthDiagnostic==="HEALTH_ENDPOINT_PAYLOAD_INVALID")
    return {state:"source-investigation",diagnostic:{code:smoke.healthDiagnostic,route:"/api/health"}};
  }
  // An explicitly upgraded task may inspect an artifact-bound source/policy
  // observation, without pretending it establishes a source location. Other
  // uncertain resource/relay/timeout failures keep the original pause behavior.
  if(allowSourceInvestigation && value.state==="not-run" && value.reason==="runner-runtime-unverified" &&
    value.browser==="not-run" && digestBound && smoke?.state==="failed"){
    if(smoke.stage==="browser" && smoke.browserDiagnostic==="BROWSER_EXTERNAL_RESOURCE_BLOCKED")
      return {state:"source-investigation",diagnostic:{code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",route:"/"}};
    const ssr="ssrDiagnostic" in smoke ? smoke.ssrDiagnostic : undefined;
    if(smoke.stage==="ssr" && ssr && typeof ssr==="object" && "code" in ssr && ssr.code==="SSR_DOCUMENT_INCOMPLETE")
      return {state:"source-investigation",diagnostic:{code:"SSR_DOCUMENT_INCOMPLETE",route:"/"}};
  }
  if(value.state==="not-run" && value.reason==="runner-runtime-unverified" && value.browser==="not-run" &&
    digestBound && smoke?.state==="failed" && smoke.stage==="browser" &&
    isTanstackWorkerBrowserDiagnostic(smoke.browserDiagnostic) && smoke.browserDiagnostic!=="BROWSER_PAGE_EXCEPTION" && smoke.browserDiagnostic!=="BROWSER_HYDRATION_MISMATCH")
    return {state:"paused",verificationPause:smoke.browserDiagnostic};
  if(value.state==="failed" && value.reason==="runner-runtime-rejected") {
    if(digestBound && smoke?.state==="failed"){
      if(value.browser==="not-run" && smoke.stage==="ssr" && smoke.homeStatus===500)
        return {state:"runtime-repair",diagnostic:{code:"SSR_HTTP_500",route:"/",status:500}};
      if(value.browser==="smoke-failed" && smoke.stage==="browser" && smoke.browserDiagnostic==="BROWSER_PAGE_EXCEPTION")
        return {state:"browser-repair",diagnostic:{code:"BROWSER_PAGE_EXCEPTION",route:"/"}};
      if(value.browser==="smoke-failed" && smoke.stage==="browser" && smoke.browserDiagnostic==="BROWSER_HYDRATION_MISMATCH")
        return {state:"browser-repair",diagnostic:{code:"BROWSER_HYDRATION_MISMATCH"}};
    }
    return {state:"paused"};
  }
  if(value.state==="passed" && !hasPassedZoeAgentRuntime(value))return {state:"paused"};
  if(value.state==="passed" && value.reason==="runner-passed" &&
    value.snapshotSha256 && /^[a-f0-9]{64}$/.test(value.snapshotSha256) &&
    value.artifactSha256 && /^[a-f0-9]{64}$/.test(value.artifactSha256))return {state:"passed"};
  if(value.browser!=="not-run")return {state:"paused"};
  const d=value.buildDiagnostic;
  if(value.state!=="failed" || value.reason!=="runner-build-rejected" ||
    !value.snapshotSha256 || !/^[a-f0-9]{64}$/.test(value.snapshotSha256) ||
    !d || d.stage!=="build" || d.category!=="nonzero-exit" || d.oomKilled || d.timedOut ||
    d.logProbe!=="available" || d.exitCode===null || !Number.isSafeInteger(d.exitCode) || d.exitCode<1 || d.exitCode>255 ||
    !Array.isArray(d.compilerDiagnostics) || d.compilerDiagnostics.length>16)return {state:"paused"};
  const diagnostics:Array<{code:string;path:string;line:number;column:number}>=[];
  for(const item of d.compilerDiagnostics){
    if(typeof item.code!=="string" || !/^TS\d{4,5}$/.test(item.code) || typeof item.path!=="string" ||
      item.path.length>240 || !editablePaths.has(item.path) || item.line===null || item.column===null ||
      !Number.isSafeInteger(item.line) || item.line<1 || item.line>1_000_000 ||
      !Number.isSafeInteger(item.column) || item.column<1 || item.column>1_000_000)continue;
    diagnostics.push({code:item.code,path:item.path,line:item.line,column:item.column});
  }
  if(diagnostics.length)return {state:"repair",diagnostics};
  // A known build tool failed, but no precise editable TypeScript location
  // was supplied. Its source-scoped bundler markers (if any) are observations,
  // not proof of a cause. Unknown causes may be investigated once per draft.
  const evidence=d.buildFeedback;
  if(evidence && (evidence.tool==="vite" || evidence.tool==="tsc")){
    return {state:"build-investigation",evidence:{tool:evidence.tool,issues:evidence.issues.filter(item=>item.path===null||editablePaths.has(item.path))},
      globalCompilerCodes:d.compilerDiagnostics.filter(item=>item.path===null && /^TS\d{4,5}$/.test(item.code)).map(item=>item.code)};
  }
  return {state:"paused"};
}
