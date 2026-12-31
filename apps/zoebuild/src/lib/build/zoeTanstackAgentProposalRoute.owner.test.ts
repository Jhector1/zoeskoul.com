import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
const route = readFileSync(new URL("./zoeAssistantEditService.ts",import.meta.url),"utf8");
const agent = readFileSync(new URL("../../../../../packages/ai-core/src/buildAgent.ts",import.meta.url),"utf8");

describe("P3B7E4B2E TanStack editing ownership and metering",()=>{
  it("checks owner permissions, CSRF, entitlement, archive and CAS before TanStack proposal",()=>{
    const start=route.indexOf("export async function executeZoeEdit");
    const tan=route.indexOf('if (project.stackId === "tanstack-start-v1")',start);
    expect(tan).toBeGreaterThan(start);
    for(const marker of ["enforceSameOriginPost(req)","loadCurrentBuildAccessSnapshot(req",
      "reviewedEditDenial(access,false)","getBuildProjectCommand(","project.sourceVersion !== baseVersion",
      'project.status === "archived"']) expect(route.indexOf(marker,start)).toBeLessThan(tan);
  });
  it("uses the metered transport, the same source-inspection agent and a review-only proposal",()=>{
    const start=route.indexOf('if (project.stackId === "tanstack-start-v1")',route.indexOf("export async function executeZoeEdit"));
    const end=route.indexOf("// All retired runtimes remain blocked",start);
    const post=route.slice(start,end);
    for(const marker of ["resolveTanstackRequestedPage(project.workspace, requestedPage)",
      "requireZoeAiBillingOperationId", 'resolveProjectAssistantTextModel(access.userId,freeFunding?"free_generation":undefined)',
      "createRequiredZoeBuildAssistantTransport", "generateTanstackAgentProposal",
      'send("proposal"', 'send("clarification"']) expect(post).toContain(marker);
    expect(post).toContain("resolveZoeCapabilityReality({");
    expect(post).toContain("aiEditAllowed:freeFunding || resolveBuildAccess(access).canEditWithAi");
    expect(post).toContain("system:\"\",editPolicy,generate,capabilityEvidence");
    expect(post).toContain("{recoverModelStep:recoverableMeteredAgentStep}");
    expect(post.indexOf("resolveZoeCapabilityReality({")).toBeLessThan(post.indexOf("generateTanstackAgentProposal({"));
    expect(post).not.toContain("saveBuildProjectSourceCommand");
    expect(post).not.toContain("commitVerifiedTanstackReviewedEdit");
  });
  it("keeps reviewed PATCH using verified candidate and CAS, without React Router prompts for TanStack",()=>{
    const patch=route.slice(route.indexOf("export async function applyZoeEdit"));
    expect(patch).toContain("commitVerifiedTanstackReviewedEdit");
    expect(patch).toContain("verifyTanstackWorkerEditCandidate");
    expect(patch).toContain("saveBuildProjectSourceCommand");
    expect(agent).toContain('input.project.stackId === "tanstack-start-v1"');
  });
});
