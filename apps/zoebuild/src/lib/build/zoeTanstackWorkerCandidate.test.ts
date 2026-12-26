import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RunnerHttpError, parseRunnerBuildDiagnostic } from "@zoeskoul/platform-server/server/runnerClient";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { sha256 } from "./zoeTargetedSourceEdit";
import { prepareTanstackWorkerEditCandidate, verifyTanstackWorkerEditCandidate } from "./zoeTanstackWorkerCandidate";

const commerceMock=vi.hoisted(()=>({grant:vi.fn(),current:vi.fn()}));
vi.mock("../commerce/candidateCommerceAuthority",()=>({withCandidateCommerceGrant:commerceMock.grant,candidateCommerceEvidenceCurrent:commerceMock.current}));

// Unit fixtures choose their own receipt policy; never inherit a running editor's flags.
beforeEach(()=>{vi.stubEnv("ZOEBUILD_AGENT_BROWSER_VERIFICATION","0");});
afterEach(()=>{vi.unstubAllEnvs();});

type Params = Parameters<typeof verifyTanstackWorkerEditCandidate>[0];
type Dependencies = NonNullable<Params["dependencies"]>;

function workspace(): WorkspaceStateV2 {
  const files: Record<string, string> = {
    "src/router.tsx": "export const router = {};",
    "src/routes/__root.tsx": "export const Route = {};",
    "src/routes/index.tsx": "import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>Old</main>});",
  };
  const nodes: Record<string, unknown>[] = [];
  const folders = new Map<string, string>();
  for (const [path, content] of Object.entries(files)) {
    const parts = path.split("/"); let parentId: string | null = null;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts.slice(0, i + 1).join("/");
      if (!folders.has(key)) {
        const id = `folder:${key}`; folders.set(key, id);
        nodes.push({id, kind:"folder", name:parts[i], parentId, createdAt:1, updatedAt:1});
      }
      parentId = folders.get(key)!;
    }
    nodes.push({id:`file:${path}`,kind:"file",name:parts.at(-1),parentId,content,createdAt:1,updatedAt:1});
  }
  const activeFileId = "file:src/routes/index.tsx";
  return {version:2,language:"web",nodes,activeFileId,entryFileId:activeFileId,
    openTabs:[activeFileId],expanded:["folder:src"],stdin:"",leftPct:25} as unknown as WorkspaceStateV2;
}
const updated = "import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>New</main>});";
const original = "import {createFileRoute} from '@tanstack/react-router'; export const Route=createFileRoute('/')({component:()=> <main>Old</main>});";
const supportFiles=[{path:"package.json",content:"{}"},{path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\n"}];
const candidateFiles=[{path:"src/routes/index.tsx",content:updated},...supportFiles];
const edits = [{path:"src/routes/index.tsx",beforeSha256:sha256(original),content:updated}];
const specification = {} as Params["specification"];
const input = (): Omit<Params, "dependencies"> => ({userId:"merchant-a",buildProjectId:"project-a",
  workspace:workspace(),edits,specification,sourceVersion:7,verificationId:"v-1"});

function trustedExecution(request: {buildProjectId:string;sourceVersion:number;files?:readonly unknown[];binaryFiles?:readonly unknown[]}) {
  const files = [
    {path:"client/assets/main.js",data:"console.log('client')"},
    {path:"server/server.js",data:"export default { fetch() {} }"},
    {path:"server/z-chunk.js",data:'{"name":"site"}'},
  ];
  const hash = createHash("sha256"); let totalBytes = 0;
  const encoded = files.map(({path,data}) => {
    const bytes=Buffer.from(data,"utf8"); totalBytes+=bytes.length;
    hash.update(path).update("\0").update(bytes).update("\0");
    return {path,encoding:"base64",data:bytes.toString("base64")};
  });
  const artifactSha256=hash.digest("hex");
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files??candidateFiles,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
  return {ok:true,result:{protocolVersion:1,operation:"production-build",
    buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
    artifact:{type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",
      entrypoint:"server.js",sha256:artifactSha256,totalBytes,files:encoded},snapshotSha256,
    runtimeSmoke:{state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"}}};
}
function dependencies(opts: {error?: Error; reply?: unknown; limited?: boolean; unavailable?: boolean} = {}) {
  let submitted: {buildProjectId:string;sourceVersion:number}|null = null;
  const prepare = vi.fn(({workspace: edited, buildProjectId, sourceVersion}: {workspace: WorkspaceStateV2;buildProjectId:string;sourceVersion:number}) => {
    const files = edited.nodes.filter(n=>n.kind==="file").map(n=>({path:n.name,content:n.content}));
    expect(files.some(file=>file.content===updated)).toBe(true);
    expect(files.some(file=>file.content===original)).toBe(false);
    submitted = {buildProjectId,sourceVersion};
    return {protocolVersion:1,operation:"production-build",stackId:"tanstack-start-v1",
      templateId:"tanstack-start-v1",buildProjectId,sourceVersion,
      files:candidateFiles};
  });
  const build = vi.fn(async ({request}: {request:{buildProjectId:string;sourceVersion:number;files?:readonly unknown[];binaryFiles?:readonly unknown[]};requestId?:string}) => {
    if (opts.error) throw opts.error;
    return opts.reply ?? trustedExecution(request);
  });
  const limit = vi.fn(async () => opts.unavailable ? null : {ok:opts.limited !== true});
  const actorKey = vi.fn(async () => "service-auth");
  const injected = {prepare,build,limit,actorKey} as unknown as Dependencies;
  return {injected, prepare,build,limit,actorKey, getSubmitted:()=>submitted};
}

describe("P3B7E4B2C exact candidate Worker verification",()=>{
  it("compiles only the in-memory approved changes and checks the authentic Worker receipt",async()=>{
    const deps=dependencies();const source=input();
    const before=source.workspace.nodes.find(n=>n.kind==="file" && n.name==="index.tsx") as {content:string};
    const value=await verifyTanstackWorkerEditCandidate({...source,dependencies:deps.injected});
    expect(value).toMatchObject({state:"passed",reason:"runner-passed",sourceVersion:7,
      verificationId:"v-1",artifactSha256:expect.stringMatching(/^[0-9a-f]{64}$/),browser:"smoke-passed"});
    expect(deps.getSubmitted()).toEqual({buildProjectId:"project-a",sourceVersion:7});
    expect(deps.actorKey).toHaveBeenCalledWith("merchant-a");
    expect(deps.build).toHaveBeenCalledTimes(1);
    expect(before.content).toBe(original); // Never mutated persisted workspace.
  });
  it("fails closed on another project/source and on digest tampering",async()=>{
    for (const reply of [
      {ok:true,result:{...trustedExecution({buildProjectId:"other",sourceVersion:7}).result}},
      trustedExecution({buildProjectId:"project-a",sourceVersion:6}),
      {ok:true,result:{...trustedExecution({buildProjectId:"project-a",sourceVersion:7}).result,
        artifact:{...trustedExecution({buildProjectId:"project-a",sourceVersion:7}).result.artifact,sha256:"0".repeat(64)}}},
    ]) {
      const deps=dependencies({reply});
      const value=await verifyTanstackWorkerEditCandidate({...input(),dependencies:deps.injected});
      expect(value).toMatchObject({state:"not-run",reason:"runner-response-mismatch",artifactSha256:null});
    }
  });
  it("never calls the Runner on local capacity limits or missing admission authority",async()=>{
    for (const opts of [{limited:true},{unavailable:true}]) {
      const deps=dependencies(opts);
      const receipt=await verifyTanstackWorkerEditCandidate({...input(),dependencies:deps.injected});
      expect(receipt.state).toBe("not-run");
      expect(deps.build).not.toHaveBeenCalled();
      expect(deps.actorKey).not.toHaveBeenCalled();
    }
  });
  it("reports compile rejection without treating it as verified source",async()=>{
    const deps=dependencies({error:new RunnerHttpError(422,"private compiler output must not leak")});
    const receipt=await verifyTanstackWorkerEditCandidate({...input(),dependencies:deps.injected});
    expect(receipt).toMatchObject({state:"failed",reason:"runner-build-rejected",artifactSha256:null});
    expect(JSON.stringify(receipt)).not.toContain("private compiler output");
  });
  it("classifies missing Runner, service auth, and outages without a passed flag",async()=>{
    for (const [status,reason] of [[404,"runner-not-found"],[401,"runner-unauthorized"],[429,"capacity"],[503,"capacity"],[504,"runner-timeout"]] as const) {
      const deps=dependencies({error:new RunnerHttpError(status,"secret response")});
      const receipt=await verifyTanstackWorkerEditCandidate({...input(),dependencies:{...deps.injected,sleep:async()=>{},random:()=>0,now:()=>1_000}});
      expect(receipt).toMatchObject({state:"not-run",reason});
    }
  });
  it("preserves correlated sanitized operator diagnostics without exposing Runner prose",async()=>{
    const id="11111111-1111-4111-8111-111111111111";
    const diagnostic={format:1 as const,requestId:id,verificationId:id,workerExecutionId:"22222222-2222-4222-8222-222222222222",candidateSha256:"a".repeat(64),stage:"workspace-cleanup",code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",classification:"recoverable-infrastructure" as const,retryable:true,elapsedMs:147467,dependencyPreparation:"completed" as const,cleanup:"interrupted" as const};
    const deps=dependencies({error:new RunnerHttpError(500,"PRIVATE RUNNER ERROR","RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",undefined,diagnostic)});
    const receipt=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,operationId:"zb:edit:project-a:operation",dependencies:deps.injected});
    expect(receipt).toMatchObject({state:"not-run",reason:"runner-service-error",operatorDiagnostic:{...diagnostic,operationId:"zb:edit:project-a:operation"}});
    expect(JSON.stringify(receipt)).not.toContain("PRIVATE RUNNER ERROR");
  });
  it("reconciles bounded recoverable Runner failures with the same verification identity",async()=>{
    const id="11111111-1111-4111-8111-111111111111",deps=dependencies(),sleep=vi.fn(async()=>{}),recoveries:unknown[]=[];
    deps.build.mockRejectedValueOnce(new RunnerHttpError(500,"temporary","RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED"))
      .mockImplementationOnce(async({request})=>trustedExecution(request));
    const receipt=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery:async state=>{recoveries.push(state)},dependencies:{...deps.injected,sleep,random:()=>0,now:()=>1_000}});
    expect(receipt).toMatchObject({state:"passed",reason:"runner-passed",verificationId:id});
    expect(deps.build).toHaveBeenCalledTimes(2);expect(deps.limit).toHaveBeenCalledOnce();expect(deps.actorKey).toHaveBeenCalledOnce();
    expect(deps.build.mock.calls.map(([call])=>call.requestId)).toEqual([id,id]);expect(sleep).toHaveBeenCalledWith(500);
    expect(recoveries).toEqual([{verificationId:id,attempt:1,maxAttempts:3,nextEligibleAt:1_500,deadlineAt:301_000,classification:"recoverable-infrastructure"}]);
  });
  it("starts retry allowance after a long initial build and propagates a revoked authority",async()=>{
    const id="11111111-1111-4111-8111-111111111111",deps=dependencies();let clock=1_000;
    const sleep=vi.fn(async(ms:number)=>{clock+=ms;});const recoveries:unknown[]=[];
    deps.build.mockImplementationOnce(async()=>{clock+=147_467;throw new RunnerHttpError(500,"temporary");}).mockImplementationOnce(async({request})=>trustedExecution(request));
    const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery:async state=>{recoveries.push(state);},dependencies:{...deps.injected,sleep,random:()=>0,now:()=>clock}});
    expect(result.state).toBe("passed");expect(deps.build).toHaveBeenCalledTimes(2);
    expect(recoveries).toMatchObject([{attempt:1,nextEligibleAt:148_967,deadlineAt:448_467}]);
    const revoked=dependencies(),denied=new Error("AUTHORITY_REVOKED");
    await expect(verifyTanstackWorkerEditCandidate({...input(),verificationId:id,beforeDispatch:async()=>{throw denied;},dependencies:revoked.injected})).rejects.toBe(denied);
    expect(revoked.build).not.toHaveBeenCalled();
  });
  it("bounds capacity recovery and never retries a permanent compiler rejection",async()=>{
    const id="11111111-1111-4111-8111-111111111111",capacity=dependencies(),sleep=vi.fn(async()=>{}),states:unknown[]=[];
    capacity.build.mockRejectedValue(new RunnerHttpError(503,"busy"));
    const exhausted=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery:async state=>{states.push(state)},dependencies:{...capacity.injected,sleep,random:()=>0,now:()=>1_000}});
    expect(exhausted).toMatchObject({state:"not-run",reason:"capacity",recovery:{verificationId:id,attempt:3,maxAttempts:3,nextEligibleAt:null,classification:"temporary-capacity"}});
    expect(capacity.build).toHaveBeenCalledTimes(3);expect(sleep.mock.calls).toEqual([[60_000],[120_000]]);expect(states).toHaveLength(3);
    const rejected=dependencies({error:new RunnerHttpError(422,"compile")}),rejectedSleep=vi.fn(async()=>{});
    expect(await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,dependencies:{...rejected.injected,sleep:rejectedSleep,random:()=>0,now:()=>1_000}})).toMatchObject({state:"failed",reason:"runner-build-rejected"});
    expect(rejected.build).toHaveBeenCalledOnce();expect(rejectedSleep).not.toHaveBeenCalled();
  });
  it("honors explicit permanent Runner diagnostics even on 5xx and retains transport exhaustion evidence",async()=>{
    const id="11111111-1111-4111-8111-111111111111",sleep=vi.fn(async()=>{});
    const permanent={format:1 as const,requestId:id,verificationId:id,workerExecutionId:"22222222-2222-4222-8222-222222222222",candidateSha256:"a".repeat(64),stage:"response-assembly",code:"RUNNER_VERIFICATION_PERMANENT_REJECTION",classification:"permanent-policy" as const,retryable:false,elapsedMs:1_000,dependencyPreparation:"completed" as const,cleanup:"completed" as const};
    const rejected=dependencies({error:new RunnerHttpError(500,"private",permanent.code,undefined,permanent)});
    expect(await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,dependencies:{...rejected.injected,sleep,random:()=>0,now:()=>1_000}})).toMatchObject({state:"not-run",reason:"runner-service-error",operatorDiagnostic:permanent});
    expect(rejected.build).toHaveBeenCalledOnce();expect(sleep).not.toHaveBeenCalled();

    const transport=dependencies({error:new Error("Runner fetch failed for /build/jobs/production-build")});
    const exhausted=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,dependencies:{...transport.injected,sleep,random:()=>0,now:()=>1_000}});
    expect(exhausted).toMatchObject({state:"not-run",reason:"runner-transport",recovery:{verificationId:id,attempt:3,maxAttempts:3,nextEligibleAt:null,classification:"recoverable-infrastructure"}});
    expect(transport.build).toHaveBeenCalledTimes(3);
  });
  it("rejects stale edit hashes before calling the Runner or local capacity",async()=>{
    const deps=dependencies();
    await expect(verifyTanstackWorkerEditCandidate({...input(),edits:[{...edits[0],beforeSha256:"0".repeat(64)}],
      dependencies:deps.injected})).rejects.toThrow();
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.limit).not.toHaveBeenCalled();
  });
  it("does not use client-reported success or persist a new project version",()=>{
    const deps=dependencies();
    const result=prepareTanstackWorkerEditCandidate(input(),deps.injected.prepare);
    expect(result.request.sourceVersion).toBe(7);
    expect(result.snapshotSha256).toMatch(/^[a-f0-9]{64}$/);
    expect("sourceVersionAfterSave" in result).toBe(false);
  });
});


