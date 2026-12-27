import {isWorkingPreviewCursor, previewHeadSupersedes} from "@zoeskoul/build-executor-contracts";
import {reserveWorkspaceRootCapacity} from "../workspace/workspacePolicy.js";
import {reportPreviewStorage} from "./tanstackSavedSourceAuthorityClient.js";
import {PreviewSetupError,storageStep} from "./previewSetupError.js";
import {measurePreviewWorkspace,previewWriteBudget,reservePrivateInstall} from "./previewWorkspaceStorage.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { ZOEBUILD_PREVIEW_RETENTION } from "@zoeskoul/build-executor-contracts";
import { assertZoebuildPreviewAdmissionOpen } from "./zoebuildPreviewAdmission.js";
import { env } from "../../lib/env.js";
import { trustedTanstackDevelopmentWorkspaces } from "./tanstackDevelopmentWorkspaceStore.js";
import { trustedTanstackDevelopmentSources } from "./tanstackDevelopmentSourceStore.js";
import type { ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { makeStandaloneDatabasePreviewBindingFactory, standaloneDatabasePreviewAvailability, standaloneDatabasePreviewIsLive, standaloneDatabaseSourceRequiresBinding, StandaloneDatabasePreviewUnavailable } from "./standaloneDatabasePreviewBinding.js";
import { makeTanstackPreviewDockerDriver } from "./tanstackPreviewDockerDriver.js";
import { startIsolatedTanstackPreview, stopIsolatedTanstackPreview, TanstackPreviewCleanupError,
  type TanstackPreviewDriver, type TanstackPreviewStartPhase } from "./tanstackPreviewLifecycle.js";
import { normalizeTanstackPreviewHttpRequest } from "./tanstackPreviewHttpBoundary.js";
import { isTanstackSsrReady, tanstackInternalPreviewPath, tanstackNativePreviewAllowedHost } from "./tanstackPreviewRuntimePolicy.js";
import { probeNativeApplicationReadiness } from "./tanstackNativeApplicationReadiness.js";
import { sharedFullStackPreviews, type FullStackPreviewLease } from "./sharedPreviewRegistry.js";
import { sharedPreviewStartCoordinator, sharedPreviewProjectDrains } from "./sharedPreviewRuntimeState.js";
import { assertTanstackPreviewOwnerCapacity, tanstackPreviewOwnerAtLimit, previewCapacityWaitQueue, reserveTanstackPreviewCapacity, reclaimTanstackPreviewCapacity, TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS, TANSTACK_PREVIEW_HARD_LIFETIME_MS } from "./tanstackPreviewCapacity.js";
import { fetchTanstackHttpInsideSandbox, probeStandaloneDatabaseInsideSandbox } from "./tanstackPreviewDockerTransport.js";
import { previewObservability, type PreviewOperationTelemetry } from "./previewObservability.js";
import type { TanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";

/** Internal authenticated route integration. The caller MUST verify
 * owner + source version + canonical registered manifest and signed dependency
 * approval BEFORE the driver is allowed to execute customer-controlled code.
 * Authority is mandatory and may not be replaced with prompt/model claims. */
type AdmittedPreviewStartInput = Readonly<{
  ownerKey: string;
  request: ProductionBuildJobRequestV1;
  identity: TanstackPreviewIdentity;
  authorize: (ownerKey: string, request: ProductionBuildJobRequestV1) => Promise<void>;
  signal?: AbortSignal;
  onPhase?: (phase: TanstackPreviewStartPhase) => void;
  telemetry?: PreviewOperationTelemetry;
  operationCorrelation?: string;
  driverFactory?: (request: ProductionBuildJobRequestV1, basePath: string) => TanstackPreviewDriver;
}>;

/** One exact-lease health/authority path for queued and already-ready reattachment.
 * The outside-queue caller never allocates, closes, or changes a revision. */
function exactDevelopmentLease(input:AdmittedPreviewStartInput,lease:FullStackPreviewLease) {
  return lease.mode==="development" && lease.ownerKey===input.ownerKey &&
    lease.buildProjectId===input.request.buildProjectId &&
    lease.sourceVersion===input.request.sourceVersion &&
    lease.identity.fingerprint===input.identity.fingerprint &&
    lease.identity.sourceFingerprint===input.identity.sourceFingerprint &&
    lease.identity.dependencyFingerprint===input.identity.dependencyFingerprint &&
    lease.identity.runtimeImageId===input.identity.runtimeImageId &&
    Date.now()>=lease.createdAt && Date.now()-lease.createdAt<TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS &&
    !lease.basePath.startsWith("/quarantined/");
}

async function reattachExactDevelopmentLease(input:AdmittedPreviewStartInput,prior:FullStackPreviewLease,outsideQueue:boolean) {
  const {ownerKey,request}=input;
  // Preserve the existing suspended-binding guard even at hard expiry.
  const recoveringBinding=()=>prior.sourceVersion===request.sourceVersion &&
    prior.identity.fingerprint===input.identity.fingerprint &&
    standaloneDatabasePreviewAvailability(prior.containerId)==="suspended";
  if(recoveringBinding())throw new StandaloneDatabasePreviewUnavailable();
  if(!exactDevelopmentLease(input,prior))return null;
  const endHealth=input.telemetry?.begin("reuse_health_check");
  const reusable=await sharedFullStackPreviews.claimDevelopmentReusable({
    ownerKey,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
    identity:input.identity,maxLifetimeMs:TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS,healthCheck:checkLeaseHealth,
  });
  endHealth?.(reusable?"ok":"error");
  if(!reusable&&recoveringBinding())throw new StandaloneDatabasePreviewUnavailable();
  if(!reusable || !trustedTanstackDevelopmentSources.resolve(reusable) ||
      !trustedTanstackDevelopmentWorkspaces.resolve(reusable))return null;
  await input.authorize(ownerKey,request);
  if(input.signal?.aborted)throw Error("Preview cancelled.");
  assertZoebuildPreviewAdmissionOpen();
  sharedFullStackPreviews.assertProjectNotUserPaused(ownerKey,request.buildProjectId);
  if(outsideQueue && sharedFullStackPreviews.stateForProject(ownerKey,request.buildProjectId)!=="ready")
    throw Error("Development reattachment identity changed.");
  const current=sharedFullStackPreviews.assertDevelopmentReadOpen({
    previewId:reusable.id,ownerKey,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
  });
  const source=trustedTanstackDevelopmentSources.resolve(current);
  if(!exactDevelopmentLease(input,current) || current.containerId!==reusable.containerId ||
      !source || !trustedTanstackDevelopmentWorkspaces.resolve(current))
    throw Error("Development reattachment identity changed.");
  if(standaloneDatabasePreviewAvailability(current.containerId)==="suspended")
    throw new StandaloneDatabasePreviewUnavailable();
  if(!standaloneDatabasePreviewIsLive(current.containerId,standaloneDatabaseSourceRequiresBinding(source)))
    throw Error("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");
  return {previewId:current.id,buildProjectId:request.buildProjectId,
    sourceVersion:current.sourceVersion,port:5173 as const,basePath:current.basePath};
}

/** Fast, metadata-only promotion of an already rendered working checkpoint.
 * The saved request is independently attested, not derived from the working
 * cursor. The exact source identity includes all materialized binary bytes.
 * Any source/dependency/runtime mismatch uses the existing restart path.
 * Database-bound runtimes are intentionally excluded: their private binding
 * has its own revision authority. */
async function tryPromoteIdenticalWorkingLease(input:AdmittedPreviewStartInput,prior:FullStackPreviewLease){
  const {ownerKey,request,identity}=input;
  const eligible=(lease:FullStackPreviewLease)=>lease.mode==="development"&&
    lease.ownerKey===ownerKey&&lease.buildProjectId===request.buildProjectId&&
    isWorkingPreviewCursor(lease.sourceVersion)&&Number.isSafeInteger(request.sourceVersion)&&
    request.sourceVersion>=1&&request.sourceVersion<lease.sourceVersion&&!isWorkingPreviewCursor(request.sourceVersion)&&
    lease.identity.fingerprint===identity.fingerprint&&lease.identity.sourceFingerprint===identity.sourceFingerprint&&
    lease.identity.dependencyFingerprint===identity.dependencyFingerprint&&lease.identity.runtimeImageId===identity.runtimeImageId&&
    lease.identity.toolchain===identity.toolchain&&lease.identity.toolchainVersion===identity.toolchainVersion&&
    Date.now()>=lease.createdAt&&Date.now()-lease.createdAt<TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS&&
    !lease.basePath.startsWith("/quarantined/")&&standaloneDatabasePreviewAvailability(lease.containerId)==="unbound";
  if(!eligible(prior)||standaloneDatabaseSourceRequiresBinding(request))return null;
  let quarantine=false;
  try{
    return await sharedFullStackPreviews.withDevelopmentUpdate(prior.id,async initial=>{
      if(!eligible(initial)||initial.sourceVersion!==prior.sourceVersion)return null;
      const previous=trustedTanstackDevelopmentSources.resolve(initial);
      if(!previous||standaloneDatabaseSourceRequiresBinding(previous)||
          !trustedTanstackDevelopmentWorkspaces.resolve(initial))return null;
      const endHealth=input.telemetry?.begin("reuse_health_check");
      const healthy=await sharedFullStackPreviews.checkLive(initial.id,checkLeaseHealth);
      endHealth?.(healthy?"ok":"error");
      if(!healthy)return null;
      await input.authorize(ownerKey,request);
      if(input.signal?.aborted)throw Error("Preview cancelled.");
      assertZoebuildPreviewAdmissionOpen();
      sharedFullStackPreviews.assertProjectNotUserPaused(ownerKey,request.buildProjectId);
      const current=sharedFullStackPreviews.assertDevelopmentUpdateOpen(initial.id,initial.sourceVersion,initial.identity.fingerprint);
      if(!eligible(current)||!trustedTanstackDevelopmentSources.resolve(current)||!trustedTanstackDevelopmentWorkspaces.resolve(current))return null;
      // No await between the two private stores. HTTP/HMR reads remain fenced
      // by the update slot. On an inconsistent publication, quarantine rather
      // than expose a half-promoted lease or fall back to an unsafe snapshot.
      try{
        const promoted=sharedFullStackPreviews.promoteIdenticalWorkingDevelopment(current.id,{
          expectedVersion:current.sourceVersion,expectedFingerprint:current.identity.fingerprint,
          nextVersion:request.sourceVersion,nextIdentity:identity,
        });
        trustedTanstackDevelopmentSources.promoteAfterCommittedWorkingLease(current,promoted,request);
        if(!trustedTanstackDevelopmentSources.resolve(promoted)||!trustedTanstackDevelopmentWorkspaces.resolve(promoted))
          throw Error("Working preview promotion publication failed.");
        previewObservability.recordLeaseReuse();
        console.info("[ZOE-PREVIEW-PROMOTION]",JSON.stringify({from:current.sourceVersion,to:promoted.sourceVersion,retained:true,toolchain:identity.toolchain??"vite"}));
        return {previewId:promoted.id,buildProjectId:request.buildProjectId,
          sourceVersion:promoted.sourceVersion,port:5173 as const,basePath:promoted.basePath};
      }catch(error){quarantine=true;sharedFullStackPreviews.quarantineDevelopmentUpdate(current.id);throw error;}
    });
  }finally{
    if(quarantine)await sharedFullStackPreviews.close(prior.id).catch(()=>undefined);
  }
}

/** A healthy existing lease need not queue behind another project's cold start.
 * Use the existing drain gate and health single-flight; never reserve capacity
 * or perform destructive recovery here. Any miss re-enters the canonical queue. */
async function tryDevelopmentReattachOutsideQueue(input:AdmittedPreviewStartInput) {
  const {ownerKey,request}=input;
  if(sharedFullStackPreviews.stateForProject(ownerKey,request.buildProjectId)!=="ready")return null;
  const prior=sharedFullStackPreviews.list().find(lease=>exactDevelopmentLease(input,lease));
  if(!prior)return null;
  const finishStart=sharedPreviewProjectDrains.beginStart(ownerKey,request.buildProjectId);
  try {
    if(input.signal?.aborted)throw Error("Preview cancelled.");
    assertZoebuildPreviewAdmissionOpen();
    const endAuthorization=input.telemetry?.begin("runner_authorization");
    try {await input.authorize(ownerKey,request);endAuthorization?.("ok");}
    catch(error){endAuthorization?.("error");throw error;}
    if(input.signal?.aborted)throw Error("Preview cancelled.");
    if(sharedFullStackPreviews.stateForProject(ownerKey,request.buildProjectId)!=="ready")return null;
    const reused=await reattachExactDevelopmentLease(input,prior,true);
    if(reused)input.telemetry?.skipped("queue_wait","cache_hit");
    return reused;
  } finally {finishStart();}
}

async function startAdmittedPreviewWithMode(
  input: AdmittedPreviewStartInput, mode: "immutable" | "development",
) {
  if (!input.ownerKey || input.request.stackId !== "tanstack-start-v1" ||
      input.request.templateId !== "tanstack-start-v1" || input.request.operation !== "production-build")
    throw new Error("Invalid TanStack preview identity.");
  if (input.operationCorrelation !== undefined && !/^[a-f0-9]{16}$/.test(input.operationCorrelation))
    throw new Error("Invalid preview diagnostic correlation.");
  if (typeof input.authorize !== "function") throw new Error("Preview authorization required.");
  assertZoebuildPreviewAdmissionOpen();
  const {request,ownerKey} = input;
  sharedFullStackPreviews.assertProjectNotUserPaused(ownerKey,request.buildProjectId);
  if(mode==="development") {
    const reused=await tryDevelopmentReattachOutsideQueue(input);
    if(reused){previewCapacityWaitQueue.forget(ownerKey,request.buildProjectId);return reused;}
  }
  // Owner-limit denial must not get masked by a full or timed-out startup
  // queue. Reauthorize before rejecting; the final reservation repeats this
  // check atomically after teardown and expiry reconciliation. Same-project
  // reuse/replacement (including a start in flight) remains canonical.
  const newProject=()=>sharedFullStackPreviews.stateForProject(ownerKey,request.buildProjectId)==="idle";
  if(newProject() && tanstackPreviewOwnerAtLimit(ownerKey,true)) {
    await input.authorize(ownerKey,request);
    if(input.signal?.aborted)throw Error("Preview cancelled.");
    assertZoebuildPreviewAdmissionOpen();
    if(newProject() && tanstackPreviewOwnerAtLimit(ownerKey,true))assertTanstackPreviewOwnerCapacity(ownerKey,request.buildProjectId);
  }
  const endQueue = input.telemetry?.begin("queue_wait");
  try { return await sharedPreviewStartCoordinator.run(async () => {
    // A queued admission may have waited while the operator closed the gate.
    assertZoebuildPreviewAdmissionOpen();
    endQueue?.("ok");
    const endStart = sharedPreviewProjectDrains.beginStart(ownerKey,request.buildProjectId);
    let endLifecycleStart:()=>void=()=>{};
    try {
      endLifecycleStart=sharedFullStackPreviews.beginProjectStart(
        ownerKey,request.buildProjectId);
      if (input.signal?.aborted) throw new Error("Preview cancelled.");
      const endAuthorization = input.telemetry?.begin("runner_authorization");
      try {
        await input.authorize(ownerKey,request);
        endAuthorization?.("ok");
      } catch (error) {
        endAuthorization?.("error");
        throw error;
      }
      if (input.signal?.aborted) throw new Error("Preview cancelled.");
      // Browser refresh and Code/Preview remount attach to an existing healthy
      // lease only for the exact saved source and actor. A non-reusable lease
      // is replaced below under the same serialized, reauthorized transition;
      // replacement never requires two containers for one project.
      if (mode === "development") {
        let prior = sharedFullStackPreviews.list().find(candidate =>
          candidate.mode === "development" && candidate.ownerKey === ownerKey &&
          candidate.buildProjectId === request.buildProjectId);
        if (prior) {
          if(sharedFullStackPreviews.developmentUpdatePending(prior.id)) {
            input.telemetry?.enter("update_wait");
            await sharedFullStackPreviews.waitForDevelopmentSettled(prior.id);
            await input.authorize(ownerKey,request);
            prior=sharedFullStackPreviews.get(prior.id)??undefined;
          }
          if(prior && previewHeadSupersedes(prior.sourceVersion,request.sourceVersion))
            throw new Error("Preview source is stale.");
          if(prior) {
            const reused=await reattachExactDevelopmentLease(input,prior,false);
            if(reused){previewCapacityWaitQueue.forget(ownerKey,request.buildProjectId);return reused;}
            const promoted=await tryPromoteIdenticalWorkingLease(input,prior);
            if(promoted){previewCapacityWaitQueue.forget(ownerKey,request.buildProjectId);return promoted;}
            // A transient readiness failure while another tab is attached
            // must not immediately retire a valid, exact canonical lease.
            const retained=sharedFullStackPreviews.get(prior.id);
            if(retained && exactDevelopmentLease(input,retained) &&
                trustedTanstackDevelopmentSources.resolve(retained) &&
                trustedTanstackDevelopmentWorkspaces.resolve(retained)) {
              input.telemetry?.enter("reuse_backoff");
              await new Promise<void>(resolve=>setTimeout(resolve,250));
              if(input.signal?.aborted)throw Error("Preview cancelled.");
              assertZoebuildPreviewAdmissionOpen();
              await input.authorize(ownerKey,request);
              const checked=await reattachExactDevelopmentLease(input,retained,false);
              if(checked){previewCapacityWaitQueue.forget(ownerKey,request.buildProjectId);return checked;}
            }
          }
        }
      }
      input.onPhase?.("lease_admission");
      const projectLeases = sharedFullStackPreviews.list().filter(prior =>
        prior.ownerKey === ownerKey && prior.buildProjectId === request.buildProjectId);
      if(projectLeases.some(prior=>previewHeadSupersedes(prior.sourceVersion,request.sourceVersion)))
        throw new Error("Preview source is stale.");
      const closeAfterFreshAuthority=async (leaseId:string) => {
        // An update may begin while authority is being re-read. Loop until the
        // update fence is clear, then publish close intent synchronously before
        // another update can enter. A newer committed revision always wins.
        for(;;) {
          const before=sharedFullStackPreviews.get(leaseId);
          if(!before)return;
          if(before.ownerKey!==ownerKey || before.buildProjectId!==request.buildProjectId)
            throw new Error("Preview ownership changed.");
          if(before.mode==="development" &&
              sharedFullStackPreviews.developmentUpdatePending(leaseId)) {
            input.telemetry?.enter("update_wait");
            await sharedFullStackPreviews.waitForDevelopmentSettled(leaseId);
            continue;
          }
          await input.authorize(ownerKey,request);
          const current=sharedFullStackPreviews.get(leaseId);
          if(!current)return;
          if(current.ownerKey!==ownerKey || current.buildProjectId!==request.buildProjectId)
            throw new Error("Preview ownership changed.");
          if(previewHeadSupersedes(current.sourceVersion,request.sourceVersion))
            throw new Error("Preview source is stale.");
          if(current.mode==="development" &&
              sharedFullStackPreviews.developmentUpdatePending(leaseId))continue;
          input.telemetry?.enter("prior_retirement");
          await sharedFullStackPreviews.close(leaseId);
          return;
        }
      };
      if (mode === "development") {
        // Source/runtime/dependency changes and revision gaps recover from the
        // newly re-attested saved request. Close the one owner/project lease
        // first so replacement cannot overcommit the project budget.
        if (projectLeases.length) {
          input.telemetry?.enter("prior_retirement");
          await previewObservability.measureStartupDetail("native_prior_lease_retire", async () => {
            for (const prior of projectLeases) await closeAfterFreshAuthority(prior.id);
          });
        }
      } else {
        for (const prior of projectLeases) {
          if (prior.sourceVersion > request.sourceVersion) throw new Error("Preview source is stale.");
          // Immutable fallback is recovery-only. It must never tear down a
          // healthy development session because a browser socket was briefly
          // unavailable. An active incremental update is not a health failure:
          // settle it, reaffirm authority, then probe the committed revision.
          if (prior.mode === "development") {
            if(sharedFullStackPreviews.developmentUpdatePending(prior.id)) {
              input.telemetry?.enter("update_wait");
              await sharedFullStackPreviews.waitForDevelopmentSettled(prior.id);
              await input.authorize(ownerKey,request);
            }
            const current=sharedFullStackPreviews.get(prior.id);
            if(current?.sourceVersion && previewHeadSupersedes(current.sourceVersion,request.sourceVersion))
              throw new Error("Preview source is stale.");
            if(current && await sharedFullStackPreviews.checkLive(current.id,checkLeaseHealth))
              throw new Error("Healthy development preview owns this project lifecycle.");
          }
          await closeAfterFreshAuthority(prior.id);
        }
      }
      input.telemetry?.enter("capacity");
      await reclaimTanstackPreviewCapacity(ownerKey,request.buildProjectId);
      if(input.signal?.aborted)throw Error("Preview cancelled.");
      assertZoebuildPreviewAdmissionOpen();
      input.onPhase?.("capacity");
      const releasePending = reserveTanstackPreviewCapacity(ownerKey,request.buildProjectId,projectLeases.length>0);
      const report:FullStackPreviewLease["reportStorage"]=!input.driverFactory&&process.env.RUNNER_EXECUTION_POOL==="zoebuild"
        ?(measurement,admit)=>reportPreviewStorage(ownerKey,request,measurement,admit):undefined;
      const storageFor=(dir:string|null)=>report?{reportStorage:report,
        ...(dir?{measureStorage:()=>measurePreviewWorkspace(env.workspaceRoot,dir)}:{})}:{};
      let storageHold:Awaited<ReturnType<typeof sharedFullStackPreviews.holdStorage>>|undefined;
      let releaseWorkspace:(()=>void)|undefined;
      let releaseInstall:(()=>void)|undefined;
      let handle: Awaited<ReturnType<typeof startIsolatedTanstackPreview>> | null = null;
      let driver: TanstackPreviewDriver | null = null;
      try {
        // Check owner storage before creating the workspace or installing
        // dependencies. One du reporting unit reserves minimum growth. Resize
        // this same hold to actual private blocks before exposing the lease.
        if(report){
          input.telemetry?.enter("storage_preflight");
          storageHold=await storageStep("workspace_hold",()=>sharedFullStackPreviews.holdStorage(ownerKey,1024,report));
          if(input.signal?.aborted)throw Error("Preview cancelled.");
          assertZoebuildPreviewAdmissionOpen();
        }
        // Mint the capability BEFORE launch, but do not register or expose it
        // until readiness succeeds. This is Vite's trusted per-preview base.
        const previewId = `preview_${randomUUID()}`;
        const previewCorrelation = createHash("sha256").update(previewId).digest("hex").slice(0,16);
        const diagnosticCorrelation = input.operationCorrelation
          ? { operation: input.operationCorrelation, preview: previewCorrelation } : undefined;
        const publicAccessKey = randomBytes(24).toString("base64url");
        const basePath = `/api/build/projects/${encodeURIComponent(request.buildProjectId)}/preview/${previewId}/content/${publicAccessKey}/`;
        input.telemetry?.enter("driver_validation");
        input.onPhase?.("driver_validation");
        const createdDriver = input.driverFactory
          ? input.driverFactory(request, basePath)
          : makeTanstackPreviewDockerDriver(
              ownerKey, request, basePath, input.identity, input.telemetry,
              undefined, diagnosticCorrelation,
              // The public gateway is separately authenticated and the
              // iframe transport must be explicitly approved at deployment.
              // No feature flag changes immutable preview behavior.
              {mode,websocketGatewayReady:mode==="development" &&
                process.env.RUNNER_EXECUTION_POOL==="zoebuild"},
              mode==="development"?makeStandaloneDatabasePreviewBindingFactory({ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,source:request,workspaceRoot:env.workspaceRoot,filesystemPolicy:env.workspaceFilesystemPolicy,sandboxUser:`${env.execUid}:${env.execGid}`}):undefined,
              report?async()=>{releaseInstall=await reservePrivateInstall(env.workspaceRoot);}:undefined,
            );
        driver = createdDriver;
        input.telemetry?.enter("workspace_reservation");
        if(report)releaseWorkspace=await reserveWorkspaceRootCapacity(env.workspaceRoot,previewWriteBudget(request).host);
        handle = await startIsolatedTanstackPreview(createdDriver,{
          signal:input.signal,onPhase:input.onPhase,telemetry:input.telemetry,
          diagnosticCorrelation,
        });
        if (input.signal?.aborted) throw new Error("Preview cancelled.");
        // A long Vite readiness cycle can outlive a saved revision. Before
        // publishing any mutable lease, re-read the authoritative DB source.
        // Failure tears the new sandbox down rather than registering stale code.
        if (mode === "development") {
          await input.authorize(ownerKey, request);
          if (input.signal?.aborted) throw new Error("Preview cancelled.");
        }
        if(mode==="development"&&!standaloneDatabasePreviewIsLive(handle.containerId,standaloneDatabaseSourceRequiresBinding(request)))throw Error("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");
        const createdAt = Date.now();
        const owned = handle;
        if(report){
          await storageStep("workspace_measurement",async()=>{
            input.telemetry?.enter("workspace_measurement");
            const actual=await measurePreviewWorkspace(env.workspaceRoot,owned.workspaceDir);
            // Still non-routable. Reserve exactly the retained private blocks
            // under the same owner lock as uploads and source commits.
            input.telemetry?.enter("storage_admission");
            if(!storageHold)throw Error('PREVIEW_STORAGE_MEASUREMENT_UNAVAILABLE');
            await storageHold.resize(actual);
          });
          if(input.signal?.aborted)throw Error("Preview cancelled.");
        }
        input.telemetry?.enter("registration");
        // Mint the trusted handle only from the ready Docker driver's result.
        // Existing preview operations always select `immutable` and cannot
        // register an update-capable workspace through HTTP request claims.
        if (mode === "development") trustedTanstackDevelopmentWorkspaces.registerFromDriver({
          previewId, ownerKey, buildProjectId:request.buildProjectId,
          containerId:owned.containerId, workspaceRoot:env.workspaceRoot,
          workspaceDir:owned.workspaceDir,
        });
        try {
          if (mode === "development") trustedTanstackDevelopmentSources.registerFromAdmittedStart({
            previewId, ownerKey, buildProjectId:request.buildProjectId,
            containerId:owned.containerId, source:request,
          });
          sharedFullStackPreviews.register({
            ...storageFor(owned.workspaceDir),id:previewId, mode, ownerKey, buildProjectId:request.buildProjectId,
            sourceVersion:request.sourceVersion, identity:input.identity,
            containerId:owned.containerId, basePath, createdAt, lastActivityAt:createdAt,
            close: async () => {
              // A failed stop leaves the handle and registry capacity reserved.
              await stopIsolatedTanstackPreview(createdDriver,owned);
              if (mode === "development") {
                trustedTanstackDevelopmentWorkspaces.revoke(previewId,owned.containerId);
                trustedTanstackDevelopmentSources.revoke(previewId,owned.containerId);
              }
            },
          });
        } catch (error) {
          if (mode === "development") {
            trustedTanstackDevelopmentWorkspaces.revoke(previewId,owned.containerId);
            trustedTanstackDevelopmentSources.revoke(previewId,owned.containerId);
          }
          throw error;
        }
        return {previewId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
          port:5173 as const,basePath};
      } catch (error) {
        input.telemetry?.enter("cleanup");
        if (error instanceof TanstackPreviewCleanupError) {
          // Startup never returned a handle, but Docker/workspace teardown
          // failed. Quarantine a non-routable lease; capacity remains held.
          const id = `preview_${randomUUID()}`;
          const now = Date.now();
          sharedFullStackPreviews.register({
            id, ownerKey, buildProjectId: request.buildProjectId,
            sourceVersion: request.sourceVersion,
            identity: input.identity,
            containerId: error.orphan.containerId ?? "orphan-workspace",
            basePath: `/quarantined/${id}/`,
            createdAt: now - TANSTACK_PREVIEW_HARD_LIFETIME_MS, lastActivityAt: now - ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs,
            ...storageFor(error.orphan.workspaceDir),close: error.recover,
          });
          if(error.cause instanceof PreviewSetupError)throw error.cause;
          throw new Error("Preview failed; sandbox cleanup requires reconciliation.", { cause: error });
        }
        if (handle && driver) {
          try { await stopIsolatedTanstackPreview(driver,handle); }
          catch {
            // A cleanup failure is NOT a free slot: retain it for the shared
            // sweeper to retry, without exposing a successful preview URL.
            const held = handle;
            const controller = driver;
            const id = `preview_${randomUUID()}`;
            const now = Date.now();
            sharedFullStackPreviews.register({
              id, ownerKey, buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,
              identity:input.identity,
              containerId:held.containerId,basePath:`/quarantined/${id}/`,
              createdAt:now-TANSTACK_PREVIEW_HARD_LIFETIME_MS,lastActivityAt:now-ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs,
              ...storageFor(held.workspaceDir),close:()=>stopIsolatedTanstackPreview(controller,held),
            });
            if(error instanceof PreviewSetupError)throw error;
            throw new Error("Preview failed; sandbox cleanup requires reconciliation.",{cause:error});
          }
        }
        throw error;
      } finally {
        releaseInstall?.();
        releaseWorkspace?.();
        releasePending();
        storageHold?.release();
        if(report)input.telemetry?.enter("storage_sync");
        if(report)await sharedFullStackPreviews.syncStorage(ownerKey,report,false)
          .catch(()=>console.warn("PREVIEW_STORAGE_RECONCILE_PENDING"));
      }
    } finally { endLifecycleStart(); endStart(); }
  }, input.signal); }
  catch (error) {
    endQueue?.(input.signal?.aborted ? "cancelled" : "error");
    throw error;
  }
}

/** Existing public operation path. Always creates an immutable preview. */
export function startAdmittedTanstackPreview(input: AdmittedPreviewStartInput) {
  ensureZoebuildDevelopmentLeaseSweeper();
  return startAdmittedPreviewWithMode(input, "immutable");
}

let developmentSweepTimer: ReturnType<typeof setInterval> | null = null;
function ensureZoebuildDevelopmentLeaseSweeper() {
  if (developmentSweepTimer || process.env.RUNNER_EXECUTION_POOL !== "zoebuild") return;
  developmentSweepTimer = setInterval(() => {
    for(const lease of sharedFullStackPreviews.list()){
      if(lease.mode==="development"&&standaloneDatabasePreviewAvailability(lease.containerId)==="retired")
        void sharedFullStackPreviews.close(lease.id).catch(()=>undefined);
    }
    void sharedFullStackPreviews.sweep(Date.now(),
      ZOEBUILD_PREVIEW_RETENTION.immutableIdleMs,TANSTACK_PREVIEW_HARD_LIFETIME_MS,
      TANSTACK_DEVELOPMENT_PREVIEW_HARD_LIFETIME_MS,ZOEBUILD_PREVIEW_RETENTION.developmentIdleMs).catch(() => undefined);
  },ZOEBUILD_PREVIEW_RETENTION.sweepIntervalMs);
  developmentSweepTimer.unref?.();
}

/** Private service startup (Phase 4D), disabled by default in the Runner.
 * The caller must provide DB source attestation and signed-dependency checks.
 * Trusted workspace data comes solely from the Docker driver; these leases
 * remain excluded from the immutable capability and browser proxy routes.
 */
export function startAdmittedTanstackDevelopmentPreview(input: AdmittedPreviewStartInput) {
  ensureZoebuildDevelopmentLeaseSweeper();
  return startAdmittedPreviewWithMode(input, "development");
}

/** Fast path for an already-ready exact lease. It runs before the cold-start
 * coordinator and capacity reservation, but still reauthorizes the signed
 * source and participates in the project-deletion drain gate. */
export async function reuseAdmittedTanstackPreview(input: Readonly<{
  ownerKey: string;
  request: ProductionBuildJobRequestV1;
  identity: TanstackPreviewIdentity;
  authorize: (ownerKey: string, request: ProductionBuildJobRequestV1) => Promise<void>;
  telemetry?: PreviewOperationTelemetry;
}>) {
  if (!input.ownerKey || input.request.stackId !== "tanstack-start-v1" ||
      input.request.templateId !== "tanstack-start-v1" ||
      input.request.operation !== "production-build") {
    throw new Error("Invalid TanStack preview identity.");
  }
  assertZoebuildPreviewAdmissionOpen();
  const finishStart = sharedPreviewProjectDrains.beginStart(
    input.ownerKey,input.request.buildProjectId);
  try {
    const endAuthorization = input.telemetry?.begin("runner_authorization");
    try {
      await input.authorize(input.ownerKey,input.request);
      endAuthorization?.("ok");
    } catch (error) {
      endAuthorization?.("error");
      throw error;
    }
    const endHealth = input.telemetry?.begin("reuse_health_check");
    const lease = await sharedFullStackPreviews.claimReusable({
      ownerKey:input.ownerKey,
      buildProjectId:input.request.buildProjectId,
      sourceVersion:input.request.sourceVersion,
      identity:input.identity,
      maxLifetimeMs:TANSTACK_PREVIEW_HARD_LIFETIME_MS,
      healthCheck:checkLeaseHealth,
    });
    endHealth?.(lease ? "ok" : "error");
    if (!lease) return null;
    return {previewId:lease.id,buildProjectId:lease.buildProjectId,
      sourceVersion:lease.sourceVersion,port:5173 as const,basePath:lease.basePath};
  } finally {
    finishStart();
  }
}

async function checkLeaseHealth(lease: FullStackPreviewLease) {
  if(lease.mode==="development"){
    const source=trustedTanstackDevelopmentSources.resolve(lease);
    if(!source)return false;
    const requiresDatabase=standaloneDatabaseSourceRequiresBinding(source);
    if(!standaloneDatabasePreviewIsLive(lease.containerId,requiresDatabase))return false;
    if(requiresDatabase&&!await probeStandaloneDatabaseInsideSandbox(lease.containerId))return false;
    const host=tanstackNativePreviewAllowedHost(lease.buildProjectId,process.env.ZOEBUILD_APPLICATION_PREVIEW_DOMAIN);
    return isTanstackSsrReady(await probeNativeApplicationReadiness(lease.containerId,host));
  }else if(!standaloneDatabasePreviewIsLive(lease.containerId,false))return false;
  const safe = normalizeTanstackPreviewHttpRequest({
    basePath:lease.basePath,path:lease.basePath,method:"HEAD",headers:{accept:"text/html"},
  });
  const response = await fetchTanstackHttpInsideSandbox(lease.containerId,{
    ...safe,path:tanstackInternalPreviewPath(lease.basePath,safe,lease.identity.toolchain),
  });
  return response.status === 200 &&
    /^text\/html(?:\s*;|\s*$)/i.test(response.headers["content-type"] ?? "");
}

export async function verifyAdmittedTanstackPreviewReady(input: Readonly<{
  ownerKey:string;
  preview:{previewId:string;buildProjectId:string;sourceVersion:number;basePath:string};
}>) {
  const lease = sharedFullStackPreviews.get(input.preview.previewId);
  if (!lease || lease.mode === "development" || lease.ownerKey !== input.ownerKey ||
      lease.buildProjectId !== input.preview.buildProjectId ||
      lease.sourceVersion !== input.preview.sourceVersion ||
      lease.basePath !== input.preview.basePath) return false;
  return sharedFullStackPreviews.checkLive(lease.id,checkLeaseHealth);
}

/** Capability-only fetch, with no platform credentials forwarded to generated
 * code. Source version is tied to the live lease, never browser-provided. */
export async function fetchAdmittedTanstackPreview(input: Readonly<{
  previewId:string; path:string; method:"GET"|"HEAD"|"POST";
  headers?: unknown; bodyBase64?:unknown;
}>) {
  const lease=sharedFullStackPreviews.get(input.previewId);
  if (!lease || lease.mode === "development" ||
      lease.basePath.startsWith("/quarantined/")) throw new Error("Preview not found.");
  if (input.method === "POST") throw new Error("Mutation preview requests require owner-bound authentication, not a bearer preview URL.");
  const safe = normalizeTanstackPreviewHttpRequest({basePath:lease.basePath,
    path:input.path,method:input.method,headers:input.headers,bodyBase64:input.bodyBase64});
  const internalPath=tanstackInternalPreviewPath(lease.basePath,safe,lease.identity.toolchain);
  const response = await fetchTanstackHttpInsideSandbox(lease.containerId,{...safe,path:internalPath});
  sharedFullStackPreviews.touch(input.previewId,Date.now());
  return {sourceVersion:lease.sourceVersion,response};
}

export async function stopAdmittedTanstackPreview(ownerKey:string,previewId:string) {
  const lease=sharedFullStackPreviews.get(previewId);
  if (!lease) throw new Error("Preview not found.");
  if (lease.ownerKey !== ownerKey) throw new Error("Forbidden.");
  await sharedFullStackPreviews.close(previewId);
}

/** Resolve only a live, exact TanStack bearer capability. No owner/session
 * credentials are exposed to a read-only browser preview. */
export function resolveAdmittedTanstackPreviewCapability(input: Readonly<{
  previewId: string; path: string;
}>) {
  const lease = sharedFullStackPreviews.get(input.previewId);
  if (!lease || lease.mode === "development" ||
      lease.basePath.startsWith("/quarantined/")) throw new Error("Preview not found.");
  normalizeTanstackPreviewHttpRequest({
    basePath: lease.basePath, path: input.path, method: "GET",
  });
  sharedFullStackPreviews.touch(lease.id, Date.now());
  return { previewId: lease.id, buildProjectId: lease.buildProjectId, sourceVersion: lease.sourceVersion };
}

/** Authenticated owner transport. Unlike the bearer capability path, this
 * permits POST only when the caller supplies the exact current project/source
 * identity verified by the ZoeBuild control plane. No source version can be
 * obtained from the browser and silently substituted at this boundary. */
export async function fetchOwnedTanstackPreview(input: Readonly<{
  ownerKey: string; previewId: string; buildProjectId: string; sourceVersion: number;
  path: string; method: "GET" | "HEAD" | "POST";
  headers?: unknown; bodyBase64?: unknown;
}>) {
  const lease = sharedFullStackPreviews.get(input.previewId);
  if (!lease || lease.mode === "development" ||
      lease.basePath.startsWith("/quarantined/")) throw new Error("Preview not found.");
  if (!input.ownerKey || lease.ownerKey !== input.ownerKey) throw new Error("Forbidden.");
  if (lease.buildProjectId !== input.buildProjectId ||
      !Number.isSafeInteger(input.sourceVersion) || input.sourceVersion < 1 ||
      lease.sourceVersion !== input.sourceVersion) throw new Error("Preview source is stale.");
  const safe = normalizeTanstackPreviewHttpRequest({
    basePath: lease.basePath, path: input.path, method: input.method,
    headers: input.headers, bodyBase64: input.bodyBase64,
  });
  const internalPath = tanstackInternalPreviewPath(lease.basePath,safe,lease.identity.toolchain);
  const response = await fetchTanstackHttpInsideSandbox(lease.containerId, {...safe, path: internalPath});
  sharedFullStackPreviews.touch(input.previewId, Date.now());
  return response;
}
