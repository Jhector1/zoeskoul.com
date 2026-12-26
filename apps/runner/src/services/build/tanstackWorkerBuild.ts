import {verifyPublicMedia,completePublicMedia} from "./tanstackPublicMedia.js";
import {reservePrivateInstall} from "./previewWorkspaceStorage.js";
import {reserveWorkspaceRootCapacity} from "../workspace/workspacePolicy.js";
import {ZOEBUILD_HOSTING_LIMITS} from "@zoeskoul/build-executor-contracts";
import { resolveToolchain, toolchainVersion } from "./zoeToolchain.js";
import {isStandaloneRenderSmokeChecks,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {requestCandidateCommerceAuthority} from "./tanstackSavedSourceAuthorityClient.js";
import {StandaloneRuntimeBrowserRejection,StandaloneRuntimeRelayFailure} from "./standaloneRuntimeBrowserRejection.js";
import {standalonePrismaClientCommands,runStandalonePrismaClientGeneration} from "./standalonePrismaClientGeneration.js";
import type {StandalonePrivateApiCheck} from "./standalonePrivateApiChecks.js";
import { mintDependencyExportTicket } from "./runtimeDependencyExport.js";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {hasCandidateCommerceTransport,parseCandidateCommerceScope,parseBrowserFunctionalChecks,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";
import { assertTanstackWorkerBuildRequest } from "./tanstackWorkerBuildPolicy.js";
import { createWorkspace, ensureWorkspaceRuntimeFiles } from "../workspace/createWorkspace.js";
import { cleanupWorkspaceNow } from "../workspace/cleanupWorkspace.js";
import { ensureWorkspaceWritableForShellUser } from "../workspace/workspacePermissions.js";
import { executeBuildStep } from "./executeProductionBuild.js";
import { runStandaloneVerificationMigration } from "./standaloneVerificationMigration.js";
import { trustedPrismaNativeToolCommand } from "./trustedBuildOperations.js";
import { isStandaloneVerificationExecutionScope, isStandaloneMigrationExecutionScope, type StandaloneMigrationExecutionScope, type StandaloneDevelopmentMigrationExecutionScope, type StandaloneVerificationExecutionScope, type StandaloneDatabaseSandbox } from "./standaloneDatabaseSandbox.js";

import { readTanstackWorkerArtifact } from "./tanstackWorkerArtifact.js";
import {collectStandaloneCompiledCandidate,rememberStandaloneCompiledCandidate,restoreStandaloneCompiledCandidate,standaloneCompiledCandidateKey,takeStandaloneCompiledCandidate} from "./standaloneCompiledCandidateCache.js";
import {resolveSandboxProfile} from "../execution/sandboxProfile.js";
import {trustedPnpmWorkspaceEnvironment} from "./trustedPnpmWorkspaceEnvironment.js";
import {workspaceRuntimeEnvironment} from "../workspace/workspaceFilesystemPolicy.js";
import {STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND} from "./standalonePrismaClientGeneration.js";
import { env } from "../../lib/env.js";
import { createTanstackRecoveryJournal } from "./tanstackPreviewDurableRecovery.js";
import { generalWorkerVerificationEnabled } from "./tanstackWorkerRuntimePolicy.js";
import { runTanstackWorkerRuntimeSmoke } from "./tanstackWorkerRuntimeSmoke.js";
import { PROJECT_DEPENDENCY_APPROVAL_PATH } from "@zoeskoul/build-preparation";
import { authorizeTanstackBuildDependencies } from "./tanstackPreviewSourceAuthorization.js";
import { resolveTanstackPreviewIdentity } from "./tanstackPreviewIdentity.js";
import { prepareTanstackPreviewDependencies, tanstackPreviewDependencyKey } from "./tanstackPreviewDockerDriver.js";
import { registeredStarterDependencyLayer } from "./registeredStarterDependencyLayer.js";
import { previewDependencyLayerStore, type DependencyLayerLease } from "./previewDependencyLayerStore.js";

type MigrationPlan<S extends StandaloneMigrationExecutionScope> = Readonly<{
  scope: S;
  openMigrationBinding(scope:S):Promise<StandaloneDatabaseSandbox>;
}>;
type VerificationMigrationPlan=MigrationPlan<StandaloneVerificationExecutionScope>;

type VerificationRuntimePlan=Readonly<{
  scope:StandaloneVerificationExecutionScope;
  openRuntimeBinding(scope:StandaloneVerificationExecutionScope):Promise<StandaloneDatabaseSandbox>;
  apiChecks?:readonly StandalonePrivateApiCheck[];
  capturePublicationBuild?:(receipt:import("@zoeskoul/build-executor-contracts").TanstackWorkerBuildExecutionResponseV1["result"])=>void;
  debugNext?:(observation:import("@zoeskoul/build-executor-contracts").BrowserDebugObservation)=>Promise<import("@zoeskoul/build-executor-contracts").BrowserDebugCommand>;
}>;

/**
 * Service-authenticated isolated Worker compilation. Never a deploy/publish
 * operation. The control plane must enforce project ownership, canonical
 * source and source-version CAS before invoking this trusted Runner endpoint.
 * No commands, environment or Docker settings are accepted from the request.
 */

async function executeTanstackWorkerBuildCore<S extends StandaloneMigrationExecutionScope=StandaloneVerificationExecutionScope>(
  request: ProductionBuildJobRequestV1,
  generalAuthorized = false,
  ownerKey?: string,
  reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void,
  verificationMigration?: MigrationPlan<S>,
  verificationRuntime?: VerificationRuntimePlan,
  compilerScope?: StandaloneVerificationExecutionScope,
  commerceVerificationId?:string,
  observeExecutionId?:(runId:string)=>void,
) {
  verificationMigration=verificationMigration?Object.freeze({...verificationMigration,scope:Object.freeze({...verificationMigration.scope}) as S}):undefined;
  if(verificationRuntime?.apiChecks!==undefined)throw Error("APP_DATABASE_API_PLAN_DENIED");
  verificationRuntime=verificationRuntime?Object.freeze({...verificationRuntime,scope:Object.freeze({...verificationRuntime.scope})}):undefined;
  assertTanstackWorkerBuildRequest(request);
  const compiler = resolveToolchain("build", request.buildProjectId);
  const version = toolchainVersion(compiler.name, request.files);
  const snapshotSha256 = createHash("sha256").update(JSON.stringify({files: request.files, binaryFiles: request.binaryFiles ?? []}), "utf8").digest("hex");
  const general = generalAuthorized && generalWorkerVerificationEnabled();
  if (generalAuthorized !== general) throw new Error("General Worker verification admission refused.");
  if(request.browserChecks && !general)
    throw new Error("Functional verification admission refused.");
  // Existing unsigned operator fixtures never access or publish a shared
  // layer. A supplied approval is verified, not silently treated as unsigned.
  let dependencyContext: {key:string; immutableImageId:string} | null = null;
  if (general && request.files.some(file=>file.path===PROJECT_DEPENDENCY_APPROVAL_PATH)) {
    if (!ownerKey || !/^u:[a-f0-9]{64}$/.test(ownerKey)) throw new Error("Worker dependency owner required.");
    authorizeTanstackBuildDependencies(request);
    const identity = await resolveTanstackPreviewIdentity(request, "build");
    dependencyContext = {key:tanstackPreviewDependencyKey(ownerKey,request,identity,"standard"),
      immutableImageId:identity.runtimeImageId};
  }
  if(verificationMigration){
    const scope=verificationMigration.scope;
    if(!general||!dependencyContext||request.browserChecks!==undefined||
       !isStandaloneMigrationExecutionScope(scope)||scope.ownerKey!==ownerKey||
       scope.projectId!==request.buildProjectId||scope.sourceVersion!==request.sourceVersion||
       scope.snapshotSha256!==snapshotSha256)throw new Error("APP_DATABASE_MIGRATION_ADMISSION_DENIED");
  }
  const renderSmoke=!!verificationRuntime&&isStandaloneRenderSmokeChecks(request.browserChecks);
  if(verificationRuntime){
    const scope=verificationRuntime.scope;
    if((verificationRuntime.capturePublicationBuild&&(!renderSmoke||request.sourceVersion<1||hasCandidateCommerceTransport(request.files)))||verificationMigration||!general||!dependencyContext||(renderSmoke?!!verificationRuntime.debugNext:!request.browserChecks?.some(step=>step.op==="click"))||
       !isStandaloneVerificationExecutionScope(scope)||scope.ownerKey!==ownerKey||scope.projectId!==request.buildProjectId||scope.sourceVersion!==request.sourceVersion||scope.snapshotSha256!==snapshotSha256)
      throw Error("APP_DATABASE_RUNTIME_ADMISSION_DENIED");
  }
  if(compilerScope){
    const scope=Object.freeze({...compilerScope});
    if(verificationMigration||verificationRuntime||!general||!dependencyContext||request.browserChecks!==undefined||
       !isStandaloneVerificationExecutionScope(scope)||scope.ownerKey!==ownerKey||scope.projectId!==request.buildProjectId||scope.sourceVersion!==request.sourceVersion||scope.snapshotSha256!==snapshotSha256||
       !standalonePrismaClientCommands(request))throw Error("APP_DATABASE_COMPILER_ADMISSION_DENIED");
  }
  // Only after all owner, approval and execution-scope checks. Registry
  // selection grants no project or database authority. No private source
  // enters a public dependency install or publication.
  const registered = dependencyContext ? await registeredStarterDependencyLayer(request,{runtimeImageId:dependencyContext.immutableImageId}) : null;
  if(registered && dependencyContext)dependencyContext={...dependencyContext,key:registered.key};
  const journal = general ? createTanstackRecoveryJournal(env.workspaceRoot) : null;
  const runId = journal?.runId ?? randomUUID();
  observeExecutionId?.(runId);
  if(!verificationMigration)console.info("[ZOE-WORKER-COMPILER]",{runId,toolchain:compiler.name,version});
  const timed = async <T>(stage:string, work:()=>Promise<T>):Promise<T>=>{
    if(stage!=="runtime-smoke"&&stage!=="compiled-candidate-collect"&&stage!=="compiled-candidate-restore"&&stage!=="registered-dependency-lookup")reportProgress?.(stage);
    const start=performance.now(); let outcome="failed";
    try { const result=await work(); outcome="completed"; return result; }
    finally { console.info("[ZOE-WORKER-STAGE]",{runId,stage,outcome,elapsedMs:Math.round(performance.now()-start)}); }
  };
  if (journal) await timed("journal",()=>journal.write());
  // Match native preview: a fully verified registered hit needs no staging
  // workspace or second source-write quota reservation. Never start install
  // or publish a shared layer from the full-source hit workspace.
  let dependencyLease: DependencyLayerLease | null = registered
    ? (await timed("registered-dependency-lookup",()=>previewDependencyLayerStore.lookup(registered.key))).lease : null;
  const workspaceDir = await timed("workspace",()=>createWorkspace(registered && !dependencyLease ? registered.files : [...request.files, ...(request.binaryFiles ?? [])], {
    sourcePolicy:"zoebuild-build",
    ...(journal ? {onWorkspaceAllocated: (dir:string) => journal.write({workspaceDir:dir})} : {}),
  })).catch(error=>{
    // No execution container exists yet. Return the acquired lease even if
    // allocation or source writing fails; retain the existing recovery journal.
    dependencyLease?.release();
    throw error;
  });
  let releaseInstall:(()=>void)|undefined;
  let releaseOutput:(()=>void)|undefined;
  let liveContainer = false;
  let liveBrowser = false;
  let compiledToRetain: {key:string;candidate:NonNullable<Awaited<ReturnType<typeof collectStandaloneCompiledCandidate>>>}|null=null;
  const lifecycle = journal ? {
    onContainerCreated: async (id:string) => { liveContainer=true; await journal.write({containerId:id}); },
    onContainerRemoved: async () => { await journal.write({containerId:null}); liveContainer=false; },
  } : {};
  try {
    await timed("workspace-permissions",()=>ensureWorkspaceWritableForShellUser(workspaceDir));
    // Never accept argv, env, Docker options or output names from the caller.
    // Strict cleanup makes a leaked build container a failed verification.
    const image = dependencyContext ? {immutableImageId:dependencyContext.immutableImageId} : {};
    if(general)releaseOutput=await reserveWorkspaceRootCapacity(env.workspaceRoot,ZOEBUILD_HOSTING_LIMITS.publicationArtifactTotalBytes);
    const install = async () => {
      if(general)releaseInstall=await reservePrivateInstall(env.workspaceRoot);
      const options = {workspaceDir, step:"install" as const, strictCleanup:true, tanstackRunId:runId, ...lifecycle, ...image, ...(registered ? {resourceContext:"tanstack-preview-install" as const} : {})};
      await executeBuildStep({...options,command:["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"]});
      // Only the already authorized signed dependency path can prepare native tools.
      const nativeTool = dependencyContext ? trustedPrismaNativeToolCommand(request,"prepare") : null;
      if(nativeTool) await timed("native-tool-prepare",()=>executeBuildStep({...options,command:nativeTool}));
    };
    if (dependencyContext) {
      const key = dependencyContext.key;
      const dependencies = await timed("dependency-prepare",()=>dependencyLease
        ? Promise.resolve({mode:"hit" as const,lease:dependencyLease})
        : prepareTanstackPreviewDependencies({
          store:previewDependencyLayerStore,key,workspaceDir,install,pinPublishedForRuntime:true,
          ...(registered ? {registeredSource:{files:[...request.files],trustedFiles:registered.files}} : {}),
        }));
      dependencyLease = dependencies.lease;
      console.info("[ZOE-WORKER-DEPENDENCY]",{runId,mode:dependencies.mode,scope:registered?"registered-profile":"project"});
    } else {
      await timed("dependency-install",install);
    }
    const dependencyMount = dependencyLease ? {dependencyLease} : {};
    // Internal migration-only verification shares the canonical dependency,
    // recovery journal, sandbox and workspace lifecycle. It cannot emit an
    // ordinary compilation/runtime or export receipt.
    if(verificationMigration){
      if(!journal||!dependencyContext)throw new Error("APP_DATABASE_MIGRATION_ADMISSION_DENIED");
      const databaseMigration=await timed("database-migration",()=>runStandaloneVerificationMigration({
        request,scope:verificationMigration.scope,workspaceDir,runId,
        immutableImageId:dependencyContext.immutableImageId,...dependencyMount,
        onContainerCreated:lifecycle.onContainerCreated!,onContainerRemoved:lifecycle.onContainerRemoved!,
        openMigrationBinding:verificationMigration.openMigrationBinding,
      }));
      return {kind:"migration" as const,receipt:databaseMigration};
    }
    // Only the separately authenticated standalone compiler/runtime lane may
    // reuse output. Actual immutable dependency content, not just a lock name,
    // must match. Functional/debug lanes continue their canonical full build.
    const layerIdentity=dependencyLease?.verifiedLayerIdentity;
    const compiledKey=(compilerScope||renderSmoke)&&dependencyContext&&ownerKey&&layerIdentity ? standaloneCompiledCandidateKey({
      ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,snapshotSha256,
      layerKey:dependencyContext.key,layerIdentity,imageId:dependencyContext.immutableImageId,
      compilerPolicy:createHash("sha256").update(JSON.stringify([process.arch,resolveSandboxProfile("build"),trustedPnpmWorkspaceEnvironment(),workspaceRuntimeEnvironment(),STANDALONE_PRISMA_CLIENT_GENERATE_COMMAND,compiler.name,version,compiler.build,["pnpm","exec","tsc","--noEmit"]])).digest("hex"),
    }):null;
    const retained=renderSmoke&&compiledKey?takeStandaloneCompiledCandidate(compiledKey):null;
    if(renderSmoke)console.info("[ZOE-WORKER-COMPILED-CANDIDATE]",{runId,mode:retained?"hit":"miss"});
    if(!retained){
    // Ordinary signed saved builds need the same ephemeral client as verification.
    // Unsigned fixtures and migration-only execution cannot enter this lane.
    if(verificationRuntime||compilerScope||(general&&dependencyContext&&request.sourceVersion>0&&request.browserChecks===undefined)){
      const commands=standalonePrismaClientCommands(request);
      if(commands){
        await timed("prisma-client-generate",async()=>{
          await runStandalonePrismaClientGeneration(request,workspaceDir,command=>executeBuildStep({workspaceDir,command,step:"build",strictCleanup:true,tanstackRunId:runId,...lifecycle,...image,...dependencyMount}),
            (compilerScope||renderSmoke)&&dependencyContext&&ownerKey&&dependencyLease ? {ownerKey,imageId:dependencyContext.immutableImageId,lease:dependencyLease} : undefined);
        });
      }
    }
    await verifyPublicMedia(request,workspaceDir);
    await timed("vite-build",()=>executeBuildStep({ workspaceDir,
      command: compiler.build,
      step: "build", strictCleanup: true, tanstackRunId: runId, ...lifecycle, ...image, ...dependencyMount }));
    await timed("typescript",()=>executeBuildStep({ workspaceDir,
      command: ["pnpm", "exec", "tsc", "--noEmit"],
      step: "build", strictCleanup: true, tanstackRunId: runId, ...lifecycle, ...image, ...dependencyMount }));
    }
    if(!retained)await completePublicMedia(request,workspaceDir);
    // Compiler-only evidence cannot start SSR, claim DB credentials or attest runtime.
    if(compilerScope){
      if(compiledKey){
        let reason="unknown";
        const candidate=await timed("compiled-candidate-collect",()=>collectStandaloneCompiledCandidate(request,workspaceDir,value=>{reason=value;}));
        if(candidate)compiledToRetain={key:compiledKey,candidate};
        console.info("[ZOE-WORKER-COMPILED-CANDIDATE]",{runId,mode:candidate?"eligible":"ineligible",...(!candidate?{reason}:{})});
      }
      return {kind:"database-compiler" as const,receipt:Object.freeze({state:"database-compiler-verified-unpromoted" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId:compilerScope.attemptId,snapshotSha256})};
    }
    if(retained)reportProgress?.("artifact");
    const artifact = retained ? await timed("compiled-candidate-restore",async()=>{
      // A cache hit restores only compiler outputs, not the dependency mount
      // destination normally created by a writable compiler sandbox. Prepare
      // the trusted directory before any read-only runtime container exists.
      // Never copy dependencies or make the runtime workspace writable.
      await ensureWorkspaceRuntimeFiles(workspaceDir,["node_modules"]);
      return restoreStandaloneCompiledCandidate(retained,workspaceDir);
    }) : await timed("artifact",()=>readTanstackWorkerArtifact(workspaceDir));
    await verifyPublicMedia(request,artifact);
    const commerceScope=commerceVerificationId?parseCandidateCommerceScope({actorKey:ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,verificationId:commerceVerificationId,snapshotSha256}):null;
    if(commerceVerificationId&&(!general||!commerceScope||verificationRuntime?.debugNext||!hasCandidateCommerceTransport(request.files)))throw Error("Candidate commerce scope denied.");
        const verifyBrowser: Parameters<typeof runTanstackWorkerRuntimeSmoke>[0]["verifyBrowser"] =
      general && journal ? async (get,windowMs,statefulGet) => {
        const {verifyTanstackWorkerBrowser,runSyntheticCandidateBrowserDebug}=await import("./tanstackPreviewThumbnail.js");
        if(verificationRuntime?.debugNext){
          if(!statefulGet||!request.browserChecks)throw Error("Debug runtime binding missing.");
          await runSyntheticCandidateBrowserDebug({artifact,get,statefulGet,browserChecks:request.browserChecks,windowMs,nextCommand:verificationRuntime.debugNext,
            onContainerCreated:async(id)=>{liveBrowser=true;await journal.write({browserContainerId:id});},
            onContainerRemoved:async()=>{await journal.write({browserContainerId:null});liveBrowser=false;}});
          return {kind:"debug-closed" as const};
        }
        return verifyTanstackWorkerBrowser({artifact,get,windowMs,browserChecks:request.browserChecks,...(renderSmoke?{readOnlySmoke:true as const}:{}),...(statefulGet?{statefulGet}:{}),
          ...(commerceScope?{commerceRead:(frame:import("@zoeskoul/build-executor-contracts").CandidateCommerceFrame)=>requestCandidateCommerceAuthority(commerceScope,frame)}:{}),
          ...(verificationRuntime&&!renderSmoke&&reportProgress?{onBrowserProgress:(step:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>reportProgress("browser",step)}:{}),
          onContainerCreated:async(id)=>{liveBrowser=true;await journal.write({browserContainerId:id});},
          onContainerRemoved:async()=>{await journal.write({browserContainerId:null});liveBrowser=false;},
        });
      } : undefined;
    const runtimeSmoke = journal ? await timed("runtime-smoke",()=>runTanstackWorkerRuntimeSmoke({workspaceDir, artifact, runId,
      onContainerCreated: lifecycle.onContainerCreated!, onContainerRemoved: lifecycle.onContainerRemoved!,
      ...(reportProgress?{reportProgress}:{}),
      ...(general ? {general: true as const} : {}),
      ...(verifyBrowser ? {verifyBrowser} : {}),
      ...(request.browserChecks ? {browserChecks:request.browserChecks} : {}),
      ...(verificationRuntime?{databaseRuntime:{...verificationRuntime,...(verificationRuntime.debugNext?{debug:true as const}:{}),...(verificationRuntime.capturePublicationBuild?{publicationRuntime:true as const}:{})}}:{}),
      ...(dependencyContext ? {dependencies:{immutableImageId:dependencyContext.immutableImageId,...dependencyMount}} : {}),
    })) : undefined;
    const attestRuntimeDependencies=async()=>{
      let runtimeDependencies: import("@zoeskoul/build-executor-contracts").RuntimeDependencyReceiptV1 | undefined;
    if (runtimeSmoke?.state === "passed" && dependencyContext && dependencyLease?.attestRuntimeTree) {
      const tree = await dependencyLease.attestRuntimeTree();
      if (!tree) throw new Error("Runtime dependency tree no longer matches its verified lease.");
      const sourceHash = (name:string) => {
        const f = request.files.filter(file => file.path === name);
        if (f.length !== 1) throw new Error("Runtime dependency source identity missing.");
        return createHash("sha256").update(f[0]!.content,"utf8").digest("hex");
      };
      runtimeDependencies = {...tree,layerKey:dependencyContext.key,runtimeImageId:dependencyContext.immutableImageId,
        packageSha256:sourceHash("package.json"),lockSha256:sourceHash("pnpm-lock.yaml"),snapshotSha256,artifactSha256:artifact.sha256};
    }
      return runtimeDependencies;
    };
    if(verificationRuntime?.debugNext){
      if(!runtimeSmoke?.debugClosed||runtimeSmoke.artifactSha256!==artifact.sha256)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
      return {kind:"database-debug" as const,receipt:Object.freeze({state:"database-browser-debug-closed" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId:verificationRuntime.scope.attemptId,snapshotSha256,artifactSha256:artifact.sha256})};
    }
    if(verificationRuntime){
      const planSha256=createHash("sha256").update(JSON.stringify(parseBrowserFunctionalChecks(request.browserChecks)),"utf8").digest("hex");
      // The smoke function has already removed the container, closed the
      // database relay and rehashed the artifact. The outer finally must also
      // succeed before dispatch can report this bounded rejection.
      if(!renderSmoke&&runtimeSmoke?.state==="failed"&&runtimeSmoke.stage==="browser"&&runtimeSmoke.browserDiagnostic==="BROWSER_FUNCTIONAL_STEP_FAILED"&&runtimeSmoke.artifactSha256===artifact.sha256&&/^[a-f0-9]{64}$/.test(artifact.sha256)){
        const failure=runtimeSmoke.functionalVerification;
        if(failure&&"failedStep" in failure&&failure.planSha256===planSha256&&Number.isSafeInteger(failure.failedStep)&&failure.failedStep>=0&&failure.failedStep<(request.browserChecks?.length??0))
          throw new StandaloneRuntimeBrowserRejection({artifactSha256:artifact.sha256,browserSha256:planSha256,failedStep:failure.failedStep,...(failure.observation?{observation:failure.observation}:{})});
      }
      if(runtimeSmoke?.state==="failed"&&runtimeSmoke.stage==="browser"&&runtimeSmoke.browserDiagnostic==="BROWSER_RELAY_FAILURE"&&runtimeSmoke.artifactSha256===artifact.sha256&&/^[a-f0-9]{64}$/.test(artifact.sha256))
        throw new StandaloneRuntimeRelayFailure({artifactSha256:artifact.sha256,browserSha256:planSha256,code:"BROWSER_RELAY_FAILURE"});
      if(renderSmoke){
        if(runtimeSmoke?.state!=="passed"||runtimeSmoke.browserSmoke!=="passed"||runtimeSmoke.standaloneRenderSmoke!==true||runtimeSmoke.artifactSha256!==artifact.sha256||runtimeSmoke.homeStatus!==200||runtimeSmoke.healthStatus!==200||runtimeSmoke.verifiedClientAssets!==2||runtimeSmoke.functionalVerification!==undefined||runtimeSmoke.privateApiVerification!==undefined)throw Error("APP_DATABASE_RENDER_SMOKE_UNCONFIRMED");
        if(verificationRuntime.capturePublicationBuild){
          const runtimeDependencies=await attestRuntimeDependencies();
          if(!runtimeDependencies)throw Error("APP_DATABASE_PUBLICATION_ARTIFACT_UNCONFIRMED");
          // Project only actual passed smoke fields into the existing artifact
          // contract. The distinct database receipt is still mandatory; the
          // dispatcher alone can export after independent authority readback.
          verificationRuntime.capturePublicationBuild({protocolVersion:request.protocolVersion,operation:"production-build",buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,snapshotSha256,artifact,runtimeDependencies,runtimeSmoke:{state:runtimeSmoke.state,artifactSha256:runtimeSmoke.artifactSha256,homeStatus:runtimeSmoke.homeStatus,healthStatus:runtimeSmoke.healthStatus,verifiedClientAssets:runtimeSmoke.verifiedClientAssets,browserSmoke:runtimeSmoke.browserSmoke}});
        }
        return {kind:"database-runtime" as const,receipt:Object.freeze({state:"database-runtime-smoke-verified-unpromoted" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId:verificationRuntime.scope.attemptId,snapshotSha256,artifactSha256:artifact.sha256,functionalVerification:null,smokeEvidence:standaloneRenderSmokeEvidence()})};
      }
      if(runtimeSmoke?.state!=="passed"||runtimeSmoke.browserSmoke!=="passed"||!runtimeSmoke.functionalVerification||!("stepsPassed" in runtimeSmoke.functionalVerification)||runtimeSmoke.functionalVerification.stepsPassed!==request.browserChecks?.length||runtimeSmoke.functionalVerification.planSha256!==planSha256||runtimeSmoke.artifactSha256!==artifact.sha256)
        throw Error("APP_DATABASE_RUNTIME_VERIFICATION_FAILED");
      if(runtimeSmoke.privateApiVerification!==undefined)
        throw Error("APP_DATABASE_API_VERIFICATION_FAILED");
      return {kind:"database-runtime" as const,receipt:Object.freeze({state:"database-runtime-browser-verified-unpromoted" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId:verificationRuntime.scope.attemptId,snapshotSha256,artifactSha256:artifact.sha256,functionalVerification:runtimeSmoke.functionalVerification})};
    }
    const runtimeDependencies=await attestRuntimeDependencies();
    return {kind:"build" as const,receipt:{ protocolVersion: request.protocolVersion, operation: "production-build" as const,
      buildProjectId: request.buildProjectId, sourceVersion: request.sourceVersion,
      snapshotSha256, artifact, ...(runtimeSmoke ? {runtimeSmoke} : {}),
      ...(runtimeDependencies ? {runtimeDependencies} : {}),
      // A private first-generation candidate is allowed to verify at internal
      // source version zero, but it is not a saved or publishable revision.
      // Runtime dependency bytes remain attested for verification; export
      // authority is minted only after an authoritative positive revision
      // exists. Keep runtimeDependencyExport's positive-version validator
      // strict so no publishing caller can turn this private exception into a
      // V0 release capability.
      ...(runtimeDependencies && request.sourceVersion>0 && ownerKey && process.env.RUNNER_EXECUTION_POOL==="zoebuild" ? {dependencyExportTicket:mintDependencyExportTicket(ownerKey,{buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion,receipt:runtimeDependencies},env.runnerSharedSecret)} : {}) }};
  } finally {
    // A failed workspace removal must propagate: never mark the build verified.
    releaseInstall?.();
    releaseOutput?.();
    if (liveContainer || liveBrowser || journal?.current.containerId || journal?.current.browserContainerId) {
      throw new Error("Worker build cleanup requires Runner reconciliation.");
    }
    // Keep the lease pinned if a container survived strict cleanup. The
    // startup recovery owner must reconcile it before another pool process
    // can acquire or evict layers. Once containers are gone, release even if
    // private workspace deletion later fails.
    dependencyLease?.release();
    await timed("workspace-cleanup",()=>cleanupWorkspaceNow(workspaceDir));
    if (journal) { await journal.write({workspaceDir:null}); await journal.clear(); }
    // No compiler result is reusable if a container or workspace survived.
    if(compiledToRetain){rememberStandaloneCompiledCandidate(compiledToRetain.key,compiledToRetain.candidate);console.info("[ZOE-WORKER-COMPILED-CANDIDATE]",{runId,mode:"retained"});}
  }
}

/** Existing canonical build interface. The service route has no migration
 * argument and can never receive migration-only evidence. */
export async function executeTanstackWorkerBuild(
 request:ProductionBuildJobRequestV1,generalAuthorized=false,
 ownerKey?:string,reportProgress?:(stage:string)=>void,commerceVerificationId?:string,
 observeExecutionId?:(runId:string)=>void,
) {
 const result=await executeTanstackWorkerBuildCore(request,generalAuthorized,ownerKey,reportProgress,undefined,undefined,undefined,commerceVerificationId,observeExecutionId);
 if(result.kind!=="build")throw new Error("Unexpected migration-only result.");
 return result.receipt;
}

/** Internal-only worker entry point. A trusted cross-process authority and
 * verified allocation owner must supply the genuine private binding factory.
 * Do not expose this through the ordinary production-build HTTP operation. */
export async function executeTanstackWorkerVerificationMigration(
 request:ProductionBuildJobRequestV1,ownerKey:string,plan:VerificationMigrationPlan,
 reportProgress?:(stage:string)=>void,
) {
 const result=await executeTanstackWorkerBuildCore(request,true,ownerKey,reportProgress,plan);
 if(result.kind!=="migration")throw new Error("Missing migration-only result.");
 return result.receipt;
}

/** Private development DDL entry, never accepted by ordinary build routes. */
export async function executeTanstackWorkerDevelopmentMigration(request:ProductionBuildJobRequestV1,ownerKey:string,plan:MigrationPlan<StandaloneDevelopmentMigrationExecutionScope>){
 const result=await executeTanstackWorkerBuildCore(request,true,ownerKey,undefined,plan);
 if(result.kind!=="migration")throw Error("Missing migration-only result.");
 return result.receipt;
}

/** Private runtime entry point, separate from migration and ordinary build receipts. */
export async function executeTanstackWorkerVerificationRuntime(request:ProductionBuildJobRequestV1,ownerKey:string,plan:VerificationRuntimePlan,reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void){
 const result=await executeTanstackWorkerBuildCore(request,true,ownerKey,reportProgress,undefined,plan,undefined,hasCandidateCommerceTransport(request.files)?plan.scope.attemptId:undefined);
 if(result.kind!=="database-runtime")throw Error("Missing database runtime verification result.");
 return result.receipt;
}

/** This private entry point never returns a dependency ticket. The caller
 * must finish the authority's exact runtime journal before exporting. */
export async function executeTanstackWorkerPublicationRuntime(request:ProductionBuildJobRequestV1,ownerKey:string,plan:VerificationRuntimePlan,reportProgress?:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void){
 const capture:{build?:import("@zoeskoul/build-executor-contracts").TanstackWorkerBuildExecutionResponseV1["result"]}={};
 const receipt=await executeTanstackWorkerVerificationRuntime(request,ownerKey,{...plan,capturePublicationBuild:value=>{capture.build=value;}},reportProgress);
 const build=capture.build;
 if(!build||receipt.state!=="database-runtime-smoke-verified-unpromoted")throw Error("APP_DATABASE_PUBLICATION_ARTIFACT_UNCONFIRMED");
 return {receipt,build};
}

/** Exact scoped, signed full compilation; no database binding or runtime. */
export async function executeTanstackWorkerVerificationCompiler(request:ProductionBuildJobRequestV1,ownerKey:string,scope:StandaloneVerificationExecutionScope){
 const result=await executeTanstackWorkerBuildCore(request,true,ownerKey,undefined,undefined,undefined,Object.freeze({...scope}));
 if(result.kind!=="database-compiler")throw Error("Missing compiler-only result.");
 return result.receipt;
}

/** Private synthetic diagnostic entry. Never returns functional or readback evidence. */
export async function executeTanstackWorkerBrowserDebug(request:ProductionBuildJobRequestV1,ownerKey:string,plan:VerificationRuntimePlan & Required<Pick<VerificationRuntimePlan,"debugNext">>){
 const result=await executeTanstackWorkerBuildCore(request,true,ownerKey,undefined,undefined,plan);
 if(result.kind!=="database-debug")throw Error("Missing browser debug closure.");
 return result.receipt;
}