describe("compiler diagnostic boundary",()=>{
  it("retains only bounded candidate locations and never raw compiler prose",async()=>{
    const marker={code:"TS2322",path:"src/routes/index.tsx",line:2,column:3};
    const buildDiagnostic=parseRunnerBuildDiagnostic({stage:"build",category:"nonzero-exit",exitCode:2,
      oomKilled:false,timedOut:false,logProbe:"available",raw:"PRIVATE_SECRET",compilerDiagnostics:[
      {...marker,message:"PRIVATE_SECRET"},{...marker,path:"/secret"},{...marker,line:0},{...marker,code:"PRIVATE_SECRET"},
    ]},{operation:"production-build",files:[{path:marker.path}]});
    expect(buildDiagnostic?.compilerDiagnostics).toEqual([marker]);
    const deps=dependencies({error:new RunnerHttpError(422,"PRIVATE_SECRET","BUILD_COMPILATION_REJECTED",buildDiagnostic)});
    const value=await verifyTanstackWorkerEditCandidate({...input(),dependencies:deps.injected});
    expect(value).toMatchObject({state:"failed",artifactSha256:null,buildDiagnostic:{compilerDiagnostics:[marker]}});
    expect(JSON.stringify(value)).not.toContain("PRIVATE_SECRET");
  });
  it("rejects malformed diagnostic envelopes",()=>{
    expect(parseRunnerBuildDiagnostic({stage:"build",category:"SECRET"},{operation:"production-build",files:[]})).toBeUndefined();
  });
});


