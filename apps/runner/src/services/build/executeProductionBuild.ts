import {
  createHash,
} from "node:crypto";

import fs from "node:fs/promises";
import path from "node:path";

import {
  PRODUCTION_BUILD_ARTIFACT_LIMITS,
  type ProductionBuildArtifactFileV1,
  type ProductionBuildExecutionResponseV1,
  type ProductionBuildJobRequestV1,
} from "@zoeskoul/build-executor-contracts";

import {
  assertRegisteredProductionBuildFiles,
} from "@zoeskoul/build-preparation";

import {
  env,
} from "../../lib/env.js";

import {
  docker,
} from "../docker/dockerClient.js";

import {
  resolveSandboxProfile,
  trustedBuildFileWriteLimitBytes,
} from "../execution/sandboxProfile.js";

import {
  cleanupWorkspaceNow,
} from "../workspace/cleanupWorkspace.js";

import {
  createWorkspace,
} from "../workspace/createWorkspace.js";

import {
  ensureWorkspaceWritableForShellUser,
} from "../workspace/workspacePermissions.js";

import {
  resolveTrustedBuildOperation,
} from "./trustedBuildOperations.js";
import { trustedRuntimeCommandEnv } from "./runtimeCommandEnv.js";
import { workspaceRuntimeEnvironment } from "../workspace/workspaceFilesystemPolicy.js";
import { trustedPnpmWorkspaceEnvironment } from "./trustedPnpmWorkspaceEnvironment.js";
import { TrustedProductionBuildStepFailure, type ProductionBuildStep } from "./productionBuildStepFailure.js";
import { reportTrustedBuildFailure, trustedBuildFeedbackTool } from "./trustedBuildFailureDiagnostics.js";
import { startTrustedInstallProgressDiagnostics } from "./trustedInstallProgressDiagnostics.js";
import { trustedDependencyLayerMounts } from "./trustedDependencyLayerMount.js";
import type { DependencyLayerLease } from "./previewDependencyLayerStore.js";
import { attachStandaloneDatabaseSandbox, assertStandaloneMigrationCommand, isStandaloneMigrationExecutionScope, type StandaloneDatabaseSandbox, type StandaloneDatabaseExecutionScope } from "./standaloneDatabaseSandbox.js";

export type TrustedBuildResourceContext = "standard" | "tanstack-preview-install";

/** The caller is trusted Runner code, never a user-supplied job field.
 * Keep startup dependency installs independent of production compilation. */
export function resolveTrustedBuildStepResources(
  args: Readonly<{ step: ProductionBuildStep; resourceContext?: TrustedBuildResourceContext }>,
) {
  if (args.resourceContext === "tanstack-preview-install") {
    if (args.step !== "install") {
      throw new Error("Preview install resources can only run trusted install steps.");
    }
    return {
      profile: resolveSandboxProfile("build-preview-install"),
      timeoutMs: env.previewInstallTimeoutMs,
    };
  }
  if (args.resourceContext !== undefined && args.resourceContext !== "standard") {
    throw new Error("Unsupported trusted build resource context.");
  }
  return {
    profile: resolveSandboxProfile("build"),
    timeoutMs: env.buildStepTimeoutMs,
  };
}

export function buildProductionBuildContainerOptions(
  args: Readonly<{
    workspaceDir: string;
    command:
      readonly string[];
    step:
      ProductionBuildStep;
    resourceContext?: TrustedBuildResourceContext;
    dependencyLease?: DependencyLayerLease;
    immutableImageId?: string;
  }>,
) {
  const profile = resolveTrustedBuildStepResources(args).profile;
  if (args.immutableImageId !== undefined && !/^sha256:[a-f0-9]{64}$/.test(args.immutableImageId)) {
    throw new Error("Trusted build image identity must be immutable.");
  }
  if (args.dependencyLease && (args.step !== "build" || !args.immutableImageId)) {
    throw new Error("Trusted dependency layer requires an immutable offline build.");
  }
  const mounts = trustedDependencyLayerMounts({user:profile.user,
    binds:[`${args.workspaceDir}:/workspace:rw`], tmpfs:profile.tmpfs, lease:args.dependencyLease});

  return {
    Image:
      args.immutableImageId ?? profile.image,

    Cmd: [
      ...args.command,
    ],

    WorkingDir:
      "/workspace",

    User:
      profile.user,

    AttachStdout: true,
    AttachStderr: true,
    AttachStdin: false,
    Tty: false,
    OpenStdin: false,
    StdinOnce: false,

    Labels: {
      "com.zoeskoul.runner":
        "true",

      "com.zoeskoul.runner.purpose":
        "production-build",

      "com.zoeskoul.runner.profile":
        profile.id,

      "com.zoeskoul.runner.build-step":
        args.step,
    },

    Env: [
      trustedRuntimeCommandEnv(args.command),
      "RUNNER_EXEC_MODE=oneshot",
      ...workspaceRuntimeEnvironment(),
      ...trustedPnpmWorkspaceEnvironment(),
      "HOME=/tmp",
      "CI=1",
      `RUNNER_MAX_FILE_WRITE_BYTES=${trustedBuildFileWriteLimitBytes(args.step)}`,
      "NPM_CONFIG_REGISTRY=https://registry.npmjs.org/",
      "npm_config_registry=https://registry.npmjs.org/",
    ],

    HostConfig: {
      Binds: mounts.Binds,

      NetworkMode:
        args.step ===
        "build"
          ? "none"
          : profile.networkMode,

      ReadonlyRootfs:
        profile.readonlyRootfs,

      Privileged:
        false,

      CapDrop: [
        ...profile.capDrop,
      ],

      SecurityOpt: [
        ...profile.securityOpt,
      ],

      Memory:
        profile.memoryBytes,

      MemorySwap:
        profile.memoryBytes,

      CpuPeriod:
        100000,

      CpuQuota:
        profile.cpuQuota,

      PidsLimit:
        profile.pidsLimit,

      Tmpfs: mounts.Tmpfs,
    },
  };
}

