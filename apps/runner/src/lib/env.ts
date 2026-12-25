import { configuredToolchains } from "../services/build/zoeToolchain.js";
// apps/runner/src/lib/env.ts
import { z } from "zod";
import { ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
import { resolvePreviewDependencyCachePolicy } from "./previewDependencyCachePolicy.js";

const intEnv = (defaultValue: number) =>
  z.coerce.number().int().positive().default(defaultValue);

const boolFlag = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value == null || value === "") return defaultValue;
    if (value === true || value === "true" || value === "1") return true;
    if (value === false || value === "false" || value === "0") return false;
    return value;
  }, z.boolean());

const envSchema = z.object({
  PORT: intEnv(4001),

  RUNNER_IMAGE: z.string().min(1).default("zoeskoul-runtime:latest"),
  // Optional image override exclusively for unprivileged ZoeLearning sessions.
  // Build/preview profiles still use RUNNER_IMAGE.
  RUNNER_LEARNING_IMAGE: z.string().min(1).optional(),

  DOCKER_SOCKET: z.string().min(1).default("/var/run/docker.sock"),
  DOCKER_HOST: z.string().optional(),

  RUN_WALL_TIMEOUT_MS: intEnv(15000),
  RUN_IDLE_TIMEOUT_MS: intEnv(20000),

  /**
   * How long a completed/canceled run workspace stays available
   * for snapshot after process exit.
   */
  RUNNER_WORKSPACE_TTL_MS: intEnv(10 * 60 * 1000),

  RUNNER_SHARED_SECRET: z.string().min(32),

  RUNNER_EXEC_UID: z.coerce.number().int().nonnegative().default(1000),
  RUNNER_EXEC_GID: z.coerce.number().int().nonnegative().default(1000),
  // Rootless Docker ownership-repair canary: activate only after a live probe.
  RUNNER_WORKSPACE_OWNERSHIP_REPAIR_ENABLED: boolFlag(false),
  // V6A internal sandbox-side file-worker canary; OFF until rootless validation.
  RUNNER_WORKSPACE_FILE_API_ENABLED: boolFlag(false),
  RUNNER_WORKSPACE_FS_POLICY: z.enum(["legacy", "shared-group-v1"]).default("legacy"),
  RUNNER_EXECUTION_POOL: z.string().optional(),

  RUNNER_MAX_FILES: intEnv(32),
  RUNNER_MAX_TOTAL_BYTES: intEnv(262144),
  RUNNER_MAX_FILE_BYTES: intEnv(65536),
  RUNNER_MAX_BINARY_TOTAL_BYTES: intEnv(8 * 1024 * 1024),
  RUNNER_MAX_BINARY_FILE_BYTES: intEnv(5 * 1024 * 1024),
  RUNNER_MAX_ENTRIES: intEnv(200),
  RUNNER_MAX_RUNTIME_ENTRIES: intEnv(1000),
  RUNNER_MAX_CONCURRENT_PER_ACTOR: z.coerce.number().int().positive().optional(),
  MAX_ACTIVE_SESSIONS_PER_USER: intEnv(process.env.RUNNER_EXECUTION_POOL === "zoebuild"
    ? ZOEBUILD_PREVIEW_CAPACITY.defaultActorLimit : 4),
  RUNNER_MAX_CONCURRENT_GLOBAL: intEnv(40),
  // Legacy shared limit. Keep it as the shell fallback so existing deployments
  // retain their terminal-abuse policy while code runs get their own budget.
  RUNNER_STARTS_PER_MINUTE_PER_ACTOR: intEnv(12),
  RUNNER_CODE_STARTS_PER_MINUTE_PER_ACTOR: intEnv(30),
  RUNNER_SHELL_STARTS_PER_MINUTE_PER_ACTOR: z.coerce
    .number()
    .int()
    .positive()
    .optional(),

  RUNNER_CHILD_NETWORK: z.string().min(1).default("none"),
  RUNNER_DISABLE_NETWORK: boolFlag(true),
  RUNNER_MEMORY_LIMIT_MB: intEnv(128),
  RUNNER_CPU_QUOTA: intEnv(50000),
  RUNNER_PIDS_LIMIT: intEnv(128),

  // Trusted lockfile bootstrap has its own bounded memory budget.
  // Unlike lesson execution, it resolves a full TanStack dependency graph.
  RUNNER_BOOTSTRAP_MEMORY_LIMIT_MB: z.coerce.number()
    .int().min(384).max(1024).default(384),

  // Trusted non-interactive production-build sandbox.
  RUNNER_BUILD_MEMORY_LIMIT_MB: intEnv(384),
  RUNNER_BUILD_CPU_QUOTA: intEnv(100000),
  RUNNER_BUILD_PIDS_LIMIT: intEnv(96),
  RUNNER_BUILD_STEP_TIMEOUT_MS: intEnv(180000),

  // Only the trusted TanStack preview dependency installer uses these
  // independently bounded budgets. Production and Learning keep their own.
  RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB: z.coerce.number()
    .int().min(384).max(1024).default(384),
  RUNNER_PREVIEW_INSTALL_TIMEOUT_MS: z.coerce.number()
    .int().min(180000).max(600000).default(180000),

  // Keep enough host headroom for Docker/containerd metadata, logs, and a
  // production deploy. The percentage guard prevents a larger disk from
  // silently using nearly all of its capacity before the byte floor trips.
  RUNNER_MIN_FREE_BYTES: intEnv(8 * 1024 * 1024 * 1024),
  RUNNER_MIN_FREE_PERCENT: z.coerce.number().min(1).max(50).default(10),
  RUNNER_MAX_WORKSPACE_ROOT_BYTES: intEnv(2 * 1024 * 1024 * 1024),
  RUNNER_WORKSPACE_PRESSURE_CHECK_MS: intEnv(500),

  PTY_ATTACH_TOKEN_TTL_SECONDS: intEnv(60),
  PTY_ATTACH_REPLAY_TTL_MS: intEnv(5 * 60 * 1000),
  PTY_IDLE_TIMEOUT_MS: intEnv(15 * 60 * 1000),
  PTY_MAX_LIFETIME_MS: intEnv(2 * 60 * 60 * 1000),
  PTY_CLEANUP_INTERVAL_MS: intEnv(60 * 1000),

  ALLOWED_WEB_ORIGINS: z.string().optional(),
  WEB_URL: z.string().optional(),
  RUNNER_WORKSPACE_ROOT: z.string().min(1).default("/workspaces"),
});

