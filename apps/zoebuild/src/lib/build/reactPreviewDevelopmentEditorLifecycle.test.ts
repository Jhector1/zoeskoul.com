import {fetchAuthoritativeCurrentBuildProject} from "./fetchAuthoritativeAppliedProject";
import {mayHydrateObservedSavedHead} from "./preparedDependencyReplayPolicy";
import {describe,expect,it,vi} from "vitest";
import {createDevelopmentPreviewEditorLifecycle} from "./reactPreviewDevelopmentEditorLifecycle";
import {DevelopmentBrowserSessionError} from "./reactPreviewDevelopmentBrowserSession";
import type {createDevelopmentPreviewBrowserSession} from "./reactPreviewDevelopmentBrowserSession";

type Session = ReturnType<typeof createDevelopmentPreviewBrowserSession>;
const id = "preview_11111111-1111-4111-8111-111111111111";
const document = (version:number) => ({
  previewId:id,sourceVersion:version,documentUrl:`/development/scope/${version}/`,grantIssuedAt:0,
});
function make(recoverAdmission?: Parameters<typeof createDevelopmentPreviewEditorLifecycle>[0]["recoverAdmission"],maintenancePaused?:()=>boolean,admissionPaused?:()=>boolean) {
  let snapshot:ReturnType<Session["snapshot"]>=null;
  let due=false;
  const controller={
    start:vi.fn(async (v:number)=>{snapshot=document(v);return snapshot;}),
    restart:vi.fn(async (v:number)=>{snapshot=document(v);return snapshot;}),
    update:vi.fn(async (v:number)=>{snapshot=document(v);return snapshot;}),
    renew:vi.fn(async ()=>{if(!snapshot)throw Error("missing");return snapshot;}),
    snapshot:vi.fn(()=>snapshot),
    renewalDue:vi.fn(()=>due),
    close:vi.fn(()=>{snapshot=null;}),
  } satisfies Session;
  const onDocument=vi.fn(),onFailure=vi.fn(),onWaiting=vi.fn(),onCapacityWaiting=vi.fn();
  const lifecycle=createDevelopmentPreviewEditorLifecycle({controller,onDocument,onFailure,onWaiting,onCapacityWaiting,
    recoveryDelay:async()=>undefined,recoverAdmission,maintenancePaused,admissionPaused});
  return {controller,lifecycle,onDocument,onFailure,onWaiting,onCapacityWaiting,setDue:(v:boolean)=>{due=v;},setSnapshot:(v:ReturnType<typeof document>)=>{snapshot=v;}};
}
const flush=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};

