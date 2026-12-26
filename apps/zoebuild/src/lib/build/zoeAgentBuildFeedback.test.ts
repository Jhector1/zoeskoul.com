import {healthHttpEvidence,healthHttpFailure} from "@zoeskoul/build-executor-contracts";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import { afterEach, beforeEach,describe,expect,it,vi} from "vitest";
import {classifyZoeAgentBuildFeedback} from "./zoeAgentBuildFeedback";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";

// Unit fixtures choose their own receipt policy; never inherit a running editor's flags.
beforeEach(()=>{vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","0");});
afterEach(()=>{vi.unstubAllEnvs();});
const path="src/routes/products.$productId.tsx";
const allowed=new Set([path]);
const failed:TanstackCandidateBuildVerification={state:"failed",reason:"runner-build-rejected",sourceVersion:2,
  verificationId:"fixture",snapshotSha256:"a".repeat(64),artifactSha256:null,capacitySource:null,browser:"not-run",
  buildDiagnostic:{stage:"build",category:"nonzero-exit",exitCode:2,oomKilled:false,timedOut:false,logProbe:"available",
    compilerDiagnostics:[{code:"TS2322",path,line:4,column:9},{code:"TS2307",path:"src/server/private.ts",line:1,column:1}]}};
describe("V1 autonomous build feedback",()=>{
  it("returns only editable candidate compiler locations, including dynamic routes",()=>{
    expect(classifyZoeAgentBuildFeedback(failed,2,allowed)).toEqual({state:"repair",diagnostics:[{code:"TS2322",path,line:4,column:9}]});
  });
  it("requires matching build receipt evidence for success",()=>{
    const artifactSha256="b".repeat(64);
    const passed={...failed,state:"passed" as const,reason:"runner-passed" as const,artifactSha256,browser:"smoke-passed" as const,
      runtimeSmoke:{state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const,browserSmoke:"passed" as const}};
    expect(classifyZoeAgentBuildFeedback(passed,2,allowed)).toEqual({state:"passed"});
    expect(classifyZoeAgentBuildFeedback({...passed,artifactSha256:null},2,allowed)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback(passed,3,allowed)).toEqual({state:"paused"});
  });
  it("pauses infrastructure failures and ambiguous diagnostics without inventing a repair",()=>{
    for(const v of [{...failed,state:"not-run" as const,reason:"runner-timeout" as const},
      {...failed,buildDiagnostic:{...failed.buildDiagnostic!,oomKilled:true}},
      {...failed,buildDiagnostic:{...failed.buildDiagnostic!,stage:"install" as const}},
      {...failed,buildDiagnostic:{...failed.buildDiagnostic!,compilerDiagnostics:[]}}])
      expect(classifyZoeAgentBuildFeedback(v,2,allowed)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback(failed,2,new Set())).toEqual({state:"paused"});
  });
});

describe("V1 artifact-bound runtime feedback",()=>{
  const artifactSha256="b".repeat(64);
  const base={...failed,artifactSha256,buildDiagnostic:undefined};
  const smoke={state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const,browserSmoke:"passed" as const};
  const success={...base,state:"passed" as const,reason:"runner-passed" as const,browser:"smoke-passed" as const};
  const rejected={...base,state:"failed" as const,reason:"runner-runtime-rejected" as const,
    runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"ssr" as const,homeStatus:500 as const}};
  it("does not turn compilation or mismatched HTTP evidence into a runtime pass",()=>{
    expect(classifyZoeAgentBuildFeedback(success,2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...success,runtimeSmoke:smoke},2,allowed,true)).toEqual({state:"passed"});
    expect(classifyZoeAgentBuildFeedback({...success,runtimeSmoke:{...smoke,artifactSha256:"c".repeat(64)}},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...success,runtimeSmoke:rejected.runtimeSmoke},2,allowed,true)).toEqual({state:"paused"});
  });
  it("only returns the actual bounded HTTP failure; ambiguous failures pause",()=>{
    expect(classifyZoeAgentBuildFeedback(rejected,2,allowed,true)).toEqual({state:"runtime-repair",diagnostic:{code:"SSR_HTTP_500",route:"/",status:500}});
    expect(classifyZoeAgentBuildFeedback(rejected,3,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...rejected,snapshotSha256:null},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...rejected,runtimeSmoke:{...rejected.runtimeSmoke,homeStatus:undefined}},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...rejected,runtimeSmoke:{...rejected.runtimeSmoke,stage:"startup"}},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...rejected,state:"not-run",reason:"runner-runtime-unverified"},2,allowed,true)).toEqual({state:"paused"});
  });
});


