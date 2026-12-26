import {describe,expect,it} from "vitest";
import {savedDraftPresentation,groupSavedGenerationTasks,preferredSavedGenerationTaskId,nextZoeTaskStatusPoll,savedGenerationResumeOptions,readSavedProviderRecovery,initialApplicationPresentation,ZOE_TASK_STATUS_POLL_MS,ZOE_TASK_STATUS_READS_PER_HOUR,type SavedGenerationTask} from "./zoeSavedGenerationTasks";
const task=(id:string,sourceVersion:number,stagedFileCount:number,resumable:boolean):SavedGenerationTask=>({id,sourceVersion,stagedFileCount,resumable,nextStep:1,phase:"working",updatedAt:"2026-12-03T09:00:00Z"});
const old=task("old",2,9,false),fresh=task("fresh",3,4,true);
describe("saved generation work for current revision",()=>{
  it("shows the four-file current task instead of the nine-file old proposal",()=>{
    expect(groupSavedGenerationTasks([fresh,old],3)).toEqual({current:[fresh],older:[old]});
    expect(preferredSavedGenerationTaskId([old,fresh],3)).toBe("fresh");
  });
  it("prefers a resumable current task to a nonresumable current task",()=>{
    expect(preferredSavedGenerationTaskId([task("paused",3,1,false),fresh,old],3)).toBe("fresh");
  });
  it("uses newest resumable current task in API order",()=>{
    expect(preferredSavedGenerationTaskId([fresh,task("earlier",3,2,true)],3)).toBe("fresh");
  });
  it("keeps an incomplete nonresumable current draft exportable",()=>{
    expect(preferredSavedGenerationTaskId([task("blocked",3,4,false),old],3)).toBe("blocked");
  });
  it("removes completed work from the active panel after the server excludes it",()=>{
    expect(groupSavedGenerationTasks([old],4)).toEqual({current:[],older:[old]});
    expect(preferredSavedGenerationTaskId([old],4)).toBe("");
  });
  it("handles empty and different revision lists",()=>{
    expect(preferredSavedGenerationTaskId([],3)).toBe("");
    expect(preferredSavedGenerationTaskId([fresh,old],4)).toBe("");
  });
});


describe("durable generation status polling",()=>{
  it("fits one continuously active editor within the hourly status budget",()=>{
    expect(Math.ceil(3_600_000/ZOE_TASK_STATUS_POLL_MS)).toBeLessThan(ZOE_TASK_STATUS_READS_PER_HOUR);
    expect(nextZoeTaskStatusPoll({active:true,refreshPending:false,failures:0})).toBe(ZOE_TASK_STATUS_POLL_MS);
  });
  it("retries a failed final history refresh even after execution becomes idle",()=>{
    expect(nextZoeTaskStatusPoll({active:false,refreshPending:true,failures:0})).toBe(ZOE_TASK_STATUS_POLL_MS);
    expect(nextZoeTaskStatusPoll({active:false,refreshPending:false,failures:0})).toBeNull();
  });
  it("backs off temporary failures without relying on a prior active response",()=>{
    expect(nextZoeTaskStatusPoll({active:false,refreshPending:false,failures:1})).toBe(10_000);
    expect(nextZoeTaskStatusPoll({active:true,refreshPending:true,failures:2})).toBe(20_000);
    expect(nextZoeTaskStatusPoll({active:true,refreshPending:true,failures:100})).toBe(60_000);
  });
  it("honors a server rate-limit retry window",()=>{
    expect(nextZoeTaskStatusPoll({active:true,refreshPending:false,failures:1,retryAfterMs:240_000})).toBe(240_000);
    expect(nextZoeTaskStatusPoll({active:true,refreshPending:false,failures:1,retryAfterMs:NaN})).toBe(10_000);
  });
});

describe("private initial application presentation",()=>{
  it("never presents the internal zero head as a saved version",()=>{
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"idle"})).toEqual({
      header:"New project",activity:"Ready when you are",recoveryNotice:null,
    });
    expect(JSON.stringify(initialApplicationPresentation({sourceVersion:0,executionState:"idle"}))).not.toMatch(/Version 0|V0/);
    expect(initialApplicationPresentation({sourceVersion:1,executionState:"idle"}).header).toBe("Revision 1");
  });
  it("distinguishes verify, durable recovery and atomic first-save stages",()=>{
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"running",taskPhase:"verification-pending"}).activity).toBe("Verifying application…");
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"running",executionStage:"recovering-verification",taskPhase:"verification-pending"})).toEqual({
      header:"Creating your application",activity:"Recovering verification…",
      recoveryNotice:"Recovering verification automatically. Your generated work is preserved.",
    });
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"running",executionStage:"saving"}).activity).toBe("Finalizing your application…");
  });
});


