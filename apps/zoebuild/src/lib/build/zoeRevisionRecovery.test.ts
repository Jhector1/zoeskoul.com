import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { canPrepareZoeRepair, hasZoeScopedCompilerEvidence, isScopedZoeRepair, matchesZoeUndo } from "./zoeRevisionRecovery";
import { readZoeSavedRevisionDiagnostic } from "./zoeSavedRevisionDiagnostic";
import { createDevelopmentPreviewBrowserSession, DevelopmentBrowserSessionError } from "./reactPreviewDevelopmentBrowserSession";
import { createDevelopmentPreviewEditorLifecycle } from "./reactPreviewDevelopmentEditorLifecycle";

const path="src/layouts/SiteLayout.tsx";
const applied={projectId:"project-a",sourceVersion:41,previousSavedVersion:40,activeSavedVersion:41,editedPaths:[path]};
const scope={projectId:"project-a",sourceVersion:41};
const diagnostic={stage:"build",category:"nonzero-exit",exitCode:1,oomKilled:false,timedOut:false,logProbe:"available",
  compilerDiagnostics:[{code:"TS2307",path,line:1,column:1}]};
const receipt=(buildDiagnostic:unknown=diagnostic)=>({ok:true,requestId:"check-a",verification:{sourceVersion:41,
  verificationId:"check-a",snapshotSha256:"a".repeat(64),state:"failed",reason:"runner-build-rejected",browser:"not-run",buildDiagnostic}});
const read=(raw=receipt())=>readZoeSavedRevisionDiagnostic(raw,scope,true)!;
const eligible=()=>({applied,diagnostic:read(),...scope,activeSavedVersion:41,blocked:false,attempted:false});

