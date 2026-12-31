import {describe,expect,it} from "vitest";
import {readFileSync,existsSync} from "node:fs";
const serviceNames={answer:"Answer",intent:"Intent",edit:"Edit"} as const;
const read=(name:keyof typeof serviceNames)=>readFileSync(new URL(`../build/zoeAssistant${serviceNames[name]}Service.ts`,import.meta.url),"utf8");
describe("Free text routes: server-owned funding and authorization",()=>{
  it.each(["answer","intent"] as const)("%s is platform-funded but still checks owner and execution",name=>{
    const route=read(name);const post=route.slice(route.indexOf(`export async function executeZoe${serviceNames[name]}`));
    expect(post.indexOf("getBuildProjectCommand({")).toBeGreaterThan(0);
    expect(post.indexOf("createZoeConversationTransport({userId:access.userId!")).toBeGreaterThan(post.indexOf("getBuildProjectCommand({"));
    expect(post).toContain("durableGenerationBinding(req)");
    expect(post).not.toContain("createRequiredZoeBuildAssistantTransport");
    expect(post).not.toContain("admitV1FreeTextOperation");
    if(name==="answer"){
      expect(existsSync(new URL("../../app/api/build/projects/[buildProjectId]/assistant/answer/route.ts",import.meta.url))).toBe(false);
      expect(post).toContain("if(!durableGenerationBinding(req)||!executionFence)");
    }
  });
  it("keeps metered edit authority and funding distinct",()=>{
    const post=read("edit");
    expect(post).toContain('admitV1FreeTextOperation(access,"edit")');
    expect(post).toContain('const requiredMetering = true');
    expect(post).toContain('...(freeFunding ? {fundingScope:"free_generation" as const} : {})');
    expect(post).toContain('code:"INSUFFICIENT_CREDITS"');
  });
  it("preserves separate source authorization, allows exact Free native media placement while rejecting unapproved media and rechecks before persistence",()=>{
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
    expect(route).toContain('const imageReadiness = await creditMediaIntentReadiness({access,userId},"image")');
    expect(route).toContain('const videoReadiness = await creditMediaIntentReadiness({access,userId},"video")');
    expect(route).toContain('const durablePlacementAvailable=!!mediaScope&&aiEditAllowed');
    expect(route).toContain('const videoPlacementEnabled=durablePlacementAvailable');
    expect(route).toContain('const imageReferencePlacementEnabled=durablePlacementAvailable');
    expect(route).toContain('createZoeAgentUploadedImageOptimizer(optimizerScope)');
  });
});
