import {SOURCE_VERIFICATION_POLICY,isBrowserQualityEvidence,type BrowserQualityEvidence,type MissingPassiveResource} from "@zoeskoul/build-executor-contracts";
import {missingRenderedMedia} from "./tanstackPublicMedia.js";
import {PublicationRuntimeAuthorityTimeout,PUBLICATION_DATABASE_PROBE_WORKER_MS} from "./publicationRuntimeAuthorityBudget.js";
import {WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION,isStandaloneRenderSmokeChecks} from "@zoeskoul/build-executor-contracts";
import type {StandaloneBrowserRequest,StandaloneBrowserReply} from "./standaloneBrowserTransport.js";
import type {StandalonePrivateApiEvidence,StandalonePrivateApiCheck} from "./standalonePrivateApiChecks.js";
import type { TanstackWorkerArtifactV1, TanstackWorkerRuntimeSmokeV1, TanstackWorkerSsrDiagnosticV1, TanstackWorkerHealthDiagnosticV1, TanstackWorkerBrowserDiagnosticV1, BrowserFunctionalChecks, BrowserFunctionalEvidence } from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {isTanstackWorkerBrowserDiagnostic,parseBrowserFunctionalChecks} from "@zoeskoul/build-executor-contracts";
import type {BrowserTerminal} from "./tanstackPreviewThumbnail.js";
import { performance } from "node:perf_hooks";
import { BROWSER_DEBUG_WINDOW_MS, browserVerificationWindowMs, VERIFICATION_SLOT_WAIT_MS } from "./tanstackBrowserVerificationPolicy.js";
import { docker } from "../docker/dockerClient.js";
import { buildProductionBuildContainerOptions } from "./executeProductionBuild.js";
import type { DependencyLayerLease } from "./previewDependencyLayerStore.js";
import { verifyCompiledAssetHttpInsideSandbox, fetchStandaloneBrowserInsideSandbox, fetchTanstackHttpInsideSandbox, probeStandaloneDatabaseInsideSandbox, probeTanstackListenerInsideSandbox, retireTanstackHttpWorker } from "./tanstackPreviewDockerTransport.js";
import { diagnoseTanstackSsrResponse, TANSTACK_PREVIEW_OFFLINE_ENV } from "./tanstackPreviewRuntimePolicy.js";
import {ZOEBUILD_RENDERER_LIMITS,healthHttpEvidence,healthHttpFailure,type HealthHttpEvidence} from "@zoeskoul/build-executor-contracts";
import {publicMediaResource} from "@zoeskoul/build-executor-contracts";
import {decodedAssetBytes} from "./compiledAssetRelay.js";
import { APPLICATION_HEALTH_ACCEPT, workerSmokeCommand, selectWorkerSmokeAssets } from "./tanstackWorkerRuntimePolicy.js";
import { readTanstackWorkerArtifact } from "./tanstackWorkerArtifact.js";
import {attachStandaloneDatabaseSandbox,type StandaloneDatabaseSandbox,type StandaloneVerificationExecutionScope} from "./standaloneDatabaseSandbox.js";

export function workerSmokeContainerOptions(workspaceDir: string, artifact: TanstackWorkerArtifactV1, runId: string, dependencies?: Readonly<{immutableImageId:string; dependencyLease?:DependencyLayerLease}>) {
  const command = workerSmokeCommand(artifact,WEBSITE_NATIVE_BINARY_MIME_BY_EXTENSION);
  const base = buildProductionBuildContainerOptions({workspaceDir, command, step:"build", ...dependencies});
  const options = {...base,
    Env:[...base.Env, TANSTACK_PREVIEW_OFFLINE_ENV, "NODE_ENV=production"],
    Labels:{...base.Labels,"com.zoeskoul.runner.tanstack-run":runId,
      "com.zoeskoul.runner.build-step":"worker-runtime"},
    HostConfig:{...base.HostConfig, Binds:[`${workspaceDir}:/workspace:ro`,...base.HostConfig.Binds.slice(1)],
      NetworkMode:"none", LogConfig:{Type:"local",Config:{"max-size":"1m","max-file":"1","compress":"false"}}},
  };
  const h=options.HostConfig;
  if (!/^[1-9]\d*:\d+$/.test(options.User) || h.Privileged !== false || h.ReadonlyRootfs !== true ||
      !h.CapDrop.includes("ALL") || !h.SecurityOpt.includes("no-new-privileges:true") ||
      ![h.Memory,h.CpuQuota,h.CpuPeriod,h.PidsLimit].every(n=>Number.isFinite(n)&&n>0) ||
      h.MemorySwap!==h.Memory || !/^\/[^:\r\n]+$/.test(workspaceDir))
    throw new Error("Unsafe Worker smoke sandbox.");
  return options;
}