describe("U17 saved Worker verification", () => {
  it("rejects edits in saved mode without calling the Runner", async () => {
    const deps = dependencies();
    await expect(verifyTanstackWorkerEditCandidate({...input(), sourceKind:"saved",
      dependencies:deps.injected})).rejects.toThrow("Saved build verification must not include source edits.");
    expect(deps.prepare).not.toHaveBeenCalled();
    expect(deps.build).not.toHaveBeenCalled();
  });
  it("accepts the saved workspace with no edits and binds binary content into its fingerprint", async () => {
    const deps = dependencies();
    const data = Buffer.from("pilot").toString("base64");
    const asset = {path:"pilot.png", encoding:"base64" as const, data,
      mimeType:"image/png" as const, sizeBytes:5, checksum:`sha256:${sha256("pilot")}`};
    const prepare = vi.fn(() => ({protocolVersion:1 as const, operation:"production-build" as const,
      stackId:"tanstack-start-v1", templateId:"tanstack-start-v1", buildProjectId:"project-a",
      sourceVersion:7, files:[{path:"src/routes/index.tsx", content:original},...supportFiles], binaryFiles:[asset]}));
    const saved = {...input(), edits:[], sourceKind:"saved" as const};
    const result = prepareTanstackWorkerEditCandidate(saved, prepare);
    expect(result.snapshotSha256).toBe(createHash("sha256").update(JSON.stringify({files:result.request.files,
      binaryFiles:[asset]})).digest("hex"));
    expect(prepare.mock.calls.length).toBe(1);
    const value = await verifyTanstackWorkerEditCandidate({...saved, dependencies:{...deps.injected,prepare}});
    expect(value).toMatchObject({state:"passed",sourceVersion:7,savedArtifactEvidence:{binaryAssets:[{
      path:"pilot.png",sha256:asset.checksum.slice(7),byteLength:5,clientFileMatch:false,clientInlineMatch:false}]}});
    expect(deps.build).toHaveBeenCalledOnce();
  });
});

