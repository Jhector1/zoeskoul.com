import {createHash} from "node:crypto";
import {beforeEach,describe,expect,it,vi} from "vitest";
import {createOwnedDetachedReactPreviewSourceFromSavedSource} from "./reactPreviewServer";
import {startTrustedReactDevelopmentPreviewAtRunner} from "./reactPreviewRunnerClient";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {startOwnedReactDevelopmentPreviewFromSavedSource} from "./reactPreviewDevelopmentStart";
import {bindStandaloneDraftVerificationPlan,parseStandaloneDraftVerificationPlan,
  selectStandaloneRepairVerificationPlan} from "./standaloneDraftVerificationPlan";
import {runInitialDevelopmentApply} from "./standaloneInitialDevelopmentApplyOrder";
import {continueStandaloneRepair,type StandaloneRepairHandoff} from "./standaloneRepairContinuation";
import {reopenStandaloneCompilerPreflight} from "./zoeStandaloneCompilerPreflight";
import {approvedStandaloneDevelopmentApplyAttempt,approvedStandaloneMigrationAttempt,
  approvedStandaloneRuntimePlan,selectStandaloneDraftLane} from "./zoeStandaloneDraftAuthority";
import type {ZoeAgentCheckpointDraft,ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import type {ZoeGenerationReply} from "./zoeGenerationContinuation";

vi.mock("server-only",()=>({}));
vi.mock("./reactPreviewServer",()=>({
  ReactPreviewRequestError:class ReactPreviewRequestError extends Error {
    constructor(public code:string,message:string,public status:number){super(message);}
  },
  createOwnedDetachedReactPreviewSourceFromSavedSource:vi.fn(),
}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:vi.fn()}));
vi.mock("./reactPreviewRunnerClient",()=>({startTrustedReactDevelopmentPreviewAtRunner:vi.fn()}));

const secret={ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(48)};
const scope={ownerId:"owner-a",projectId:"project-a",sourceVersion:4};
const snapshotSha256="a".repeat(64);
const stagedEdits=[{path:"src/routes/index.tsx",content:"export const App=()=> <button>Save</button>;",create:false}];
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
const rawPlan={
  browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],
  readbackChecks:[{table:"Item",keyColumn:"id",keyValue:"fixture",valueColumn:"quantity",value:"43"}],
} as const;
const plan=parseStandaloneDraftVerificationPlan(rawPlan);

function preparedState():ZoeAgentCheckpointState {
  const draftSha256=digest(stagedEdits);
  return {
    sourceScope:"standalone-draft",phase:"working",nextStep:8,stagedEdits,fullyReadPaths:[stagedEdits[0]!.path],
    inspected:[],responseCorrections:0,
    observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{
      state:"unverified-draft",summary:"Prepared",stagedFileCount:1,verificationPlan:plan}}],
    standaloneDependencyPreparation:{format:1,sourceSha256:"b".repeat(64),specificationSha256:"c".repeat(64),
      draftSha256,snapshotSha256,dependencyMode:"resolved",lockfile:"sealed-lock",approval:"signed-approval"},
  };
}

function rejectedDraft(funding:"paid"|"free_generation"):ZoeAgentCheckpointDraft {
  const state=reopenStandaloneCompilerPreflight(preparedState(),snapshotSha256,
    [{path:stagedEdits[0]!.path,code:"TS2339",line:1,column:1}]);
  if(!state)throw Error("missing rejection fixture");
  return {format:1,userRequest:"Build the application",conversation:[],requestedPage:null,funding,state};
}

const paused:ZoeGenerationReply={ok:true,paused:{nextStep:8,stagedFiles:1,madeProgress:false,message:"rejected"}};
const committed:ZoeGenerationReply={ok:true,committed:{baseVersion:4,sourceVersion:5,productionBuild:"passed",chatReceiptStored:true}};
const handoff:StandaloneRepairHandoff={snapshotSha256,nextStep:8,action:"standalone-compiler-preflight-rejected"};

beforeEach(()=>{
  vi.resetAllMocks();
  vi.mocked(requireRunnerActorKey).mockResolvedValue(`u:${"d".repeat(64)}`);
  vi.mocked(createOwnedDetachedReactPreviewSourceFromSavedSource).mockResolvedValue({request:{
    transport:"detached-media-v1",binaryManifest:[],buildProjectId:scope.projectId,sourceVersion:5,files:[],
  }} as never);
  vi.mocked(startTrustedReactDevelopmentPreviewAtRunner).mockResolvedValue({previewId:"preview-a",basePath:"/",sourceVersion:5} as never);
});