describe("owner-scoped saved task resume options",()=>{
 const preferences={autoContinue:true,autoApply:true,upgradeExistingMedia:false};
 const metadata=(sourceScope:string,sourceVersion=3)=>({ok:true,resume:{sourceScope,sourceVersion}});
 it("resumes a standalone task using explicit continuation and independent auto-apply preferences",()=>{
   expect(savedGenerationResumeOptions(metadata("standalone-draft"),3,preferences)).toEqual({autoContinue:true,autoApplyVerified:true});
   expect(savedGenerationResumeOptions(metadata("standalone-draft"),3,{...preferences,autoApply:false})).toEqual({autoContinue:true});
   expect(savedGenerationResumeOptions(metadata("standalone-draft"),3,{...preferences,autoContinue:false})).toEqual({autoContinue:false,autoApplyVerified:true});
   expect(savedGenerationResumeOptions(metadata("standalone-draft"),3,{...preferences,autoContinue:false,autoApply:false})).toEqual({autoContinue:false});
 });
 it("rejects media upgrade for a standalone task rather than silently dropping the request",()=>{
   expect(savedGenerationResumeOptions(metadata("standalone-draft"),3,{...preferences,upgradeExistingMedia:true})).toBeNull();
 });
 it("preserves ordinary task preferences and explicit media reuse",()=>{
   expect(savedGenerationResumeOptions(metadata("ordinary"),3,{...preferences,upgradeExistingMedia:true})).toEqual({autoContinue:true,autoApplyVerified:true,upgradeExistingMedia:true});
   expect(savedGenerationResumeOptions(metadata("ordinary"),3,{...preferences,autoContinue:false})).toEqual({autoContinue:false});
 });
 it("fails closed on missing, malformed, unknown, stale and committed metadata",()=>{
   for(const value of [null,[],{}, {ok:false,resume:{sourceScope:"ordinary",sourceVersion:3}}, {ok:true,commit:{}}, {ok:true,resume:[]}, metadata("other"),metadata("ordinary",2),{ok:true,resume:{sourceVersion:3}}])
     expect(savedGenerationResumeOptions(value,3,preferences)).toBeNull();
 });
});

it("does not claim automatic recovery when the retained task is idle",()=>{
  expect(initialApplicationPresentation({sourceVersion:0,executionState:"idle",executionStage:"recovering-verification",taskPhase:"verification-pending"})).toMatchObject({activity:"Verification paused"});
  expect(initialApplicationPresentation({sourceVersion:0,executionState:"stopping",executionStage:"recovering-verification"})).toMatchObject({activity:"Stopping generation…"});
});

 describe("initial connector authorization presentation",()=>{
  it("shows a dedicated waiting state instead of generation or a saved V0",()=>{
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"running",executionStage:"waiting-authorization",assistantBusy:true})).toEqual({header:"Creating your application",activity:"Waiting for connector authorization…",recoveryNotice:null});
  });
  it("does not conceal Stop or claim an idle operation is waiting",()=>{
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"stopping",executionStage:"waiting-authorization"}).activity).toBe("Stopping generation…");
    expect(initialApplicationPresentation({sourceVersion:0,executionState:"idle",executionStage:"waiting-authorization"}).activity).toBe("Ready when you are");
  });
  it("preserves the positive saved revision presentation",()=>{
    expect(initialApplicationPresentation({sourceVersion:1,executionState:"running",executionStage:"waiting-authorization"}).header).toBe("Revision 1");
  });
});

 it("accepts only the exact retained provider recovery target; stale evidence never falls back to a new edit",()=>{
   const target={nextStep:2,draftSha256:"a".repeat(64)},meta={ok:true,resume:{sourceVersion:0,sourceScope:"ordinary",providerRecovery:target}};
   expect(readSavedProviderRecovery(meta,0,2)).toEqual(target);
   expect(()=>readSavedProviderRecovery(meta,0,3)).toThrow();
   expect(()=>readSavedProviderRecovery(meta,1,2)).toThrow();
   expect(()=>readSavedProviderRecovery({...meta,resume:{...meta.resume,providerRecovery:{...target,extra:true}}},0,2)).toThrow();
   expect(readSavedProviderRecovery({ok:true,resume:{sourceVersion:0}},0,2)).toBeNull();
 });

describe("draft control presentation",()=>{
 const task:SavedGenerationTask={id:"task-one",sourceVersion:1,nextStep:1,phase:"working",stagedFileCount:2,updatedAt:"2026-12-25",resumable:true};
 const older={...task,id:"older",sourceVersion:0};
 const base={executionState:"idle" as const,busy:false,admin:false,current:[task],older:[older],selected:task};
 it("hides all draft recovery during active or stopping generation and unknown status",()=>{
  for(const executionState of ["running","stopping",undefined] as const){expect(savedDraftPresentation({...base,executionState,admin:true})).toEqual({show:false,older:[],showResume:false});}
  expect(savedDraftPresentation({...base,busy:true})).toEqual({show:false,older:[],showResume:false});
 });
 it.each([true,false])("makes pending repair verification visible to an idle owner, admin=%s",admin=>{
  const pending={...task,sourceVersion:10,phase:"verification-pending",resumable:false};
  expect(savedDraftPresentation({...base,admin,current:[],selected:undefined,older:[pending]})).toEqual({show:true,older:[pending],showResume:false});
 });
 it("restores current resume after stop or failure while keeping private initial drafts hidden",()=>{
  expect(savedDraftPresentation(base)).toEqual({show:true,older:[],showResume:true});
  expect(savedDraftPresentation({...base,current:[],selected:undefined})).toEqual({show:false,older:[],showResume:false});
  expect(savedDraftPresentation({...base,admin:true,current:[],selected:undefined})).toEqual({show:true,older:[older],showResume:false});
  expect(savedDraftPresentation({...base,selected:{...task,resumable:false}}).showResume).toBe(false);
 });
});
