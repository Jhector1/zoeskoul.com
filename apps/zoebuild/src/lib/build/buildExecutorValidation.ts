import {isStandaloneRenderSmokeEvidence,STANDALONE_RENDER_SMOKE_MODE,STANDALONE_SKIPPED_READBACK_SHA256,standaloneRenderSmokeEvidence} from "@zoeskoul/build-executor-contracts";
import {standaloneCompilerIdentityValid} from "./zoeStandaloneDraftAuthority";
import "server-only";
import { createHash } from "node:crypto";
import { requireRunnerActorKey } from "@/lib/server/runnerActorKey";
import {runtimeVerificationPlan} from "./standaloneVerificationRuntimeJournal";
import { standaloneVerificationDatabaseAllowed } from "./standaloneVerificationDatabaseAuthority";
import type {
  DependencyLockBootstrapExecutionResponseV1,
  DependencyLockBootstrapJobRequestV1,
  ProductionBuildExecutionResponseV1,
  ProductionBuildJobRequestV1,
  TrustedBuildJobRequest,
  TrustedBuildJobValidationResponse,
} from "@zoeskoul/build-executor-contracts";
import {hasCandidateCommerceTransport,encodeDevelopmentMigrationFrame,isDevelopmentMigrationTransportTicket,parseBrowserFunctionalChecks,parseWorkerProgress,parseWorkerProgressScope,sameWorkerProgressScope,type WorkerProgress} from "@zoeskoul/build-executor-contracts";
import { runnerPost } from "@zoeskoul/platform-server/server/runnerClient";
import { detachedWorkerBody } from "./zoeTanstackWorkerTransport";

export async function validateTrustedBuildJobAtRunner(args: Readonly<{
  actorKey: string;
  request: TrustedBuildJobRequest;
}>): Promise<TrustedBuildJobValidationResponse> {
  const actorKey = args.actorKey.trim();
  if (!actorKey) throw new Error("ZoeBuild runner actor key is required.");
  return runnerPost<TrustedBuildJobValidationResponse>(
    "/build/jobs/validate",
    actorKey,
    args.request,
  );
}

export async function executeTrustedDependencyLockBootstrapAtRunner(args: Readonly<{
  actorKey: string;
  request: DependencyLockBootstrapJobRequestV1;
}>): Promise<DependencyLockBootstrapExecutionResponseV1> {
  const actorKey = args.actorKey.trim();
  if (!actorKey) {
    throw new Error("ZoeBuild runner actor key is required.");
  }

  return runnerPost<DependencyLockBootstrapExecutionResponseV1>(
    "/build/jobs/dependency-lock-bootstrap",
    actorKey,
    args.request,
  );
}


export async function executeTrustedProductionBuildAtRunner(
  args: Readonly<{
    actorKey: string;
    request:
      ProductionBuildJobRequestV1;
    requestId?: string;
    onProgress?:(progress:WorkerProgress)=>Promise<void>;
  }>,
): Promise<
  ProductionBuildExecutionResponseV1
> {
  const actorKey =
    args.actorKey.trim();

  if (!actorKey) {
    throw new Error(
      "ZoeBuild runner actor key is required.",
    );
  }

  const detachedBody = detachedWorkerBody(args.request);
  const build=runnerPost<
    ProductionBuildExecutionResponseV1
  >(
    "/build/jobs/production-build",
    actorKey,
    args.request,
    {...(detachedBody?{detachedWorkerBody:detachedBody}:{}),...(args.requestId?{requestId:args.requestId}:{})},
  );
  return observeWorkerProgress(build,actorKey,parseWorkerProgressScope({requestId:args.requestId,buildProjectId:args.request.buildProjectId,sourceVersion:args.request.sourceVersion}),args.onProgress);

}

/** Read-only observation of the exact existing request. Scoped runtime uses the
 * same endpoint with a bounded history so fast browser actions are not lost. */