describe("Phase 4E3B saved-revision editor integration",()=>{
  it("stops only the exact current lease on authenticated HMR denial",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    const lease=f.lifecycle.readyDocument()!;
    expect(f.lifecycle.denyHmrAccess({...lease,sourceVersion:6},403)).toBe(false);
    expect(f.lifecycle.denyHmrAccess({...lease,documentUrl:lease.documentUrl+"old"},403)).toBe(false);
    expect(f.lifecycle.denyHmrAccess(lease,403)).toBe(true);
    expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({code:"ACCESS_DENIED",httpStatus:403}));
    expect(f.lifecycle.readyDocument()).toBeNull();
    f.lifecycle.savedRevision(8,true);f.lifecycle.resume();await flush();
    expect(f.controller.start).toHaveBeenCalledOnce();expect(f.controller.restart).not.toHaveBeenCalled();
    f.lifecycle.dispose();
  });
  it.each(["BUILD_PREVIEW_CAPACITY","BUILD_PREVIEW_OWNER_LIMIT","BUILD_PREVIEW_USER_PAUSED","RUNNER_DISK_LOW","RUNNER_WORKSPACE_STORAGE_LIMIT"] as const)("stops automatic restart for %s",async(code)=>{
    const f=make();
    const error=new DevelopmentBrowserSessionError(code,"capacity",503);
    f.controller.start.mockRejectedValueOnce(error);
    f.lifecycle.savedRevision(7,true);await flush();
    expect(f.lifecycle.snapshot().phase).toBe("failed");
    expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error);
    f.lifecycle.savedRevision(8,true);await flush();
    expect(f.controller.start).toHaveBeenCalledOnce();
    expect(f.controller.restart).not.toHaveBeenCalled();
    expect(f.controller.update).not.toHaveBeenCalled();
  });
  it("waits on exact pre-allocation capacity and admits only the latest saved head",async()=>{
    vi.useFakeTimers();const f=make();
    try{
      f.controller.start.mockRejectedValueOnce(new DevelopmentBrowserSessionError("BUILD_PREVIEW_CAPACITY","busy",429,undefined,undefined,true));
      f.lifecycle.savedRevision(7,true);await flush();
      expect(f.lifecycle.snapshot().phase).toBe("waiting-for-capacity");
      expect(f.onCapacityWaiting).toHaveBeenCalledOnce();expect(f.onFailure).not.toHaveBeenCalled();
      f.lifecycle.savedRevision(8,true);await flush();expect(f.controller.start.mock.calls).toEqual([[7]]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(f.controller.start.mock.calls).toEqual([[7],[8]]);
      expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(8);
    }finally{f.lifecycle.dispose();vi.useRealTimers();}
  });
  it("does not dispatch capacity retries in hidden tabs or after cancellation",async()=>{
    vi.useFakeTimers();let hidden=false;const f=make(undefined,undefined,()=>hidden);
    try{
      const error=new DevelopmentBrowserSessionError("BUILD_PREVIEW_CAPACITY","busy",429,undefined,undefined,true);
      f.controller.start.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
      f.lifecycle.savedRevision(7,true);await flush();hidden=true;
      await vi.advanceTimersByTimeAsync(10_000);expect(f.controller.start).toHaveBeenCalledOnce();
      hidden=false;f.lifecycle.resume();await flush();expect(f.controller.start).toHaveBeenCalledTimes(2);
      f.lifecycle.cancelCapacityWait();await vi.advanceTimersByTimeAsync(60_000);
      expect(f.onFailure).toHaveBeenCalledWith(expect.objectContaining({code:"CAPACITY_WAIT_CANCELED"}));
      expect(f.controller.start).toHaveBeenCalledTimes(2);
    }finally{f.lifecycle.dispose();vi.useRealTimers();}
  });
  it("does not auto-retry a capacity denial after lease allocation",async()=>{
    const f=make();
    const error=new DevelopmentBrowserSessionError("BUILD_PREVIEW_CAPACITY","busy",429);
    f.controller.start.mockRejectedValueOnce(error);f.lifecycle.savedRevision(7,true);await flush();
    expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error);
    expect(f.onCapacityWaiting).not.toHaveBeenCalled();f.lifecycle.dispose();
  });
  it("bounds capacity waiting and never dispatches unsaved source",async()=>{
    vi.useFakeTimers();const f=make();
    try{
      const error=new DevelopmentBrowserSessionError("BUILD_PREVIEW_CAPACITY","busy",429,undefined,undefined,true);
      f.controller.start.mockRejectedValue(error);
      f.lifecycle.savedRevision(7,true);await flush();f.lifecycle.savedRevision(8,false);
      await vi.advanceTimersByTimeAsync(60_000);expect(f.controller.start).toHaveBeenCalledOnce();
      f.lifecycle.savedRevision(8,true);await flush();await vi.advanceTimersByTimeAsync(40*35_000);
      expect(f.controller.start).toHaveBeenCalledTimes(41);
      expect(f.controller.start.mock.calls.slice(1).every(([v])=>v===8)).toBe(true);
      expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error);
    }finally{f.lifecycle.dispose();vi.useRealTimers();}
  });
  it("cancels a scheduled admission on disposal",async()=>{
    vi.useFakeTimers();const f=make();
    try{
      f.controller.start.mockRejectedValueOnce(new DevelopmentBrowserSessionError("BUILD_PREVIEW_CAPACITY","busy",429,undefined,undefined,true));
      f.lifecycle.savedRevision(7,true);await flush();f.lifecycle.dispose();
      await vi.advanceTimersByTimeAsync(60_000);expect(f.controller.start).toHaveBeenCalledOnce();
      expect(f.onFailure).not.toHaveBeenCalled();
    }finally{f.lifecycle.dispose();vi.useRealTimers();}
  });
  it("does not start or renew while hidden, then admits only the latest head",async()=>{
    let hidden=true;const f=make(undefined,undefined,()=>hidden);
    f.lifecycle.savedRevision(7,true);f.lifecycle.savedRevision(8,true);await flush();
    expect(f.controller.start).not.toHaveBeenCalled();
    hidden=false;f.lifecycle.resume();await flush();
    expect(f.controller.start).toHaveBeenCalledExactlyOnceWith(8);
    hidden=true;f.setDue(true);await f.lifecycle.renewIfDue();
    expect(f.controller.renew).not.toHaveBeenCalled();
    f.lifecycle.savedRevision(9,true);await flush();expect(f.controller.update).not.toHaveBeenCalled();
    hidden=false;f.lifecycle.resume();await flush();expect(f.controller.update).toHaveBeenCalledExactlyOnceWith(9);
    f.lifecycle.dispose();
  });
  it("reconciles the authoritative head without retrying an obsolete admission",async()=>{
    const refresh=vi.fn(async()=>"advanced" as const),f=make(refresh);
    f.controller.start.mockRejectedValueOnce(new DevelopmentBrowserSessionError("START_CONFLICT","conflict",409));
    f.lifecycle.savedRevision(7,true);await flush();await flush();
    expect(refresh).toHaveBeenCalledOnce();expect(f.controller.start).toHaveBeenCalledOnce();
    expect(f.controller.restart).not.toHaveBeenCalled();
    f.lifecycle.savedRevision(8,true);await flush();await flush();
    expect(f.controller.start.mock.calls).toEqual([[7],[8]]);
    expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(8);
  });
  it("allows one verified same-version preparation, not an admission retry loop",async()=>{
    const refresh=vi.fn(async()=>"prepared" as const),f=make(refresh);
    const error=new DevelopmentBrowserSessionError("DEPENDENCY_PREPARATION_REQUIRED","prepare",409);
    f.controller.start.mockRejectedValueOnce(error).mockRejectedValueOnce(error);
    f.lifecycle.savedRevision(7,true);await flush();await flush();await flush();
    expect(refresh).toHaveBeenCalledOnce();expect(f.controller.start.mock.calls).toEqual([[7],[7]]);
    expect(f.controller.restart).not.toHaveBeenCalled();
    expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error);
  });
  it("stops a rejected or dirty-source reconciliation without fallback retries",async()=>{
    const f=make(async()=>"failed");
    const error=new DevelopmentBrowserSessionError("START_CONFLICT","conflict",409);
    f.controller.start.mockRejectedValueOnce(error);
    f.lifecycle.savedRevision(7,true);await flush();await flush();
    expect(f.onFailure).toHaveBeenCalledExactlyOnceWith(error);
    expect(f.controller.start).toHaveBeenCalledOnce();expect(f.controller.restart).not.toHaveBeenCalled();
  });
  it("starts only saved source and sends one consecutive update",async()=>{
    const f=make();
    f.lifecycle.savedRevision(7,false);await flush();
    expect(f.controller.start).not.toHaveBeenCalled();
    f.lifecycle.savedRevision(7,true);await flush();
    expect(f.controller.start).toHaveBeenCalledWith(7);
    f.lifecycle.savedRevision(8,true);await flush();
    expect(f.controller.update).toHaveBeenCalledWith(8);
    expect(f.onDocument).toHaveBeenLastCalledWith(expect.objectContaining({sourceVersion:8,previewId:id}));
    f.lifecycle.dispose();await flush();
    expect(f.controller.close).toHaveBeenCalledOnce();
  });
  it("fences the prior revision through update and grant confirmation",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(7);
    let finish!:(v:ReturnType<typeof document>)=>void;
    f.controller.update.mockImplementationOnce(()=>new Promise(resolve=>{
      finish=v=>{f.setSnapshot(v);resolve(v);};
    }));
    f.lifecycle.savedRevision(7,false);
    expect(f.lifecycle.readyDocument()).toBeNull();
    f.lifecycle.savedRevision(8,true);
    expect(f.lifecycle.readyDocument()).toBeNull();
    // Even a controller snapshot for N+1 cannot release frames before publish.
    f.setSnapshot(document(8));
    expect(f.lifecycle.readyDocument()).toBeNull();
    f.onDocument.mockImplementationOnce(()=>{
      expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(8);
    });
    finish(document(8));await flush();
    expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(8);
    f.lifecycle.dispose();
    expect(f.lifecycle.readyDocument()).toBeNull();
  });
  it("updates a skipped revision using the existing authoritative lease",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    f.lifecycle.savedRevision(9,true);await flush();
    expect(f.controller.update).toHaveBeenCalledExactlyOnceWith(9);
    expect(f.controller.restart).not.toHaveBeenCalled();
    expect(f.onFailure).not.toHaveBeenCalled();
    f.lifecycle.dispose();
  });
  it("silences an outdated document response while a newer saved revision waits",async()=>{
    let complete!: (v:ReturnType<typeof document>)=>void;
    const f=make();
    f.controller.start.mockImplementationOnce((_version:number)=>new Promise(resolve=>{complete=(v)=>{f.setSnapshot(v);resolve(v);};}));
    f.lifecycle.savedRevision(7,true);
    f.lifecycle.savedRevision(8,true);
    complete(document(7));await flush();
    expect(f.controller.update).toHaveBeenCalledWith(8);
    expect(f.onDocument).toHaveBeenCalledTimes(1);
    expect(f.onDocument).toHaveBeenLastCalledWith(expect.objectContaining({sourceVersion:8}));
    f.lifecycle.dispose();
  });
  it("exposes explicit serialized lifecycle transitions",async()=>{
    let finish!:(value:ReturnType<typeof document>)=>void;
    const f=make();
    f.controller.start.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    f.lifecycle.savedRevision(7,false);
    expect(f.lifecycle.snapshot()).toMatchObject({phase:"waiting-for-save",selectedVersion:7,
      selectedReady:false});
    f.lifecycle.savedRevision(7,true);
    expect(f.lifecycle.snapshot()).toMatchObject({phase:"starting",running:true});
    f.setSnapshot(document(7));finish(document(7));await flush();
    expect(f.lifecycle.snapshot()).toMatchObject({phase:"ready",running:false,pending:null});
    f.lifecycle.dispose();
    expect(f.lifecycle.snapshot().phase).toBe("closed");
  });
  it("renews a due grant but never renews during a dirty or stale source",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    f.setDue(true);await f.lifecycle.renewIfDue();
    expect(f.controller.renew).toHaveBeenCalledTimes(1);
    f.lifecycle.savedRevision(8,false);
    await f.lifecycle.renewIfDue();
    expect(f.controller.renew).toHaveBeenCalledTimes(1);
    expect(f.onWaiting).toHaveBeenCalled();
    f.lifecycle.dispose();
  });
  it("handles a saved image rename 409 as one planned restart, not a failed recovery",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    const {DevelopmentBrowserSessionError}=await import("./reactPreviewDevelopmentBrowserSession");
    f.controller.update.mockRejectedValueOnce(
      new DevelopmentBrowserSessionError("RESTART_REQUIRED","binary change",409));
    f.lifecycle.savedRevision(8,true);
    for(let i=0;i<8;i++)await flush();
    expect(f.controller.update).toHaveBeenCalledExactlyOnceWith(8);
    expect(f.controller.restart).toHaveBeenCalledExactlyOnceWith(8);
    expect(f.lifecycle.snapshot()).toMatchObject({phase:"ready",recoveryAttempts:0});
    expect(f.onDocument).toHaveBeenLastCalledWith(expect.objectContaining({sourceVersion:8}));
    expect(f.onFailure).not.toHaveBeenCalled();
    f.lifecycle.dispose();
  });
  it("still fails closed when a planned binary restart cannot be admitted",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    const {DevelopmentBrowserSessionError}=await import("./reactPreviewDevelopmentBrowserSession");
    f.controller.update.mockRejectedValueOnce(
      new DevelopmentBrowserSessionError("RESTART_REQUIRED","binary change",409));
    f.controller.restart.mockRejectedValue(new Error("Runner unavailable"));
    f.lifecycle.savedRevision(8,true);
    for(let i=0;i<24;i++)await flush();
    expect(f.controller.update).toHaveBeenCalledOnce();
    expect(f.controller.restart).toHaveBeenCalledTimes(4);
    expect(f.onFailure).toHaveBeenCalledOnce();
    f.lifecycle.dispose();
  });
  it("uses bounded authoritative recovery after a transient update failure",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    f.controller.update.mockRejectedValueOnce(new Error("authority unavailable"));
    f.lifecycle.savedRevision(8,true);await flush();
    await flush();await flush();
    expect(f.onFailure).not.toHaveBeenCalled();
    expect(f.controller.update).toHaveBeenCalledTimes(1);
    expect(f.controller.restart).toHaveBeenCalledWith(8);
    f.lifecycle.dispose();
  });
  it("retries a proven pre-write rejection without restart or lease replacement",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    // Use the actual prototype so the lifecycle's typed safety gate is tested.
    const {DevelopmentBrowserSessionError}=await import("./reactPreviewDevelopmentBrowserSession");
    f.controller.update.mockRejectedValueOnce(
      new DevelopmentBrowserSessionError("RETRYABLE_UPDATE","not applied",503));
    f.lifecycle.savedRevision(8,true);
    for(let i=0;i<8;i++)await flush();
    expect(f.controller.update).toHaveBeenCalledTimes(2);
    expect(f.controller.restart).not.toHaveBeenCalled();
    expect(f.onDocument).toHaveBeenLastCalledWith(expect.objectContaining({sourceVersion:8}));
    f.lifecycle.dispose();
  });
  it("does not replay an older rejected revision when a newer saved revision arrives",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    const {DevelopmentBrowserSessionError}=await import("./reactPreviewDevelopmentBrowserSession");
    let reject!:(error:Error)=>void;
    f.controller.update.mockImplementationOnce(()=>new Promise((_resolve,fail)=>{reject=fail;}));
    f.lifecycle.savedRevision(8,true);
    f.lifecycle.savedRevision(9,true);
    reject(new DevelopmentBrowserSessionError("RETRYABLE_UPDATE","not applied",503));
    for(let i=0;i<8;i++)await flush();
    expect(f.controller.update).toHaveBeenCalledTimes(2);
    expect(f.controller.update).toHaveBeenLastCalledWith(9);
    expect(f.controller.restart).not.toHaveBeenCalled();
    expect(f.onDocument).toHaveBeenLastCalledWith(expect.objectContaining({sourceVersion:9}));
    f.lifecycle.dispose();
  });
  it("fails closed after the bounded recovery budget",async()=>{
    const f=make();
    f.controller.start.mockRejectedValue(new Error("transport unavailable"));
    f.controller.restart.mockRejectedValue(new Error("transport unavailable"));
    f.lifecycle.savedRevision(7,true);
    for(let i=0;i<20;i++)await flush();
    expect(f.controller.start).toHaveBeenCalledOnce();
    expect(f.controller.restart).toHaveBeenCalledTimes(3);
    expect(f.onFailure).toHaveBeenCalledOnce();
    f.lifecycle.dispose();
  });
  it("ignores a late response after disposal without destroying the Runner lease",async()=>{
    const f=make();f.lifecycle.savedRevision(7,true);await flush();
    let complete!:(v:ReturnType<typeof document>)=>void;
    f.controller.update.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
    f.lifecycle.savedRevision(8,true);
    f.lifecycle.dispose();complete(document(8));await flush();
    expect(f.onDocument).toHaveBeenCalledTimes(1);
    expect(f.controller.close).toHaveBeenCalledOnce();
  });
});

 describe("current-head recovery during authenticated generation",()=>{
  it("keeps healthy admission and renewal, defers a failed old-head restart, then admits only the new saved head",async()=>{
    let paused=true;const f=make(undefined,()=>paused);f.lifecycle.savedRevision(7,true);await flush();
    expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(7);f.setDue(true);await f.lifecycle.renewIfDue();expect(f.controller.renew).toHaveBeenCalledOnce();
    f.controller.renew.mockRejectedValueOnce(new Error("old lease lost"));await f.lifecycle.renewIfDue();await flush();
    expect(f.controller.restart).not.toHaveBeenCalled();expect(f.lifecycle.readyDocument()).toBeNull();await f.lifecycle.renewIfDue();expect(f.controller.restart).not.toHaveBeenCalled();
    f.lifecycle.savedRevision(8,true);await flush();await flush();expect(f.controller.restart.mock.calls).toEqual([[8]]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(8);f.lifecycle.dispose();
  });
  it("resumes the same saved head only after the generation settles without a commit",async()=>{
    let paused=true;const f=make(undefined,()=>paused);f.lifecycle.savedRevision(7,true);await flush();f.setDue(true);
    f.controller.renew.mockRejectedValueOnce(new Error("old lease lost"));await f.lifecycle.renewIfDue();await flush();expect(f.controller.restart).not.toHaveBeenCalled();
    paused=false;await f.lifecycle.renewIfDue();await flush();expect(f.controller.restart.mock.calls).toEqual([[7]]);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(7);f.lifecycle.dispose();
  });
 });

it("adopts a verified AI save once after a lost reply and duplicate task observations",async()=>{
  const f=make();
  try{
    f.lifecycle.savedRevision(8,true);await flush();
    const observe=async(currentVersion:number,dirty:boolean)=>{
      const latest=await fetchAuthoritativeCurrentBuildProject({buildProjectId:"project",fetchImpl:async()=>Response.json({
        ok:true,project:{buildProjectId:"project",codeProjectId:"source",title:"Saved",
          sourceVersion:currentVersion,workspace:{version:2,nodes:[]}},
      })});
      if(!dirty&&mayHydrateObservedSavedHead(8,9,latest.sourceVersion))f.lifecycle.savedRevision(latest.sourceVersion,true);
      await flush();
    };
    await observe(8,false);
    await observe(9,true);
    expect(f.controller.update).not.toHaveBeenCalled();
    await observe(9,false);
    await observe(9,false);
    expect(f.controller.update).toHaveBeenCalledExactlyOnceWith(9);
    expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(9);
    expect(f.controller.restart).not.toHaveBeenCalled();
  }finally{f.lifecycle.dispose();}
});
it("requires fresh admission for working and saved transitions but uses updates within an execution",async()=>{
  const {lifecycle,controller}=make();
  for(const cursor of [11,1000000001,1000000003,11]){
    lifecycle.savedRevision(cursor,true);await flush();
    expect(lifecycle.readyDocument()?.sourceVersion).toBe(cursor);
  }
  expect(controller.restart.mock.calls).toEqual([[1000000001],[11]]);
  expect(controller.update.mock.calls).toEqual([[1000000003]]);
  lifecycle.dispose();
});

it("does not republish or readmit an already confirmed head on duplicate notifications",async()=>{
  const f=make();f.lifecycle.savedRevision(7,true);await flush();
  for(let i=0;i<3;i++){f.lifecycle.savedRevision(7,true);await flush();}
  expect(f.onDocument).toHaveBeenCalledOnce();expect(f.controller.start).toHaveBeenCalledOnce();expect(f.controller.restart).not.toHaveBeenCalled();
  f.lifecycle.savedRevision(8,true);await flush();expect(f.controller.update).toHaveBeenCalledExactlyOnceWith(8);f.lifecycle.dispose();
});
it("fences an observed saved head until authoritative adoption then readmits",async()=>{
  const f=make();f.lifecycle.savedRevision(1000000001,true);await flush();
  f.lifecycle.savedRevision(1,false);await flush();expect(f.lifecycle.readyDocument()).toBeNull();expect(f.controller.restart).not.toHaveBeenCalled();
  f.lifecycle.savedRevision(1,true);await flush();expect(f.controller.restart).toHaveBeenCalledExactlyOnceWith(1);expect(f.lifecycle.readyDocument()?.sourceVersion).toBe(1);f.lifecycle.dispose();
});
