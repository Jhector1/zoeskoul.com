import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

function source(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
}

describe("ZoeBuild semantic planning ownership", () => {
  it("sends model output through the canonical validator without pre-classifying the user", () => {
    const owner = source("../../../../../packages/ai-core/src/planning.ts");
    expect(owner).not.toContain("classify" + "BuildRequest");
    expect(owner).not.toContain("lock" + "Architecture");
    expect(owner).toContain("planBuildProjectFromPrompt({");
    expect(owner).toContain("profileFromValidatedSpecification(plan.specification)");
    expect(owner).not.toContain("profile.requirements");
  });
  it("uses automatic routing and preserves the independent billing gate", () => {
    const owner = source("../../../../../packages/ai-core/src/planning.ts");
    expect(owner).toContain("resolveBuildModelRoute");
    expect(owner).toContain("BUILD_AI_CREDITS_METERING_REQUIRED");
    expect(owner).toContain("createMeteredZoeBuildAttemptPlanner");
  });
  it("does not retry an incompatible architecture hoping a model drops a requirement", () => {
    const owner = source("../../../../../packages/ai-core/src/planning.ts");
    expect(owner).toContain("isRetryableProviderFailure");
    expect(owner).toContain('"BUILD_AI_SPEC_INVALID"');
    expect(owner).not.toContain('"BUILD_AI_STACK_INCOMPATIBLE"');
  });
});

import { afterEach, beforeEach, vi } from "vitest";
import {planningWorkflow} from "@zoeskoul/ai-core/planning";
import type {ZoeBuildMeteredPlanningContext} from "./meteredZoeBuildPlanning";
const createMeteredZoeBuildAttemptPlanner=vi.fn();
const planCostAwareZoeBuildProject=planningWorkflow(createMeteredZoeBuildAttemptPlanner);
const base = {
  version: 1, name: "Simulation", projectType: "fullstack-app", targets: ["web"],
  requirements: {backend: false, database: false, auth: false, storage: false, payments: false, email: false, commerce: false},
  pages: ["Play"], stackId: "tanstack-start-v1", deployment: {preference: "managed-runtime"},
} as const;

const paidMetering={userId:"paid-owner",operationId:"paid-plan"} as ZoeBuildMeteredPlanningContext;

beforeEach(() => {
  vi.stubEnv("ZOEBUILD_AI_CREDITS_ENFORCEMENT", "");
  vi.stubEnv("OPENAI_API_KEY", "test-credential");
  vi.stubEnv("GEMINI_API_KEY", "test-credential");

  vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReset();
});
afterEach(() => vi.unstubAllEnvs());

function respond(specification: unknown = base) {
  const generateProjectSpecification = vi.fn(async () => ({specification, metadata: {provider: "test", model: "test"}}));
  vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReturnValue({generateProjectSpecification});
  return generateProjectSpecification;
}

