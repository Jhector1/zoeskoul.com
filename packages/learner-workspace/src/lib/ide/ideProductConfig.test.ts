import { BUILD_EXECUTOR_LIMITS, BUILD_EXECUTOR_BINARY_LIMITS, DETACHED_TANSTACK_BINARY_LIMITS, BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES } from "@zoeskoul/build-executor-contracts";
import { describe, expect, it } from "vitest";
import { getIdeProductWorkspaceConfig, ZOEBUILD_PROJECT_LIMITS } from "./ideProductConfig";
import { resolveWorkspacePolicy } from "./workspacePolicy";

describe("IDE product workspace profiles", () => {
  const access = { hasUser: true, canUseMultiFile: true, canSaveCloud: false, canCreateProjects: false };

  it("rejects an unconfigured product instead of selecting ZoeSkoul", () => {
    expect(() => getIdeProductWorkspaceConfig(undefined)).toThrow(/product identity/);
  });

  it("keeps ZoeSkoul's established multi-file budget", () => {
    const policy = resolveWorkspacePolicy(access, "python", null, getIdeProductWorkspaceConfig("zoeskoul"));
    expect(policy).toMatchObject({ maxFiles: 150, maxNodes: 250, maxWorkspaceBytes: 8 * 1024 * 1024, maxDepth: 8 });
  });

  it("gives ZoeBuild a separately configured larger budget", () => {
    const policy = resolveWorkspacePolicy(access, "python", null, getIdeProductWorkspaceConfig("zoebuild"));
    expect(policy).toMatchObject({ maxFiles: ZOEBUILD_PROJECT_LIMITS.maxFiles, maxNodes: ZOEBUILD_PROJECT_LIMITS.maxNodes, maxWorkspaceBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes, maxDepth: ZOEBUILD_PROJECT_LIMITS.maxDepth, maxImportFiles: ZOEBUILD_PROJECT_LIMITS.maxImportFiles, maxUploadFileBytes: ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes, maxFileContentBytes: ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes });
  });

  it("does not mutate or alias product profiles", () => {
    const zoeskoul = getIdeProductWorkspaceConfig("zoeskoul");
    const zoebuild = getIdeProductWorkspaceConfig("zoebuild");
    expect(zoeskoul).not.toBe(zoebuild);
    expect(zoeskoul.multiFile.maxFiles).not.toBe(zoebuild.multiFile.maxFiles);
  });
  it("keeps ZoeBuild IDE and build-executor admission on one resource policy", () => {
    expect(BUILD_EXECUTOR_LIMITS).toMatchObject({
      files: ZOEBUILD_PROJECT_LIMITS.maxFiles,
      fileBytes: ZOEBUILD_PROJECT_LIMITS.maxTextFileBytes,
      totalTextBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,
    });
    expect(BUILD_EXECUTOR_BINARY_LIMITS).toMatchObject({
      files: ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles,
      fileBytes: ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes,
      totalBytes: ZOEBUILD_PROJECT_LIMITS.maxWorkspaceBytes,
    });
    expect(DETACHED_TANSTACK_BINARY_LIMITS).toEqual(BUILD_EXECUTOR_BINARY_LIMITS);
    expect(BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES).toBe(ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes);
  });

});