async function waitForBuildContainer(
  container: {
    wait():
      Promise<{
        StatusCode?: number;
      }>;
  },
  step:
    ProductionBuildStep,
  timeoutMs: number,
): Promise<{
  StatusCode?: number;
}> {
  let timer:
    ReturnType<
      typeof setTimeout
    > | null =
      null;

  try {
    return await Promise.race([
      container.wait(),

      new Promise<never>(
        (
          _resolve,
          reject,
        ) => {
          timer =
            setTimeout(
              () => {
                reject(new TrustedProductionBuildStepFailure(step, "timeout"));
              },

              timeoutMs,
            );
        },
      ),
    ]);
  } finally {
    if (timer) {
      clearTimeout(
        timer,
      );
    }
  }
}

/** Only trusted internal callers can request strict cleanup callbacks.
 * Default behavior is retained for existing production-build users. */
export async function executeBuildStep(
  args: Readonly<{
    workspaceDir: string;
    command: readonly string[];
    step: ProductionBuildStep;
    resourceContext?: TrustedBuildResourceContext;
    strictCleanup?: boolean;
    tanstackRunId?: string;
    onContainerCreated?: (containerId: string) => Promise<void>;
    onContainerRemoved?: (containerId: string) => Promise<void>;
    /** Trusted caller-only immutable image pin. Never populated from a job. */
    immutableImageId?: string;
    dependencyLease?: DependencyLayerLease;
    /** Internal only: separately admitted isolated migration run. */
    databaseMigrationBinding?: Readonly<{binding:StandaloneDatabaseSandbox;scope:StandaloneDatabaseExecutionScope}>;
  }>,
): Promise<void> {
  const startedAt = Date.now();
  let base: ReturnType<typeof buildProductionBuildContainerOptions>;
  try {base=buildProductionBuildContainerOptions(args);}catch(error){await args.databaseMigrationBinding?.binding.close();throw error;}
  let bound: typeof base & {HostConfig: typeof base.HostConfig & {Mounts?: Array<{Type:"bind";Source:string;Target:string;ReadOnly:boolean}>}} = base;
  try {
    if(args.databaseMigrationBinding){
      if(args.step!=="build" || !args.strictCleanup || !args.tanstackRunId || !args.immutableImageId || !args.onContainerCreated || !args.onContainerRemoved)throw new Error("Standalone migration admission refused.");
      if(!isStandaloneMigrationExecutionScope(args.databaseMigrationBinding.scope))throw new Error("Standalone migration requires an admitted allocation and execution fence.");
      assertStandaloneMigrationCommand(args.command);
      bound=await attachStandaloneDatabaseSandbox({ ...base,
        // A migration config is executable candidate code. Never allow it to
        // persist its migration credential into compiled artifacts or source.
        Env:base.Env.map(value=>/^(?:XDG_CACHE_HOME|XDG_DATA_HOME|XDG_STATE_HOME)=/.test(value)?value.split("=")[0]+"=/tmp":value),
        HostConfig:{...base.HostConfig,Binds:base.HostConfig.Binds.map((bind,index)=>index===0?`${args.workspaceDir}:/workspace:ro`:bind)},
      },args.databaseMigrationBinding.binding,"migration",args.databaseMigrationBinding.scope);
    }
  }catch(error){await args.databaseMigrationBinding?.binding.close();throw error;}
  const container = await docker.createContainer({
    ...bound,
    // Unlike ordinary compilation, a candidate migration can print its DB
    // credential. Do not retain or collect its stdout/stderr.
    ...(args.databaseMigrationBinding?{HostConfig:{...bound.HostConfig,LogConfig:{Type:"none",Config:{}}}}:{}),
    Labels: {...base.Labels, ...(args.tanstackRunId ? {"com.zoeskoul.runner.tanstack-run": args.tanstackRunId} : {})},
  }).catch(async (error: unknown) => {
    await args.databaseMigrationBinding?.binding.close();
    await reportTrustedBuildFailure({
      container: null, stage: args.step, elapsedMs: Date.now() - startedAt,
      timedOut: false,
    }).catch(() => undefined);
    if(args.databaseMigrationBinding){console.warn("[ZOE-DB-MIGRATION]",{stage:"container-create",outcome:"failed"});throw new Error("Standalone migration executor unavailable.");}
    throw error;
  });
  let progressMonitor: ReturnType<typeof startTrustedInstallProgressDiagnostics> | null = null;
  let waitExitCode: number | undefined;
  try {
    await args.onContainerCreated?.(container.id);
    await container.start();
    if (args.step === "install") {
      progressMonitor = startTrustedInstallProgressDiagnostics({
        container, workspaceDir: args.workspaceDir, stage: "install",
      });
    }
    const result = await waitForBuildContainer(
      container, args.step, resolveTrustedBuildStepResources(args).timeoutMs,
    );
    waitExitCode = typeof result.StatusCode === "number" ? result.StatusCode : undefined;
    if (waitExitCode !== 0) throw new TrustedProductionBuildStepFailure(args.step, "nonzero-exit");
    if(args.databaseMigrationBinding&&!args.databaseMigrationBinding.binding.isOpen())throw new Error("APP_DATABASE_MIGRATION_LEASE_RETIRED");
  } catch (error) {
    if(args.databaseMigrationBinding){
      // Do not fetch migration stdout/stderr, inspect environment, or retain
      // error strings. The exit status and a fixed stage are safe telemetry.
      console.warn("[ZOE-DB-MIGRATION]",{stage:"container-execute",outcome:"failed",exitCode:waitExitCode??null,timedOut:error instanceof TrustedProductionBuildStepFailure && error.failure==="timeout"});
      throw new Error("APP_DATABASE_MIGRATION_EXECUTION_FAILED");
    }
    // Final numeric snapshot before Docker resource removal; probe is best-effort.
    await progressMonitor?.captureFailure().catch(() => undefined);
    // Classify before resource removal, without changing the journal lifecycle.
    const diagnostics = await reportTrustedBuildFailure({
      container, stage: args.step, elapsedMs: Date.now() - startedAt,
      timedOut: error instanceof TrustedProductionBuildStepFailure && error.failure === "timeout",
      buildTool: trustedBuildFeedbackTool(args.command),
      waitExitCode,
    }).catch(() => undefined);
    if (error instanceof TrustedProductionBuildStepFailure && diagnostics) {
      error.diagnostics = diagnostics;
    }
    throw error;
  } finally {
    await progressMonitor?.stop().catch(() => undefined);
    // Close the relay regardless of container result; strict Docker cleanup
    // still runs if socket removal needs reconciliation.
    let bindingCleanupFailed=false;
    try {await args.databaseMigrationBinding?.binding.close();}catch{bindingCleanupFailed=true;}
    if (args.strictCleanup) {
      // Full-stack preview install must not silently lose a running install
      // container; its journal identity is held until Docker teardown succeeds.
      try { await container.remove({ force: true }); }
      catch (error) {
        if (!(typeof error === "object" && error !== null &&
              "statusCode" in error && error.statusCode === 404)) throw error;
      }
      await args.onContainerRemoved?.(container.id);
    } else {
      await container.remove({ force: true }).catch(() => undefined);
    }
    if(bindingCleanupFailed)throw new Error("Standalone migration binding cleanup requires reconciliation.");
  }
}

