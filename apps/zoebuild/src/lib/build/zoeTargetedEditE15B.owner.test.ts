import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
const shell = fs.readFileSync(fileURLToPath(new URL("../../app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx", import.meta.url)), "utf8");
const route = fs.readFileSync(fileURLToPath(new URL("./zoeAssistantEditService.ts", import.meta.url)), "utf8");
describe("E15B targeted editing ownership", () => {
  it("requires review for targeted edits and keeps full rebuild separate", () => {
    expect(shell).toContain("pendingFileEdit");
    expect(shell).toContain("Apply reviewed file edits");
    const intent = fs.readFileSync(new URL("./zoeAssistantIntentService.ts", import.meta.url), "utf8");
    expect(intent).toContain('intent.action==="edit"');
    expect(intent).toContain('intent.action==="provider_settings"');
    expect(shell).toContain("submitFreshZoeEditorCommand");
    expect(shell).not.toContain("/assistant/intent");
    expect(shell).toContain("codeDirty");
  });
  it("authorizes project, enforces AI edit entitlement, and uses canonical versioned save", () => {
    expect(route).toContain("getBuildProjectCommand");
    expect(route).toContain("resolveBuildAccess(access).canEditWithAi");
    expect(route).toContain("enforceSameOriginPost");
    expect(route).toContain("saveBuildProjectSourceCommand");
    expect(route).toContain("project.sourceVersion !== body.baseVersion");
  });
  it("checks the dedicated configurable AI edit switch before any provider operation", () => {
    const post = route.slice(route.indexOf("export async function executeZoeEdit"));
    const policy = route.slice(route.indexOf("async function reviewedEditDenial"), route.indexOf("class ReviewedSaveAccessError"));
    const check = policy.indexOf('checkV1Feature(access.userId,"ai_edit")');
    expect(check).toBeGreaterThan(0);
    expect(check).toBeLessThan(policy.indexOf("resolveBuildAccess(access).canEditWithAi"));
    expect(post.indexOf("await reviewedEditDenial(access,false)")).toBeGreaterThan(0);
    expect(post.indexOf("await reviewedEditDenial(access,false)")).toBeLessThan(post.indexOf("claimZoeAgentExecution("));
    expect(policy).not.toContain('checkV1Feature(access.userId,"website")');
  });
  it("does not use whole-site regeneration or provider mutation APIs", () => {
    expect(route).not.toContain("applyBuildProjectPlanCommand");
    expect(route).not.toContain("commerceProviderRoute");
    expect(route).not.toContain("prisma.commerce");
  });
});
