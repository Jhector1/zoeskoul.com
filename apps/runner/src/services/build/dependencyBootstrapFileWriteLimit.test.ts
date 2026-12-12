import { describe, expect, it } from "vitest";
import { buildDependencyLockBootstrapContainerOptions } from "./executeDependencyLockBootstrap.js";
import { buildProductionBuildContainerOptions } from "./executeProductionBuild.js";
import { resolveSandboxProfile, trustedBuildFileWriteLimitBytes } from "../execution/sandboxProfile.js";

const workspaceDir = "/workspaces/bootstrap-file-limit-test";
const command = ["pnpm", "install", "--lockfile-only", "--ignore-scripts"] as const;
const key = "RUNNER_MAX_FILE_WRITE_BYTES=";

function limit(env: readonly string[]) {
  return env.filter(value => value.startsWith(key));
}

describe("trusted dependency bootstrap per-file limit", () => {
  it("shares the fixed trusted install ceiling without changing compilation policy", () => {
    const bootstrap = buildDependencyLockBootstrapContainerOptions({ workspaceDir, command });
    const install = buildProductionBuildContainerOptions({ workspaceDir,
      command: ["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"], step: "install" });
    const build = buildProductionBuildContainerOptions({ workspaceDir,
      command: ["pnpm", "exec", "vite", "build"], step: "build" });
    expect(trustedBuildFileWriteLimitBytes("install")).toBe(256 * 1024 * 1024);
    expect(limit(bootstrap.Env)).toEqual([`${key}${trustedBuildFileWriteLimitBytes("install")}`]);
    expect(limit(bootstrap.Env)).toEqual(limit(install.Env));
    expect(limit(build.Env)).toEqual([`${key}${64 * 1024 * 1024}`]);
    expect(bootstrap.Cmd).toEqual([...command]);
    expect(bootstrap.Env).toContain("RUNNER_EXEC_MODE=oneshot");
    expect(bootstrap.AttachStdin).toBe(false);
    expect(bootstrap.Tty).toBe(false);
    expect(bootstrap.OpenStdin).toBe(false);
  });

  it("retains every existing bootstrap host isolation setting", () => {
    const options = buildDependencyLockBootstrapContainerOptions({ workspaceDir, command });
    const profile = resolveSandboxProfile("build-bootstrap");
    expect(options.Image).toBe(profile.image);
    expect(options.User).toBe(profile.user);
    expect(options.WorkingDir).toBe("/workspace");
    expect(options.HostConfig).toEqual({
      Binds: [`${workspaceDir}:/workspace:rw`],
      NetworkMode: profile.networkMode,
      ReadonlyRootfs: true,
      Privileged: false,
      CapDrop: ["ALL"],
      SecurityOpt: ["no-new-privileges:true"],
      Memory: profile.memoryBytes,
      MemorySwap: profile.memoryBytes,
      CpuPeriod: 100000,
      CpuQuota: profile.cpuQuota,
      PidsLimit: profile.pidsLimit,
      Tmpfs: { ...profile.tmpfs },
    });
  });
});
