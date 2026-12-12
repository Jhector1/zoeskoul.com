import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
import {createStarterProjectSpecification} from "../../lib/build/starterProjectSpecifications";
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
const client=read("./CreateBuildProjectClient.tsx"), page=read("../../app/[locale]/projects/page.tsx"), route=read("../../app/api/build/projects/route.ts");
const home=read("./ZoeBuildLanding.tsx"), composer=read("./ZoeBuildPromptComposer.tsx"), shell=read("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx");
describe("one canonical new project entry",()=>{
  it("uses a navigation-only New project link for every eligible account",()=>{
    expect(client).toContain('href="/"');expect(client).not.toContain("fetch(");expect(client).not.toContain('role="dialog"');expect(page).toContain("<CreateBuildProjectClient />");expect(page).not.toContain("sourceOnly");
  });
  it("retires direct manual creation at the server boundary",()=>{
    expect(route).toContain("enforceSameOriginPost(req)");expect(route).toContain('bucket: "zoebuild-project-create"');expect(route).toContain("BUILD_INITIAL_GENERATION_REQUIRED");expect(route).not.toContain("body.specification");expect(route).toContain("createInitialBuildGeneration({access:fresh,request:initial,sessionHash}");
  });
  it("shares the composer and preserves durable dispatch without manual sessionStorage prompt transfer",()=>{
    expect(home).toContain("<ZoeBuildPromptComposer");expect(shell).toContain("<ZoeBuildPromptComposer");expect(composer).not.toContain("takeInitialBuildPrompt");expect(shell).not.toContain("initialPromptProjectId");const retry=shell.slice(shell.indexOf("async function launchRetainedInitial()"),shell.indexOf("async function refreshAfterSuccessfulApply("));
    expect(retry).toContain("operationId:initial.operationId");expect(retry).toContain('command:"retry_initial",confirmed:true,sourceVersion:0,operationId:attempt.operationId,executionId:attempt.executionId');
    expect(retry).toContain('prior?.operationId===initial.operationId&&prior.projectId===projectId?prior:');
    expect(retry).toContain('/assistant/submissions');expect(retry).not.toContain('/assistant/intent');expect(retry).not.toContain('/assistant/edit');
    expect(shell).not.toContain('exactOperationId:initial.operationId');
    expect(shell.split('launchRetainedInitial()')).toHaveLength(3);
    expect(shell).toContain('onClick={()=>void launchRetainedInitial()}');
    const creation=read("../../lib/build/createBuildProject.ts");
    expect(creation).toContain('clientTurnId: initialRequest.operationId');expect(creation).toContain('operation: "generate", status: "queued", provider: INITIAL_GENERATION_KIND');
  });
  it("retains the existing neutral TanStack starter definition",()=>{
    const spec=createStarterProjectSpecification("  My game  ");expect(spec.name).toBe("My game");expect(spec.pages).toEqual([]);expect(spec.requirements).toEqual({backend:false,database:false,auth:false,storage:false,payments:false,email:false,commerce:false});expect(spec.stackId).toBe("tanstack-start-v1");
  });
  it("does not independently prepare the preview while initial launch owns the base",()=>{
    expect(shell).toContain("const initialStarterPending = previewSourceVersion === 0");expect(shell).toContain("enabled: reactPreviewEnabled && !initialStarterPending");expect(shell).toContain("allowDependencyBootstrap: !codeDirty && !initialStarterPending");
    const route=read("../../app/api/build/projects/[buildProjectId]/dependency-lock/bootstrap/route.ts");expect(route.indexOf("await hasRetainedInitialStarter(prisma")).toBeLessThan(route.indexOf("await requireRunnerActorKey(userId)"));expect(route).toContain("BUILD_INITIAL_GENERATION_PENDING");
  });
});