it("requires browser proof when enabled and only repairs artifact-bound browser exceptions",()=>{
  const artifactSha256="b".repeat(64);
  const base={...failed,state:"passed" as const,reason:"runner-passed" as const,artifactSha256,buildDiagnostic:undefined};
  const smoke={state:"passed" as const,artifactSha256,homeStatus:200 as const,healthStatus:200 as const,verifiedClientAssets:2 as const};
  vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","1");
  try{
    expect(classifyZoeAgentBuildFeedback({...base,runtimeSmoke:smoke},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...base,browser:"smoke-passed",runtimeSmoke:{...smoke,browserSmoke:"passed"}},2,allowed,true)).toEqual({state:"passed"});
    const rejected={...base,state:"failed" as const,reason:"runner-runtime-rejected" as const,browser:"smoke-failed" as const,
      runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"browser" as const,browserDiagnostic:"BROWSER_PAGE_EXCEPTION" as const}};
    expect(classifyZoeAgentBuildFeedback(rejected,2,allowed,true)).toEqual({state:"browser-repair",diagnostic:{code:"BROWSER_PAGE_EXCEPTION",route:"/"}});
    expect(classifyZoeAgentBuildFeedback({...rejected,runtimeSmoke:{...rejected.runtimeSmoke,artifactSha256:"c".repeat(64)}},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...rejected,runtimeSmoke:{...rejected.runtimeSmoke,browserDiagnostic:undefined}},2,allowed,true)).toEqual({state:"paused"});
  }finally{vi.unstubAllEnvs();}
});

it("routes artifact-bound hydration evidence to autonomous browser repair without inventing a route",()=>{
  const artifactSha256="b".repeat(64);
  const rejected:TanstackCandidateBuildVerification={...failed,state:"failed",reason:"runner-runtime-rejected",browser:"smoke-failed",artifactSha256,buildDiagnostic:undefined,
    runtimeSmoke:{state:"failed",artifactSha256,stage:"browser",browserDiagnostic:"BROWSER_HYDRATION_MISMATCH"}};
  expect(classifyZoeAgentBuildFeedback(rejected,2,allowed,true)).toEqual({state:"browser-repair",diagnostic:{code:"BROWSER_HYDRATION_MISMATCH"}});
  expect(classifyZoeAgentBuildFeedback({...rejected,artifactSha256:"c".repeat(64)},2,allowed,true)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback(rejected,3,allowed,true)).toEqual({state:"paused"});
});

