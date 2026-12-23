import {PublicationRuntimeAuthorityTimeout} from "../services/build/publicationRuntimeAuthorityBudget.js";
import {standaloneBrowserDebugExchange} from "../services/build/standaloneBrowserDebugExchange.js";
import {executeScopedStandaloneBrowserDebug} from "../services/build/standaloneVerificationMigrationBinding.js";
import {requestStandaloneDatabaseVerificationAuthority} from "../services/build/tanstackSavedSourceAuthorityClient.js";
import {hasCandidateCommerceTransport,parseBrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import { env } from "../lib/env.js";
import {dispatchAuthenticatedStandaloneDevelopmentMigration} from "../services/build/standaloneDevelopmentMigrationDispatch.js";
import {standaloneDevelopmentMigrationAllowed} from "../services/build/standaloneDatabaseSandbox.js";
import {decodeDevelopmentMigrationFrame,parseDevelopmentMigrationEnvelope} from "@zoeskoul/build-executor-contracts";
import {dispatchScopedVerificationRuntime} from "../services/build/standaloneVerificationRuntimeDispatch.js";
import {standaloneVerificationRuntimeAllowed} from "../services/build/standaloneVerificationMigrationBinding.js";
import { dispatchScopedVerificationMigration } from "../services/build/standaloneVerificationMigrationDispatch.js";
import { standaloneVerificationMigrationAllowed,standaloneVerificationCompilerAdmitted } from "../services/build/standaloneVerificationMigrationBinding.js";
import { workerVerificationSnapshot } from "../services/build/tanstackWorkerRuntimePolicy.js";
import { ZoebuildPreviewMaintenanceError } from "../services/build/zoebuildPreviewAdmission.js";
import type {
  RequestHandler,
} from "express";

import {
  BuildExecutorContractError,
  DETACHED_WORKER_CONTENT_TYPE,
  parseTrustedBuildJobRequest,
  parseWorkerProgressScope,
} from "@zoeskoul/build-executor-contracts";

import {
  BuildPreparationError,
} from "@zoeskoul/build-preparation";

import { detachedWorkerAdmissionAllowed, resolveWorkerCandidateFrame } from "../services/build/tanstackWorkerCandidateTransport.js";
import {workerProgressRegistry,verificationWorkersQuiescent} from "../services/build/tanstackWorkerProgress.js";
import {readTanstackWorkerResult,tanstackWorkerResultIdentity,writeTanstackWorkerResult,pruneTanstackWorkerResults,TanstackWorkerResultConflict,type TanstackWorkerResultIdentity} from "../services/build/tanstackWorkerResultJournal.js";
import {docker} from "../services/docker/dockerClient.js";
import { executeTanstackWorkerBuild, executeTanstackWorkerVerificationCompiler } from "../services/build/tanstackWorkerBuild.js";
import { assertTanstackWorkerBuildRequest } from "../services/build/tanstackWorkerBuildPolicy.js";
import { generalWorkerVerificationEnabled } from "../services/build/tanstackWorkerRuntimePolicy.js";

import { scopeBundlerIssues } from "../services/build/trustedBuildFailureDiagnostics.js";
import { classifyProductionBuildStepFailure, TrustedProductionBuildStepFailure } from "../services/build/productionBuildStepFailure.js";

import {
  withZoeBuildBuildSlot,
  ZoeBuildBuildCapacityError,
  zoeBuildBuildCapacitySnapshot,
  zoeBuildBootstrapQueueSnapshot,
} from "../services/build/zoeBuildBuildCapacity.js";

/** Called after global service authentication, before route-scoped raw parsing. */
export const guardDetachedWorkerBody: RequestHandler = (req,res,next) => {
  if (req.is(DETACHED_WORKER_CONTENT_TYPE) && !detachedWorkerAdmissionAllowed(req.header("x-actor-key"))) {
    res.status(403).json({ok:false,error:"Forbidden."}); return;
  }
  next();
};

/** Consume the already admitted frame once. The decoded candidate owns its
 * validated representation; the Express request need not pin the wire buffer
 * for the duration of compilation, migration or runtime verification. */
function takeDetachedWorkerBody(req: Parameters<RequestHandler>[0]): Buffer {
  const body: unknown = req.body;
  if (!Buffer.isBuffer(body)) throw new BuildExecutorContractError("Invalid detached Worker body.");
  req.body = undefined;
  return body;
}

/** Same service-authenticated pool as production build. Exact actor and
 * correlation scope; absence and wrong owner intentionally indistinguishable. */
export const readWorkerProgressRoute:RequestHandler=async(req,res)=>{
  if(req.body&&typeof req.body==="object"&&"recovery" in req.body){
    const body=req.body as Record<string,unknown>,scope=parseWorkerProgressScope(body.scope),actor=req.header("x-actor-key");
    res.setHeader("Cache-Control","no-store");
    if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!scope||!/^u:[a-f0-9]{64}$/.test(actor??"")||body.recovery!=="confirm-quiescent"||Object.keys(body).sort().join(",")!=="nonce,recovery,scope,snapshotSha256"||typeof body.snapshotSha256!=="string"||!/^[a-f0-9]{64}$/.test(body.snapshotSha256)||typeof body.nonce!=="string"||!/^[a-f0-9]{32}$/.test(body.nonce))return res.status(403).json({ok:false});
    try{
      const quiescent=await withZoeBuildBuildSlot(async()=>{
        let timer:ReturnType<typeof setTimeout>|undefined;
        try{
          const rows=await Promise.race([docker.listContainers({all:true,filters:{label:["com.zoeskoul.runner=true"]}}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("RUNNER_RECOVERY_PROBE_TIMEOUT")),2500);})]);
          return verificationWorkersQuiescent(rows);
        }finally{if(timer)clearTimeout(timer);}
      });
      if(!quiescent)return res.status(409).json({ok:false,code:"RUNNER_RECOVERY_BUSY"});
      return res.status(200).json({ok:true,scope,snapshotSha256:body.snapshotSha256,nonce:body.nonce,state:"verification-workers-quiescent"});
    }catch{return res.status(409).json({ok:false,code:"RUNNER_RECOVERY_UNCONFIRMED"});}
  }
  if(req.body&&typeof req.body==="object"&&"debug" in req.body){
    const body=req.body as Record<string,unknown>,scope=parseWorkerProgressScope(body.scope),actor=req.header("x-actor-key");
    res.setHeader("Cache-Control","no-store");
    if(!scope)return res.status(404).json({ok:false});
    if(body.debug==="read"&&Object.keys(body).length===2){const observation=standaloneBrowserDebugExchange.read(scope,actor);return observation?res.status(200).json({ok:true,observation}):res.status(404).json({ok:false});}
    if(body.debug==="submit"&&Object.keys(body).length===4&&standaloneBrowserDebugExchange.submit(scope,actor,body.sequence,body.command))return res.status(200).json({ok:true});
    if(body.debug==="cancel"&&Object.keys(body).length===2&&standaloneBrowserDebugExchange.cancel(scope,actor))return res.status(200).json({ok:true});
    return res.status(404).json({ok:false});
  }
  const scope=parseWorkerProgressScope(req.body);
  res.setHeader("Cache-Control","no-store");
  const progress=scope?workerProgressRegistry.read(scope,req.header("x-actor-key")):null;
  if(!scope||!progress)return res.status(404).json({ok:false});
  const history=workerProgressRegistry.readHistory(scope,req.header("x-actor-key"));
  return res.status(200).json({ok:true,scope,progress,...(history?{history}:{})});
};