describe("normal editor standalone lifecycle (mocked service boundary integration)",()=>{
  it.each(["paid","free_generation"] as const)("carries the %s lane through plan, verification, promotion, preview and repair",async funding=>{
    expect(selectStandaloneDraftLane({...scope,requested:true,resume:false,storedScope:"none",metered:true,fixture:true,incompatible:false},secret)).toBe("standalone");
    const state=preparedState();
    const bound=bindStandaloneDraftVerificationPlan(state,snapshotSha256);
    expect(bound?.plan).toEqual(plan);

    const verificationInput={...scope,snapshotSha256,requested:true,resume:true};
    const verificationAttemptId=approvedStandaloneMigrationAttempt(verificationInput,secret);
    expect(verificationAttemptId).toBeTruthy();
    expect(approvedStandaloneRuntimePlan({...verificationInput,attemptId:verificationAttemptId!},bound,secret)).toEqual(plan.browserChecks);
    const developmentAttemptId=approvedStandaloneDevelopmentApplyAttempt({...verificationInput,verificationAttemptId:verificationAttemptId!},secret);
    expect(developmentAttemptId).toBeTruthy();
    expect(developmentAttemptId).not.toBe(verificationAttemptId);

    const order:string[]=[];
    const promoted=await runInitialDevelopmentApply({
      verify:async()=>{order.push("verify");},admit:async()=>{order.push(`admit:${funding}`);},
      allocate:async()=>{order.push("allocate");return "resource-a";},
      issue:async()=>{order.push("issue");return developmentAttemptId!;},
      dispatch:async ticket=>{expect(ticket).toBe(developmentAttemptId);order.push("dispatch");},
      confirm:async resourceId=>{expect(resourceId).toBe("resource-a");order.push("confirm");},
      beforePromotion:async()=>{order.push("lock-transactional-evidence");},
      promote:async()=>{order.push("promote-saved-source");return {sourceVersion:5};},
    });
    expect(order).toEqual(["verify",`admit:${funding}`,"verify","allocate","verify","issue","dispatch","verify","confirm","lock-transactional-evidence","promote-saved-source"]);

    await expect(startOwnedReactDevelopmentPreviewFromSavedSource({access:{userId:scope.ownerId} as never,
      buildProjectId:scope.projectId,sourceVersion:promoted.sourceVersion})).resolves.toMatchObject({sourceVersion:5});
    expect(createOwnedDetachedReactPreviewSourceFromSavedSource).toHaveBeenCalledWith({access:{userId:scope.ownerId},
      buildProjectId:scope.projectId,sourceVersion:5});

    const durable=rejectedDraft(funding);
    expect(selectStandaloneRepairVerificationPlan(durable.state.observations,"")).toEqual(plan);
    const run=vi.fn().mockResolvedValueOnce({outcome:paused,handoff}).mockResolvedValueOnce({outcome:committed,handoff:null});
    const restore=vi.fn();
    await expect(continueStandaloneRepair({enabled:true,initialResume:false,run,authorize:async()=>{},
      read:async()=>durable,restore,conflict:()=>{throw Error("AGENT_CHECKPOINT_CONFLICT");}})).resolves.toEqual(committed);
    expect(run.mock.calls).toEqual([[false],[true]]);
    expect(restore).toHaveBeenCalledWith(durable);
  });

  it("separates owners and projects and rejects a stale candidate plan",()=>{
    const bound=bindStandaloneDraftVerificationPlan(preparedState(),snapshotSha256)!;
    const exact={...scope,snapshotSha256,requested:true,resume:true};
    const attemptId=approvedStandaloneMigrationAttempt(exact,secret)!;
    const foreign={...exact,ownerId:"owner-b",projectId:"project-b"};
    expect(approvedStandaloneMigrationAttempt(foreign,secret)).not.toBe(attemptId);
    expect(approvedStandaloneRuntimePlan({...foreign,attemptId},bound,secret)).toBeNull();
    expect(()=>bindStandaloneDraftVerificationPlan({...preparedState(),standaloneDependencyPreparation:{
      ...preparedState().standaloneDependencyPreparation!,snapshotSha256:"f".repeat(64)}},snapshotSha256)).toThrow("APP_DATABASE_RUNTIME_PLAN_DENIED");
  });

  it("preserves the rejected draft when Free credits are exhausted",async()=>{
    const durable=rejectedDraft("free_generation"),restore=vi.fn(),read=vi.fn();
    await expect(continueStandaloneRepair({enabled:true,initialResume:false,
      run:vi.fn().mockResolvedValue({outcome:paused,handoff}),
      authorize:async()=>{throw Error("BUILD_AI_CREDIT_EXHAUSTED");},read,restore,
      conflict:()=>{throw Error("AGENT_CHECKPOINT_CONFLICT");}})).rejects.toThrow("BUILD_AI_CREDIT_EXHAUSTED");
    expect(read).not.toHaveBeenCalled();expect(restore).not.toHaveBeenCalled();expect(durable.state.stagedEdits).toEqual(stagedEdits);
  });

  it.each([["revoked",3,"AGENT_EXECUTION_STOPPED"],["ambiguous",-1,"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED"]] as const)
  ("does not promote or replay a %s development outcome",async(_kind,revokeAt,message)=>{
    const calls:string[]=[];let verifies=0,dispatches=0;
    const verify=async()=>{calls.push("verify");verifies++;if(verifies===revokeAt)throw Error(message);};
    await expect(runInitialDevelopmentApply({verify,admit:async()=>{calls.push("admit");},
      allocate:async()=>{calls.push("allocate");return "resource-a";},issue:async()=>{calls.push("issue");return "ticket-a";},
      dispatch:async()=>{calls.push("dispatch");dispatches++;if(revokeAt<0)throw Error(message);},
      confirm:async()=>{calls.push("confirm");},beforePromotion:async()=>{calls.push("beforePromotion");},
      promote:async()=>{calls.push("promote");return 5;}})).rejects.toThrow(message);
    expect(calls).not.toContain("promote");expect(dispatches).toBeLessThanOrEqual(1);
  });
});