describe("model-led architecture behavior", () => {
  it.each([
    "Make a game about a marketplace with no real commerce, login, or database.",
    "Construis un jeu de réservation fictif, sans paiement.",
    "Build a calculator.",
    "Make a unique interactive application.",
  ])("passes the user's request unclassified to the model: %s", async prompt => {
    const generate = respond();
    const result = await planCostAwareZoeBuildProject({prompt,metering:paidMetering});
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith({prompt, media: [], maxOutputTokens: undefined});
    expect(result.plan.specification).toEqual(base);
    expect(result.routing.profile.requirements).toEqual(base.requirements);
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledWith(expect.objectContaining({candidate:expect.objectContaining({provider:"openai",model:"gpt-6-luna"}),metering:paidMetering}));
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
  it("does not silently downgrade missing runtime capabilities or retry them", async () => {
    const generate = respond({...base, requirements: {...base.requirements, database: true}});
    await expect(planCostAwareZoeBuildProject({prompt: "Use persistent records.",metering:paidMetering})).rejects.toMatchObject({code: "BUILD_AI_STACK_INCOMPATIBLE"});
    expect(generate).toHaveBeenCalledTimes(1);
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledTimes(1);
  });
  it("requires existing metering in enforced mode", async () => {
    vi.stubEnv("ZOEBUILD_AI_CREDITS_ENFORCEMENT", "required");
    const generate = respond();
    await expect(planCostAwareZoeBuildProject({prompt: "Build anything"})).rejects.toThrow("BUILD_AI_CREDITS_METERING_REQUIRED");
    expect(generate).not.toHaveBeenCalled();
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
  it("reports automatic provider selection", async () => {
    respond();
    const result=await planCostAwareZoeBuildProject({prompt: "Build anything",metering:paidMetering});
    expect(result.routing.mode).toBe("auto");
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledWith(expect.objectContaining({candidate:expect.objectContaining({provider:"openai",model:"gpt-6-luna"}),metering:paidMetering}));
  });
  it("retries invalid model output with another configured model", async () => {
    vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReturnValueOnce({generateProjectSpecification: vi.fn(async () => ({specification: {}, metadata: {provider: "test", model: "test"}}))});
    respond();
    const result = await planCostAwareZoeBuildProject({prompt: "Build an application",metering:paidMetering});
    expect(result.routing.attempts.map(a => a.outcome)).toEqual(["validation-failed", "success"]);
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledTimes(2);
  });
});


describe("Free generation uses the canonical metered planner",()=>{
  const metering = {userId:"free-pilot",operationId:"plan-attempt",fundingScope:"free_generation"} as ZoeBuildMeteredPlanningContext;
  it("selects one affordable reviewed candidate",async()=>{
    vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReturnValue({generateProjectSpecification:vi.fn(async()=>({specification:base,metadata:{provider:"openai",model:"gpt-6-luna"}}))});
    const result=await planCostAwareZoeBuildProject({prompt:"Build a calculator",metering});
    expect(result.routing.selected).toEqual({provider:"openai",model:"gpt-6-luna"});
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledWith(expect.objectContaining({candidate:expect.objectContaining({provider:"openai",model:"gpt-6-luna"}),attemptIndex:0,metering}));
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
  it("does not retry on another model if the metered attempt fails",async()=>{
    vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReturnValue({generateProjectSpecification:vi.fn(async()=>{throw Error("provider unavailable");})});
    await expect(planCostAwareZoeBuildProject({prompt:"Build a calculator",metering})).rejects.toThrow("provider unavailable");
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledTimes(1);
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
  it("does not use another provider when the configured reviewed provider is missing",async()=>{
    vi.stubEnv("OPENAI_API_KEY","");
    await expect(planCostAwareZoeBuildProject({prompt:"Build a calculator",metering})).rejects.toThrow();
    expect(createMeteredZoeBuildAttemptPlanner).not.toHaveBeenCalled();
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
});

describe("Bounded local paid planning",()=>{
  it("uses one server-pinned reviewed candidate with no fallback",async()=>{
    const metering={userId:"paid-pilot",operationId:"paid-plan",pinnedCandidate:{provider:"openai",model:"gpt-6-luna",tier:"economy",reason:"local test"}} as ZoeBuildMeteredPlanningContext;
    vi.mocked(createMeteredZoeBuildAttemptPlanner).mockReturnValue({generateProjectSpecification:vi.fn(async()=>{throw Error("local fixture unavailable");})});
    await expect(planCostAwareZoeBuildProject({prompt:"Build a calculator",metering})).rejects.toThrow("local fixture unavailable");
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledTimes(1);
    expect(createMeteredZoeBuildAttemptPlanner).toHaveBeenCalledWith(expect.objectContaining({candidate:metering.pinnedCandidate,attemptIndex:0,metering}));
    expect(source("./createZoeBuildAiPlanner.ts")).not.toContain("createBuildAiPlannerFromJsonTransport");
  });
});
