import {readFileSync} from "node:fs";
import {describe,it,expect} from "vitest";
import {readInitialBuildLaunchReceipt} from "./initialBuildGenerationContract";
const id="12345678-1234-4234-8234-123456789abc";
const payload={ok:true,launch:{buildProjectId:"project_1",operationId:id,initialSourceVersion:0}};
const read=(path:string)=>readFileSync(new URL(path,import.meta.url),"utf8");
describe("initial homepage-to-editor handoff",()=>{
  it("accepts only the exact creation receipt",()=>{
    expect(readInitialBuildLaunchReceipt(payload,id)).toEqual({buildProjectId:"project_1",operationId:id});
    for(const launch of [{...payload.launch,operationId:"other"},{...payload.launch,initialSourceVersion:1},{...payload.launch,buildProjectId:"../other"}])expect(readInitialBuildLaunchReceipt({ok:true,launch},id)).toBeNull();
    expect(readInitialBuildLaunchReceipt({...payload,ok:false},id)).toBeNull();
  });
  it("reuses the owner-scoped attempt and refuses attachment loss before creating a project",()=>{
    const home=read("../../components/builder/ZoeBuildLanding.tsx");
    expect(home.indexOf("if(submission.files.length)throw Error")).toBeLessThan(home.indexOf('fetch("/api/build/projects"'));
    expect(home).toContain("getOrCreateAiBrowserAttempt");
    expect(home).toContain("readInitialBuildLaunchReceipt(payload,attempt.id)");
    expect(home).not.toContain("/assistant/intent");
    expect(home).not.toContain("requestZoeBuildPlan");
  });
  it("observes the durable server queue and never dispatches initial generation on mount",()=>{
    const page=read("../../app/[locale]/projects/[buildProjectId]/page.tsx"),shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
    expect(page).toContain("readOwnedInitialBuildGeneration(prisma");
    expect(page).not.toContain("autoLaunchInitial=");
    const retry=shell.slice(shell.indexOf("async function launchRetainedInitial()"),shell.indexOf("async function refreshAfterSuccessfulApply"));
    expect(retry).toContain('/assistant/submissions');
    expect(retry).toContain('command:"retry_initial"');
    expect(retry).not.toContain("planChange(");
    expect(shell).not.toContain("initialGeneration:true");
    const intent=read("./zoeAssistantIntentService.ts");
    const workerGuard='if(!durableGenerationBinding(req))return result(requestId,{ok:false,code:"GENERATION_SUBMISSION_COMMAND_REQUIRED"},409);';
    expect(intent).toContain(workerGuard);
    expect(intent.indexOf(workerGuard)).toBeLessThan(intent.indexOf("await loadCurrentBuildAccessSnapshot(req"));
    expect(shell).toContain('url.searchParams.delete("initialGeneration")');
    expect(shell).not.toContain("if(props.autoLaunchInitial)launchRetainedInitial()");
    expect(shell).toContain("onClick={()=>void launchRetainedInitial()}");
    const creation=read("../../app/api/build/projects/route.ts");
    expect(creation).toContain("createInitialBuildGeneration({access:fresh,request:initial,sessionHash}");
    expect(creation.indexOf("await readGenerationAuthority(prisma,{userId,sessionHash})")).toBeLessThan(creation.indexOf("await createInitialBuildGeneration({access:fresh"));
  });
});
