import {PreviewSetupError} from "../services/build/previewSetupError.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response, NextFunction } from "express";
import * as admission from "../services/build/zoebuildPreviewAdmission.js";
import { PreviewUserPausedError } from "../services/build/sharedPreviewRegistry.js";
import { PreviewProjectDrainingError } from "../services/build/previewProjectDrainPolicy.js";
import { SavedSourceAuthorityConflict } from "../services/build/tanstackSavedSourceAuthorityClient.js";
import { splitDetachedTanstackBuildRequest, WORKING_PREVIEW_MIN } from "@zoeskoul/build-executor-contracts";
import { makeTanstackDevelopmentStartRoute, parseTanstackDevelopmentStartSource } from "./build.previews.developmentStart.js";
import type { startAdmittedTanstackDevelopmentPreview } from
  "../services/build/tanstackPreviewSharedLifecycle.js";

import { ZoeBuildPreviewCapacityError, ZoeBuildPreviewOwnerLimitError } from "../services/build/zoeBuildPreviewCapacity.js";
import { RunnerWorkspaceCapacityError } from "../services/workspace/workspacePolicy.js";
import { previewObservability } from "../services/build/previewObservability.js";

type DevelopmentStartInput = Parameters<typeof startAdmittedTanstackDevelopmentPreview>[0];

const actorKey = `u:${"a".repeat(64)}`;
const request = {protocolVersion:1 as const,operation:"production-build" as const,
  buildProjectId:"build-proj",sourceVersion:8,
  stackId:"tanstack-start-v1" as const, templateId:"tanstack-start-v1" as const,
  files: [{path:"package.json",content:"{}"},
    {path:"pnpm-lock.yaml",content:"lockfileVersion: '9.0'\nimporters:\n  .: {}\n"}]};
const identity = {sourceFingerprint:"source",dependencyFingerprint:"deps",
  fingerprint:"fp",runtimeImageId:`sha256:${"a".repeat(64)}`};
const preview = {previewId:"preview_12345678-1234-4123-8123-123456789abc",
  buildProjectId:"build-proj",sourceVersion:8,basePath:"/isolated/",port:5173 as const};
function setup(overrides: Record<string, unknown> = {}) {
  const check = vi.fn();
  const authority = vi.fn(async () => undefined);
  const resolve = vi.fn(async () => identity);
  const start = vi.fn(async (input: DevelopmentStartInput) => {
      await input.authorize(input.ownerKey,input.request); // before launch
      await input.authorize(input.ownerKey,input.request); // after readiness
      return preview;
  });
  const deps = {enabled:()=>true,actorKey:()=>actorKey,
    parse:()=>request,verifySignedLock:check,assertSavedSource:authority,
    resolveIdentity:resolve,start,...overrides};
  const handler = makeTanstackDevelopmentStartRoute(deps);
  async function call(requestId?:string) {
    const req = {body:request,header:(name:string)=>
      name.toLowerCase()==="x-request-id" ? requestId : undefined} as unknown as Request;
    let status = 200; let payload:unknown;
    const res = {status:(s:number)=>{status=s;return res;},
      json:(v:unknown)=>{payload=v;return res;}} as unknown as Response;
    await handler(req,res,vi.fn() as NextFunction);
    return {status,payload};
  }
  return {call,check,authority,resolve,start};
}

// Route unit tests simulate the operator-open state, not the host filesystem.
// The real marker implementation is independently exercised by zoebuildPreviewAdmission.test.ts.
beforeEach(()=>{vi.spyOn(admission,"assertZoebuildPreviewAdmissionOpen").mockImplementation(()=>{});});
afterEach(()=>{vi.restoreAllMocks();});