describe("V1 candidate runtime requirement",()=>{
  const original=trustedExecution({buildProjectId:"project-a",sourceVersion:7});
  const artifactSha256=original.result.artifact.sha256;
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:candidateFiles,binaryFiles:[]})).digest("hex");
  const smoke={state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2};
  const run=(runtimeSmoke:unknown)=>verifyTanstackWorkerEditCandidate({...input(),requireRuntimeReceipt:true,
    dependencies:{...dependencies({reply:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke}}}).injected,sleep:async()=>{},random:()=>0,now:()=>1_000}});
  it("requires smoke and preserves matching runtime proof for the exact candidate",async()=>{
    await expect(run(undefined)).resolves.toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
    await expect(run(smoke)).resolves.toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
    const browserSmoke={...smoke,browserSmoke:"passed"};
    await expect(run(browserSmoke)).resolves.toMatchObject({state:"passed",runtimeSmoke:browserSmoke,snapshotSha256});
  });
  it("rejects failed runtime evidence without relabeling it as a compiler error",async()=>{
    const runtimeSmoke={state:"failed",artifactSha256,stage:"ssr",homeStatus:500};
    await expect(run(runtimeSmoke)).resolves.toMatchObject({state:"failed",reason:"runner-runtime-rejected",runtimeSmoke});
    await expect(run({state:"failed",artifactSha256,stage:"startup"})).resolves.toMatchObject({state:"not-run",reason:"runner-runtime-unverified"});
    for(const browserDiagnostic of ["BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE"]){
      const runtimeSmoke={state:"failed",artifactSha256,stage:"browser",browserDiagnostic};
      await expect(run(runtimeSmoke)).resolves.toMatchObject({state:"not-run",reason:"runner-runtime-unverified",runtimeSmoke,browser:"not-run"});
    }
  });
});


it("validates the bundler evidence again at the authenticated client boundary",()=>{
  const path="src/routes/index.tsx";
  const issue={code:"UNRESOLVED_IMPORT",path,line:3,column:7,subject:"./missing"};
  const body={operation:"production-build",files:[{path,content:"import x from './missing'"}]};
  const diagnostic={stage:"build",category:"nonzero-exit",exitCode:1,oomKilled:false,timedOut:false,logProbe:"available",compilerDiagnostics:[],
    buildFeedback:{tool:"vite",issues:[{...issue,message:"SECRET"},{...issue,path:"/etc/private.ts"},{...issue,code:"SECRET"},
      {...issue,subject:"NOT_IN_CANDIDATE"},{...issue,line:0},{...issue,path:null,line:null,column:null,subject:"SECRET"}]}};
  const result=parseRunnerBuildDiagnostic(diagnostic,body);
  expect(result?.buildFeedback).toEqual({tool:"vite",issues:[issue,{code:issue.code,path,line:3,column:7},{code:issue.code,path:null,line:null,column:null}]});
  expect(JSON.stringify(result)).not.toMatch(/SECRET|NOT_IN_CANDIDATE|private\.ts/);
  expect(parseRunnerBuildDiagnostic({...diagnostic,oomKilled:true},body)?.buildFeedback).toBeUndefined();
  expect(parseRunnerBuildDiagnostic({...diagnostic,category:"disk-space"},body)?.buildFeedback).toBeUndefined();
  expect(parseRunnerBuildDiagnostic({...diagnostic,buildFeedback:{tool:"shell",issues:[]}},body)?.buildFeedback).toBeUndefined();
});