async function observeWorkerProgress<T>(build:Promise<T>,actorKey:string,scope:ReturnType<typeof parseWorkerProgressScope>,onProgress?: (progress:WorkerProgress)=>Promise<void>,history=false):Promise<T>{
  if(!scope||!onProgress)return build;
  const stop=new AbortController();let last=0;
  const read=async(signal:AbortSignal,cancelProcessing?:AbortSignal)=>{
    try{
      const data=await runnerPost<{ok?:boolean;scope?:unknown;progress?:unknown;history?:unknown}>("/build/jobs/production-build/progress",actorKey,scope,{signal});
      const observedScope=parseWorkerProgressScope(data?.scope),observed=parseWorkerProgress(data?.progress);
      if(signal.aborted||data?.ok!==true||!observedScope||!sameWorkerProgressScope(scope,observedScope)||!observed)return;
      const entries=history&&Array.isArray(data.history)&&data.history.length<=64?data.history.map(parseWorkerProgress):[observed];
      if(entries.some(x=>!x)||entries.some((x,i)=>i>0&&x!.sequence!==entries[i-1]!.sequence+1)||entries.at(-1)?.sequence!==observed.sequence)return;
      for(const item of entries){if(cancelProcessing?.aborted)break;if(!item||item.sequence<=last)continue;await onProgress(item);last=item.sequence;}
    }catch{/* presentation unavailable; never retry or change the original operation */}
  };
  const observer=(async()=>{
    while(!stop.signal.aborted){
      await read(AbortSignal.any([stop.signal,AbortSignal.timeout(2500)]),stop.signal);
      if(!stop.signal.aborted)await new Promise<void>(resolve=>{
        const done=()=>{clearTimeout(timer);stop.signal.removeEventListener("abort",done);resolve();};
        const timer=setTimeout(done,1500);stop.signal.addEventListener("abort",done,{once:true});
      });
    }
  })();
  try{return await build;}finally{stop.abort();await observer;if(history)await read(AbortSignal.timeout(2500));}
}

/** Explicit internal dispatch. Never used by ordinary application builds.
 * The authority independently verifies the owner, revision and ready allocation. */
export async function executeScopedVerificationMigrationAtRunner(args:Readonly<{ownerId:string;attemptId:string;request:ProductionBuildJobRequestV1}>){
 const {request,attemptId}=args;
 const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
 const scope={projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256};
 if(!standaloneVerificationDatabaseAllowed(scope)||request.browserChecks!==undefined||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(attemptId))throw Error("APP_DATABASE_VERIFICATION_DISPATCH_DENIED");
 const actorKey=await requireRunnerActorKey(args.ownerId),detachedBody=detachedWorkerBody(request);
 const response=await runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string}}>("/build/jobs/verification-migration",actorKey,request,{requestId:attemptId,...(detachedBody?{detachedWorkerBody:detachedBody}:{})});
 if(response?.ok!==true||response.result?.state!=="migration-history-verified"||response.result.projectId!==scope.projectId||response.result.sourceVersion!==scope.sourceVersion||response.result.attemptId!==attemptId||response.result.snapshotSha256!==snapshotSha256)throw Error("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
 return Object.freeze({...scope,state:"migration-history-verified" as const});
}

/** Private development DDL, exact scope and opaque signed ticket. Never retry
 * or return a credential/ticket on an ambiguous transport result. */