function normalizedArtifactPath(
  root: string,
  absolute: string,
): string {
  const relative =
    path.relative(
      root,
      absolute,
    );

  if (
    !relative ||
    relative.startsWith(
      "..",
    ) ||
    path.isAbsolute(
      relative,
    )
  ) {
    throw new Error(
      "Trusted production build produced an unsafe artifact path.",
    );
  }

  return relative
    .split(
      path.sep,
    )
    .join("/");
}

export async function readProductionBuildArtifact(
  workspaceDir: string,
): Promise<
  Readonly<{
    type:
      "static-directory";
    outputPath:
      "dist";
    totalBytes:
      number;
    sha256:
      string;
    files:
      readonly ProductionBuildArtifactFileV1[];
  }>
> {
  const root =
    path.join(
      workspaceDir,
      "dist",
    );

  const rootStat =
    await fs.lstat(
      root,
    );

  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink()
  ) {
    throw new Error(
      "Trusted production build did not produce a regular dist directory.",
    );
  }

  const pending = [
    root,
  ];

  const rawFiles:
    Array<{
      path: string;
      bytes: Buffer;
    }> = [];

  let totalBytes = 0;

  while (
    pending.length
  ) {
    const directory =
      pending.pop();

    if (!directory) {
      break;
    }

    const entries =
      await fs.readdir(
        directory,
        {
          withFileTypes:
            true,
        },
      );

    for (
      const entry of
      entries
    ) {
      const absolute =
        path.join(
          directory,
          entry.name,
        );

      if (
        entry.isSymbolicLink()
      ) {
        throw new Error(
          "Trusted production build artifact cannot contain symbolic links.",
        );
      }

      if (
        entry.isDirectory()
      ) {
        pending.push(
          absolute,
        );

        continue;
      }

      if (
        !entry.isFile()
      ) {
        throw new Error(
          "Trusted production build artifact contains an unsupported filesystem entry.",
        );
      }

      const bytes =
        await fs.readFile(
          absolute,
        );

      if (
        bytes.byteLength >
        PRODUCTION_BUILD_ARTIFACT_LIMITS
          .fileBytes
      ) {
        throw new Error(
          "Trusted production build artifact exceeds the per-file byte limit.",
        );
      }

      totalBytes +=
        bytes.byteLength;

      if (
        totalBytes >
        PRODUCTION_BUILD_ARTIFACT_LIMITS
          .totalBytes
      ) {
        throw new Error(
          "Trusted production build artifact exceeds the total byte limit.",
        );
      }

      rawFiles.push({
        path:
          normalizedArtifactPath(
            root,
            absolute,
          ),

        bytes,
      });

      if (
        rawFiles.length >
        PRODUCTION_BUILD_ARTIFACT_LIMITS
          .files
      ) {
        throw new Error(
          "Trusted production build artifact exceeds the file-count limit.",
        );
      }
    }
  }

  rawFiles.sort(
    (a, b) =>
      a.path.localeCompare(
        b.path,
      ),
  );

  if (
    !rawFiles.some(
      (file) =>
        file.path ===
        "index.html",
    )
  ) {
    throw new Error(
      "Trusted production build artifact requires dist/index.html.",
    );
  }

  const digest =
    createHash(
      "sha256",
    );

  for (
    const file of
    rawFiles
  ) {
    digest.update(
      file.path,
      "utf8",
    );

    digest.update(
      Buffer.from([
        0,
      ]),
    );

    digest.update(
      file.bytes,
    );

    digest.update(
      Buffer.from([
        0,
      ]),
    );
  }

  return {
    type:
      "static-directory",

    outputPath:
      "dist",

    totalBytes,

    sha256:
      digest.digest(
        "hex",
      ),

    files:
      rawFiles.map(
        (file) => ({
          path:
            file.path,

          encoding:
            "base64" as const,

          data:
            file.bytes.toString(
              "base64",
            ),
        }),
      ),
  };
}

