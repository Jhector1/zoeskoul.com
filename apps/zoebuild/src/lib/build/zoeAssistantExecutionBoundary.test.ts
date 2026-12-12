import {describe,it,expect} from "vitest";
import {readFileSync,existsSync} from "node:fs";
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("canonical assistant execution boundary",()=>{
  it("does not permit web transport adapters to retain generation",()=>{
    for(const name of ["Intent","Edit"]){
      const service=read(`./zoeAssistant${name}Service.ts`);
      expect(service).not.toContain('from "next/server"');
      expect(service).not.toContain('after(async');
      expect(service).toContain('retainAfterResponse');
    }
    for(const name of ["intent","answer"])
      expect(existsSync(new URL(`../../app/api/build/projects/[buildProjectId]/assistant/${name}/route.ts`,import.meta.url))).toBe(false);
    const route=read(`../../app/api/build/projects/[buildProjectId]/assistant/edit/route.ts`);
    expect(route).toContain('return stopZoeEdit(req,ctx)');
    expect(route).not.toContain('executeZoeEdit');
    expect(route).not.toContain('claimZoeAgentExecution');
  });
  it("rejects all unbound generation before execution and retains bound streams in the worker",()=>{
    const intent=read("./zoeAssistantIntentService.ts"),edit=read("./zoeAssistantEditService.ts"),admission=read("./zoeGenerationAdmission.ts"),answer=read("./zoeAssistantAnswerService.ts");
    for(const [name,source] of [["Intent",intent],["Edit",edit]]){
      const entry=source.slice(source.indexOf(`export async function executeZoe${name}`));
      expect(entry.indexOf('if(!durableGenerationBinding(req))return')).toBeGreaterThan(-1);
      expect(entry.indexOf('if(!durableGenerationBinding(req))return')).toBeLessThan(entry.indexOf("loadCurrentBuildAccessSnapshot"));
    }
    expect(answer).toContain('if(!durableGenerationBinding(req)||!executionFence)');
    expect(admission).toContain('if(!bound||input.body.autoContinue!==true)throw');
    expect(admission).not.toContain('acquireZoeGenerationOwnership');
    expect(intent).toContain("if(continueRequested)retainAfterResponse");
    expect(edit).toContain("else retainAfterResponse(async()=>{await streamWork;});");
    expect(edit).not.toContain("!durableGenerationBinding(req))retainAfterResponse");
    const stop=edit.slice(edit.indexOf("export async function stopZoeEdit"),edit.indexOf("export async function readZoeEdit"));
    expect(stop).toContain("if(stopId!==null)");
    expect(stop).toContain("await stopZoeAgentExecution");
    expect(stop).not.toContain("claimZoeAgentExecution");
  });
  it("starts the canonical supervisor only from the separate worker process",()=>{
    expect(existsSync(new URL("../../instrumentation.ts",import.meta.url))).toBe(false);
    const worker=read("../../../scripts/zoebuild-generation-worker.cjs");
    expect(worker).toContain("sup.startZoeGenerationSupervisor()");
    expect(worker.indexOf("if(checking){await db.$disconnect();")).toBeLessThan(worker.indexOf("sup.startZoeGenerationSupervisor()"));
    expect(read("./zoeGenerationSupervisor.ts")).not.toContain("zoeDevAdmissionReady");
    expect(read("./zoeGenerationSupervisor.ts")).toContain('process.env.ZOEBUILD_GENERATION_WORKER_PROCESS!=="1"');
    expect(read("./zoeGenerationSupervisor.ts")).toContain('process.argv[2]!=="--run"');
    expect(worker.indexOf('process.env.ZOEBUILD_GENERATION_WORKER_PROCESS="1"')).toBeLessThan(worker.indexOf('sup.startZoeGenerationSupervisor()'));
  });
  it("dispatches reconstructed tasks directly to the canonical services",()=>{
    const supervisor=read("./zoeGenerationSupervisor.ts");
    expect(supervisor).not.toContain('/assistant/intent/route');
    expect(supervisor).not.toContain('/assistant/edit/route');
    expect(supervisor).toContain('bindDurableGenerationRequest(request');
    expect(supervisor).toContain('await execute(request,ctx');
    expect(supervisor).toContain('await reader.read()');
    expect(supervisor).toContain('await Promise.allSettled(retained)');
    expect(read('./zoeAssistantIntentService.ts')).toContain('await postReviewedEdit(editRequest,ctx,retainAfterResponse)');
  });
});
