import {describe,expect,it} from "vitest";
import {readFileSync,existsSync} from "node:fs";
const serviceNames={answer:"Answer",intent:"Intent",edit:"Edit"} as const;
const read=(name:keyof typeof serviceNames)=>readFileSync(new URL(`../build/zoeAssistant${serviceNames[name]}Service.ts`,import.meta.url),"utf8");
describe("Free text routes: server-owned funding and authorization",()=>{
  it.each(["answer","intent","edit"] as const)("%s verifies ownership before admitting metered text",name=>{
    const route=read(name);
    const entry=route.indexOf(`export async function executeZoe${serviceNames[name]}`);
    expect(entry).toBeGreaterThan(-1);
    const post=route.slice(entry);
    if(name==="answer"){
      expect(existsSync(new URL("../../app/api/build/projects/[buildProjectId]/assistant/answer/route.ts",import.meta.url))).toBe(false);
      expect(post).toContain("if(!durableGenerationBinding(req)||!executionFence)");
    }
    const admission=post.indexOf(`admitV1FreeTextOperation(access,"${name}")`);
    expect(admission).toBeGreaterThan(post.indexOf("getBuildProjectCommand({"));
    expect(post.indexOf("getBuildProjectCommand({")).toBeGreaterThan(0);
    expect(post).toContain('const requiredMetering = true');
    expect(post).toContain('...(freeFunding ? {fundingScope:"free_generation" as const} : {})');
    expect(post).toContain('code:"INSUFFICIENT_CREDITS"');
  });
  it("preserves separate source authorization, rejects Free media placement and rechecks before persistence",()=>{
    const route=read("edit");
    const patch=route.slice(route.indexOf("export async function applyZoeEdit"));
    expect(route).toContain('authorizeV1FreeTextOperation(access,"edit")');
    expect(patch).toContain('reviewedEditDenial(access,freeFunding)');
    expect(patch).toContain('reviewedEditDenial(fresh,currentFreeFunding)');
    expect(patch).toContain('access:fresh');
    expect(patch).toContain('BUILD_EDIT_STACK_OR_MEDIA_UNSUPPORTED');
    expect(patch).toContain('commitVerifiedTanstackReviewedEdit');
    expect(patch).toContain('saveBuildProjectSourceCommand');
    expect(patch).not.toContain('createRequiredZoeBuildAssistantTransport');
  });
  it("allows only scoped credit media routing in required mode without operator fallback",()=>{
    const route=read("intent");
    expect(route).toContain('const imageEnabled = requiredMetering && await creditMediaIntentAvailable({access,userId},"image")');
    expect(route).toContain('const videoEnabled = requiredMetering && await creditMediaIntentAvailable({access,userId},"video")');
    expect(route).toContain('const durablePlacementAvailable=!!mediaScope&&!freeFunding&&project.sourceVersion>0&&project.stackId==="tanstack-start-v1"&&project.specification?.stackId==="tanstack-start-v1"');
    expect(route).toContain('const videoPlacementEnabled=videoEnabled&&durablePlacementAvailable');
    expect(route).toContain('const imageReferencePlacementEnabled=imageEnabled&&durablePlacementAvailable');
  });
});