it("reuses only exact server-retained full browser evidence before build admission",async()=>{
  const original=trustedExecution({buildProjectId:"project-a",sourceVersion:7});
  const artifactSha256=original.result.artifact.sha256;
  const snapshotSha256=createHash("sha256").update(JSON.stringify({files:candidateFiles,binaryFiles:[]})).digest("hex");
  const smoke={state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"};
  const reply={ok:true,result:{...original.result,snapshotSha256,runtimeSmoke:smoke}};
  const first=dependencies({reply});
  const verified=await verifyTanstackWorkerEditCandidate({...input(),requireRuntimeReceipt:true,dependencies:first.injected});
  expect(verified.commitBinding).toMatchObject({ownerId:"merchant-a",projectId:"project-a",originVerificationId:"v-1"});
  const retry=dependencies({limited:true});
  const reused=await verifyTanstackWorkerEditCandidate({...input(),requireRuntimeReceipt:true,retainedVerification:verified,verificationId:"v-2",dependencies:retry.injected});
  expect(reused).toMatchObject({state:"passed",verificationId:"v-2",commitBinding:verified.commitBinding});
  expect(retry.limit).not.toHaveBeenCalled();expect(retry.build).not.toHaveBeenCalled();
  await expect(verifyTanstackWorkerEditCandidate({...input(),requireRuntimeReceipt:true,retainedVerification:verified,verificationId:"v-2",
    beforeDispatch:async()=>{throw Error("ownership lost");},dependencies:retry.injected})).rejects.toThrow("ownership lost");
  const mismatches=[{...verified,commitBinding:{...verified.commitBinding!,verifiedAt:Number.NaN}},
    {...verified,commitBinding:{...verified.commitBinding!,verifiedAt:Date.now()+60000}},
    {...verified,sourceVersion:6},{...verified,commitBinding:{...verified.commitBinding!,ownerId:"other"}},
    {...verified,commitBinding:{...verified.commitBinding!,requestSha256:"0".repeat(64)}},
    {...verified,commitBinding:{...verified.commitBinding!,policySha256:"0".repeat(64)}},
    {...verified,commitBinding:{...verified.commitBinding!,verifiedAt:1}},
    {...verified,runtimeSmoke:undefined}];
  for(const evidence of mismatches){const d=dependencies({reply});
    const output=await verifyTanstackWorkerEditCandidate({...input(),requireRuntimeReceipt:true,retainedVerification:evidence,verificationId:"v-3",dependencies:d.injected});
    expect(output).toMatchObject({state:"passed",verificationId:"v-3"});expect(d.build).toHaveBeenCalledOnce();
  }
});

it("ignores retired rollout flags and retains only the exact functional plan receipt",async()=>{
 const browserChecks=[{op:"assert-text",text:"New"}] as const;
 const names=["ZOEBUILD_AGENT_FUNCTIONAL_VERIFICATION","ZOEBUILD_GENERAL_WORKER_VERIFICATION","ZOEBUILD_AGENT_BROWSER_VERIFICATION"] as const;
 const before=names.map(name=>process.env[name]);
 try{
   for(const name of names)process.env[name]="0";
   const denied=dependencies();
   expect(await verifyTanstackWorkerEditCandidate({...input(),browserChecks,dependencies:denied.injected})).toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
   expect(denied.build).toHaveBeenCalledOnce();
   for(const name of names)process.env[name]="1";
   const original=trustedExecution({buildProjectId:"project-a",sourceVersion:7});
   const artifactSha256=original.result.artifact.sha256;
   const snapshotSha256=createHash("sha256").update(JSON.stringify({files:candidateFiles,binaryFiles:[]})).digest("hex");
   const planSha256=createHash("sha256").update(JSON.stringify(browserChecks)).digest("hex");
   const smoke={state:"passed",artifactSha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,browserSmoke:"passed"};
   const reply={ok:true,result:{...original.result,snapshotSha256,runtimeSmoke:{...smoke,functionalVerification:{planSha256,stepsPassed:1}}}};
   const first=dependencies({reply});
   const verified=await verifyTanstackWorkerEditCandidate({...input(),browserChecks,dependencies:first.injected});
   expect(verified).toMatchObject({state:"passed",runtimeSmoke:{functionalVerification:{planSha256,stepsPassed:1}}});
   expect(first.build.mock.calls[0]?.[0].request).toMatchObject({browserChecks});
   const retry=dependencies({limited:true});
   expect(await verifyTanstackWorkerEditCandidate({...input(),browserChecks,retainedVerification:verified,dependencies:retry.injected})).toMatchObject({state:"passed"});
   expect(retry.build).not.toHaveBeenCalled();
   const changed=dependencies({limited:true});
   expect(await verifyTanstackWorkerEditCandidate({...input(),browserChecks:[{op:"assert-text",text:"Changed"}],retainedVerification:verified,dependencies:changed.injected})).toMatchObject({state:"not-run",reason:"capacity"});
   expect(changed.limit).toHaveBeenCalledOnce();
   const incomplete=dependencies({reply:{ok:true,result:{...original.result,snapshotSha256,runtimeSmoke:smoke}}});
   expect(await verifyTanstackWorkerEditCandidate({...input(),browserChecks,dependencies:incomplete.injected})).toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
 }finally{names.forEach((name,i)=>{if(before[i]===undefined)delete process.env[name];else process.env[name]=before[i];});}
});


it("does not promote a commerce-required candidate which omits the expected transport",async()=>{
 const d=dependencies();const source=input();
 const result=await verifyTanstackWorkerEditCandidate({...source,specification:{...source.specification,requirements:{commerce:true} as Params["specification"]["requirements"]},dependencies:d.injected});
 expect(result).toMatchObject({state:"not-run",reason:"preparation-unavailable"});expect(d.build).not.toHaveBeenCalled();
});

it("reuses exact fresh retained commerce evidence only after binding revalidation",async()=>{
 const checks=[{op:"assert-text",text:"New"}] as const;
 const files=[...candidateFiles,{path:"src/lib/commerce.ts",content:'export const endpoint="/.well-known/zoebuild/commerce";'}];
 const original=trustedExecution({buildProjectId:"project-a",sourceVersion:7,files});
 const reply={...original,result:{...original.result,runtimeSmoke:{...original.result.runtimeSmoke,functionalVerification:{planSha256:createHash("sha256").update(JSON.stringify(checks)).digest("hex"),stepsPassed:1}}}};
 const actor="u:"+"a".repeat(64);
 const id="00000000-0000-4000-8000-000000000001",next="00000000-0000-4000-8000-000000000002";
 const evidence={bindingSha256:"b".repeat(64),productRequired:false};
 commerceMock.grant.mockReset().mockImplementation(async(_scope:unknown,_owner:unknown,run:()=>Promise<unknown>)=>({result:await run(),successfulReads:1,commerceEvidence:evidence}));
 commerceMock.current.mockReset().mockResolvedValue(true);
 const make=(limited=false)=>{
  const d=dependencies({reply,limited});d.actorKey.mockResolvedValue(actor);
  d.prepare.mockImplementation(({buildProjectId,sourceVersion})=>({protocolVersion:1,operation:"production-build",stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",buildProjectId,sourceVersion,files}));return d;
 };
 const first=make();const verified=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,browserChecks:checks,requireRuntimeReceipt:true,dependencies:first.injected});
 expect(verified).toMatchObject({state:"passed",commitBinding:{commerce:evidence,originVerificationId:id}});expect(first.build).toHaveBeenCalledOnce();
 const retry=make(true);const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:next,browserChecks:checks,requireRuntimeReceipt:true,retainedVerification:verified,dependencies:retry.injected});
 expect(result).toMatchObject({state:"passed",verificationId:next,commitBinding:verified.commitBinding});expect(retry.build).not.toHaveBeenCalled();expect(retry.limit).not.toHaveBeenCalled();
 expect(commerceMock.current).toHaveBeenCalledWith(expect.objectContaining({actorKey:actor,projectId:"project-a",sourceVersion:7,verificationId:next}),"merchant-a",evidence,false);
 const attempt=async(retainedVerification:typeof verified,browserChecks=checks)=>{const d=make(true);const v=await verifyTanstackWorkerEditCandidate({...input(),verificationId:next,browserChecks,requireRuntimeReceipt:true,retainedVerification,dependencies:d.injected});expect(v).toMatchObject({state:"not-run",reason:"capacity"});expect(d.build).not.toHaveBeenCalled();expect(d.limit).toHaveBeenCalledOnce();};
 commerceMock.current.mockResolvedValue(false);await attempt(verified);
 commerceMock.current.mockClear().mockResolvedValue(true);
 const {commerce:_,...oldBinding}=verified.commitBinding!;
 await attempt({...verified,commitBinding:oldBinding});await attempt({...verified,commitBinding:{...verified.commitBinding!,verifiedAt:Date.now()-121_000}});
 await attempt({...verified,commitBinding:{...verified.commitBinding!,commerce:{...evidence,bindingSha256:"bad"}}});
 await attempt({...verified,sourceVersion:6});expect(commerceMock.current).not.toHaveBeenCalled();
 const d=make();commerceMock.grant.mockImplementation(async(_scope:unknown,_owner:unknown,run:()=>Promise<unknown>)=>({result:await run(),successfulReads:1}));
 expect(await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,browserChecks:checks,requireRuntimeReceipt:true,dependencies:d.injected})).toMatchObject({state:"not-run",reason:"runner-runtime-unverified"});
});