export const executeBuildProductionRoute:
  RequestHandler =
    async (
      req,
      res,
    ) => {
      let candidatePaths: ReadonlySet<string> = new Set();
      let candidateSources: ReadonlyMap<string,string> = new Map();
      const verificationStartedAt=performance.now();
      let verificationContext:{requestId:string;verificationId:string;candidateSha256:string}|null=null;
      let resultIdentity:TanstackWorkerResultIdentity|null=null;
      let workerExecutionId:string|null=null;
      let failureStage="admission";
      try {
        const detached = Boolean(req.is(DETACHED_WORKER_CONTENT_TYPE));
        if (detached && !detachedWorkerAdmissionAllowed(req.header("x-actor-key")))
          return res.status(403).json({ok:false,error:"Forbidden."});
        if (detached && !Buffer.isBuffer(req.body))
          throw new BuildExecutorContractError("Invalid detached Worker body.");
        const request = detached
          ? await resolveWorkerCandidateFrame(takeDetachedWorkerBody(req),req.header("x-actor-key"))
          : parseTrustedBuildJobRequest(req.body, detachedWorkerAdmissionAllowed(req.header("x-actor-key")));

        if (
          request.operation !==
          "production-build"
        ) {
          return res
            .status(409)
            .json({
              ok: false,

              error:
                "Trusted Build operation is not executable by this route.",
            });
        }

        // Reject old static/React and malformed Worker sources before admission.
        // This service route is authenticated globally in app.ts; the ZoeBuild
        // control plane must independently check the owner and source version.
        assertTanstackWorkerBuildRequest(request);
        const requestId=req.header("x-request-id")??"";
        const progressScope=parseWorkerProgressScope({requestId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion});
        if(progressScope)verificationContext={requestId:progressScope.requestId,verificationId:progressScope.requestId,candidateSha256:workerVerificationSnapshot(request)};
        const general = generalWorkerVerificationEnabled();
        if(request.browserChecks && !general)
          return res.status(403).json({ok:false,error:"Functional verification admission refused."});
        if (general && !/^u:[a-f0-9]{64}$/.test(req.header("x-actor-key") ?? "")) {
          return res.status(403).json({ok:false,error:"Forbidden."});
        }
        const actorKey=req.header("x-actor-key")??"";
        if(general&&progressScope&&!hasCandidateCommerceTransport(request.files)){
          resultIdentity=tanstackWorkerResultIdentity(actorKey,progressScope.requestId,request);
          failureStage="result-reconciliation";
        }
        candidatePaths = new Set(request.files.map(file => file.path));
        candidateSources = new Map(request.files.map(file => [file.path,file.content]));
        const result = await withZoeBuildBuildSlot(
          async () => {
            // The same exclusive slot covers lookup, worker cleanup and durable
            // publication. A second request cannot slip in between release and fsync.
            if(resultIdentity){
              failureStage="result-reconciliation";
              const recovered=await readTanstackWorkerResult(env.workspaceRoot,resultIdentity);
              if(recovered){console.info("[ZOE-WORKER-RESULT]",{requestId:resultIdentity.requestId,outcome:"reconciled"});return recovered as Awaited<ReturnType<typeof executeTanstackWorkerBuild>>;}
              await pruneTanstackWorkerResults(env.workspaceRoot);
            }
            if(general){
              failureStage="result-reconciliation";
              let timer:ReturnType<typeof setTimeout>|undefined;
              try{
                const rows=await Promise.race([docker.listContainers({all:true,filters:{label:["com.zoeskoul.runner=true"]}}),new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(Error("RUNNER_RECOVERY_PROBE_TIMEOUT")),2500);})]);
                if(!verificationWorkersQuiescent(rows))throw new ZoeBuildBuildCapacityError();
              }finally{if(timer)clearTimeout(timer);}
            }
            const actorKey=req.header("x-actor-key");
            const scope=progressScope;
            const observe=(report:(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>void)=>(stage:string,browserStep?:import("@zoeskoul/build-executor-contracts").BrowserProgressStep)=>{failureStage=stage;report(stage,browserStep);};
            const identify=(runId:string)=>{workerExecutionId=runId;};
            if(general&&hasCandidateCommerceTransport(request.files)){
              if(!scope||!actorKey)throw new BuildExecutorContractError("Candidate commerce correlation required.");
              return workerProgressRegistry.observe(scope,actorKey,report=>executeTanstackWorkerBuild(request,true,actorKey,observe(report),scope.requestId,identify));
            }
            if(general&&scope&&actorKey){
              const result=await workerProgressRegistry.observe(scope,actorKey,report=>executeTanstackWorkerBuild(request,true,actorKey,observe(report),undefined,identify));
              if(resultIdentity){failureStage="result-journal";await writeTanstackWorkerResult(env.workspaceRoot,resultIdentity,result);}
              return result;
            }
            return general ? executeTanstackWorkerBuild(request, true, actorKey) : executeTanstackWorkerBuild(request);
          },
        );

        return res
          .status(200)
          .json({ ok: true, result });
      } catch (error) {
        if(error instanceof TanstackWorkerResultConflict){
          return res.status(409).json({ok:false,code:"RUNNER_VERIFICATION_IDENTITY_CONFLICT",...(verificationContext?{verificationDiagnostic:{format:1,...verificationContext,workerExecutionId,stage:"result-reconciliation",code:"RUNNER_VERIFICATION_IDENTITY_CONFLICT",classification:"permanent-policy",retryable:false,elapsedMs:Math.round(performance.now()-verificationStartedAt),dependencyPreparation:"unknown",cleanup:"unknown"}}:{})});
        }
        if (error instanceof ZoebuildPreviewMaintenanceError) {
          res.setHeader("Retry-After", "30");
          return res.status(503).json({ok:false,code:"PREVIEW_MAINTENANCE",...(verificationContext?{verificationDiagnostic:{format:1,...verificationContext,workerExecutionId,stage:failureStage,code:"RUNNER_MAINTENANCE",classification:"recoverable-infrastructure",retryable:true,elapsedMs:Math.round(performance.now()-verificationStartedAt),dependencyPreparation:failureStage.startsWith("dependency-")?"interrupted":"unknown",cleanup:"unknown"}}:{})});
        }
        if (error instanceof ZoeBuildBuildCapacityError) {
          console.warn("[ZOE-RUNNER-BUILD-CAPACITY]", {
            ...zoeBuildBuildCapacitySnapshot(), ...zoeBuildBootstrapQueueSnapshot(),
          });
          return res.status(429).json({
            ok: false,
            error: error.message,
            ...(verificationContext?{verificationDiagnostic:{format:1,...verificationContext,workerExecutionId,stage:"capacity",code:"RUNNER_CAPACITY_EXHAUSTED",classification:"temporary-capacity",retryable:true,elapsedMs:Math.round(performance.now()-verificationStartedAt),dependencyPreparation:"not-started",cleanup:"not-required"}}:{}),
          });
        }

        if(sendScopedBuildFailure(res,error,candidatePaths,candidateSources))return;

        const message =
          error instanceof Error
            ? error.message
            : "Trusted production build failed.";

        if (
          error instanceof
          BuildExecutorContractError
        ) {
          return res
            .status(400)
            .json({
              ok: false,
              error:
                message,
            });
        }

        if (
          error instanceof
          BuildPreparationError
        ) {
          return res
            .status(409)
            .json({
              ok: false,
              error:
                message,
            });
        }

        console.error(
          "[build/jobs/production-build] failed",
          {
            kind: error instanceof Error ? error.name : "unknown",
            ...verificationContext,workerExecutionId,stage:failureStage,elapsedMs:Math.round(performance.now()-verificationStartedAt),
          },
        );

        return res
          .status(500)
          .json({
            ok: false,
            code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",
            error:
              "Trusted production build failed.",
            ...(verificationContext?{verificationDiagnostic:{format:1,...verificationContext,workerExecutionId,stage:failureStage,code:"RUNNER_VERIFICATION_INFRASTRUCTURE_FAILED",classification:"recoverable-infrastructure",retryable:true,elapsedMs:Math.round(performance.now()-verificationStartedAt),dependencyPreparation:failureStage.startsWith("dependency-")?"interrupted":"unknown",cleanup:failureStage==="workspace-cleanup"||failureStage==="cleanup"?"interrupted":"unknown"}}:{}),
          });
      }
    };