describe("bounded revision recovery",()=>{
  it("accepts only exact saved build and in-scope compiler evidence",()=>{
    expect(read().compilerLocations).toEqual(diagnostic.compilerDiagnostics);
    expect(hasZoeScopedCompilerEvidence(read(),applied)).toBe(true);
    expect(canPrepareZoeRepair(eligible())).toBe(true);
    expect(readZoeSavedRevisionDiagnostic(receipt(),{...scope,sourceVersion:42},true)).toBeNull();
    expect(hasZoeScopedCompilerEvidence(read(receipt({...diagnostic,compilerDiagnostics:[{code:"TS2307",path:"src/routes/index.tsx",line:1,column:1}]})),applied)).toBe(false);
  });
  it("rejects missing, unclassified, unsafe, incomplete and infrastructure diagnostics for automation",()=>{
    for (const d of [null,{...diagnostic,stage:"install"},{...diagnostic,category:"out-of-memory"},
      {...diagnostic,oomKilled:true},{...diagnostic,timedOut:true},{...diagnostic,logProbe:"unavailable"},
      {...diagnostic,compilerDiagnostics:[]},{...diagnostic,compilerDiagnostics:[{code:"TS2307",path:null,line:null,column:null}]},
      {...diagnostic,compilerDiagnostics:[{code:"TS2307",path:"src/../secret.ts",line:1,column:1}]},
      {...diagnostic,compilerDiagnostics:[...diagnostic.compilerDiagnostics,{code:"raw log",path,line:1,column:1}]}])
      expect(hasZoeScopedCompilerEvidence(read(receipt(d)),applied)).toBe(false);
  });
  it("blocks repeated, dirty, stale, cross-project and already repaired revisions",()=>{
    for(const override of [{attempted:true},{blocked:true},{sourceVersion:42},{activeSavedVersion:39},{projectId:"other"},{applied:{...applied,repairClosed:true}},
      {diagnostic:{...read(),state:"not-run" as const}},{diagnostic:{...read(),state:"passed" as const}}])
      expect(canPrepareZoeRepair({...eligible(),...override})).toBe(false);
  });
  it("limits repair to existing files of the original AI edit",()=>{
    const proposal={baseVersion:41,edits:[{path}]};
    expect(isScopedZoeRepair(proposal,applied)).toBe(true);
    for(const candidate of [{...proposal,baseVersion:40},{...proposal,edits:[]},{...proposal,edits:[{path,create:true}]},
      {...proposal,edits:[{path:"src/routes/index.tsx"}]},{...proposal,edits:[{path},{path}]}]) expect(isScopedZoeRepair(candidate,applied)).toBe(false);
  });
  it("binds undo to project, monotonic source and active saved snapshot",()=>{
    const request={...scope,activeSavedVersion:41,target:40};
    const current={...scope,activeSavedVersion:41};
    expect(matchesZoeUndo(request,current)).toBe(true);
    for (const mismatch of [{...current,projectId:"other"},{...current,sourceVersion:42},{...current,activeSavedVersion:39}])
      expect(matchesZoeUndo(request,mismatch)).toBe(false);
    expect(matchesZoeUndo({...request,target:41},current)).toBe(false);
  });
  it("recognizes only the explicit start rejection, retaining the request and revision",async()=>{
    const id="1a3888ab-cdf6-4206-83cc-a1252cc78663";
    const response=(code:string)=>new Response(JSON.stringify({ok:false,code,requestId:id}),{status:503,headers:{"Content-Type":"application/json"}});
    const session=createDevelopmentPreviewBrowserSession({buildProjectId:"project-a",fetchClient:async()=>response("BUILD_PREVIEW_START_UNAVAILABLE")});
    await expect(session.start(41)).rejects.toMatchObject({code:"START_UNAVAILABLE",sourceVersion:41,requestId:id});
    const generic=createDevelopmentPreviewBrowserSession({buildProjectId:"project-a",fetchClient:async()=>response("BUILD_PREVIEW_UNAVAILABLE")});
    await expect(generic.start(41)).rejects.toMatchObject({code:"UNAVAILABLE"});
  });
  it("stops the lifecycle immediately after a typed cold-start rejection",async()=>{
    const fetchClient=vi.fn(async()=>new Response(JSON.stringify({ok:false,code:"BUILD_PREVIEW_START_UNAVAILABLE"}),{status:503,headers:{"Content-Type":"application/json"}}));
    const controller=createDevelopmentPreviewBrowserSession({buildProjectId:"project-a",fetchClient});
    const onFailure=vi.fn();
    const lifecycle=createDevelopmentPreviewEditorLifecycle({controller,onDocument:vi.fn(),onWaiting:vi.fn(),onFailure,recoveryDelay:async()=>undefined});
    lifecycle.savedRevision(41,true);
    await vi.waitFor(()=>expect(onFailure).toHaveBeenCalledOnce());
    expect(onFailure.mock.calls[0][0]).toBeInstanceOf(DevelopmentBrowserSessionError);
    expect(lifecycle.snapshot().phase).toBe("failed");
    expect(fetchClient).toHaveBeenCalledOnce();
    lifecycle.savedRevision(41,true);
    expect(fetchClient).toHaveBeenCalledOnce();
    lifecycle.dispose();
  });
  it("admits a newer saved revision rather than blocking it on an older failure",async()=>{
    let reject!: (e:Error)=>void;
    const start=vi.fn((v:number)=>v===41 ? new Promise<never>((_,fail)=>{reject=fail;}) : Promise.resolve({previewId:"p",sourceVersion:v,documentUrl:"/p",grantIssuedAt:0}));
    const onFailure=vi.fn(),onDocument=vi.fn();
    const controller={start,restart:vi.fn(),update:vi.fn(),renew:vi.fn(),snapshot:()=>null,renewalDue:()=>false,close:vi.fn()};
    const lifecycle=createDevelopmentPreviewEditorLifecycle({controller,onDocument,onWaiting:vi.fn(),onFailure});
    lifecycle.savedRevision(41,true);lifecycle.savedRevision(42,true);
    reject(new DevelopmentBrowserSessionError("START_UNAVAILABLE","unavailable",503,undefined,41));
    await vi.waitFor(()=>expect(onDocument).toHaveBeenCalledWith(expect.objectContaining({sourceVersion:42})));
    expect(start.mock.calls).toEqual([[41],[42]]);expect(onFailure).not.toHaveBeenCalled();
    lifecycle.dispose();
  });
  it("routes repairs through the existing verified save and undo through history confirmation",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const route=readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
    const history=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectRevisionHistory.tsx",import.meta.url),"utf8");
    const hook=readFileSync(new URL("../../components/builder/useReactDevelopmentPreview.ts",import.meta.url),"utf8");
    expect(shell).toContain("useState(false);\n  const autoRepairEnabledRef");
    expect(shell).toContain("autoApplyVerified:repair?automaticRepair&&autoRepairEnabledRef.current:autoApplyStyles");
    expect(shell).toContain("requireWorkerVerification:true");
    expect(route).toContain("repairClosed:!!task.draft.savedRepair");
    expect(shell).toContain("readZoeAppliedRepairRevision(");
    expect(route.match(/body\.requireWorkerVerification !== true/g)?.length).toBe(4);
    expect(history).toContain('requestAction("switch",undo.target)');
    expect(history).toContain("pendingAction.activeVersion!==activeVersion");
    expect(hook).toContain("input.sourceVersion <= resultForProject.attempted");
  });
});
