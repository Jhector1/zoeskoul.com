import {
  readFileSync,
} from "node:fs";
import {
  resolve,
} from "node:path";
import {
  describe,
  expect,
  it,
} from "vitest";

const repo = resolve(__dirname, "../../../../..");

function source(path: string) {
  return readFileSync(
    resolve(repo, path),
    "utf8",
  );
}

describe("ZoeBuild multimodal AI planning boundary", () => {
  it("supports text image video and voice/audio in the shared composer", () => {
    const composer = source(
      "apps/zoebuild/src/components/builder/ZoeBuildPromptComposer.tsx",
    );

    expect(composer).toContain(
      'accept={props.variant==="home"?"image/*,video/*,audio/*":PROJECT_UPLOAD_ACCEPT}',
    );
    expect(composer).toContain("projectUploadKind(file)!==null");
    expect(composer).toContain("MediaRecorder");
    expect(composer).toContain("navigator.mediaDevices");
    expect(composer).toContain("files.length > 0");
  });

  it("uses durable homepage and editor generation without browser rebuild dispatch", () => {
    const landing = source(
      "apps/zoebuild/src/components/builder/ZoeBuildLanding.tsx",
    );
    const shell = source(
      "apps/zoebuild/src/app/[locale]/projects/[buildProjectId]/ProjectBuilderShell.tsx",
    );

    expect(landing).toContain('fetch("/api/build/projects"');
    expect(landing).toContain("if(submission.files.length)throw Error");
    expect(landing).not.toContain("requestZoeBuildPlan");
    expect(shell).toContain("submitFreshZoeEditorCommand");
    expect(shell).not.toContain("const plan = await requestZoeBuildPlan");
  });

  it("authorizes and rate limits before provider planning with no persistence", () => {
    const route = source(
      "apps/zoebuild/src/app/api/build/plan/route.ts",
    );

    expect(route).toContain("enforceSameOriginPost(req)");
    expect(route).toContain("exceedsContentLength(");
    const authority = route.indexOf("loadCurrentBuildAccessSnapshot(req, {requireAuthority:true})");
    expect(authority).toBeGreaterThan(0);
    expect(route.indexOf("await planCostAwareZoeBuildProject({")).toBeGreaterThan(authority);
    expect(route).toContain("assertCanGenerateBuildWithAi(");
    expect(route).toContain('"zoebuild-ai-plan"');
    expect(route).toContain("await req.formData()");
    expect(route).toContain("planCostAwareZoeBuildProject({");

    const costAwarePlanner = source(
      "apps/zoebuild/src/lib/build/costAwareZoeBuildPlanning.ts",
    );

    expect(costAwarePlanner).toContain("planBuildProjectFromPrompt({");

    for (const forbidden of [
      "createBuildProjectCommand",
      "createPrismaBuildProjectPersistence",
      "prisma.",
      "saveCodeProject",
    ]) {
      expect(route).not.toContain(forbidden);
    }
  });

  it("keeps Build provider selection independent from curriculum provider env", () => {
    const planner = source(
      "apps/zoebuild/src/lib/build/createZoeBuildAiPlanner.ts",
    );

    expect(planner).toContain("ZOEBUILD_AI_PROVIDER");
    expect(planner).toContain("ZOEBUILD_AI_MODEL");
    expect(planner).not.toContain("process.env.AI_PROVIDER");
    expect(planner).not.toContain("process.env.AI_MODEL");
  });
});