/** Explicit pilot-only migration operation, behind existing service authentication. */
export const executeBuildVerificationMigrationRoute:RequestHandler=async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 try{
  const ownerKey=req.header("x-actor-key")??"",attemptId=req.header("x-request-id")??"";
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!/^u:[a-f0-9]{64}$/.test(ownerKey)||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(attemptId))return res.status(403).json({ok:false});
  const detached=Boolean(req.is(DETACHED_WORKER_CONTENT_TYPE));
  if(detached&&(!detachedWorkerAdmissionAllowed(ownerKey)||!Buffer.isBuffer(req.body)))return res.status(403).json({ok:false});
  const request=detached?await resolveWorkerCandidateFrame(takeDetachedWorkerBody(req),ownerKey):parseTrustedBuildJobRequest(req.body, detachedWorkerAdmissionAllowed(req.header("x-actor-key")));
  if(request.operation!=="production-build")return res.status(400).json({ok:false});
  assertTanstackWorkerBuildRequest(request);
  const scope={ownerKey,environment:"verification" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256:workerVerificationSnapshot(request)};
  if(!standaloneVerificationMigrationAllowed(scope))return res.status(403).json({ok:false});
  const result=await withZoeBuildBuildSlot(()=>dispatchScopedVerificationMigration(request,scope,{workspaceRoot:env.workspaceRoot,filesystemPolicy:env.workspaceFilesystemPolicy,sandboxUser:`${env.execUid}:${env.execGid}`}));
  return res.status(200).json({ok:true,result});
 }catch(error){
  const code=error instanceof Error&&error.message==="APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED"?"APP_DATABASE_MIGRATION_COMPLETION_UNCONFIRMED":"APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED";
  return res.status(409).json({ok:false,code});
 }
};