import {ManagedBinaryRevisionError} from "./managedBinaryRevision";
it("retries transient pre-dispatch preparation using the same verification identity",async()=>{
 const d=dependencies();d.prepare.mockImplementationOnce(()=>{throw new ManagedBinaryRevisionError("MANAGED_NATIVE_READ_TEMPORARY");});
 const events:unknown[]=[],delays:number[]=[];const result=await verifyTanstackWorkerEditCandidate({...input(),dependencies:{...d.injected,sleep:async ms=>{delays.push(ms);},random:()=>0,now:()=>1000},onRecovery:async state=>{events.push(state);}});
 expect(d.prepare).toHaveBeenCalledTimes(2);expect(d.build).toHaveBeenCalledOnce();expect(delays).toEqual([500]);expect(events).toEqual([expect.objectContaining({stage:"preparation",preparationCode:"MANAGED_NATIVE_READ_TEMPORARY",verificationId:"v-1",attempt:1})]);expect(result.state).toBe("passed");
});
it("does not retry permanent native reference rejection or dispatch a build",async()=>{
 const d=dependencies();d.prepare.mockImplementationOnce(()=>{throw new ManagedBinaryRevisionError("MANAGED_NATIVE_REFERENCE_INVALID");});
 const result=await verifyTanstackWorkerEditCandidate({...input(),dependencies:d.injected});
 expect(result).toMatchObject({state:"not-run",reason:"preparation-unavailable",preparationCode:"MANAGED_NATIVE_REFERENCE_INVALID"});expect(d.prepare).toHaveBeenCalledOnce();expect(d.build).not.toHaveBeenCalled();
});
it("automatic reconstruction cannot replenish an exhausted preparation budget",async()=>{
 const d=dependencies();const result=await verifyTanstackWorkerEditCandidate({...input(),automaticRecovery:true,retainedRecovery:{verificationId:"v-1",reason:"preparation-unavailable",verifierState:"not-run",recoveryStage:"preparation",preparationCode:"MANAGED_NATIVE_READ_TEMPORARY",attempt:3,maxAttempts:3,deadlineAt:2000,nextEligibleAt:null},dependencies:d.injected});
 expect(result.recovery).toMatchObject({attempt:3,nextEligibleAt:null,stage:"preparation"});expect(d.prepare).not.toHaveBeenCalled();expect(d.build).not.toHaveBeenCalled();
});


