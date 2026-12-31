import {intentExamples} from "./projectPrompts.fixture";
import {describe,expect,it} from "vitest";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
const shell = fs.readFileSync(fileURLToPath(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",import.meta.url)), "utf8");
const classifier = fs.readFileSync(fileURLToPath(new URL("./zoeAssistantIntentService.ts",import.meta.url)), "utf8");
const edit = fs.readFileSync(fileURLToPath(new URL("./zoeAssistantEditService.ts",import.meta.url)), "utf8");

describe("Zoe semantic orchestration ownership",()=>{
  it("uses model classification instead of regex gates to decide actions",()=>{
    expect(shell).not.toContain("isZoeSourceEditInstruction");
    expect(shell).not.toContain("isExplicitFullRebuildIntent");
    expect(classifier).toContain("generateJsonText");
    expect(intentExamples).toContain("latest instruction controls");
    expect(shell).toContain("previousAssistantInstructions.current");
  });
  it("separates application imagery from explicit media-provider operations",()=>{
    // Pin the semantic policy, not keywords in the user's natural language.
    expect(intentExamples).toContain("do not infer a separate billable image request from the application's visual requirements");
    expect(intentExamples).toContain("For a complete application select edit with pagePath=none and conversationMode=act");
    expect(intentExamples).toContain("This restriction does not block an application edit with ordinary demo imagery");
    expect(intentExamples).toContain("Never substitute an ordinary source edit for an explicitly required unavailable media operation");
    expect(intentExamples).toContain("Do not invent private asset IDs");
    expect(intentExamples).not.toContain("For an actionable request requiring image generation or placement, select clarify, not an alternative execution action");
  });
  it("never trusts natural-language classification to authorize edits",()=>{
    expect(classifier).toContain("getBuildProjectCommand");
    expect(classifier).toContain("enforceSameOriginPost");
    expect(classifier).toContain("rateLimit");
    expect(edit).toContain("resolveBuildAccess(access).canEditWithAi");
    expect(edit).toContain("isZoeStaticPagePath(body.pagePath)");
    expect(edit).toContain("saveBuildProjectSourceCommand");
  });
});


it("probes the canonical agent tools without dispatch and rechecks required media before editing",()=>{
  expect(classifier).toContain("Boolean(await createZoeAgentImagePort({...scope,req,restored:false}))");
  expect(classifier).toContain("if(!createZoeAgentMediaTool(scope))return false");
  expect(intentExamples).toContain("agentImageGenerationRequired=true");
  expect(classifier).toContain("...(imageRequired?{agentImageGenerationRequired:true}:{})");
  expect(shell).not.toContain("control.fetchEdit(");
  const guard=edit.indexOf("body?.agentImageGenerationRequired===true && !mediaGenerate");
  expect(guard).toBeGreaterThan(edit.indexOf("const mediaGenerate="));
  expect(guard).toBeLessThan(edit.indexOf("const makeTanstackProposal"));
});