/** Separate private service-authenticated development operation. No generic
 * build, verification request or user source can supply this authority. */
export const executeBuildDevelopmentMigrationRoute:RequestHandler=async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 try{
  const ownerKey=req.header("x-actor-key")??"",attemptId=req.header("x-request-id")??"";
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!/^u:[a-f0-9]{64}$/.test(ownerKey)||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(attemptId))return res.status(403).json({ok:false});
  let envelope:ReturnType<typeof parseDevelopmentMigrationEnvelope>;
  if(req.is(DETACHED_WORKER_CONTENT_TYPE)){
   if(!detachedWorkerAdmissionAllowed(ownerKey)||!Buffer.isBuffer(req.body))return res.status(403).json({ok:false});
   const frame=decodeDevelopmentMigrationFrame(takeDetachedWorkerBody(req));
   envelope={ticket:frame.ticket,request:await resolveWorkerCandidateFrame(frame.source,ownerKey)};
  }else envelope=parseDevelopmentMigrationEnvelope(req.body);
  const {request,ticket}=envelope;
  if(request.operation!=="production-build"||request.browserChecks!==undefined)return res.status(400).json({ok:false});
  assertTanstackWorkerBuildRequest(request);
  const identity={ownerKey,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256:workerVerificationSnapshot(request)};
  if(!standaloneDevelopmentMigrationAllowed(identity))return res.status(403).json({ok:false});
  // Dispatcher owns the existing build slot; never acquire it twice.
  const result=await dispatchAuthenticatedStandaloneDevelopmentMigration(request,identity,{workspaceRoot:env.workspaceRoot,filesystemPolicy:env.workspaceFilesystemPolicy,sandboxUser:`${env.execUid}:${env.execGid}`},ticket);
  return res.status(200).json({ok:true,result});
 }catch{return res.status(409).json({ok:false,code:"APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED"});}
};

