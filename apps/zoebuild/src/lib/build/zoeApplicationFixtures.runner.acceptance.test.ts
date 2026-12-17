import {randomUUID} from "node:crypto";
import {beforeAll,describe,expect,it,vi} from "vitest";
import {RunnerHttpError} from "@zoeskoul/platform-server/server/runnerClient";
import {
  applyDependencyLockBootstrapExecution,createRegisteredDependencyLockBootstrapJob,
  createRegisteredWorkerVerificationJob,PROJECT_DEPENDENCY_APPROVAL_PATH,sealProjectDependencies,
} from "@zoeskoul/build-preparation";
import {fresh,specification} from "../../../../../packages/build-preparation/src/tanstackTestFixtures";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {executeTrustedDependencyLockBootstrapAtRunner,executeTrustedProductionBuildAtRunner} from "./buildExecutorValidation";
import {applicationRepairs} from "./zoeApplicationRepairFixtures";
import {candidateCommitRequestDigest} from "./zoeVerifiedCandidateEvidence";
import {verifyTanstackWorkerBuildReceipt} from "./zoeTanstackWorkerReceipt";

vi.mock("server-only",()=>({}));

// Existing rootless dev executor, ephemeral build workspaces, no DB or model calls.
describe.runIf(process.env.ZOEBUILD_RUNNER_APP_FIXTURES==="VERIFIED_DEV_VM")("scripted application fixtures on the development Runner",()=>{
  const buildProjectId=`fixtures-${randomUUID()}`;
  const sourceVersion=1;
  let actorKey:string;
  let workspace:ReturnType<typeof fresh>;

  beforeAll(async()=>{
    const runner=new URL(process.env.RUNNER_BASE_URL??"");
    if(runner.origin!=="http://runner.localhost:8080" || runner.pathname!=="/" || runner.username ||
      runner.password || runner.search || runner.hash || process.env.NODE_ENV!=="test")
      throw Error("FIXTURE_RUNNER_SCOPE_REFUSED");
    actorKey=await requireRunnerActorKey(buildProjectId);
    const secret=process.env.ZOEBUILD_DEPENDENCY_APPROVAL_SECRET;
    if(!secret)throw Error("FIXTURE_DEPENDENCY_APPROVAL_UNAVAILABLE");
    const initial=fresh();
    const pkg=initial.nodes.find(node=>node.kind==="file" && node.parentId===null && node.name==="package.json");
    if(!pkg || pkg.kind!=="file")throw Error("FIXTURE_MANIFEST_UNAVAILABLE");
    const approval={id:"fixture-approval",name:PROJECT_DEPENDENCY_APPROVAL_PATH,kind:"file" as const,parentId:null,
      content:sealProjectDependencies({projectId:buildProjectId,packageJson:pkg.content,secret}),createdAt:2,updatedAt:2};
    const bootstrap={...initial,nodes:[...initial.nodes,approval]};
    const job=createRegisteredDependencyLockBootstrapJob({buildProjectId,specification,sourceVersion,workspace:bootstrap});
    const execution=await executeTrustedDependencyLockBootstrapAtRunner({actorKey,request:job});
    const locked=applyDependencyLockBootstrapExecution({workspace:bootstrap,execution,buildProjectId,sourceVersion,now:2,nodeId:"fixture-lock"});
    const lock=locked.nodes.find(node=>node.kind==="file" && node.id==="fixture-lock");
    if(!lock || lock.kind!=="file")throw Error("FIXTURE_LOCK_UNAVAILABLE");
    approval.content=sealProjectDependencies({projectId:buildProjectId,packageJson:pkg.content,lockfile:lock.content,secret});
    workspace={...locked,nodes:locked.nodes.map(node=>node.id===approval.id?approval:node)};
  },240_000);

  function candidate(path:string,content:string){
    const parent=workspace.nodes.find(node=>node.kind==="folder" && node.name==="routes");
    if(!parent)throw Error("FIXTURE_ROUTE_DIRECTORY_UNAVAILABLE");
    return createRegisteredWorkerVerificationJob({buildProjectId,specification,sourceVersion,
      workspace:{...workspace,nodes:[...workspace.nodes,{id:"fixture-route",kind:"file",parentId:parent.id,
        name:path.split("/").at(-1)!,content,createdAt:2,updatedAt:2}]}});
  }

  it("rejects a real bad import before runtime verification",async()=>{
    const fixture=applicationRepairs[0]!;
    const request=candidate(fixture.path,'import { missing } from "./missing"; console.log(missing);\n'+fixture.source);
    await expect(executeTrustedProductionBuildAtRunner({actorKey,request})).rejects.toMatchObject({
      status:422,code:"BUILD_COMPILATION_REJECTED",
    } satisfies Partial<RunnerHttpError>);
  },240_000);

  it.each(applicationRepairs)("$name compiles and passes its immutable functional plan",async fixture=>{
    const request={...candidate(fixture.path,fixture.source),browserChecks:fixture.plan};
    const execution=await executeTrustedProductionBuildAtRunner({actorKey,request});
    const receipt=verifyTanstackWorkerBuildReceipt({request,execution,requireRuntimeReceipt:true,requireBrowserReceipt:true});
    expect(receipt.runtimeSmoke).toMatchObject({state:"passed",browserSmoke:"passed",
      functionalVerification:{planSha256:candidateCommitRequestDigest(fixture.plan),stepsPassed:fixture.plan.length}});
  },240_000);
});