export async function executeScopedDevelopmentMigrationAtRunner(args:Readonly<{ownerId:string;attemptId:string;ticket:string;request:ProductionBuildJobRequestV1}>){
 const {request,attemptId,ticket}=args;
 const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
 const scope={projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256};
 const fail=()=>Error("APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
 if(!standaloneVerificationDatabaseAllowed(scope)||!isDevelopmentMigrationTransportTicket(ticket)||request.browserChecks!==undefined)throw fail();
 try{
  const actorKey=await requireRunnerActorKey(args.ownerId),frame=detachedWorkerBody(request);
  const detached=frame?encodeDevelopmentMigrationFrame(ticket,new Uint8Array(frame)):undefined;
  const response=await runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string}}>("/build/jobs/development-migration",actorKey,{ticket,request},{requestId:attemptId,...(detached?{detachedWorkerBody:detached}:{})});
  const v=response?.result;
  if(response?.ok!==true||v?.state!=="development-migration-history-verified"||v.projectId!==scope.projectId||v.sourceVersion!==scope.sourceVersion||v.attemptId!==attemptId||v.snapshotSha256!==snapshotSha256)throw fail();
  return Object.freeze({...scope,state:"development-migration-history-verified" as const});
 }catch{throw fail();}
}

/** Isolated compilation only. No allocation, migration, runtime claim or promotion. */
export async function executeScopedVerificationCompilerAtRunner(args:Readonly<{ownerId:string;attemptId:string;request:ProductionBuildJobRequestV1;assertAuthorized:()=>Promise<void>}>){
 const {request,attemptId}=args;
 const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
 const scope={projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256};
 if(!standaloneCompilerIdentityValid({...scope,ownerId:args.ownerId})||request.browserChecks!==undefined)throw Error("APP_DATABASE_COMPILER_ADMISSION_DENIED");
 const actorKey=await requireRunnerActorKey(args.ownerId),detachedBody=detachedWorkerBody(request);
 await args.assertAuthorized();
 const response=await runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string}}>("/build/jobs/verification-compile",actorKey,request,{requestId:attemptId,...(detachedBody?{detachedWorkerBody:detachedBody}:{})});
 if(response?.ok!==true||response.result?.state!=="database-compiler-verified-unpromoted"||response.result.projectId!==scope.projectId||response.result.sourceVersion!==scope.sourceVersion||response.result.attemptId!==attemptId||response.result.snapshotSha256!==snapshotSha256)throw Error("APP_DATABASE_COMPILER_UNCONFIRMED");
 await args.assertAuthorized();
 return Object.freeze({...scope,state:"database-compiler-verified-unpromoted" as const});
}

/** Private scoped dispatch; caller owns a current prepared checkpoint and the
 * exact succeeded migration. No automatic retries, no source promotion. */