it("retries a fully validated HTTP 200 renderer failure without changing the verification identity",async()=>{
  const id="11111111-1111-4111-8111-111111111111",deps=dependencies(),sleep=vi.fn(async()=>{}),states:unknown[]=[];
  deps.build.mockImplementationOnce(async({request})=>{const good=trustedExecution(request);return {...good,result:{...good.result,runtimeSmoke:{state:"failed",stage:"browser",artifactSha256:good.result.artifact.sha256,browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"}}};});
  const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery:async state=>{states.push(state)},dependencies:{...deps.injected,sleep,random:()=>0,now:()=>1_000}});
  expect(result).toMatchObject({state:"passed",verificationId:id});
  expect(deps.build.mock.calls.map(([call])=>call.requestId)).toEqual([id,id]);
  expect(sleep).toHaveBeenCalledWith(15_000);expect(states).toMatchObject([{attempt:1,nextEligibleAt:16_000,classification:"recoverable-infrastructure"}]);
});
it("retains actual renderer evidence after bounded exhaustion and does not retry an untrusted receipt",async()=>{
  const good=trustedExecution({buildProjectId:"project-a",sourceVersion:7});
  const runtimeSmoke={state:"failed",stage:"browser",artifactSha256:good.result.artifact.sha256,browserDiagnostic:"BROWSER_RENDERER_UNAVAILABLE"};
  const reply={...good,result:{...good.result,runtimeSmoke}};
  const deps=dependencies({reply}),sleep=vi.fn(async()=>{});
  const result=await verifyTanstackWorkerEditCandidate({...input(),dependencies:{...deps.injected,sleep,random:()=>0,now:()=>1_000}});
  expect(result).toMatchObject({state:"not-run",reason:"runner-runtime-unverified",runtimeSmoke,recovery:{attempt:3,nextEligibleAt:null}});
  expect(deps.build).toHaveBeenCalledTimes(3);
  const bad=dependencies({reply:{...reply,result:{...reply.result,sourceVersion:8}}});
  expect(await verifyTanstackWorkerEditCandidate({...input(),dependencies:bad.injected})).toMatchObject({state:"not-run",reason:"runner-response-mismatch"});
  expect(bad.build).toHaveBeenCalledOnce();
});

describe("trusted binary-only replacement verification",()=>{
 it("requires a trusted native workspace and runtime receipt for empty candidate edits",()=>{
  const candidate={...input(),edits:[],requireRuntimeReceipt:true};
  const asset={path:"public/pilot.png",encoding:"base64" as const,data:Buffer.from("pilot").toString("base64"),mimeType:"image/png" as const,sizeBytes:5,checksum:`sha256:${sha256("pilot")}`};
  const prepare=vi.fn(()=>({protocolVersion:1 as const,operation:"production-build" as const,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",buildProjectId:"project-a",sourceVersion:7,files:[{path:"src/routes/index.tsx",content:original},...supportFiles],binaryFiles:[asset]}));
  expect(()=>prepareTanstackWorkerEditCandidate(candidate,prepare)).toThrow();
  expect(()=>prepareTanstackWorkerEditCandidate({...candidate,requireRuntimeReceipt:false},prepare,workspace())).toThrow();
  expect(()=>prepareTanstackWorkerEditCandidate({...candidate,sourceKind:"saved"},prepare,workspace())).toThrow();
  expect(prepare).not.toHaveBeenCalled();
  const result=prepareTanstackWorkerEditCandidate(candidate,prepare,workspace());
  expect(result.snapshotSha256).toBe(createHash("sha256").update(JSON.stringify({files:result.request.files,binaryFiles:result.request.binaryFiles??[]})).digest("hex"));
 });
});


describe("durable verification recovery deadline",()=>{
 const id="11111111-1111-4111-8111-111111111111";
 const retained={verificationId:id,reason:"runner-service-error" as const,verifierState:"not-run" as const,attempt:2,maxAttempts:3,deadlineAt:2000,nextEligibleAt:1500};
 it("retains exhausted recovery on reconstruction without rate admission or dispatch",async()=>{
  const d=dependencies();
  const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,automaticRecovery:true,retainedRecovery:{...retained,nextEligibleAt:null},dependencies:d.injected});
  expect(result).toMatchObject({state:"not-run",reason:"runner-service-error",recovery:{attempt:2,nextEligibleAt:null,deadlineAt:2000}});
  expect(d.prepare).not.toHaveBeenCalled();expect(d.limit).not.toHaveBeenCalled();expect(d.build).not.toHaveBeenCalled();
 });
 it("persists expiration before new admission and never dispatches",async()=>{
  const d=dependencies(),onRecovery=vi.fn(async()=>{});
  const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,automaticRecovery:true,retainedRecovery:retained,onRecovery,dependencies:{...d.injected,now:()=>2000}});
  expect(result.recovery).toMatchObject({attempt:2,nextEligibleAt:null,deadlineAt:2000});
  expect(onRecovery).toHaveBeenCalledWith(result.recovery);expect(d.prepare).not.toHaveBeenCalled();expect(d.limit).not.toHaveBeenCalled();expect(d.build).not.toHaveBeenCalled();
 });
 it("persists exhausted transport evidence when the clock advances during backoff",async()=>{
  const d=dependencies({error:new Error("Runner fetch failed for /build/jobs/production-build")}),onRecovery=vi.fn(async()=>{});let clock=1000;
  const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery,dependencies:{...d.injected,now:()=>clock,random:()=>0,sleep:async()=>{clock+=301000;}}});
  expect(result).toMatchObject({state:"not-run",reason:"runner-transport",recovery:{attempt:1,nextEligibleAt:null,deadlineAt:301000}});
  expect(onRecovery).toHaveBeenCalledTimes(2);expect(onRecovery).toHaveBeenLastCalledWith(result.recovery);expect(d.build).toHaveBeenCalledOnce();
 });
});


it.each([true,false])("retains the exact pending attempt when local admission is denied (limiter available=%s)",async available=>{
 const id="11111111-1111-4111-8111-111111111111",d=dependencies({limited:available,unavailable:!available}),onRecovery=vi.fn(async()=>{});
 const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,automaticRecovery:true,retainedRecovery:{verificationId:id,reason:"runner-service-error",verifierState:"not-run",attempt:1,maxAttempts:3,deadlineAt:301000,nextEligibleAt:1500},onRecovery,dependencies:{...d.injected,now:()=>1000}});
 expect(result).toMatchObject({state:"not-run",reason:available?"capacity":"unavailable",recovery:{verificationId:id,attempt:1,maxAttempts:3,deadlineAt:301000,nextEligibleAt:null}});
 expect(onRecovery).toHaveBeenCalledWith(result.recovery);expect(d.build).not.toHaveBeenCalled();expect(d.actorKey).not.toHaveBeenCalled();
});