// Shared bounded compiler rejection. No raw compiler output crosses Runner.
function sendScopedBuildFailure(res:Parameters<RequestHandler>[1],error:unknown,candidatePaths:ReadonlySet<string>,candidateSources:ReadonlyMap<string,string>):boolean {
 const stepFailure=classifyProductionBuildStepFailure(error);if(!stepFailure)return false;
 console.warn("[build/jobs/production-build] isolated step rejected",{stage:stepFailure.stage,kind:stepFailure.failure,code:stepFailure.code});
 const report=error instanceof TrustedProductionBuildStepFailure?error.diagnostics:undefined;
 const buildDiagnostic=report&&report.stage===stepFailure.stage?{stage:report.stage,category:report.category,exitCode:report.exitCode,oomKilled:report.oomKilled,timedOut:report.timedOut,logProbe:report.logProbe,errorCode:report.errorCode,
 compilerDiagnostics:(report.compilerDiagnostics??[]).filter(item=>item.path===null||candidatePaths.has(item.path)),
 ...(report.buildFeedback?{buildFeedback:{tool:report.buildFeedback.tool,issues:scopeBundlerIssues(report.buildFeedback.issues,candidateSources)}}:{})}:undefined;
 res.status(stepFailure.status).json({ok:false,code:stepFailure.code,error:stepFailure.message,...(buildDiagnostic?{buildDiagnostic}:{})});return true;
}

/** Compiler-only admission, separate from migration and runtime receipts. */
export const executeBuildVerificationCompilerRoute:RequestHandler=async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 let sources:ReadonlyMap<string,string>=new Map();
 try{
  const ownerKey=req.header("x-actor-key")??"",attemptId=req.header("x-request-id")??"";
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!/^u:[a-f0-9]{64}$/.test(ownerKey)||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(attemptId))return res.status(403).json({ok:false});
  const detached=Boolean(req.is(DETACHED_WORKER_CONTENT_TYPE));
  if(detached&&(!detachedWorkerAdmissionAllowed(ownerKey)||!Buffer.isBuffer(req.body)))return res.status(403).json({ok:false});
  const request=detached?await resolveWorkerCandidateFrame(takeDetachedWorkerBody(req),ownerKey):parseTrustedBuildJobRequest(req.body, detachedWorkerAdmissionAllowed(req.header("x-actor-key")));
  if(request.operation!=="production-build"||request.browserChecks!==undefined)return res.status(400).json({ok:false});
  assertTanstackWorkerBuildRequest(request);
  const scope={ownerKey,environment:"verification" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256:workerVerificationSnapshot(request)};
  if(!standaloneVerificationCompilerAdmitted(scope,process.env))return res.status(403).json({ok:false});
  sources=new Map(request.files.map(f=>[f.path,f.content]));
  const result=await withZoeBuildBuildSlot(()=>executeTanstackWorkerVerificationCompiler(request,ownerKey,scope));
  return res.status(200).json({ok:true,result});
 }catch(error){if(sendScopedBuildFailure(res,error,new Set(sources.keys()),sources))return;return res.status(409).json({ok:false,code:"APP_DATABASE_COMPILER_UNCONFIRMED"});}
};