export async function executeScopedVerificationRuntimeAtRunner(args:Readonly<{ownerId:string;attemptId:string;request:ProductionBuildJobRequestV1;verificationPlan:import("./standaloneDraftVerificationPlan").StandaloneDraftVerificationPlan;commerceRequired?:true;assertAuthorized:()=>Promise<void>;onProgress?:(progress:WorkerProgress)=>Promise<void>}>){
 const {request,attemptId}=args;
 const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
 const scope={projectId:request.buildProjectId,sourceVersion:request.sourceVersion,attemptId,snapshotSha256};
 const browser=parseBrowserFunctionalChecks(request.browserChecks),browserSha256=createHash("sha256").update(JSON.stringify(browser),"utf8").digest("hex");
 const plan=runtimeVerificationPlan(args.verificationPlan,args.commerceRequired),apiSha256=plan.apiSha256;
 const fail=()=>{throw Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");};
 if(!standaloneVerificationDatabaseAllowed(scope)||(apiSha256!==null&&!/^[a-f0-9]{64}$/.test(apiSha256))||plan.browserSha256!==browserSha256)return fail();
 const actorKey=await requireRunnerActorKey(args.ownerId),detachedBody=detachedWorkerBody(request);
 await args.assertAuthorized();
 // The checkpoint determines required capabilities; a missing transport cannot
 // silently downgrade a commerce-required application to database-only.
 if(!!plan.commerceRequired!==hasCandidateCommerceTransport(request.files))return fail();
 const dispatch=()=>observeWorkerProgress(runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string;artifactSha256?:string;functionalVerification?:{planSha256?:string;stepsPassed?:number}|null;smokeEvidence?:unknown;privateApiVerification?:{planSha256?:string;stepsPassed?:number}|null;readback?:{readbackSha256?:string;checksPassed?:number;state?:unknown}}}>("/build/jobs/verification-runtime",actorKey,request,{requestId:attemptId,...(detachedBody?{detachedWorkerBody:detachedBody}:{})}),actorKey,parseWorkerProgressScope({requestId:attemptId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion}),args.onProgress,true);
 const authorized=plan.commerceRequired?await (await import("../commerce/candidateCommerceAuthority")).withCandidateCommerceGrant({actorKey,projectId:scope.projectId,sourceVersion:scope.sourceVersion,verificationId:attemptId,snapshotSha256},args.ownerId,dispatch):null;
 if(authorized&&authorized.successfulReads<1)return fail();
 const response=authorized?authorized.result:await dispatch();
 const v=response?.result;
 if(plan.verificationMode===STANDALONE_RENDER_SMOKE_MODE){
  if(response?.ok!==true||v?.state!=="database-runtime-smoke-verified-unpromoted"||v.projectId!==scope.projectId||v.sourceVersion!==scope.sourceVersion||v.attemptId!==attemptId||v.snapshotSha256!==snapshotSha256||typeof v.artifactSha256!=="string"||!/^[a-f0-9]{64}$/.test(v.artifactSha256)||v.functionalVerification!==null||v.privateApiVerification!==null||!isStandaloneRenderSmokeEvidence(v.smokeEvidence)||Object.keys(v.smokeEvidence).length!==4||v.readback?.readbackSha256!==STANDALONE_SKIPPED_READBACK_SHA256||v.readback.checksPassed!==0||v.readback.state!=="skipped")return fail();
  await args.assertAuthorized();
  return Object.freeze({...scope,state:"database-runtime-smoke-verified-unpromoted" as const,artifactSha256:v.artifactSha256,functionalVerification:null,privateApiVerification:null,smokeEvidence:standaloneRenderSmokeEvidence(),readback:{readbackSha256:STANDALONE_SKIPPED_READBACK_SHA256,checksPassed:0,state:"skipped" as const}});
 }
 if(response?.ok!==true||v?.state!=="database-runtime-readback-verified-unpromoted"||v.smokeEvidence!==undefined||v.readback?.state!==undefined||v.projectId!==scope.projectId||v.sourceVersion!==scope.sourceVersion||v.attemptId!==attemptId||v.snapshotSha256!==snapshotSha256||typeof v.artifactSha256!=="string"||!/^[a-f0-9]{64}$/.test(v.artifactSha256)||v.functionalVerification?.planSha256!==browserSha256||v.functionalVerification.stepsPassed!==browser.length||(apiSha256===null?v.privateApiVerification!==null:v.privateApiVerification?.planSha256!==apiSha256||typeof v.privateApiVerification.stepsPassed!=="number"||!Number.isSafeInteger(v.privateApiVerification.stepsPassed)||v.privateApiVerification.stepsPassed<1||v.privateApiVerification.stepsPassed>8)||typeof v.readback?.readbackSha256!=="string"||!/^[a-f0-9]{64}$/.test(v.readback.readbackSha256)||typeof v.readback.checksPassed!=="number"||!Number.isSafeInteger(v.readback.checksPassed)||v.readback.checksPassed<1||v.readback.checksPassed>4||v.readback.readbackSha256!==plan.readbackSha256||v.readback.checksPassed!==plan.checks.length)return fail();
 await args.assertAuthorized();
 return Object.freeze({...scope,state:"database-runtime-readback-verified-unpromoted" as const,artifactSha256:v.artifactSha256,functionalVerification:v.functionalVerification,privateApiVerification:v.privateApiVerification?{planSha256:apiSha256!,stepsPassed:v.privateApiVerification.stepsPassed!}:null,readback:v.readback});
}

