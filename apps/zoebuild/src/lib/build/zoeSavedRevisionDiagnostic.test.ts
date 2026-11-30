import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createZoeRevisionDiagnosticFence, readZoeSavedRevisionDiagnostic, describeZoeSavedRevisionDiagnostic, describeZoeSavedRevisionHttpFailure } from "./zoeSavedRevisionDiagnostic";

const scope = {projectId:"project-a",sourceVersion:32};
const receipt = {ok:true,requestId:"check-a",verification:{state:"passed",reason:"runner-passed",sourceVersion:32,
  verificationId:"check-a",snapshotSha256:"a".repeat(64),artifactSha256:"b".repeat(64),browser:"not-run",runtimeSmoke:{state:"passed"}}};

describe("saved revision diagnostic correlation",()=>{
  it("permits only one explicit check and releases it after completion",()=>{
    const fence=createZoeRevisionDiagnosticFence();
    const ticket=fence.begin(scope)!;
    expect(fence.isCurrent(ticket,scope,false)).toBe(true);
    expect(fence.begin(scope)).toBeNull();
    fence.finish(ticket);
    expect(fence.busy()).toBe(false);
    expect(fence.isCurrent(ticket,scope,false)).toBe(false);
    expect(fence.begin(scope)).not.toBeNull();
  });
  it("rejects cross-project, stale version, dirty and invalid scope",()=>{
    const fence=createZoeRevisionDiagnosticFence();
    expect(fence.begin({...scope,sourceVersion:0})).toBeNull();
    const ticket=fence.begin(scope)!;
    expect(fence.isCurrent(ticket,{...scope,projectId:"other"},false)).toBe(false);
    expect(fence.isCurrent(ticket,{...scope,sourceVersion:33},false)).toBe(false);
    expect(fence.isCurrent(ticket,scope,true)).toBe(false);
  });
  it("invalidates late completion even after returning to an identical source version",()=>{
    const fence=createZoeRevisionDiagnosticFence();
    const old=fence.begin(scope)!;
    fence.invalidate();
    expect(fence.isCurrent(old,scope,false)).toBe(false);
    expect(fence.begin(scope)).toBeNull();
    fence.finish(old);
    const next=fence.begin(scope)!;
    fence.finish(old);
    expect(fence.isCurrent(next,scope,false)).toBe(true);
  });
  it("accepts an exact saved Worker receipt and keeps browser verification distinct",()=>{
    const result=readZoeSavedRevisionDiagnostic(receipt,scope,true)!;
    expect(result).toMatchObject({projectId:scope.projectId,version:32,state:"passed",runtimeState:"passed"});
    expect(describeZoeSavedRevisionDiagnostic(result)).toContain("does not rule out");
  });
  it("rejects invalid revision, correlation, digest, state and browser receipts",()=>{
    for(const changes of [{sourceVersion:31},{verificationId:"other"},{snapshotSha256:null},
      {artifactSha256:"bad"},{state:"ready"},{reason:"capacity"},{browser:"passed"}])
      expect(readZoeSavedRevisionDiagnostic({...receipt,verification:{...receipt.verification,...changes}},scope,true)).toBeNull();
    expect(readZoeSavedRevisionDiagnostic({...receipt,requestId:undefined},scope,true)).toBeNull();
    expect(readZoeSavedRevisionDiagnostic(null,scope,true)).toBeNull();
  });
  it("distinguishes build rejection, unavailable checks and runtime HTTP failure",()=>{
    const outcome=(changes:Record<string,unknown>)=>readZoeSavedRevisionDiagnostic({...receipt,verification:{...receipt.verification,...changes}},scope,true)!;
    expect(describeZoeSavedRevisionDiagnostic(outcome({state:"failed",reason:"runner-build-rejected",artifactSha256:null,runtimeSmoke:undefined}))).toContain("was rejected");
    expect(describeZoeSavedRevisionDiagnostic(outcome({state:"not-run",reason:"capacity",snapshotSha256:null,artifactSha256:null,runtimeSmoke:undefined}))).toContain("not been confirmed");
    expect(describeZoeSavedRevisionDiagnostic(outcome({runtimeSmoke:{state:"failed"}}))).toContain("runtime HTTP check failed");
    expect(readZoeSavedRevisionDiagnostic({...receipt,verification:{...receipt.verification,state:"failed",reason:"runner-timeout"}},scope,true)).toBeNull();
  });
  it("distinguishes disabled Worker verification, missing specification and access from build rejection",()=>{
    const error=(status:number,code:string)=>describeZoeSavedRevisionHttpFailure(status,{code,message:"private details"});
    expect(error(422,"BUILD_VERIFY_WORKER_DISABLED")).toContain("disabled for TanStack");
    expect(error(422,"BUILD_VERIFY_SPECIFICATION_MISSING")).toContain("no saved build specification");
    expect(error(422,"BUILD_VERIFY_STACK_UNSUPPORTED")).toContain("not supported");
    expect(error(403,"BUILD_AI_EDIT_NOT_ENTITLED")).toContain("access is inactive");
    expect(error(409,"BUILD_VERIFY_STALE")).toContain("Source changed");
    expect(error(503,"BUILD_VERIFY_UNAVAILABLE")).toContain("no source error is confirmed");
    expect(error(500,"BUILD_VERIFY_WORKER_DISABLED")).not.toContain("disabled for TanStack");
    expect(error(422,"BUILD_VERIFY_WORKER_DISABLED")).not.toContain("private details");
  });
  it("retains the legacy saved-build result shape without fabricating Worker evidence",()=>{
    const result=readZoeSavedRevisionDiagnostic({ok:true,verification:{sourceVersion:32,state:"passed",reason:"runner-passed"}},scope,false);
    expect(result?.state).toBe("passed");
    expect(result?.runtimeState).toBeUndefined();
  });
  it("reuses one manual endpoint and fences results without adding AI repair or writes",()=>{
    const shell=readFileSync(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url),"utf8");
    const check=shell.slice(shell.indexOf("async function verifySavedReactBuild()"),shell.indexOf("// Finish the base-version conversation"));
    expect(check).toContain("diagnosticFenceRef.current.busy()");
    expect(check).toContain("if (!isCurrent()) return;");
    expect(check.indexOf("if (!isCurrent()) return;")).toBeLessThan(check.indexOf("setSavedBuildResult(verified)"));
    expect(check).toContain("if (isCurrent()) setSavedBuildError");
    expect(check).toContain("fence.finish(ticket)");
    expect(check).not.toContain("/assistant/edit");
    expect(shell.match(/\/assistant\/verify-build`/g)?.length).toBe(1);
    expect(shell).toContain("if (dirty && !codeDirtyRef.current) invalidateSavedRevisionDiagnostics()");
    expect(shell).toContain("if (sourceVersion > previewSourceTokenRef.current) invalidateSavedRevisionDiagnostics()");
    expect(shell).toContain("setLastAppliedRevision(null);\n                invalidateSavedRevisionDiagnostics();");
    expect(shell).toContain("Check saved revision (no AI)");
  });
});
