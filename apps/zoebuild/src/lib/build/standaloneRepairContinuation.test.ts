import {expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {continueStandaloneRepair,matchesStandaloneRepairHandoff,previouslyRejectedStandaloneSnapshot,type StandaloneRepairHandoff} from "./standaloneRepairContinuation";
import {parseStandaloneDraftVerificationPlan,readStandaloneDraftVerificationPlan,selectStandaloneRepairVerificationPlan} from "./standaloneDraftVerificationPlan";
import {reopenStandaloneCompilerPreflight} from "./zoeStandaloneCompilerPreflight";
import {reopenStandaloneBrowserRepair} from "./zoeStandaloneBrowserRepair";
import type {ZoeAgentCheckpointDraft,ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
import type {ZoeGenerationReply} from "./zoeGenerationContinuation";
const snapshot="a".repeat(64),path="src/routes/index.tsx",digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const raw={browserChecks:[{op:"navigate",path:"/"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}],readbackChecks:[{table:"Product",keyColumn:"id",keyValue:"synthetic-id",valueColumn:"quantity",value:"17"}]};
const plan=parseStandaloneDraftVerificationPlan(raw);
function fixture():ZoeAgentCheckpointState{
 const stagedEdits=[{path,content:"export const x=1;",create:false}],draftSha256=digest(stagedEdits);
 return {sourceScope:"standalone-draft",phase:"working",nextStep:12,stagedEdits,fullyReadPaths:[path],inspected:[],responseCorrections:0,observations:[{action:"standalone-draft-prepared",arguments:{draftSha256},response:{state:"unverified-draft",summary:"Draft",stagedFileCount:1,verificationPlan:plan}}],standaloneDependencyPreparation:{format:1,sourceSha256:snapshot,specificationSha256:snapshot,draftSha256,snapshotSha256:snapshot,dependencyMode:"resolved",lockfile:"lock",approval:"seal"}};
}
const compiler=(s=fixture())=>reopenStandaloneCompilerPreflight(s,snapshot,[{path,code:"TS2339",line:1,column:1}])!;
const browser=(s=fixture())=>reopenStandaloneBrowserRepair(s,{snapshotSha256:snapshot,attemptId:"12345678-1234-4234-8234-123456789abc",artifactSha256:"b".repeat(64),browserSha256:plan.browserSha256,failedStep:2,checks:plan.browserChecks});
const draft=(state=compiler()):ZoeAgentCheckpointDraft=>({format:1,userRequest:"Build app",conversation:[],requestedPage:null,funding:"paid",state});
const handoff:StandaloneRepairHandoff={snapshotSha256:snapshot,nextStep:12,action:"standalone-compiler-preflight-rejected"};
const paused:ZoeGenerationReply={ok:true,paused:{nextStep:12,stagedFiles:1,madeProgress:false,message:"rejected"}};
const done:ZoeGenerationReply={ok:true,committed:{baseVersion:2,sourceVersion:3,productionBuild:"passed",chatReceiptStored:true}};
function harness(current:ZoeAgentCheckpointDraft|null=draft()){
 const run=vi.fn<(resume:boolean)=>Promise<{outcome:ZoeGenerationReply;handoff:StandaloneRepairHandoff|null}>>().mockResolvedValueOnce({outcome:paused,handoff}).mockResolvedValue({outcome:done,handoff:null});
 return {enabled:true,initialResume:false,run,authorize:vi.fn(async()=>{}),read:vi.fn(async()=>current),restore:vi.fn(),conflict:()=>{throw Error("AGENT_CHECKPOINT_CONFLICT");}};
}
it("re-enters the original slice at a boundary after exact persisted compiler rejection",async()=>{
 const h=harness();expect(await continueStandaloneRepair(h)).toEqual(done);expect(h.run.mock.calls).toEqual([[false],[true]]);expect(h.authorize).toHaveBeenCalledTimes(1);expect(h.restore).toHaveBeenCalledWith(draft());
});
it("requires the exact working checkpoint, ordinal, paid lane and rejection type",()=>{
 const d=draft();expect(matchesStandaloneRepairHandoff(d,handoff)).toBe(true);
 expect(matchesStandaloneRepairHandoff({...d,funding:"free_generation"},handoff)).toBe(true);
 for(const changed of [null,{...d,funding:undefined},{...d,state:fixture()},{...d,state:{...d.state,nextStep:13}},{...d,state:{...d.state,phase:"proposal-ready" as const}},draft(browser())])expect(matchesStandaloneRepairHandoff(changed,handoff)).toBe(false);
 expect(matchesStandaloneRepairHandoff(d,{...handoff,snapshotSha256:"c".repeat(64)})).toBe(false);
 expect(matchesStandaloneRepairHandoff(draft(browser()),{...handoff,action:"standalone-browser-rejected"})).toBe(true);
});
it("does not retry ambiguous errors, unauthorized requests or mismatched checkpoints",async()=>{
 const disabled=harness();expect(await continueStandaloneRepair({...disabled,enabled:false})).toEqual(paused);expect(disabled.authorize).not.toHaveBeenCalled();expect(disabled.run).toHaveBeenCalledTimes(1);
 const unknown=harness();unknown.run.mockReset().mockResolvedValue({outcome:paused,handoff:null});expect(await continueStandaloneRepair(unknown)).toEqual(paused);expect(unknown.restore).not.toHaveBeenCalled();
 const mismatch=harness(draft(fixture()));await expect(continueStandaloneRepair(mismatch)).rejects.toThrow("AGENT_CHECKPOINT_CONFLICT");expect(mismatch.run).toHaveBeenCalledTimes(1);
 const stopped=harness();stopped.authorize.mockRejectedValue(Error("AGENT_EXECUTION_STOPPED"));await expect(continueStandaloneRepair(stopped)).rejects.toThrow("AGENT_EXECUTION_STOPPED");expect(stopped.read).not.toHaveBeenCalled();expect(stopped.run).toHaveBeenCalledTimes(1);
});
it("never repeats a rejected snapshot even if another response claims a handoff",async()=>{
 const h=harness();h.run.mockReset().mockResolvedValue({outcome:paused,handoff});expect(await continueStandaloneRepair(h)).toEqual(paused);expect(h.run).toHaveBeenCalledTimes(2);expect(h.restore).toHaveBeenCalledTimes(1);
 expect(previouslyRejectedStandaloneSnapshot(compiler(),snapshot)).toBe(true);expect(previouslyRejectedStandaloneSnapshot(browser(),snapshot)).toBe(true);expect(previouslyRejectedStandaloneSnapshot(fixture(),snapshot)).toBe(false);expect(previouslyRejectedStandaloneSnapshot(compiler(),"d".repeat(64))).toBe(false);
});
it("keeps both independent test digests, never treating repair as passed evidence",()=>{
 for(const state of [compiler(),browser()]){
  expect(state.stagedEdits).toEqual(fixture().stagedEdits);expect(state.nextStep).toBe(12);expect(state.standaloneDependencyPreparation).toBeUndefined();expect(readStandaloneDraftVerificationPlan(state)).toBeNull();
  expect(selectStandaloneRepairVerificationPlan(state.observations,"")).toEqual(plan);expect(selectStandaloneRepairVerificationPlan(state.observations,JSON.stringify(raw))).toEqual(plan);
  expect(()=>selectStandaloneRepairVerificationPlan(state.observations,JSON.stringify({...raw,readbackChecks:[{...raw.readbackChecks[0],value:"0"}]}))).toThrow();
  expect(()=>selectStandaloneRepairVerificationPlan(state.observations,JSON.stringify({...raw,browserChecks:[...raw.browserChecks.slice(0,2),{op:"assert-text",text:"Different"}]}))).toThrow();
 }
});

it("allows a readiness assertion without changing original source, mutations or database evidence",()=>{
 const rejected=browser();
 const corrected={...raw,browserChecks:[...raw.browserChecks.slice(0,2),{op:"assert-role",role:"link",name:"Dashboard"},raw.browserChecks[2]!]};
 const next=selectStandaloneRepairVerificationPlan(rejected.observations,JSON.stringify(corrected))!;
 expect(next.browserSha256).not.toBe(plan.browserSha256);
 expect(next.readbackSha256).toBe(plan.readbackSha256);
 expect(previouslyRejectedStandaloneSnapshot(rejected,snapshot,next.browserSha256)).toBe(false);
 expect(previouslyRejectedStandaloneSnapshot(rejected,snapshot,plan.browserSha256)).toBe(true);
 expect(previouslyRejectedStandaloneSnapshot(compiler(),snapshot,next.browserSha256)).toBe(true);
 expect(()=>selectStandaloneRepairVerificationPlan(compiler().observations,JSON.stringify(corrected))).toThrow();
 expect(()=>selectStandaloneRepairVerificationPlan(rejected.observations,JSON.stringify({...corrected,browserChecks:corrected.browserChecks.filter(s=>s.op!=="click")}))).toThrow();
});

it("denies reordered original navigation and assertion steps",()=>{
 const rejected=browser();
 expect(()=>selectStandaloneRepairVerificationPlan(rejected.observations,JSON.stringify({...raw,browserChecks:[raw.browserChecks[1],raw.browserChecks[0],raw.browserChecks[2]]}))).toThrow();
});