it("retains artifact-bound resource pauses without authorizing a text repair",()=>{
  const artifactSha256="b".repeat(64);
  const base={...failed,state:"not-run" as const,reason:"runner-runtime-unverified" as const,artifactSha256,buildDiagnostic:undefined,
    runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"browser" as const,browserDiagnostic:"BROWSER_EXTERNAL_RESOURCE_BLOCKED" as const}};
  expect(classifyZoeAgentBuildFeedback(base,2,allowed,true)).toEqual({state:"paused",verificationPause:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"});
  expect(classifyZoeAgentBuildFeedback({...base,artifactSha256:"c".repeat(64)},2,allowed,true)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback({...base,sourceVersion:3},2,allowed,true)).toEqual({state:"paused"});
});

it("allows explicit investigation only for exact artifact-bound external or incomplete-document evidence",()=>{
  const artifactSha256="b".repeat(64);
  const external={...failed,state:"not-run" as const,reason:"runner-runtime-unverified" as const,artifactSha256,buildDiagnostic:undefined,
    runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"browser" as const,browserDiagnostic:"BROWSER_EXTERNAL_RESOURCE_BLOCKED" as const}};
  const incomplete={...external,runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"ssr" as const,ssrDiagnostic:{code:"SSR_DOCUMENT_INCOMPLETE" as const}}};
  expect(classifyZoeAgentBuildFeedback(external,2,allowed,true,true)).toEqual({state:"source-investigation",diagnostic:{code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED",route:"/"}});
  expect(classifyZoeAgentBuildFeedback(incomplete,2,allowed,true,true)).toEqual({state:"source-investigation",diagnostic:{code:"SSR_DOCUMENT_INCOMPLETE",route:"/"}});
  expect(classifyZoeAgentBuildFeedback(incomplete,2,allowed,true)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback(external,3,allowed,true,true)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback({...external,artifactSha256:"c".repeat(64)},2,allowed,true,true)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback({...external,runtimeSmoke:{...external.runtimeSmoke,browserDiagnostic:"BROWSER_RELAY_FAILURE"}},2,allowed,true,true)).toEqual({state:"paused",verificationPause:"BROWSER_RELAY_FAILURE"});
});


it("investigates actual tool failures even without a TypeScript location, while excluding noneditable references",()=>{
  const issue={code:"UNRESOLVED_IMPORT" as const,path,line:4,column:9,subject:"./missing"};
  const observed={...failed,buildDiagnostic:{...failed.buildDiagnostic!,compilerDiagnostics:[],buildFeedback:{tool:"vite" as const,issues:[issue,{...issue,path:"src/server/private.ts",subject:"PRIVATE"}]}}};
  expect(classifyZoeAgentBuildFeedback(observed,2,allowed)).toEqual({state:"build-investigation",evidence:{tool:"vite",issues:[issue]},globalCompilerCodes:[]});
  expect(classifyZoeAgentBuildFeedback({...observed,buildDiagnostic:{...observed.buildDiagnostic,buildFeedback:{tool:"vite",issues:[]}}},2,allowed)).toEqual({state:"build-investigation",evidence:{tool:"vite",issues:[]},globalCompilerCodes:[]});
  expect(classifyZoeAgentBuildFeedback({...observed,buildDiagnostic:{...observed.buildDiagnostic,timedOut:true}},2,allowed)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback({...observed,buildDiagnostic:{...observed.buildDiagnostic,category:"registry-network"}},2,allowed)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback({...observed,snapshotSha256:null},2,allowed)).toEqual({state:"paused"});
  expect(classifyZoeAgentBuildFeedback(observed,3,allowed)).toEqual({state:"paused"});
});

it("requires exact plan evidence and exposes only a matching failed step",()=>{
  const plan=[{op:"assert-text",text:"Cart ready"}] as const;
  const planSha256=candidateCommitRequestDigest(plan),artifactSha256="b".repeat(64);
  const base={...failed,artifactSha256,buildDiagnostic:undefined};
  const success:TanstackCandidateBuildVerification={...base,state:"passed",reason:"runner-passed",browser:"smoke-passed",runtimeSmoke:{state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed",functionalVerification:{planSha256,stepsPassed:1}}};
  const rejected:TanstackCandidateBuildVerification={...base,state:"not-run",reason:"runner-runtime-unverified",browser:"not-run",runtimeSmoke:{state:"failed",stage:"browser",artifactSha256,browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{planSha256,failedStep:0}}};
  const classify=(value:TanstackCandidateBuildVerification)=>classifyZoeAgentBuildFeedback(value,2,allowed,true,false,plan);
  expect(classify(success)).toEqual({state:"passed"});
  expect(classify({...success,runtimeSmoke:{...success.runtimeSmoke!,functionalVerification:undefined}})).toEqual({state:"paused"});
  expect(classify(rejected)).toEqual({state:"functional-repair",failedStep:0});
  expect(classify({...rejected,artifactSha256:"c".repeat(64)}).state).toBe("paused");
  expect(classify({...rejected,runtimeSmoke:{state:"failed",stage:"browser",artifactSha256,browserDiagnostic:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalVerification:{planSha256,failedStep:1}}}).state).toBe("paused");
  expect(classifyZoeAgentBuildFeedback(rejected,2,allowed,true).state).toBe("paused");
});


it("investigates required HTTP health contract evidence without enabling optional functional verification",()=>{
  const artifactSha256="b".repeat(64);
  const base={...failed,state:"not-run" as const,reason:"runner-runtime-unverified" as const,artifactSha256,buildDiagnostic:undefined};
  for(const code of ["HEALTH_ENDPOINT_NOT_FOUND","HEALTH_ENDPOINT_CONTENT_TYPE","HEALTH_ENDPOINT_PAYLOAD_INVALID"] as const){
    const observed={...base,runtimeSmoke:{state:"failed" as const,artifactSha256,stage:"health" as const,healthDiagnostic:code}};
    expect(classifyZoeAgentBuildFeedback(observed,2,allowed,true,false)).toEqual({state:"source-investigation",diagnostic:{code,route:"/api/health"}});
    expect(classifyZoeAgentBuildFeedback(observed,2,allowed,false,false)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback({...observed,artifactSha256:"c".repeat(64)},2,allowed,true)).toEqual({state:"paused"});
    expect(classifyZoeAgentBuildFeedback(observed,3,allowed,true)).toEqual({state:"paused"});
  }
  for(const code of ["HEALTH_DATABASE_UNCONFIRMED","HEALTH_SSR_UNCONFIRMED","HEALTH_ENDPOINT_SERVER_ERROR","HEALTH_ENDPOINT_STATUS","HEALTH_TRANSPORT_BUSY","HEALTH_TRANSPORT_DOCKER_UNAVAILABLE","HEALTH_TRANSPORT_UNCONFIRMED"] as const){
    expect(classifyZoeAgentBuildFeedback({...base,runtimeSmoke:{state:"failed",artifactSha256,stage:"health",healthDiagnostic:code}},2,allowed,true)).toEqual({state:"paused"});
  }
});

it.each([301,302,307,308,401,403,404,500,503])("uses only exact isolated application HTTP evidence (%s)",status=>{
  const artifactSha256="c".repeat(64),http=healthHttpEvidence(status,"text/html; private=value","same-origin");
  const value={...failed,state:"not-run" as const,reason:"runner-runtime-unverified" as const,artifactSha256,
    runtimeSmoke:{state:"failed" as const,stage:"health" as const,artifactSha256,healthHttp:http,healthDiagnostic:healthHttpFailure(http)}};
  const feedback=classifyZoeAgentBuildFeedback(value,2,allowed,true);
  expect(feedback).toMatchObject(status===503?{state:"paused"}:{state:"source-investigation",diagnostic:{http}});
  expect(JSON.stringify(feedback)).not.toContain("private");
  expect(classifyZoeAgentBuildFeedback({...value,artifactSha256:"a".repeat(64)},2,allowed,true)).toEqual({state:"paused"});
});