/** Interactive control uses the existing authenticated runtime and progress routes.
 * Only the owner-authorized synthetic allocation can receive runtime credentials.
 * No retry of a selected command or any ambiguous dispatch. */
export async function executeScopedBrowserDebugAtRunner(args:Readonly<{ownerId:string;attemptId:string;request:ProductionBuildJobRequestV1;assertAuthorized:()=>Promise<void>;nextCommand:(observation:import("@zoeskoul/build-executor-contracts").BrowserDebugObservation)=>Promise<import("@zoeskoul/build-executor-contracts").BrowserDebugCommand>}>){
 const {request,attemptId}=args;
 const {parseBrowserDebugMessage,parseBrowserDebugCommand}=await import("@zoeskoul/build-executor-contracts");
 const checks=parseBrowserFunctionalChecks(request.browserChecks);
 const snapshotSha256=createHash("sha256").update(JSON.stringify({files:request.files,binaryFiles:request.binaryFiles??[]}),"utf8").digest("hex");
 const scope=parseWorkerProgressScope({requestId:attemptId,buildProjectId:request.buildProjectId,sourceVersion:request.sourceVersion});
 if(!scope)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
 const actorKey=await requireRunnerActorKey(args.ownerId),detachedBody=detachedWorkerBody(request);
 await args.assertAuthorized();
 let done=false;let expected=0,closed=false;
 const build=runnerPost<{ok?:boolean;result?:{state?:string;projectId?:string;sourceVersion?:number;attemptId?:string;snapshotSha256?:string;artifactSha256?:string}}>("/build/jobs/verification-runtime",actorKey,request,{requestId:attemptId,browserDebug:true,...(detachedBody?{detachedWorkerBody:detachedBody}:{})});
 // Attach settlement handlers immediately. A losing poll must never leak a rejected promise.
 const settled=build.then(value=>({value}),error=>({error})).finally(()=>{done=true;});
 const deadline=Date.now()+12*60_000;
 try{
  while(!done&&!closed){
   if(Date.now()>=deadline)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
   await args.assertAuthorized();
   const reply=await runnerPost<{ok?:boolean;observation?:unknown}>("/build/jobs/production-build/progress",actorKey,{scope,debug:"read"},{signal:AbortSignal.timeout(2500)}).catch(()=>null);
   if(done)break;
   if(reply?.ok===true){
    const observation=parseBrowserDebugMessage(reply.observation);
    if(observation.kind!=="debug-observation"||observation.sequence!==expected)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
    const command=parseBrowserDebugCommand(await args.nextCommand(observation),checks);
    await args.assertAuthorized();
    if(done)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
    const ack=await runnerPost<{ok?:boolean}>("/build/jobs/production-build/progress",actorKey,{scope,debug:"submit",sequence:expected,command},{signal:AbortSignal.timeout(5000)});
    if(ack?.ok!==true)throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
    expected++;closed=command.op==="close";
   }else await new Promise<void>(resolve=>setTimeout(resolve,250));
  }
  const final=await settled;
  if("error" in final)throw final.error;
  const v=final.value.result;
  if(!closed||final.value.ok!==true||v?.state!=="database-browser-debug-closed"||v.projectId!==request.buildProjectId||v.sourceVersion!==request.sourceVersion||v.attemptId!==attemptId||v.snapshotSha256!==snapshotSha256||typeof v.artifactSha256!=="string"||!/^[a-f0-9]{64}$/.test(v.artifactSha256))throw Error("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  await args.assertAuthorized();
  return {state:"database-browser-debug-closed" as const,attemptId,snapshotSha256,artifactSha256:v.artifactSha256};
 }catch(error){
  if(!done)await runnerPost("/build/jobs/production-build/progress",actorKey,{scope,debug:"cancel"},{signal:AbortSignal.timeout(2500)}).catch(()=>null);
  // The original dispatch retains its durable journal even if transport cleanup is unknown.
  throw error;
 }
}