const parsed = envSchema.parse(process.env);
if (parsed.RUNNER_LEARNING_IMAGE &&
    parsed.RUNNER_EXECUTION_POOL !== "zoeskoul-learning") {
  throw new Error("RUNNER_LEARNING_IMAGE requires the dedicated ZoeLearning execution pool.");
}
if (parsed.RUNNER_WORKSPACE_FS_POLICY === "shared-group-v1" &&
    (parsed.RUNNER_EXECUTION_POOL !== "zoebuild" ||
     parsed.RUNNER_EXEC_UID !== 1000 || parsed.RUNNER_EXEC_GID !== 0 ||
     parsed.RUNNER_WORKSPACE_OWNERSHIP_REPAIR_ENABLED)) {
  throw new Error("Shared-group workspace policy requires the dedicated ZoeBuild pool, UID 1000:GID 0, and no ownership repair helper.");
}


export const env = {
  toolchains: configuredToolchains,
  port: parsed.PORT,
  runnerImage: parsed.RUNNER_IMAGE,
  runnerLearningImage: parsed.RUNNER_LEARNING_IMAGE,

  dockerSocket: parsed.DOCKER_SOCKET,
  dockerHost: parsed.DOCKER_HOST ?? "",

  wallTimeoutMsDefault: parsed.RUN_WALL_TIMEOUT_MS,
  idleTimeoutMsDefault: parsed.RUN_IDLE_TIMEOUT_MS,
  workspaceTtlMs: parsed.RUNNER_WORKSPACE_TTL_MS,

  runnerSharedSecret: parsed.RUNNER_SHARED_SECRET,

  execUid: parsed.RUNNER_EXEC_UID,
  execGid: parsed.RUNNER_EXEC_GID,
  workspaceOwnershipRepairEnabled: parsed.RUNNER_WORKSPACE_OWNERSHIP_REPAIR_ENABLED,
  workspaceFileApiEnabled: parsed.RUNNER_WORKSPACE_FILE_API_ENABLED,
  workspaceFilesystemPolicy: parsed.RUNNER_WORKSPACE_FS_POLICY,

  maxFiles: parsed.RUNNER_MAX_FILES,
  maxTotalBytes: parsed.RUNNER_MAX_TOTAL_BYTES,
  maxFileBytes: parsed.RUNNER_MAX_FILE_BYTES,
  maxBinaryTotalBytes: parsed.RUNNER_MAX_BINARY_TOTAL_BYTES,
  maxBinaryFileBytes: parsed.RUNNER_MAX_BINARY_FILE_BYTES,
  maxWorkspaceBytes:
    parsed.RUNNER_MAX_TOTAL_BYTES + parsed.RUNNER_MAX_BINARY_TOTAL_BYTES,
  maxEntries: parsed.RUNNER_MAX_ENTRIES,
  maxRuntimeEntries: parsed.RUNNER_MAX_RUNTIME_ENTRIES,
  maxConcurrentPerActor:
    parsed.RUNNER_MAX_CONCURRENT_PER_ACTOR ??
    parsed.MAX_ACTIVE_SESSIONS_PER_USER,
  maxConcurrentGlobal: parsed.RUNNER_MAX_CONCURRENT_GLOBAL,
  codeStartsPerMinutePerActor:
    parsed.RUNNER_CODE_STARTS_PER_MINUTE_PER_ACTOR,
  shellStartsPerMinutePerActor:
    parsed.RUNNER_SHELL_STARTS_PER_MINUTE_PER_ACTOR ??
    parsed.RUNNER_STARTS_PER_MINUTE_PER_ACTOR,

  childNetwork: parsed.RUNNER_DISABLE_NETWORK
    ? "none"
    : parsed.RUNNER_CHILD_NETWORK,
  disableNetwork: parsed.RUNNER_DISABLE_NETWORK,
  memoryLimitBytes: parsed.RUNNER_MEMORY_LIMIT_MB * 1024 * 1024,
  cpuQuota: parsed.RUNNER_CPU_QUOTA,
  pidsLimit: parsed.RUNNER_PIDS_LIMIT,

  bootstrapMemoryLimitBytes:
    parsed.RUNNER_BOOTSTRAP_MEMORY_LIMIT_MB * 1024 * 1024,

  buildMemoryLimitBytes:
    parsed.RUNNER_BUILD_MEMORY_LIMIT_MB * 1024 * 1024,
  buildCpuQuota:
    parsed.RUNNER_BUILD_CPU_QUOTA,
  buildPidsLimit:
    parsed.RUNNER_BUILD_PIDS_LIMIT,
  buildStepTimeoutMs:
    parsed.RUNNER_BUILD_STEP_TIMEOUT_MS,
  previewInstallMemoryLimitBytes:
    parsed.RUNNER_PREVIEW_INSTALL_MEMORY_LIMIT_MB * 1024 * 1024,
  previewInstallTimeoutMs:
    parsed.RUNNER_PREVIEW_INSTALL_TIMEOUT_MS,

  minFreeBytes: parsed.RUNNER_MIN_FREE_BYTES,
  minFreePercent: parsed.RUNNER_MIN_FREE_PERCENT,
  maxWorkspaceRootBytes: parsed.RUNNER_MAX_WORKSPACE_ROOT_BYTES,
  previewDependencyCache: resolvePreviewDependencyCachePolicy(
    process.env, parsed.RUNNER_MAX_WORKSPACE_ROOT_BYTES,
  ),
  workspacePressureCheckMs: parsed.RUNNER_WORKSPACE_PRESSURE_CHECK_MS,

  attachTokenTtlSeconds: parsed.PTY_ATTACH_TOKEN_TTL_SECONDS,
  attachReplayTtlMs: parsed.PTY_ATTACH_REPLAY_TTL_MS,
  ptyIdleTimeoutMs: parsed.PTY_IDLE_TIMEOUT_MS,
  ptyMaxLifetimeMs: parsed.PTY_MAX_LIFETIME_MS,
  ptyCleanupIntervalMs: parsed.PTY_CLEANUP_INTERVAL_MS,

  allowedWebOriginsRaw: parsed.ALLOWED_WEB_ORIGINS,
  webUrl: parsed.WEB_URL,
  workspaceRoot: parsed.RUNNER_WORKSPACE_ROOT,
} as const;