/**
 * Executes only the registered React/Vite production build.
 *
 * The request supplies source files and identity only. Commands, image,
 * environment, network policy, cwd, output path and Docker settings are all
 * runner-owned.
 *
 * Install and build run as two direct argv one-shot containers. No shell,
 * PTY, terminal session, or browser-provided command is involved.
 */
export async function executeProductionBuild(
  request:
    ProductionBuildJobRequestV1,
): Promise<
  ProductionBuildExecutionResponseV1
> {
  const plan =
    resolveTrustedBuildOperation(
      request,
    );

  assertRegisteredProductionBuildFiles({
    buildProjectId:
      request.buildProjectId,
    stackId:
      request.stackId,

    templateId:
      request.templateId,

    files:
      request.files,
  });

  const workspaceDir =
    await createWorkspace(
      request.files.map(
        (file) => ({
          path:
            file.path,

          content:
            file.content,
        }),
      ),
      {sourcePolicy:"zoebuild-build"},
    );

  await ensureWorkspaceWritableForShellUser(
    workspaceDir,
  );

  try {
    await executeBuildStep({
      workspaceDir,

      command:
        plan.installCommand,

      step:
        "install",
    });

    await executeBuildStep({
      workspaceDir,

      command:
        plan.buildCommand,

      step:
        "build",
    });

    const artifact =
      await readProductionBuildArtifact(
        workspaceDir,
      );

    return {
      ok: true,

      result: {
        protocolVersion:
          request
            .protocolVersion,

        operation:
          "production-build",

        buildProjectId:
          request
            .buildProjectId,

        sourceVersion:
          request
            .sourceVersion,

        artifact,
      },
    };
  } finally {
    await cleanupWorkspaceNow(
      workspaceDir,
    );
  }
}