/** Explicit operator-only application runtime verification. */
export const executeBuildVerificationRuntimeRoute:RequestHandler=async(req,res)=>{
 res.setHeader("Cache-Control","no-store");
 let sources:ReadonlyMap<string,string>=new Map();
 try{
  const ownerKey=req.header("x-actor-key")??"",attemptId=req.header("x-request-id")??"";
  if(process.env.RUNNER_EXECUTION_POOL!=="zoebuild"||!/^u:[a-f0-9]{64}$/.test(ownerKey)||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(attemptId))return res.status(403).json({ok:false});
  const detached=Boolean(req.is(DETACHED_WORKER_CONTENT_TYPE));
  if(detached&&(!detachedWorkerAdmissionAllowed(ownerKey)||!Buffer.isBuffer(req.body)))return res.status(403).json({ok:false});
  const request=detached?await resolveWorkerCandidateFrame(takeDetachedWorkerBody(req),ownerKey):parseTrustedBuildJobRequest(req.body, detachedWorkerAdmissionAllowed(req.header("x-actor-key")));
  if(request.operation!=="production-build")return res.status(400).json({ok:false});
  assertTanstackWorkerBuildRequest(request);
  const scope={ownerKey,environment:"verification" as const,projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256:workerVerificationSnapshot(request)};
  if(!standaloneVerificationRuntimeAllowed(scope))return res.status(403).json({ok:false});
  sources=new Map(request.files.map(f=>[f.path,f.content]));
  const debug=req.header("x-zoebuild-browser-debug"),publication=req.header("x-zoebuild-publication-runtime");
  if((debug!==undefined&&debug!=="1")||(publication!==undefined&&(publication!=="1"||debug!==undefined)))return res.status(400).json({ok:false});
  if(debug==="1"){
    const progressScope={requestId:attemptId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion};
    const checks=parseBrowserFunctionalChecks(request.browserChecks);
    const result=await withZoeBuildBuildSlot(()=>standaloneBrowserDebugExchange.run(progressScope,ownerKey,checks,async next=>{
      const closed=await executeScopedStandaloneBrowserDebug(request,scope,{workspaceRoot:env.workspaceRoot,filesystemPolicy:env.workspaceFilesystemPolicy,sandboxUser:`${env.execUid}:${env.execGid}`},next);
      const ack=await requestStandaloneDatabaseVerificationAuthority(ownerKey,{action:"runtime-debug-close",projectId:scope.projectId,sourceVersion:scope.sourceVersion,attemptId,snapshotSha256:scope.snapshotSha256});
      if(!ack||typeof ack!=="object"||!("ok" in ack)||ack.ok!==true)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
      return closed;
    }));
    return res.status(200).json({ok:true,result});
  }
  const result=await withZoeBuildBuildSlot(()=>workerProgressRegistry.observe({requestId:attemptId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion},ownerKey,reportProgress=>dispatchScopedVerificationRuntime(request,scope,{workspaceRoot:env.workspaceRoot,filesystemPolicy:env.workspaceFilesystemPolicy,sandboxUser:`${env.execUid}:${env.execGid}`},{reportProgress,...(publication==="1"?{publication:true as const}:{})}),true));
  return res.status(200).json({ok:true,result});
 }catch(error){if(req.header("x-zoebuild-publication-runtime")==="1"&&error instanceof PublicationRuntimeAuthorityTimeout)return res.status(503).json({ok:false,code:"APP_DATABASE_PUBLICATION_AUTHORITY_TIMEOUT"});if(sendScopedBuildFailure(res,error,new Set(sources.keys()),sources))return;return res.status(409).json({ok:false,code:"APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED"}); }
};