it("retries transient health without changing the candidate, verification ID or provider work",async()=>{
  const {healthHttpEvidence}=await import("@zoeskoul/build-executor-contracts");
  const id="11111111-1111-4111-8111-111111111111",deps=dependencies(),sleep=vi.fn(async()=>{}),onRecovery=vi.fn(async()=>{});
  deps.build.mockImplementationOnce(async({request})=>{
    const good=trustedExecution(request);
    return {...good,result:{...good.result,runtimeSmoke:{state:"failed",stage:"health",artifactSha256:good.result.artifact.sha256,
      healthHttp:healthHttpEvidence(503,"text/plain",undefined),healthDiagnostic:"HEALTH_ENDPOINT_SERVER_ERROR"}}};
  });
  const result=await verifyTanstackWorkerEditCandidate({...input(),verificationId:id,onRecovery,dependencies:{...deps.injected,sleep,random:()=>0,now:()=>1000}});
  expect(result.state).toBe("passed");expect(deps.prepare).toHaveBeenCalledOnce();
  expect(deps.build.mock.calls.map(([call])=>call.requestId)).toEqual([id,id]);
  expect(onRecovery).toHaveBeenCalledOnce();expect(sleep).toHaveBeenCalledWith(15000);
});

import {SOURCE_VERIFICATION_POLICY,missingPassiveResource} from "@zoeskoul/build-executor-contracts";
import {hasRetainableCandidateEvidence,sourceVerificationRecord} from "./zoeVerifiedCandidateEvidence";
import {classifyZoeAgentBuildFeedback} from "./zoeAgentBuildFeedback";
import {commitVerifiedTanstackReviewedEdit} from "./zoeTanstackReviewedCommit";
describe("version-bound source warnings",()=>{
 function scenario(name:string,historical=true,diagnostic="BROWSER_RESOURCE_UNAVAILABLE"){
   const url="/media/"+name;
   const src=input(),d=dependencies();
   const withImage=(content:string)=>content.replace("</main>",'<img src="'+url+'?q="/></main>');
   const prior=historical?withImage(original):original;
   const base={...src.workspace,nodes:src.workspace.nodes.map(n=>n.kind==="file"&&n.name==="index.tsx"?{...n,content:prior}:n)};
   const files=[{path:"src/routes/index.tsx",content:withImage(updated)},...supportFiles];
   const params={...src,workspace:base,edits:[{...edits[0]!,beforeSha256:sha256(prior),content:withImage(updated)}]};
   const request={buildProjectId:src.buildProjectId,sourceVersion:7,files};
   const reply=trustedExecution(request);
   const missing=diagnostic==="BROWSER_RENDERER_BUSY"?[]:[missingPassiveResource("media/"+name,"missing-source-asset")];
   const runtimeSmoke={state:"failed",stage:"browser",artifactSha256:reply.result.artifact.sha256,browserDiagnostic:diagnostic,
     browserQuality:{policy:SOURCE_VERIFICATION_POLICY,complete:false,homeStatus:200,healthStatus:200,verifiedClientAssets:2,missing}};
   const build=vi.fn(async()=>({...reply,result:{...reply.result,runtimeSmoke}}));
   return {params,build,deps:{...d.injected,build,prepare:()=>({...request,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",protocolVersion:1,operation:"production-build"})} as unknown as Dependencies};
 }
 it.each(["old.jpg","movie.mp4","song.mp3","face.woff"])("promotes only a historical absent %s with incomplete evidence",async name=>{
   const {params,build,deps}=scenario(name);
   const verification=await verifyTanstackWorkerEditCandidate({...params,dependencies:deps});
   expect(verification).toMatchObject({outcome:"saved-with-warnings",browser:"smoke-failed",runtimeSmoke:{state:"failed"}});
   expect(hasRetainableCandidateEvidence(verification)).toBe(true);
   expect(classifyZoeAgentBuildFeedback(verification,7,new Set(),true)).toEqual({state:"passed"});
   const persist=vi.fn(async()=>({sourceVersion:8}));
   const result=await commitVerifiedTanstackReviewedEdit({...params,baseVersion:7,verificationId:"save"},
     {verify:input=>verifyTanstackWorkerEditCandidate({...input,retainedVerification:verification,dependencies:deps}),persist});
   expect(result.kind).toBe("saved");expect(persist).toHaveBeenCalledOnce();expect(build).toHaveBeenCalledOnce();
   expect(JSON.parse(JSON.stringify(sourceVerificationRecord(verification)))).toMatchObject({baseVersion:7,outcome:"saved-with-warnings",runtimeSmoke:{browserQuality:{complete:false}}});
 });
 it("blocks new references, script substitution, policy failures and generic failures",async()=>{
   for(const [name,code] of [["hero.jpg","BROWSER_RESOURCE_UNAVAILABLE"],["script.js","BROWSER_RESOURCE_UNAVAILABLE"],["old.jpg","BROWSER_POLICY_ENDPOINT"],["old.jpg","BROWSER_RENDERER_UNAVAILABLE"]]){
     const {params,deps}=scenario(name!,name!=="hero.jpg",code);
     const v=await verifyTanstackWorkerEditCandidate({...params,dependencies:deps});
     expect(v.outcome).toBe("verification-blocked");expect(hasRetainableCandidateEvidence(v)).toBe(false);
   }
 });
 it("does not apply edit warnings to a saved inspection or mandatory database checks",async()=>{
   const {params,deps}=scenario("old.jpg");
   expect((await verifyTanstackWorkerEditCandidate({...params,sourceKind:"saved",edits:[],dependencies:deps})).outcome).toBe("verification-blocked");
   expect((await verifyTanstackWorkerEditCandidate({...params,specification:{requirements:{database:true}} as Params["specification"],dependencies:deps})).outcome).toBe("verification-blocked");
 });
 it("saves with a warning on confirmed renderer saturation without replaying the build",async()=>{
   const {params,deps,build}=scenario("old.jpg",true,"BROWSER_RENDERER_BUSY");
   expect((await verifyTanstackWorkerEditCandidate({...params,dependencies:deps})).outcome).toBe("saved-with-warnings");
   expect(build).toHaveBeenCalledOnce();
 });
});