type BrowserGet = (path:string,accept:string)=>Promise<Readonly<{status:number;headers:Readonly<Record<string,string>>;bodyBase64:string}>>;

/** Bounded HTTP and optional home-page browser smoke, not functional acceptance. */
export async function runTanstackWorkerRuntimeSmoke(input: Readonly<{
  workspaceDir:string; artifact:TanstackWorkerArtifactV1; runId:string;
  onContainerCreated:(id:string)=>Promise<void>; onContainerRemoved:()=>Promise<void>;
  reportProgress?:(stage:string)=>void;
  general?: true;
  verifyBrowser?:(get:BrowserGet,windowMs:number,statefulGet?:(request:StandaloneBrowserRequest)=>Promise<StandaloneBrowserReply>)=>Promise<BrowserTerminal | {kind:"debug-closed"}>;
  browserChecks?:BrowserFunctionalChecks;
  dependencies?: Readonly<{immutableImageId:string; dependencyLease?:DependencyLayerLease}>;
  databaseRuntime?:Readonly<{scope:StandaloneVerificationExecutionScope;openRuntimeBinding(scope:StandaloneVerificationExecutionScope):Promise<StandaloneDatabaseSandbox>;apiChecks?:readonly StandalonePrivateApiCheck[];debug?:true;publicationRuntime?:true}>;
}>):Promise<TanstackWorkerRuntimeSmokeV1 & {privateApiVerification?:StandalonePrivateApiEvidence;debugClosed?:true;standaloneRenderSmoke?:true}> {
  let stage: Extract<TanstackWorkerRuntimeSmokeV1,{state:"failed"}>["stage"]="configuration";
  let homeStatus:500|undefined;
  let ssrDiagnostic:TanstackWorkerSsrDiagnosticV1|undefined;
  let healthHttp:HealthHttpEvidence|undefined;
  let healthDiagnostic:TanstackWorkerHealthDiagnosticV1|undefined;
  let browserQuality:BrowserQualityEvidence|undefined;
  let browserDiagnostic:TanstackWorkerBrowserDiagnosticV1|undefined;
  const planSha256=input.browserChecks?createHash("sha256").update(JSON.stringify(parseBrowserFunctionalChecks(input.browserChecks)),"utf8").digest("hex"):undefined;
  let functionalFailure:Extract<BrowserFunctionalEvidence,{failedStep:number}>|undefined;
  let functionalSuccess:Extract<BrowserFunctionalEvidence,{stepsPassed:number}>|undefined;
  const failed=():TanstackWorkerRuntimeSmokeV1=>({state:"failed",stage,artifactSha256:input.artifact.sha256,
    ...(stage==="ssr" && homeStatus===500 ? {homeStatus} : {}),
    ...(stage==="ssr" && ssrDiagnostic ? {ssrDiagnostic} : {}),
    ...(stage==="health" && healthDiagnostic ? {healthDiagnostic,...(healthHttp?{healthHttp}:{})} : {}),
    ...(stage==="browser" && browserDiagnostic ? {browserDiagnostic,...(browserQuality?{browserQuality}:{})} : {}),
    ...(stage==="browser" && functionalFailure ? {functionalVerification:functionalFailure} : {})});
  let options:ReturnType<typeof workerSmokeContainerOptions>;
  if(input.browserChecks && (!input.general || !input.verifyBrowser))return failed();
  if(input.databaseRuntime&&(!input.general||!input.verifyBrowser||!input.browserChecks?.length||!input.dependencies))return failed();
  // Stateful browser verification is bound to the authenticated private
  // database runtime lease, never an operator-selected environment identity.
  const browserOnly=!!input.databaseRuntime;
  const renderSmoke=browserOnly&&isStandaloneRenderSmokeChecks(input.browserChecks);
  if(browserOnly&&(input.databaseRuntime?.apiChecks!==undefined||(renderSmoke?!!input.databaseRuntime?.debug:!input.browserChecks?.some(step=>step.op==="click"))))return failed();
  let successfulBrowserMutation=false;
  let debugClosed=false;
  // Only trusted, fixed classifications. Do not log application text, URLs,
  // passwords, SQL, cookies, errors, or response bodies from a candidate.
  let privateFailure:"runtime-stage-failed"|"runtime-binding-failed"|"runtime-attach-failed"|"runtime-container-create-failed"|"browser-rejected"|"browser-mutation-unverified"|"browser-unavailable"|"runtime-lease-revoked"="runtime-stage-failed";
  const privateOutcome=(outcome:"browser-passed"|"failed"|"passed")=>{
    if(!input.databaseRuntime)return;
    console.info("[ZOE-DB-RUNTIME-OUTCOME]",{runId:input.runId,attemptId:input.databaseRuntime.scope.attemptId,outcome,stage,
      ...(outcome==="failed"?{reason:privateFailure,
        ...(isTanstackWorkerBrowserDiagnostic(browserDiagnostic)?{browserDiagnostic}:{}),
        ...(functionalFailure?{failedStep:functionalFailure.failedStep}:{}),
      }:{}),
      ...(outcome==="browser-passed"&&functionalSuccess?{browserSteps:functionalSuccess.stepsPassed}:{}),
    });
  };
  let binding:StandaloneDatabaseSandbox|undefined;
  try { options=workerSmokeContainerOptions(input.workspaceDir,input.artifact,input.runId,input.dependencies); }
  catch { return failed(); }
  // Observations only. Liveness comes from the isolated container and
  // loopback listener, without dispatch through customer routing.
  const observed={processStarted:false,listenerReady:false,httpReached:false,ssrPassed:false,
    databaseRequired:browserOnly,databasePassed:false,applicationHealthRequired:!browserOnly,
    applicationHealthPassed:false,clientAssetsPassed:false};
  let stageStart=performance.now();
  const recordStage=(name:string)=>{
    console.info("[ZOE-WORKER-SMOKE-STAGE]",{runId:input.runId,stage:name,elapsedMs:Math.round(performance.now()-stageStart)});
    stageStart=performance.now();
  };
  const advance=(next:Extract<TanstackWorkerRuntimeSmokeV1,{state:"failed"}>["stage"])=>{recordStage(stage);stage=next;input.reportProgress?.(next);};
  stage="startup";input.reportProgress?.(stage);
  let container:Awaited<ReturnType<typeof docker.createContainer>>;
  try{
    if(input.databaseRuntime){
      privateFailure="runtime-binding-failed";
      binding=await input.databaseRuntime.openRuntimeBinding(input.databaseRuntime.scope);
      privateFailure="runtime-attach-failed";
      const runtimeOptions=await attachStandaloneDatabaseSandbox({...options,HostConfig:{...options.HostConfig,LogConfig:{Type:"none",Config:{}}}},binding,"runtime",input.databaseRuntime.scope);
      privateFailure="runtime-container-create-failed";
      container=await docker.createContainer(runtimeOptions);
    }else{
      container=await docker.createContainer(options);
    }
  }catch(error){
    if(input.databaseRuntime){privateOutcome("failed");recordStage(stage);}
    if(binding)await binding.close();
    if(error instanceof PublicationRuntimeAuthorityTimeout)throw error;
    if(input.databaseRuntime)return failed();
    throw error;
  }
  privateFailure="runtime-stage-failed";
  let result:TanstackWorkerRuntimeSmokeV1 & {privateApiVerification?:StandalonePrivateApiEvidence;debugClosed?:true;standaloneRenderSmoke?:true};
  try {
    await input.onContainerCreated(container.id);
    await container.start();
    observed.processStarted=true;
    const until=performance.now()+45_000;
    let hardDeadline=performance.now()+75_000;
    const bounded = async <T>(operation: Promise<T>, deadline: number): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([operation,new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new Error("Worker smoke deadline.")),Math.max(1,deadline-performance.now()));
        })]);
      } finally { if(timer) clearTimeout(timer); }
    };
    let listening=false;
    while(performance.now()<until) {
      listening=await bounded(probeTanstackListenerInsideSandbox(container.id,500),until).catch(()=>false);
      if(listening) break;
      if(performance.now()>=until || !(await bounded(container.inspect(),until)).State.Running) break;
      await new Promise(resolve=>setTimeout(resolve,200));
    }
    if(!listening || performance.now()>=until) throw new Error("Worker listener unavailable.");
    observed.listenerReady=true;
    const largeClientAssets=new Map(input.artifact.files.filter(asset=>asset.path.startsWith("client/")&&decodedAssetBytes(asset.data)>ZOEBUILD_RENDERER_LIMITS.responseBodyBytes).map(asset=>["/"+asset.path.slice(7),asset.data] as const));
    const get=(path:string,accept:string)=>{
      if(performance.now()>=hardDeadline) throw new Error("Worker smoke deadline.");
      const large=(accept==="*/*"||accept==="text/css")?largeClientAssets.get("/"+(publicMediaResource(path.slice(1))?.path??path.slice(1))):undefined;
      return bounded(large!==undefined?verifyCompiledAssetHttpInsideSandbox(container.id,path,accept,large):fetchTanstackHttpInsideSandbox(container.id,{method:"GET",path,headers:{accept},bodyBase64:""}),hardDeadline);
    };
    advance("ssr");
    const home=await Promise.resolve().then(()=>get("/","text/html")).catch(error=>{
      if(input.general){
        // The private transport already uses closed, source-free failure stages.
        const transportStage=error instanceof Error && error.name==="TanstackPreviewTransportError" && "stage" in error ? error.stage : null;
        const safeStage=transportStage==="docker_exec_create" || transportStage==="docker_exec_attach" || transportStage==="queue_capacity" ||
          transportStage==="worker_protocol" || transportStage==="loopback_connection" || transportStage==="vite_request" ||
          transportStage==="vite_response" || transportStage==="deadline" ? transportStage : "unknown";
        ssrDiagnostic={code:"SSR_TRANSPORT_FAILURE",stage:safeStage};
      }
      throw error;
    });
    observed.httpReached=true;
    const ssrFailure=diagnoseTanstackSsrResponse(home);
    if(ssrFailure) {
      if(input.general){
        if(home.status===500)homeStatus=500;
        else ssrDiagnostic=ssrFailure;
      }
      throw new Error("Worker SSR not ready.");
    }
    observed.ssrPassed=true;
    advance("health");
    // Browser-only applications need not implement a platform-specific health route.
    // Repeat an actual SSR readiness probe; no synthetic HTTP health success.
    const healthGet=async(path:string,accept:string)=>{
      try{return path==="/api/health"?await bounded(fetchTanstackHttpInsideSandbox(container.id,
        {method:"GET",path,headers:{accept},bodyBase64:""},{healthProbe:true}),hardDeadline):await get(path,accept);}catch(error){
        const transportStage=error instanceof Error&&error.name==="TanstackPreviewTransportError"&&"stage" in error?error.stage:null;
        healthDiagnostic=transportStage==="queue_capacity"?"HEALTH_TRANSPORT_BUSY":
          transportStage==="docker_exec_create"||transportStage==="docker_exec_attach"?"HEALTH_TRANSPORT_DOCKER_UNAVAILABLE":"HEALTH_TRANSPORT_UNCONFIRMED";
        throw error;
      }
    };
    if(browserOnly){
      healthDiagnostic="HEALTH_DATABASE_UNCONFIRMED";
      if(!binding?.isOpen()||!await bounded(input.databaseRuntime?.publicationRuntime
        ?probeStandaloneDatabaseInsideSandbox(container.id,PUBLICATION_DATABASE_PROBE_WORKER_MS,true)
        :probeStandaloneDatabaseInsideSandbox(container.id),hardDeadline))
        throw Error("Worker database unavailable.");
      observed.databasePassed=true;
      healthDiagnostic="HEALTH_SSR_UNCONFIRMED";
      const health=await healthGet("/","text/html");
      if(diagnoseTanstackSsrResponse(health))throw Error("Worker health mismatch.");
    }else{
      const health=await healthGet("/api/health",APPLICATION_HEALTH_ACCEPT);
      healthHttp=healthHttpEvidence(health.status,health.headers["content-type"],health.headers["health-redirect"]);
      healthDiagnostic=healthHttpFailure(healthHttp);
      if(health.status!==200||healthHttp.contentType!=="application/json")throw Error("Worker health mismatch.");
      const payload:unknown=JSON.parse(Buffer.from(health.bodyBase64,"base64").toString("utf8"));
      if(!payload || typeof payload!=="object" || (payload as {ok?:unknown}).ok!==true ||
        (payload as {service?:unknown}).service!=="generated-application") throw new Error("Worker health mismatch.");
      observed.applicationHealthPassed=true;
    }
    healthDiagnostic=undefined;
    advance("client-assets");
    const assets=selectWorkerSmokeAssets(input.artifact,Buffer.from(home.bodyBase64,"base64").toString("utf8"));
    for(const asset of assets){
      const response=await get("/"+asset.path.slice(7),"*/*");
      const mime=response.headers["content-type"]??"";
      if(response.status!==200 || response.bodyBase64!==asset.data ||
        (/\.css$/.test(asset.path)?!/^text\/css(?:\s*;|$)/i.test(mime):! /^(?:text|application)\/(?:javascript|ecmascript)(?:\s*;|$)/i.test(mime)))
        throw new Error("Worker client asset mismatch.");
    }
    observed.clientAssetsPassed=true;
    if(input.verifyBrowser){
      const missing:MissingPassiveResource[]=[];
      await missingRenderedMedia(Buffer.from(home.bodyBase64,"base64").toString("utf8"),input.artifact,missing);
      advance("browser");
      if(!input.general)throw new Error("Browser verification admission refused.");
      const recordQuality=(code:TanstackWorkerBrowserDiagnosticV1,temporaryHostFailure?:"engine-503")=>{
        const evidence={policy:SOURCE_VERIFICATION_POLICY,homeStatus:home.status,healthStatus:200,verifiedClientAssets:assets.length,complete:false,missing,...(temporaryHostFailure?{temporaryHostFailure}:{})};
        if(!input.browserChecks&&!browserOnly&&observed.applicationHealthPassed&&observed.clientAssetsPassed&&
          isBrowserQualityEvidence(evidence,code))browserQuality=evidence;
      };
      // One bounded admission wait plus workload-aware browser window. The
      // renderer owns its shorter internal alarm; HTTP/compiler budgets unchanged.
      const browserWindow=input.databaseRuntime?.debug?BROWSER_DEBUG_WINDOW_MS:browserVerificationWindowMs(input.browserChecks?.length??0);
      hardDeadline=performance.now()+VERIFICATION_SLOT_WAIT_MS+browserWindow;
      privateFailure="browser-unavailable";
      const statefulGet=browserOnly?async(request:StandaloneBrowserRequest)=>{
        if(!binding?.isOpen()||performance.now()>=hardDeadline||(renderSmoke&&request.method!=="GET"))throw Error("Stateful browser lease denied.");
        const result=await bounded(fetchStandaloneBrowserInsideSandbox(container.id,request),hardDeadline);
        if(!binding.isOpen())throw Error("Stateful browser lease revoked.");
        if(browserOnly&&request.method==="POST"&&result.status>=200&&result.status<300)successfulBrowserMutation=true;
        return result;
      }:undefined;
      const browser=await (statefulGet?input.verifyBrowser(get,browserWindow,statefulGet):input.verifyBrowser(get,browserWindow)).catch(()=>{
        browserDiagnostic="BROWSER_RENDERER_UNAVAILABLE";
        throw new Error("Browser verification unavailable.");
      });
      if(browser.kind==="debug-closed"){
        if(!input.databaseRuntime?.debug)throw Error("Unexpected debug closure.");
        debugClosed=true;
      }else{
      if(input.databaseRuntime?.debug)throw Error("Unexpected verification receipt in debug session.");
      if(browser.kind==="verification-rejected"){
        if(browser.code==="BROWSER_FUNCTIONAL_STEP_FAILED"){
          if(!planSha256 || !input.browserChecks || !Number.isSafeInteger(browser.functionalStep) || browser.functionalStep!<0 || browser.functionalStep!>=input.browserChecks.length)
            throw new Error("Invalid functional failure evidence.");
          functionalFailure={planSha256,failedStep:browser.functionalStep!,...(browser.observation?{observation:browser.observation}:{})};
        }else if(browser.functionalStep!==undefined)throw new Error("Unexpected functional failure evidence.");
        if(browser.code==="BROWSER_RENDERER_BUSY"||browser.code==="BROWSER_RENDERER_UNAVAILABLE"&&browser.temporaryHostFailure)
          recordQuality(browser.code,browser.temporaryHostFailure);
        if(browser.code==="BROWSER_RESOURCE_UNAVAILABLE"&&browser.missing){
          if(!missing.some(m=>m.path===browser.missing!.path))missing.push(browser.missing);
          recordQuality(browser.code);
        }
        browserDiagnostic=browser.code;privateFailure="browser-rejected";throw new Error("Candidate browser verification rejected.");
      }
      if(browser.kind!=="verified" || browser.functionalSteps!==input.browserChecks?.length){browserDiagnostic="BROWSER_RENDERER_UNAVAILABLE";throw new Error("Browser verification unavailable.");}
      if(missing.length){
        browserDiagnostic="BROWSER_RESOURCE_UNAVAILABLE";
        recordQuality(browserDiagnostic);
        privateFailure="browser-rejected";
        throw Error("SSR media missing.");
      }
      if(browserOnly&&!renderSmoke&&!successfulBrowserMutation){privateFailure="browser-mutation-unverified";throw Error("APP_DATABASE_BROWSER_MUTATION_UNVERIFIED");}
      if(!renderSmoke&&planSha256&&input.browserChecks)functionalSuccess={planSha256,stepsPassed:input.browserChecks.length};
      privateOutcome("browser-passed");
      }
    }
    privateFailure="runtime-lease-revoked";
    if(binding&&!binding.isOpen())throw Error("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");
    result=debugClosed?{...failed(),debugClosed:true}:{state:"passed",artifactSha256:input.artifact.sha256,homeStatus:200,healthStatus:200,verifiedClientAssets:2,
      ...(input.verifyBrowser ? {browserSmoke:"passed" as const} : {}),
      ...(renderSmoke?{standaloneRenderSmoke:true as const}:{}),
      ...(functionalSuccess?{functionalVerification:functionalSuccess}:{})};
  } catch {
    result=failed();privateOutcome("failed");
    if(result.state==="failed"&&result.stage==="health"&&result.healthDiagnostic)console.info("[ZOE-WORKER-HEALTH-OUTCOME]",{runId:input.runId,code:result.healthDiagnostic,artifactSha256:result.artifactSha256,http:result.healthHttp});
  }
  finally {
    console.info("[ZOE-WORKER-READINESS]",{runId:input.runId,artifactSha256:input.artifact.sha256,...observed});
    recordStage(stage);input.reportProgress?.("cleanup");
    // Stop the application before the workspace is reclaimed. Journal identity
    // must remain if removal fails. A failed teardown is not a smoke receipt.
    try {
      try { await container.remove({force:true}); }
      catch(error){ if(!(typeof error==="object" && error!==null && "statusCode" in error && error.statusCode===404)) throw error; }
      await retireTanstackHttpWorker(container.id);
      await input.onContainerRemoved();
      recordStage("cleanup");
    }finally{if(binding)await binding.close();}
  }
  if((await readTanstackWorkerArtifact(input.workspaceDir)).sha256!==input.artifact.sha256)
    throw new Error("Worker artifact changed during smoke verification.");
  if(result.state==="passed")privateOutcome("passed");
  return result;
}