describe("Canonical V1 private development lease startup gate",()=>{
  it("distinguishes a cold hold rejection from permission and install errors",async()=>{
    const requestCorrelation="838ad45e-378b-431d-a625-7867dcc8688e";
    const warn=vi.spyOn(console,"warn").mockImplementation(()=>{});
    for(const [code,step] of [["PREVIEW_STORAGE_CAPACITY_REQUIRED","private_install_hold"],
        ["PREVIEW_WORKSPACE_PERMISSIONS","workspace_permissions"],
        ["PREVIEW_DEPENDENCY_INSTALL_FAILED","dependency_install"]] as const){
      const h=setup({start:async()=>{throw new PreviewSetupError(code,step);}});
      expect(await h.call(requestCorrelation)).toEqual({status:503,payload:{ok:false,code}});
      expect(warn).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({requestCorrelation,code,step}));
    }
    const spoof=setup({start:async()=>{throw Error("PREVIEW_STORAGE_CAPACITY_REQUIRED");}});
    expect((await spoof.call()).payload).toEqual({ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"});
  });
  it("reports bounded capacity without generic startup failure",async()=>{
    const h=setup({start:async()=>{throw new ZoeBuildPreviewCapacityError();}});
    expect(await h.call()).toEqual({status:429,payload:{ok:false,code:"PREVIEW_CAPACITY"}});
  });
  it("reports owner quota independently of global capacity",async()=>{
    const h=setup({start:async()=>{throw new ZoeBuildPreviewOwnerLimitError(2);}});
    expect(await h.call()).toEqual({status:429,payload:{ok:false,code:"PREVIEW_OWNER_LIMIT"}});
  });
  it("reports an explicitly stopped project without retryable maintenance semantics",async()=>{
    const h=setup({start:async()=>{throw new PreviewUserPausedError();}});
    expect(await h.call()).toEqual({status:503,payload:{ok:false,code:"PREVIEW_USER_PAUSED"}});
  });
  it("denies startup outside the admitted execution pool",async()=>{
    const a=setup({enabled:()=>false});
    expect(await a.call()).toEqual({status:404,payload:{ok:false,code:"NOT_FOUND"}});
    expect(a.check).not.toHaveBeenCalled();
    expect(a.authority).not.toHaveBeenCalled();
    expect(a.resolve).not.toHaveBeenCalled();
    expect(a.start).not.toHaveBeenCalled();
  });
  it("refuses managed closure before source authority and rechecks after identity resolution",async()=>{
    const gate=vi.mocked(admission.assertZoebuildPreviewAdmissionOpen);
    const closed=()=>{throw new admission.ZoebuildPreviewMaintenanceError();};
    try {
      gate.mockImplementation(closed);
      const first=setup();
      expect(await first.call()).toEqual({status:503,payload:{ok:false,code:"PREVIEW_MAINTENANCE"}});
      expect(first.check).not.toHaveBeenCalled(); expect(first.authority).not.toHaveBeenCalled();
      gate.mockImplementationOnce(()=>{});
      const second=setup();
      expect(await second.call()).toEqual({status:503,payload:{ok:false,code:"PREVIEW_MAINTENANCE"}});
      expect(second.resolve).toHaveBeenCalledOnce(); expect(second.start).not.toHaveBeenCalled();
    } finally { gate.mockRestore(); }
  });
  it("rejects noncanonical actor, stack, revision before network or Docker",async()=>{
    for(const overrides of [
      {actorKey:()=>"browser-chosen-owner"},
      {parse:()=>({...request,stackId:"vite-react"})},
      {parse:()=>({...request,sourceVersion:8.5})},
    ]) {
      const h=setup(overrides);
      expect((await h.call()).status).toBe(400);
      expect(h.authority).not.toHaveBeenCalled();
      expect(h.resolve).not.toHaveBeenCalled();
      expect(h.start).not.toHaveBeenCalled();
    }
  });
  it("rejects malformed request correlation before authorization",async()=>{
    const h=setup();
    expect((await h.call("not-a-request-id")).status).toBe(400);
    expect(h.authority).not.toHaveBeenCalled();
    expect(h.start).not.toHaveBeenCalled();
  });
  it("parses canonical detached startup without the retired opt-in",()=>{
    const manifest=splitDetachedTanstackBuildRequest(request).request;
    expect(parseTanstackDevelopmentStartSource(manifest)).toEqual(manifest);
    expect(parseTanstackDevelopmentStartSource(request)).toEqual(request);
    expect(()=>parseTanstackDevelopmentStartSource({...request,files:request.files.filter(file=>file.path!=="pnpm-lock.yaml")})).toThrow("non-empty pnpm-lock.yaml");
    expect(()=>parseTanstackDevelopmentStartSource({...manifest,extra:true})).toThrow();
  });
  it("uses the authoritative detached read and keeps both fresh lifecycle checks",async()=>{
    const manifest=splitDetachedTanstackBuildRequest(request).request;
    const read=vi.fn(async()=>request);
    const h=setup({parse:()=>manifest,resolveDetached:read});
    expect((await h.call()).status).toBe(200);
    expect(read).toHaveBeenCalledExactlyOnceWith(actorKey,manifest);
    expect(h.check).toHaveBeenCalledTimes(3);
    expect(h.authority).toHaveBeenCalledTimes(2);
    expect(read.mock.invocationCallOrder[0]).toBeLessThan(h.resolve.mock.invocationCallOrder[0]);
    expect(h.resolve.mock.invocationCallOrder[0]).toBeLessThan(h.authority.mock.invocationCallOrder[0]);
    expect(h.resolve).toHaveBeenCalledExactlyOnceWith(request);
    expect(h.start).toHaveBeenCalledOnce();
    const failure=setup({parse:()=>manifest,resolveDetached:async()=>{throw Error("not authorized");}});
    expect((await failure.call()).status).toBe(503);
    expect(failure.resolve).not.toHaveBeenCalled();
    expect(failure.start).not.toHaveBeenCalled();
    const noResolver=setup({parse:()=>manifest});
    expect((await noResolver.call()).status).toBe(400);
    expect(noResolver.start).not.toHaveBeenCalled();
  });
  it.each([1,2])("rejects detached startup when lifecycle authority check %s fails",async(failAt)=>{
    const manifest=splitDetachedTanstackBuildRequest(request).request;
    let calls=0;
    const assertSavedSource=vi.fn(async()=>{
      if(++calls===failAt) throw Error("revision revoked");
    });
    const h=setup({parse:()=>manifest,resolveDetached:async()=>request,assertSavedSource});
    expect(await h.call()).toEqual({status:503,payload:{ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"}});
    expect(assertSavedSource).toHaveBeenCalledTimes(failAt);
  });
  it("reconciles a typed working-head conflict after readiness without admitting it",async()=>{
    const working={...request,sourceVersion:WORKING_PREVIEW_MIN+3};
    let checks=0;
    const h=setup({parse:()=>working,assertSavedSource:async()=>{if(++checks===3)throw new SavedSourceAuthorityConflict();}});
    expect(await h.call()).toEqual({status:409,payload:{ok:false,code:"BUILD_PREVIEW_SOURCE_CONFLICT"}});
    expect(checks).toBe(3);
    const saved=setup({assertSavedSource:async()=>{throw new SavedSourceAuthorityConflict();}});
    expect((await saved.call()).status).toBe(503);
    const generic=setup({parse:()=>working,assertSavedSource:async()=>{throw Error("Saved-source authority rejected the request.");}});
    expect((await generic.call()).status).toBe(503);
  });
  it("checks saved DB source before Docker and after readiness",async()=>{
    const h=setup();
    expect(await h.call()).toEqual({status:200,payload:{ok:true,preview}});
    expect(h.check).toHaveBeenCalledTimes(3);
    expect(h.authority).toHaveBeenCalledTimes(3);
    expect(h.start).toHaveBeenCalledOnce();
    expect(h.authority).toHaveBeenCalledWith(actorKey,request);
    expect(h.start.mock.calls[0]?.[0]).toMatchObject({ownerKey:actorKey,request,identity});
  });
  it("records native startup stages including failure before driver admission", async () => {
    const before=previewObservability.snapshot();
    const h=setup({start:async(input:DevelopmentStartInput)=>{
      expect(input.telemetry).toBeDefined();
      const end=input.telemetry!.begin("workspace_create");end("ok");return preview;
    }});
    expect((await h.call()).status).toBe(200);
    const failed=setup({assertSavedSource:async()=>{throw Error("missing");}});
    expect((await failed.call()).status).toBe(503);
    const after=previewObservability.snapshot();
    expect(after.nativeStartup.started-before.nativeStartup.started).toBe(2);
    expect(after.nativeStartup.succeeded-before.nativeStartup.succeeded).toBe(1);
    expect(after.nativeStartup.failed-before.nativeStartup.failed).toBe(1);
    expect(after.nativeStartup.active).toBe(before.nativeStartup.active);
    expect(after.operations.started).toBe(before.operations.started);
    expect(after.durations["native_start.stage.workspace_create"].count-(before.durations["native_start.stage.workspace_create"]?.count??0)).toBe(1);
    expect(after.durations["native_start.stage.operation_total"].count-(before.durations["native_start.stage.operation_total"]?.count??0)).toBe(2);
  });
  it("logs only fixed stage timings for an exact request correlation",async()=>{
    const info=vi.spyOn(console,"info").mockImplementation(()=>undefined);
    const id="6a1e63d6-a7ce-44e7-bb69-4fcb3f7a681f";
    try {
      const h=setup();
      expect((await h.call(id)).status).toBe(200);
      expect(info).toHaveBeenCalledWith("RUNNER development preview timing",expect.any(String));
      const last=()=>JSON.parse(String(info.mock.calls.at(-1)![1]));
      expect(last()).toEqual({
        requestCorrelation:id,outcome:"ok",sourceVersion:8,path:"incomplete",workload:expect.stringMatching(/^[a-f0-9]{24}$/),
        attribution:expect.objectContaining({phases:expect.objectContaining({
          source_authority:expect.objectContaining({visits:1}),source_recheck:expect.objectContaining({visits:2}),
        })}),toolchain:{name:"vite",version:"lockfile"},stages:expect.objectContaining({
          operation_total:expect.objectContaining({outcome:"ok",durationMs:expect.any(Number)}),
        }),
      });
      const baseline=last().workload;
      const alternate=setup({resolveIdentity:async()=>({...identity,toolchain:"oj",toolchainVersion:"0.5.20"})});
      await alternate.call(id);
      expect(last().workload).toBe(baseline);
      for(const overrides of [
        {parse:()=>({...request,buildProjectId:"another-project"})},
        {parse:()=>({...request,sourceVersion:9})},
        {resolveIdentity:async()=>({...identity,sourceFingerprint:"changed"})},
      ]){
        await setup(overrides).call(id);
        expect(last().workload).not.toBe(baseline);
      }
      const log=JSON.stringify(info.mock.calls);
      expect(log).not.toContain(actorKey);
      expect(log).not.toContain(request.buildProjectId);
      expect(log).not.toContain(preview.previewId);
      expect(log).not.toContain(preview.basePath);
    } finally {info.mockRestore();}
  });
  it("fails closed when saved source is wrong or the authority is down",async()=>{
    const h=setup({assertSavedSource:async()=>{throw Error("missing");}});
    expect(await h.call()).toEqual({status:503,payload:{ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"}});
    expect(h.start).not.toHaveBeenCalled();
    expect(h.resolve).not.toHaveBeenCalled();
  });
  it.each(["RUNNER_DISK_LOW","RUNNER_WORKSPACE_STORAGE_LIMIT"] as const)("preserves only typed capacity code %s",async(code)=>{
    const h=setup({start:async(input:DevelopmentStartInput)=>{
      input.onPhase?.("workspace");
      throw new RunnerWorkspaceCapacityError(code,"private /disk/path 6.23 GiB",
        code === "RUNNER_DISK_LOW" ? {freeBytes:1,requiredFreeBytes:2,reservationBytes:0} : undefined);
    }});
    expect(await h.call()).toEqual({status:503,payload:{ok:false,code}});
    const spoof=setup({start:async()=>{throw Object.assign(Error("private"),{code});}});
    expect(await spoof.call()).toEqual({status:503,payload:{ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"}});
  });
  it("does not reveal source, dependency or Docker errors",async()=>{
    const warning=vi.spyOn(console,"warn").mockImplementation(()=>undefined);
    try {
      const h=setup({start:async()=>{throw Error("/var/private/secrets");}});
      const result=await h.call("6a1e63d6-a7ce-44e7-bb69-4fcb3f7a681f");
      expect(result).toEqual({status:503,payload:{ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"}});
      expect(warning).toHaveBeenCalledWith("RUNNER development preview start failed",{
        requestCorrelation:"6a1e63d6-a7ce-44e7-bb69-4fcb3f7a681f",
        stage:"lease_admission",category:"lease_or_reattachment",status:503,
      });
      expect(JSON.stringify(warning.mock.calls)).not.toContain("/var/private/secrets");
    } finally { warning.mockRestore(); }
  });
  it.each([
    ["capacity","capacity_rejected"],
    ["driver_validation","driver_validation_failed"],
    ["recovery_journal","recovery_journal_failed"],
    ["workspace","workspace_failed"],
    ["dependencies","dependencies_failed"],
    ["container","container_failed"],
    ["readiness","readiness_failed"],
  ] as const)("classifies sanitized %s failures precisely",async(stage,category)=>{
    const warning=vi.spyOn(console,"warn").mockImplementation(()=>undefined);
    try {
      const h=setup({start:async(input:DevelopmentStartInput)=>{
        input.onPhase?.(stage);
        throw Error("private failure detail");
      }});
      expect((await h.call("6a1e63d6-a7ce-44e7-bb69-4fcb3f7a681f")).status).toBe(503);
      expect(warning).toHaveBeenCalledWith("RUNNER development preview start failed",{
        requestCorrelation:"6a1e63d6-a7ce-44e7-bb69-4fcb3f7a681f",
        stage,category,status:503,
      });
      expect(JSON.stringify(warning.mock.calls)).not.toContain("private failure detail");
    } finally { warning.mockRestore(); }
  });
});

it("reports a project barrier as a pre-allocation retryable admission denial", async()=>{
 const h=setup({start:async()=>{throw new PreviewProjectDrainingError(false);}});
 expect(await h.call()).toEqual({status:503,payload:{ok:false,code:"PREVIEW_PROJECT_DRAINING"}});
 const spoof=setup({start:async()=>{throw Object.assign(Error("private"),{code:"PREVIEW_PROJECT_DRAINING"});}});
 expect(await spoof.call()).toEqual({status:503,payload:{ok:false,code:"DEVELOPMENT_START_UNAVAILABLE"}});
});
