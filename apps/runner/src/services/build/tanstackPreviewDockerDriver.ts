import {verifyPublicMedia} from "./tanstackPublicMedia.js";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { docker } from "../docker/dockerClient.js";
import { TrustedProductionBuildStepFailure } from "./productionBuildStepFailure.js";
import { PreviewSetupError } from "./previewSetupError.js";
import { normalizeWorkspaceEntries, RunnerWorkspaceCapacityError } from "../workspace/workspacePolicy.js";
import { createWorkspace, completeRegisteredStarterWorkspace } from "../workspace/createWorkspace.js";
import { env } from "../../lib/env.js";
import { createTanstackRecoveryJournal, removeTanstackWorkspaceStrict } from "./tanstackPreviewDurableRecovery.js";
import { ensureWorkspaceWritableForShellUser } from "../workspace/workspacePermissions.js";
import { buildProductionBuildContainerOptions, executeBuildStep, type TrustedBuildResourceContext } from "./executeProductionBuild.js";
import { assertTanstackWorkerBuildRequest } from "./tanstackWorkerBuildPolicy.js";
import {
  TANSTACK_PREVIEW_INSTALL_COMMAND, tanstackPreviewDevCommand,
  TANSTACK_PREVIEW_OFFLINE_ENV, TANSTACK_PREVIEW_HMR_SANDBOX_ENV,
  shouldActivateTanstackPreviewHmr, assertTanstackPreviewHmrSourceCompatible,
  assertTanstackSandboxOptions, tanstackNativePreviewAllowedHost,
} from "./tanstackPreviewRuntimePolicy.js";
import { TanstackPreviewCleanupError, type TanstackPreviewDriver } from "./tanstackPreviewLifecycle.js";
import { fetchTanstackHttpInsideSandbox, probeStandaloneDatabaseInsideSandbox, probeTanstackListenerInsideSandbox, retireTanstackHttpWorker } from "./tanstackPreviewDockerTransport.js";
import { probeNativeApplicationReadiness } from "./tanstackNativeApplicationReadiness.js";
import { previewObservability, type PreviewOperationTelemetry } from "./previewObservability.js";
import type { TanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";
import {
  PreviewDependencyLayerStore,
  previewDependencyLayerKey,
  previewDependencyLayerStore,
  type DependencyLayerLease,
  type DependencyLayerLookup,
} from "./previewDependencyLayerStore.js";
import { trustedDependencyLayerMounts } from "./trustedDependencyLayerMount.js";
import { trustedPrismaNativeToolCommand } from "./trustedBuildOperations.js";
import { standalonePrismaClientCommands, runStandalonePrismaClientGeneration } from "./standalonePrismaClientGeneration.js";
import { registeredStarterDependencyLayer, mediaPreviewDependencyKey } from "./registeredStarterDependencyLayer.js";
import { captureTanstackStartupEvidence } from "./tanstackPreviewStartupDiagnostics.js";
import { StandaloneDatabasePreviewUnavailable, trackStandaloneDatabasePreview, forgetStandaloneDatabasePreview } from "./standaloneDatabasePreviewBinding.js";
import { attachStandaloneDatabaseSandbox, type StandaloneDatabaseSandbox } from "./standaloneDatabaseSandbox.js";

export function tanstackPreviewDependencyKey(
  ownerKey: string,
  request: ProductionBuildJobRequestV1,
  identity: TanstackPreviewIdentity,
  resourceContext: TrustedBuildResourceContext = "tanstack-preview-install",
) {
  const installOptions = buildProductionBuildContainerOptions({
    workspaceDir: "/dependency-identity",
    command: TANSTACK_PREVIEW_INSTALL_COMMAND,
    step: "install",
    resourceContext,
  });
  const nativeTool = trustedPrismaNativeToolCommand(request, "prepare");
  const installPolicyFingerprint = createHash("sha256").update(JSON.stringify([
    "tanstack-preview-install-policy-v1",
    "linux-container",
    process.arch,
    installOptions.Cmd,
    installOptions.WorkingDir,
    installOptions.User,
    installOptions.Env,
    installOptions.HostConfig.NetworkMode,
    installOptions.HostConfig.ReadonlyRootfs,
    installOptions.HostConfig.CapDrop,
    installOptions.HostConfig.SecurityOpt,
    // Only Prisma dependency identities change; ordinary Vite layers stay warm.
    ...(nativeTool ? [nativeTool] : []),
  ])).digest("hex");
  return previewDependencyLayerKey({
    actorKey: ownerKey,
    projectId: request.buildProjectId,
    dependencyFingerprint: identity.dependencyFingerprint,
    command: TANSTACK_PREVIEW_INSTALL_COMMAND,
    imageId: identity.runtimeImageId,
    installPolicyFingerprint,
  });
}

/** Start the exact owner/project dependency verification while its private
 * workspace is materialized. Every acquisition remains fully verified.
 * A failed workspace must return a late-arriving lease, including when lookup
 * finishes after the failure. No install or container starts from this task. */
export function beginTanstackPreviewDependencyLookup(
  store: Pick<PreviewDependencyLayerStore, "lookup">, key: string,
) {
  const settled = Promise.resolve().then(() => store.lookup(key)).then(
    value => ({ ok: true as const, value }),
    error => ({ ok: false as const, error }),
  );
  let consumed = false;
  return {
    async take(): Promise<DependencyLayerLookup> {
      if (consumed) throw new Error("Dependency lookup already consumed.");
      consumed = true;
      const result = await settled;
      if (!result.ok) throw result.error;
      return result.value;
    },
    async discard(): Promise<void> {
      if (consumed) return;
      consumed = true;
      const result = await settled;
      if (result.ok) result.value.lease?.release();
    },
  };
}

/** One authorized dependency decision. A hit never calls install; a miss
 * keeps the caller's private tree and publishes only a detached verified copy. */
export async function prepareTanstackPreviewDependencies(input: Readonly<{
  store: PreviewDependencyLayerStore;
  key: string;
  workspaceDir: string;
  beforePrivateInstall?: () => Promise<void>;
  install: () => Promise<void>;
  telemetry?: PreviewOperationTelemetry;
  lookup?: () => Promise<DependencyLayerLookup>;
  publishDetached?: boolean;
  /** Release-capable builds compile against the same newly verified tree. */
  pinPublishedForRuntime?: boolean;
  /** Only registry-owned package/lock exist in this workspace. Add private
   * source after the cache boundary, never before shared publication. */
  registeredSource?: Pick<Parameters<typeof completeRegisteredStarterWorkspace>[0], "files" | "trustedFiles">;
}>): Promise<Readonly<{ mode: "hit" | "private-install"; lease: DependencyLayerLease | null }>> {
  const cached = await (input.lookup ? input.lookup() : input.store.lookup(input.key));
  if (cached.lease) {
    try {
      if(input.registeredSource)await completeRegisteredStarterWorkspace({
        workspaceDir:input.workspaceDir,...input.registeredSource,mountedDependencies:true,beforeSource:async()=>{},
      });
      input.telemetry?.skipped("dependency_install", "cache_hit");
      return { mode: "hit", lease: cached.lease };
    } catch (error) {
      cached.lease.release();
      throw error;
    }
  }
  // Quota denial must never be timed or classified as a package install.
  await input.beforePrivateInstall?.();
  const endDependency = input.telemetry?.begin("dependency_install");
  const endInstallMetric = previewObservability.beginDependencyInstall();
  try {
    await input.install();
    endDependency?.("ok");
    endInstallMetric("ok");
  } catch (error) {
    endDependency?.("error");
    endInstallMetric("error");
    throw error;
  }
  let lease:DependencyLayerLease|null=null;
  const publish=async()=>{
    if(input.pinPublishedForRuntime)lease=await input.store.publish(input.key,input.workspaceDir);
    else if(input.publishDetached){
      const staged=await input.store.stageForPublication(input.key,input.workspaceDir);
      if(input.registeredSource)void staged.completion.then(outcome=>{
        console.info("RUNNER registered starter dependency layer",{mode:outcome==="published"?"published":"private-fallback"});
      });
    }
    else (await input.store.publish(input.key,input.workspaceDir))?.release();
  };
  try {
    if(input.registeredSource)await completeRegisteredStarterWorkspace({
      workspaceDir:input.workspaceDir,...input.registeredSource,beforeSource:publish,
    });
    else await publish();
    return {mode:"private-install",lease};
  } catch(error) {
    // A source write failure occurs before any compiler can mount the lease.
    (lease as DependencyLayerLease|null)?.release();
    throw error;
  }
}

/** Internal-only SSR driver. Not registered as a customer preview route.
 * Upstream must own the shared preview-admission lease, owner authorization,
 * source-version check, and source/manifest dependency authorization.
 * In particular, package-manifest approval must not be inferred from these
 * structural checks; do not expose this driver directly to HTTP. */
export function makeTanstackPreviewDockerDriver(
  ownerKey: string,
  request: ProductionBuildJobRequestV1,
  basePath: string,
  identity: TanstackPreviewIdentity,
  telemetry?: PreviewOperationTelemetry,
  dependencyStore: PreviewDependencyLayerStore = previewDependencyLayerStore,
  diagnosticCorrelation?: Readonly<{operation:string;preview:string}>,
  hmrOptions: Readonly<{
    mode: "immutable" | "development";
    websocketGatewayReady: boolean;
  }> = {mode:"immutable",websocketGatewayReady:false},
  /** Private future control-plane handoff, never derived from request fields. */
  databaseBindingFactory?: () => Promise<StandaloneDatabaseSandbox>,
  beforePrivateInstall?: () => Promise<void>,
): TanstackPreviewDriver {
  if (!ownerKey) throw new Error("TanStack preview owner identity required.");
  if(databaseBindingFactory && (hmrOptions.mode!=="development" || env.workspaceFilesystemPolicy!=="shared-group-v1"))throw new Error("Standalone database preview admission refused.");
  if (diagnosticCorrelation &&
      (!/^[a-f0-9]{16}$/.test(diagnosticCorrelation.operation) ||
       !/^[a-f0-9]{16}$/.test(diagnosticCorrelation.preview))) {
    throw new Error("Invalid preview diagnostic correlation.");
  }
  assertTanstackWorkerBuildRequest(request);
  // Database-bearing source requires the reviewed offline Prisma preparation.
  const clientGeneration = databaseBindingFactory ? standalonePrismaClientCommands(request) : null;
  if(databaseBindingFactory&&!clientGeneration)throw Error("APP_DATABASE_CLIENT_GENERATION_DENIED");
  const hmrEnabled = shouldActivateTanstackPreviewHmr({
    mode:hmrOptions.mode,
    featureEnabled:true,
    websocketGatewayReady:hmrOptions.websocketGatewayReady,
  });
  assertTanstackPreviewHmrSourceCompatible(request, hmrEnabled);
  // Validate before preparing a workspace or invoking Docker.
  const command = tanstackPreviewDevCommand(identity.toolchain);
  const nativeHost=hmrOptions.mode==="development"
    ?tanstackNativePreviewAllowedHost(request.buildProjectId,process.env.ZOEBUILD_APPLICATION_PREVIEW_DOMAIN)
    :null;
  // Journal identity exists BEFORE a workspace is created. Docker labels make
  // create/start crashes discoverable even between container creation and the
  // next journal fsync. The runner must have a single active pool process.
  const journal = createTanstackRecoveryJournal(env.workspaceRoot);
  const dependencyKey = tanstackPreviewDependencyKey(ownerKey, request, identity);
  let dependencyLease: DependencyLayerLease | null = null;
  let mountedContainerId: string | null = null;
  let databaseBinding: StandaloneDatabaseSandbox | null = null;
  let databaseReady = false;
  async function closeDatabaseBinding(){
    if(databaseBinding){await databaseBinding.close();databaseBinding=null;}
  }
  function releaseDependencyLease() {
    dependencyLease?.release();
    dependencyLease = null;
  }
  async function forgetIfEmpty() {
    if (!journal.current.workspaceDir && !journal.current.containerId)
      await journal.clear();
  }
  async function measuredCleanup(task: () => Promise<void>) {
    const finish = previewObservability.beginCleanup();
    try {
      await task();
      finish("ok");
    } catch (error) {
      finish("error");
      throw error;
    }
  }
  async function removeContainer(id: string) {
    await previewObservability.measureStartupDetail("transport_retire", () => retireTanstackHttpWorker(id));
    await previewObservability.measureStartupDetail("container_remove", async () => {
      try { await docker.getContainer(id).remove({ force: true }); }
      catch (error) {
        if (!(typeof error === "object" && error !== null &&
            "statusCode" in error && error.statusCode === 404)) throw error;
      }
    });
    await previewObservability.measureStartupDetail("cleanup_journal", async () => {
      await journal.write({ containerId: null });
      await forgetIfEmpty();
    });
  }
  async function removeWorkspace(dir: string) {
    await previewObservability.measureStartupDetail("workspace_reclaim", () => removeTanstackWorkspaceStrict(env.workspaceRoot, dir));
    await previewObservability.measureStartupDetail("cleanup_journal", async () => {
      await journal.write({ workspaceDir: null });
      await forgetIfEmpty();
    });
  }
  async function removePreviewContainer(id: string) {
    // Revoke data access even when Docker teardown fails.
    try { await closeDatabaseBinding(); } finally { await removeContainer(id); forgetStandaloneDatabasePreview(id); }
    if (mountedContainerId === id) mountedContainerId = null;
    releaseDependencyLease();
  }
  async function installWorkspace(workspaceDir: string) {
    try { await ensureWorkspaceWritableForShellUser(workspaceDir); }
    catch { throw new PreviewSetupError("PREVIEW_WORKSPACE_PERMISSIONS","workspace_permissions"); }
    const options = {
      workspaceDir, step:"install" as const, resourceContext:"tanstack-preview-install" as const,
      strictCleanup:true, tanstackRunId:journal.runId,
      onContainerCreated:async (id:string) => journal.write({containerId:id}),
      onContainerRemoved:async () => journal.write({containerId:null}),
      immutableImageId:identity.runtimeImageId,
    };
    try {
      await executeBuildStep({...options,command:TANSTACK_PREVIEW_INSTALL_COMMAND});
      const nativeTool = trustedPrismaNativeToolCommand(request,"prepare");
      if (nativeTool) await executeBuildStep({...options,command:nativeTool});
    } catch(error) {
      if(error instanceof RunnerWorkspaceCapacityError)throw error;
      const code=error instanceof TrustedProductionBuildStepFailure && error.stage==="install"
        ? error.failure==="timeout"?"PREVIEW_DEPENDENCY_INSTALL_TIMEOUT":"PREVIEW_DEPENDENCY_INSTALL_FAILED"
        : "PREVIEW_INSTALL_EXECUTOR_UNAVAILABLE";
      throw new PreviewSetupError(code,"dependency_install");
    }
  }
  async function prepareClient(workspaceDir: string) {
    telemetry?.enter("client_prepare");
    if (!clientGeneration) return;
    await previewObservability.measureStartupDetail("native_prisma_client_prepare", async () => {
      await ensureWorkspaceWritableForShellUser(workspaceDir);
      await runStandalonePrismaClientGeneration(request, workspaceDir, command => executeBuildStep({
      workspaceDir, command, step: "build", strictCleanup: true, tanstackRunId: journal.runId,
      onContainerCreated: async id => journal.write({containerId:id}),
      onContainerRemoved: async () => journal.write({containerId:null}),
      immutableImageId: identity.runtimeImageId,
      ...(dependencyLease ? {dependencyLease} : {}),
      }),dependencyLease ? {ownerKey,imageId:identity.runtimeImageId,lease:dependencyLease} : undefined);
    });
  }
  return {
    async prepare(onPhase) {
      telemetry?.enter("recovery_journal");
      onPhase?.("recovery_journal");
      await journal.write();
      telemetry?.enter("dependency_lookup");
      // Only the native development path overlaps the existing independent
      // read-only lookup. Capacity and authority have already been admitted.
      let starterMiss: Awaited<ReturnType<typeof registeredStarterDependencyLayer>> = null;
      let privateLookupDone = false;
      try {
        if (hmrOptions.mode === "development") {
          const starter = request.binaryFiles?.length ? null : await registeredStarterDependencyLayer(request, identity);
          if (request.binaryFiles?.length) {
            const key=await mediaPreviewDependencyKey(request,identity);
            if(key){
              dependencyLease=(await dependencyStore.lookup(key)).lease;
              if(dependencyLease){
                privateLookupDone=true;
                console.info("RUNNER registered starter dependency layer",{mode:"hit",media:true});
              }
            }
          } else if (starter) {
            // A release profile is preferred so opening an existing approved
            // application can warm the shared compiler layer without AI calls.
            // Preserve private-first behavior for the original frontend starter.
            if(!starter.releaseProfile){
              dependencyLease=(await dependencyStore.lookup(dependencyKey)).lease;
              privateLookupDone=true;
            }
            if(!dependencyLease){
              const publicLookup=await dependencyStore.lookup(starter.key);
              dependencyLease=publicLookup.lease;
              if(publicLookup.outcome==="miss"&&!dependencyLease){
                normalizeWorkspaceEntries([...request.files],{dropRunnerManaged:true});
                starterMiss=starter;
              }
              if(dependencyLease)console.info("RUNNER registered starter dependency layer",{mode:"hit"});
              if(!dependencyLease&&!starterMiss&&!privateLookupDone){
                dependencyLease=(await dependencyStore.lookup(dependencyKey)).lease;
              }
              privateLookupDone=true;
            }
          }
        }
      } catch (error) {
        releaseDependencyLease();
        await journal.clear();
        throw error;
      }
      const pendingLookup = hmrOptions.mode === "development" && !privateLookupDone
        ? beginTanstackPreviewDependencyLookup(dependencyStore, dependencyKey) : null;
      let workspaceDir: string | null = null;
      const endWorkspace = telemetry?.begin("workspace_create");
      try {
        onPhase?.("workspace");
        // The cold public lane writes ONLY the registry manifest and proven
        // lock before installing. Project source is materialized only after the
        // cache publisher releases its source boundary, before preview code executes.
        workspaceDir = await createWorkspace(starterMiss ? starterMiss.files : [...request.files, ...(request.binaryFiles ?? [])], {
          sourcePolicy:"zoebuild-build",
          onWorkspaceAllocated: async (allocated) => {
            // Durable identity precedes creation; even an in-flight write or
            // failed rollback leaves a precise recovery record.
            await journal.write({ workspaceDir: allocated });
            workspaceDir = allocated;
          },
        });
        endWorkspace?.("ok");
      } catch (error) {
        endWorkspace?.("error");
        await pendingLookup?.discard();
        releaseDependencyLease();
        if (workspaceDir) {
          const orphan = workspaceDir;
          try { await measuredCleanup(() => removeWorkspace(orphan)); }
          catch {
            throw new TanstackPreviewCleanupError(
              { containerId: null, workspaceDir: orphan },
              () => removeWorkspace(orphan), error);
          }
        } else {
          await journal.clear();
        }
        throw error;
      }
      // Capture a stable non-null identity for deferred recovery closures.
      const preparedWorkspaceDir = workspaceDir;
      if (!preparedWorkspaceDir) {
        await pendingLookup?.discard();
        releaseDependencyLease();
        throw new Error("TanStack workspace allocation was not recorded.");
      }
      try {
        telemetry?.enter("dependencies");
        onPhase?.("dependencies");
        if (dependencyLease) {
          telemetry?.skipped("dependency_install", "cache_hit");
          await prepareClient(preparedWorkspaceDir);
          return preparedWorkspaceDir;
        }
        if (starterMiss) {
          // The same preparation helper now owns both the Worker and native
          // preview shared-install boundary, including a concurrent cache hit.
          const prepared=await prepareTanstackPreviewDependencies({
            store:dependencyStore,key:starterMiss.key,workspaceDir:preparedWorkspaceDir,
            telemetry,publishDetached:true,
            registeredSource:{files:[...request.files],trustedFiles:starterMiss.files},
            beforePrivateInstall, install:()=>installWorkspace(preparedWorkspaceDir),
          });
          dependencyLease=prepared.lease;
          if(prepared.mode==="hit")console.info("RUNNER registered starter dependency layer",{mode:"hit"});
          await prepareClient(preparedWorkspaceDir);
          return preparedWorkspaceDir;
        }
        const dependencies = await prepareTanstackPreviewDependencies({
          store: dependencyStore,
          key: dependencyKey,
          workspaceDir: preparedWorkspaceDir,
          telemetry,
          publishDetached: hmrOptions.mode === "development",
          ...(pendingLookup ? {lookup: () => pendingLookup.take()} : {}),
          beforePrivateInstall, install: () => installWorkspace(preparedWorkspaceDir),
        });
        dependencyLease = dependencies.lease;
        await prepareClient(preparedWorkspaceDir);
        return preparedWorkspaceDir;
      } catch (error) {
        await pendingLookup?.discard();
        // A generation container can hold the cached readonly dependency
        // mount. Retain the lease until strict teardown confirms removal.
        const recover = async () => {
          const id = journal.current.containerId;
          if (id) await removeContainer(id);
          releaseDependencyLease();
          await removeWorkspace(preparedWorkspaceDir);
        };
        try { await measuredCleanup(recover); }
        catch {
          throw new TanstackPreviewCleanupError(
            { containerId: journal.current.containerId, workspaceDir: journal.current.workspaceDir },
            recover, error);
        }
        throw error;
      }
    },
    async launch(workspaceDir) {
      telemetry?.enter("media_verify");
      let endLaunch:ReturnType<PreviewOperationTelemetry["begin"]>|undefined;
      try {
        await verifyPublicMedia(request,workspaceDir);
        endLaunch=telemetry?.begin("container_launch");
        const base = buildProductionBuildContainerOptions({ workspaceDir,
          command, step: "build" });
        const options = {
          ...base,
          Image: identity.runtimeImageId,
          Env: [
            ...base.Env,
            TANSTACK_PREVIEW_OFFLINE_ENV,
            ...(nativeHost?[`__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=${nativeHost}`]:[]),
            ...(hmrEnabled ? [TANSTACK_PREVIEW_HMR_SANDBOX_ENV] : []),
          ],
          Labels: { ...base.Labels, "com.zoeskoul.runner.purpose": "tanstack-start-preview",
            "com.zoeskoul.runner.tanstack-run": journal.runId,
            "com.zoeskoul.runner.toolchain": identity.toolchain ?? "vite",
            "com.zoeskoul.runner.toolchain-version": identity.toolchainVersion ?? "lockfile",
            ...(diagnosticCorrelation ? {
              "com.zoeskoul.runner.operation-correlation": diagnosticCorrelation.operation,
              "com.zoeskoul.runner.preview-correlation": diagnosticCorrelation.preview,
            } : {}),
          },
          HostConfig: {
            ...base.HostConfig,
            NetworkMode: "none",
            ...trustedDependencyLayerMounts({user:base.User, binds:base.HostConfig.Binds,
              tmpfs:base.HostConfig.Tmpfs, lease:dependencyLease}),
          },
        };
        assertTanstackSandboxOptions(options,hmrEnabled,identity.toolchain);
        if(databaseBindingFactory)databaseBinding=await databaseBindingFactory();
        const boundOptions=databaseBinding?await attachStandaloneDatabaseSandbox(options,databaseBinding,"runtime",{ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,environment:"development"}):options;
        const container = await docker.createContainer(boundOptions);
        mountedContainerId = dependencyLease ? container.id : null;
        try {
          await journal.write({ containerId: container.id });
          if(databaseBinding)trackStandaloneDatabasePreview(container.id,databaseBinding);
          await container.start();
          endLaunch?.("ok");
          return container.id;
        } catch (error) {
          try { await measuredCleanup(() => removePreviewContainer(container.id)); }
          catch {
            throw new TanstackPreviewCleanupError(
              { containerId: container.id, workspaceDir: null },
              () => removePreviewContainer(container.id), error);
          }
          throw error;
        }
      } catch (error) {
        endLaunch?.("error");
        if(databaseBinding)await closeDatabaseBinding();
        if (!mountedContainerId) releaseDependencyLease();
        throw error;
      }
    },
    // A TCP listener is not application readiness. Reuse the existing
    // isolated transport and lifecycle deadline before the full DB/SSR probe.
    ...(nativeHost ? {probeListener: probeTanstackListenerInsideSandbox} : {}),
    async probe(containerId, readinessBudgetMs) {
      if(nativeHost) {
        const deadline=readinessBudgetMs===undefined?undefined:performance.now()+readinessBudgetMs;
        const requireDatabaseAvailable=()=>{
          if(databaseBinding&&(!databaseBinding.isOpen()||databaseBinding.isAvailable?.()===false)){
            databaseReady=false;
            throw new StandaloneDatabasePreviewUnavailable();
          }
        };
        requireDatabaseAvailable();
        if(databaseBinding&&!databaseReady){
          await previewObservability.measureStartupDetail("native_database_readiness", async () => {
            databaseReady=await probeStandaloneDatabaseInsideSandbox(containerId,readinessBudgetMs);
            if(!databaseReady)throw new StandaloneDatabasePreviewUnavailable();
          });
        }
        requireDatabaseAvailable();
        const response=await probeNativeApplicationReadiness(containerId,nativeHost,deadline===undefined?undefined:Math.max(1,Math.floor(deadline-performance.now())));
        requireDatabaseAvailable();
        return response;
      }
      return fetchTanstackHttpInsideSandbox(containerId, {
        method: "GET", path: basePath, headers: { accept: "text/html" }, bodyBase64: "",
      },{purpose:"readiness",readinessBudgetMs});
    },
    diagnose: async id => captureTanstackStartupEvidence(docker.getContainer(id)),
    destroy: removePreviewContainer,
    cleanup: async dir => {
      await closeDatabaseBinding();
      await removeWorkspace(dir);
      // Cancellation or create failure can occur after a cache hit but before
      // Docker owns the mount. A failed container teardown keeps this non-null.
      if (!mountedContainerId) releaseDependencyLease();
    },
    now: () => performance.now(),
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  };
}
