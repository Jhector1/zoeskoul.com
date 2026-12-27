import {missingPassiveResource,type MissingPassiveResource} from "@zoeskoul/build-executor-contracts";
import {isStandaloneRenderSmokeChecks,ZOEBUILD_RENDERER_LIMITS as limits,ZOEBUILD_TIMING as timing} from "@zoeskoul/build-executor-contracts";
import {parseCandidateCommerceFrame,parseCandidateCommerceReply,type CandidateCommerceFrame,type CandidateCommerceReply} from "@zoeskoul/build-executor-contracts";
import { publicMediaResource,publicResourceEvidence, PROJECT_THUMBNAIL_MAX_BYTES, assertProjectThumbnailJpeg, type TanstackWorkerArtifactV1, isTanstackWorkerBrowserDiagnostic, type TanstackWorkerBrowserDiagnosticV1, type BrowserFunctionalChecks, BROWSER_CHECK_MAX_STEPS, parseBrowserFunctionalChecks, parseBrowserFailureObservation, type BrowserFailureObservation, type BrowserProgressStep,parseBrowserDebugCommand,parseBrowserDebugMessage,type BrowserDebugCommand,type BrowserDebugObservation,type BrowserDebugClosed } from "@zoeskoul/build-executor-contracts";
import {parseStandaloneBrowserRequest,isStandaloneBrowserRpc,type StandaloneBrowserRequest,type StandaloneBrowserReply} from "./standaloneBrowserTransport.js";
import { PassThrough } from "node:stream";
import { performance } from "node:perf_hooks";
import { BROWSER_DEBUG_WINDOW_MS, browserVerificationWindowMs, createRendererAdmission, RendererHostError, type RendererHostFailure, THUMBNAIL_WINDOW_MS } from "./tanstackBrowserVerificationPolicy.js";
import { createHash } from "node:crypto";
import {compiledAssetBase64Chunks,decodedAssetBytes as decodedRelayBytes} from "./compiledAssetRelay.js";
export {decodedAssetBytes as decodedRelayBytes} from "./compiledAssetRelay.js";
import { THUMBNAIL_SECCOMP_PROFILE } from "./thumbnailSeccompProfile.js";
import { docker } from "../docker/dockerClient.js";
import { sharedFullStackPreviews } from "./sharedPreviewRegistry.js";
import { readOwnedTanstackDevelopmentPreview, normalizeDevelopmentPreviewRelativePath } from "./tanstackDevelopmentPreviewRead.js";

type Identity = Readonly<{ownerKey:string;buildProjectId:string;previewId:string;sourceVersion:number}>;
const MAX_JPEG=PROJECT_THUMBNAIL_MAX_BYTES;
const VERIFIED_SECCOMP_SHA256="2d5a038bdb9482390782c912233e30e80ebf3b7dd7bb37f25e1d3e1b283ba487";
const VERIFIED_DOCKER_VERSION="29.5.3";
const MAX_LINE=limits.requestFrameBytes;
const MAX_REPLY=limits.responseFrameBytes;
const MAX_REQUESTS=limits.maxRequests;
const SUPPORTED_RENDERER_VERSIONS=new Set(["17","18"]);
const acquireRenderer=createRendererAdmission();
let cleanupUnverified=false;

/** A refused GET is a policy rejection, not an unavailable renderer. Keep the
 * original boundary and never include the requested path or payload in the error. */
class RendererReadPolicyError extends Error {
  readonly code="BROWSER_POLICY_ENDPOINT" as const;
  constructor(){super("Renderer read denied.");this.name="RendererReadPolicyError";}
}
function rendererFailureCode(error:unknown):TanstackWorkerBrowserDiagnosticV1 {
  return error instanceof RendererReadPolicyError||error instanceof RendererHostError?error.code:"BROWSER_RENDERER_UNAVAILABLE";
}

export function thumbnailContainerOptions(image:string) {
  if(!/^sha256:[a-f0-9]{64}$/.test(image))throw new Error("Thumbnail image must be pinned locally.");
  if(createHash("sha256").update(THUMBNAIL_SECCOMP_PROFILE,"utf8").digest("hex")!==VERIFIED_SECCOMP_SHA256)throw new Error("Thumbnail sandbox profile integrity check failed.");
  return {
    Image:image, User:"1000:1000", Entrypoint:["python","-I","-u","/opt/zoe-thumbnail/render.py"],
    Cmd:[], WorkingDir:"/tmp", Env:["HOME=/tmp","PYTHONUNBUFFERED=1","PYTHONDONTWRITEBYTECODE=1"],
    AttachStdin:true,AttachStdout:true,AttachStderr:true,OpenStdin:true,StdinOnce:false,Tty:false,
    Labels:{"com.zoeskoul.runner":"true","com.zoeskoul.runner.purpose":"project-thumbnail"},
    HostConfig:{NetworkMode:"none",ReadonlyRootfs:true,Privileged:false,CapDrop:["ALL"],
      SecurityOpt:["no-new-privileges",`seccomp=${THUMBNAIL_SECCOMP_PROFILE}`],Memory:1024*1024*1024,MemorySwap:1024*1024*1024,
      CpuPeriod:100000,CpuQuota:150000,PidsLimit:256,ShmSize:64*1024*1024,
      Tmpfs:{"/tmp":"rw,nosuid,nodev,size=192m,mode=1777"},AutoRemove:true,
      LogConfig:{Type:"none",Config:{}}},
  };
}

class TemporaryEngineFailure extends Error {}
export type BrowserTerminal = {kind:"verified";functionalSteps?:number}|{kind:"verification-rejected";code:TanstackWorkerBrowserDiagnosticV1;missing?:MissingPassiveResource;temporaryHostFailure?:"engine-503";functionalStep?:number;observation?:BrowserFailureObservation};
// One shared contract for Runner and the metered application agent.
export {parseBrowserDebugCommand,parseBrowserDebugMessage} from "@zoeskoul/build-executor-contracts";
export type {BrowserDebugCommand,BrowserDebugObservation} from "@zoeskoul/build-executor-contracts";

type ThumbnailMessage = {kind:"ready"}|{kind:"failed"}|{kind:"get";path:string;accept:"*/*"|"text/css"}|{kind:"jpeg";bodyBase64:string};
export function parseThumbnailMessage(line:string):ThumbnailMessage {
  const message:unknown=JSON.parse(line);
  if(!message||typeof message!=="object"||Array.isArray(message))throw new Error("Thumbnail protocol.");
  const m=message as Record<string,unknown>;
  const fields=Object.keys(m).sort().join(",");
  if(m.kind==="ready"&&fields==="kind")return {kind:"ready"};
  if(m.kind==="failed"&&fields==="kind")return {kind:"failed"};
  if(m.kind==="get"&&fields==="accept,kind,path"&&typeof m.path==="string"&&(m.accept==="*/*"||m.accept==="text/css")){
    const path=normalizeDevelopmentPreviewRelativePath(m.path);
    // No RPC or API operation is part of a thumbnail. Static resources and SSR GET only.
    const first=decodeURIComponent(path.split("?",1)[0]!.split("/",1)[0]!).toLowerCase();
    if(first==="_serverfn"||first==="api")throw new RendererReadPolicyError();
    return {kind:"get",path,accept:m.accept};
  }
  if(m.kind==="jpeg"&&fields==="bodyBase64,kind"&&typeof m.bodyBase64==="string"&&m.bodyBase64.length<=Math.ceil(MAX_JPEG/3)*4){
    const b=Buffer.from(m.bodyBase64,"base64");
    if(b.toString("base64")!==m.bodyBase64)throw new Error("Invalid thumbnail image.");
    assertProjectThumbnailJpeg(b);
    return {kind:"jpeg",bodyBase64:m.bodyBase64};
  }
  throw new Error("Thumbnail protocol.");
}

/** Candidate verification has its own closed terminal messages, but shares the
 * existing bounded GET protocol. Thumbnail mode never accepts a browser receipt. */
export function parseCandidateBrowserMessage(line:string):Exclude<ThumbnailMessage,{kind:"jpeg"}>|BrowserTerminal {
  const value:unknown=JSON.parse(line);
  if(value && typeof value==="object" && !Array.isArray(value)) {
    const m=value as Record<string,unknown>;
    const fields=Object.keys(m).sort().join(",");
    if(m.kind==="verified" && fields==="kind")return {kind:"verified"};
    if(m.kind==="verified" && fields==="functionalSteps,kind" && typeof m.functionalSteps==="number" && Number.isSafeInteger(m.functionalSteps) && m.functionalSteps>=1 && m.functionalSteps<=BROWSER_CHECK_MAX_STEPS)
      return {kind:"verified",functionalSteps:m.functionalSteps};
    if(m.kind==="verification-rejected" && (fields==="code,functionalStep,kind"||fields==="code,functionalStep,kind,observation") && m.code==="BROWSER_FUNCTIONAL_STEP_FAILED" && typeof m.functionalStep==="number" && Number.isSafeInteger(m.functionalStep) && m.functionalStep>=0 && m.functionalStep<BROWSER_CHECK_MAX_STEPS){
      const observation=parseBrowserFailureObservation(m.observation);
      if(fields.endsWith(",observation")&&!observation)throw Error("Invalid browser observation.");
      return {kind:"verification-rejected",code:m.code,functionalStep:m.functionalStep,...(observation?{observation}:{})};
    }
    if(m.kind==="verification-rejected" && fields==="code,kind" && isTanstackWorkerBrowserDiagnostic(m.code) && m.code!=="BROWSER_FUNCTIONAL_STEP_FAILED" && m.code!=="BROWSER_RENDERER_BUSY" && m.code!=="BROWSER_RENDERER_UNAVAILABLE" && m.code!=="BROWSER_VERIFICATION_DEADLINE")
      return {kind:"verification-rejected",code:m.code};
  }
  const msg=parseThumbnailMessage(line);
  if(msg.kind==="jpeg")throw new Error("Unexpected candidate browser JPEG.");
  return msg;
}

/** Both modes must acknowledge the private protocol before any GET or success. */
function createRendererProtocol<T extends ThumbnailMessage|BrowserTerminal|StandaloneBrowserRequest|CandidateCommerceFrame|BrowserDebugObservation|BrowserDebugClosed>(parse:(line:string)=>T) {
  let ready=false,count=0,terminal=false;
  return (line:string):T=>{
    const msg=parse(line);
    if(terminal)throw new Error("Thumbnail protocol ended.");
    if(msg.kind==="ready"){
      if(ready)throw new Error("Duplicate thumbnail readiness.");
      ready=true;
    }else if(msg.kind==="failed"){
      terminal=true;
    }else{
      if(!ready)throw new Error("Thumbnail readiness required.");
      if(msg.kind==="get"||msg.kind==="browser-request"||msg.kind==="commerce-read"||msg.kind==="commerce-image"||msg.kind==="debug-observation"){
        if(++count>MAX_REQUESTS)throw new Error("Thumbnail relay budget.");
      }else{
        if(!count)throw new Error("Thumbnail relay required.");
        terminal=true;
      }
    }
    return msg;
  };
}
export function createThumbnailProtocol(){return createRendererProtocol(parseThumbnailMessage);}
/** One candidate protocol; only host-admitted capabilities may select a frame. */
export function createCandidateBrowserProtocol(capabilities:Readonly<{stateful?:boolean;commerce?:boolean}>={}){
 const stateful=capabilities.stateful===true,commerce=capabilities.commerce===true;
 return createRendererProtocol(line=>{
  const value=JSON.parse(line);
  if(value?.kind==="browser-request"){
   if(!stateful)throw Error("Stateful browser protocol denied.");
   return parseStandaloneBrowserRequest(value);
  }
  if(value?.kind==="commerce-read"||value?.kind==="commerce-image"){
   if(!commerce)throw Error("Commerce browser protocol denied.");
   return parseCandidateCommerceFrame(value);
  }
  return parseCandidateBrowserMessage(line);
 });
}

export function createDebugCandidateBrowserProtocol(){
  const parse=createRendererProtocol(line=>{
    const value=JSON.parse(line);
    if(value?.kind==="debug-observation"||value?.kind==="debug-closed")return parseBrowserDebugMessage(value);
    if(value?.kind==="browser-request")return parseStandaloneBrowserRequest(value);
    const message=parseThumbnailMessage(line);
    if(message.kind==="jpeg")throw Error("Unexpected debug terminal.");
    return message;
  });
  let sequence=0,closing=false,awaitingCommand=false,relayed=false;
  let viewport={width:1280,height:720};
  let screenshotExpected=false;
  return {
    accept(line:string){
      const msg=parse(line);
      if(msg.kind==="get"||msg.kind==="browser-request"){
        if(awaitingCommand||closing)throw Error("Unexpected debug relay.");
        relayed=true;
      }
      if(msg.kind==="debug-observation"){
        if(!relayed||awaitingCommand||closing||msg.sequence!==sequence||((sequence===0)!==(msg.outcome==="ready"))||
          msg.viewport.width!==viewport.width||msg.viewport.height!==viewport.height||(!screenshotExpected&&msg.jpeg!==null))throw Error("Unexpected debug observation.");
        awaitingCommand=true;
      }
      if(msg.kind==="debug-closed"&&(!closing||msg.sequence!==sequence))throw Error("Unexpected debug close.");
      return msg;
    },
    command(command:BrowserDebugCommand){
      if(closing||!awaitingCommand)throw Error("Debug command not requested.");
      awaitingCommand=false;
      screenshotExpected=command.op==="screenshot";
      if(command.op==="resize")viewport={width:command.width,height:command.height};
      const frame={kind:"debug-command",sequence,command};
      if(command.op==="close")closing=true;else sequence++;
      return frame;
    },
  };
}

function dockerStatus(error:unknown):number|undefined {
  return error&&typeof error==="object"&&"statusCode" in error&&typeof error.statusCode==="number"?error.statusCode:undefined;
}

/** AutoRemove can race explicit removal. Only a verified 404 proves absence. */
export async function verifyThumbnailRemoval(container:Pick<Awaited<ReturnType<typeof docker.createContainer>>,"inspect"|"remove">):Promise<void> {
  const started=globalThis.performance.now(), deadline=started+timing.renderer.cleanupMs;
  async function withinBudget<T>(operation:()=>Promise<T>):Promise<T>{
    const remaining=deadline-globalThis.performance.now();
    if(remaining<=0)throw new Error("Thumbnail cleanup deadline.");
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      return await Promise.race([operation(),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error("Thumbnail cleanup deadline.")),remaining);
      })]);
    } finally {if(timer)clearTimeout(timer);}
  }
  while(globalThis.performance.now()<deadline){
    try {await withinBudget(()=>container.inspect());}
    catch(error){if(dockerStatus(error)===404)return;throw error;}
    if(globalThis.performance.now()-started>=timing.renderer.cleanupForceAfterMs){
      try {await withinBudget(()=>container.remove({force:true}));}
      catch(error){if(dockerStatus(error)!==404&&dockerStatus(error)!==409)throw error;}
    }
    await new Promise(resolve=>setTimeout(resolve,Math.min(timing.renderer.cleanupPollMs,Math.max(0,deadline-globalThis.performance.now()))));
  }
  throw new Error("Thumbnail removal not verified.");
}

type RendererReply=Readonly<{status:number;headers:Readonly<Record<string,string>>;bodyBase64:string;compiledAsset?:true}>;
type RendererTerminal=Extract<ThumbnailMessage,{kind:"jpeg"}>|BrowserTerminal;
type RendererResult=RendererTerminal|BrowserDebugClosed;
/** Accept only a trusted renderer marker bound to the actual validated plan. */
export function browserProgressMarker(line:string,checks:BrowserFunctionalChecks|undefined):BrowserProgressStep|null {
  const match=/^ZOE_BROWSER_STEP=(0|[1-9][0-9]?):(running|completed|failed)$/.exec(line);
  if(!match||!checks)return null;
  const index=Number(match[1]),step=checks[index];
  if(!step)return null;
  return {index,operation:step.op,state:match[2] as BrowserProgressStep["state"]};
}
type RendererInput=Readonly<{
  mode:"thumbnail"|"verification";
  debug?: (observation:BrowserDebugObservation)=>Promise<BrowserDebugCommand>;
  onBrowserProgress?:(step:BrowserProgressStep)=>void;
  browserChecks?:BrowserFunctionalChecks;
  statefulRead?:(request:StandaloneBrowserRequest)=>Promise<StandaloneBrowserReply>;
  commerceRead?:(frame:CandidateCommerceFrame)=>Promise<CandidateCommerceReply>;
  read:(path:string,accept:"*/*"|"text/css")=>Promise<RendererReply>;
  verifyTerminal:(message:RendererTerminal)=>void;
  windowMs?:number;
  onContainerCreated?:(id:string)=>Promise<void>;
  onContainerRemoved?:()=>Promise<void>;
}>;

/** Single shared renderer transport, capacity slot and sandbox. No new route,
 * Docker socket access, network, or user-provided command. */
async function runIsolatedRenderer(input:RendererInput):Promise<RendererResult> {
  if(input.commerceRead&&(input.mode!=="verification"||input.debug))throw Error("Commerce browser admission denied.");
  if(input.debug&&(!input.statefulRead||input.mode!=="verification"||!input.browserChecks?.length))throw Error("Debug admission denied.");
  if(input.statefulRead&&(input.mode!=="verification"||!input.browserChecks?.length))throw Error("Stateful browser admission denied.");
  const available=()=>process.env.RUNNER_EXECUTION_POOL==="zoebuild"&&process.env.ZOEBUILD_PROJECT_THUMBNAILS_ENABLED==="true"&&!cleanupUnverified;
  const unavailableReason=()=>cleanupUnverified?"cleanup-fenced":process.env.RUNNER_EXECUTION_POOL!=="zoebuild"?"wrong-pool":process.env.ZOEBUILD_PROJECT_THUMBNAILS_ENABLED!=="true"?"disabled":"admission";
  const allowedWindow=input.debug?BROWSER_DEBUG_WINDOW_MS:input.mode==="verification"?browserVerificationWindowMs(input.browserChecks?.length??0):THUMBNAIL_WINDOW_MS;
  const windowMs=input.windowMs??THUMBNAIL_WINDOW_MS;
  if(!Number.isSafeInteger(windowMs)||windowMs<1||windowMs>allowedWindow)throw new Error("Invalid renderer window.");
  const image=process.env.ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID??"";
  let options:ReturnType<typeof thumbnailContainerOptions>;
  try{options=thumbnailContainerOptions(image);}catch(error){
    console.info("[ZOE-RENDERER-HOST]",{mode:input.mode,stage:"sandbox-configuration",code:"BROWSER_RENDERER_UNAVAILABLE"});throw error;
  }
  const release=await acquireRenderer(input.mode,available).catch(error=>{
    console.info("[ZOE-RENDERER-HOST]",{mode:input.mode,stage:unavailableReason(),code:error instanceof RendererHostError?error.code:"BROWSER_RENDERER_UNAVAILABLE"});throw error;
  });
  let container:Awaited<ReturnType<typeof docker.createContainer>>|undefined;
  let createAttempted=false;
  let stream:NodeJS.ReadWriteStream|undefined;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=performance.now()+windowMs;
  let hostStage="engine-inspect";
  let lastPhase:string|null=null;
  let thumbnailFailure:string|null=null;
  let thumbnailException:string|null=null;
  // Bounded, host-selected classification; never log frame data, URLs or errors.
  let protocolFailure:string|null=null;
  let completedReads=0,relayBytes=0,responseBytes=0,replyFrameBytes=0;
  const maxRelayBytes=input.mode==="thumbnail"?limits.thumbnailRelayBytes:limits.verificationRelayBytes;
  try {
    // This policy was validated only for this dedicated daemon release and architecture.
    const engine=await docker.version();
    if(process.arch!=="x64"||engine.Version!==VERIFIED_DOCKER_VERSION||engine.Arch!=="amd64")throw new Error("Thumbnail sandbox needs revalidation for this engine.");
    hostStage="image-inspect";
    const inspected=await docker.getImage(image).inspect();
    const version=inspected.Config?.Labels?.["com.zoeskoul.thumbnail-renderer.version"]??"";
    if(inspected.Id!==image || !SUPPORTED_RENDERER_VERSIONS.has(version))
      throw new Error("Renderer image unavailable.");
    hostStage="container-create";createAttempted=true;
    container=await docker.createContainer(options);
    hostStage="container-journal";await input.onContainerCreated?.(container.id);
    hostStage="container-attach";stream=await container.attach({stream:true,stdin:true,stdout:true,stderr:true});
    const channel=stream;
    const stdout=new PassThrough(), stderr=new PassThrough();
    // Only fixed renderer-owned phase markers; never log arbitrary stderr.
    let stderrLine="",discardLine=false,assetChunksSupported=false,rendererReady=false;
    const phases=new Set(["python_started","ready_acknowledged","chromium_launch","context_create","route_registration","page_create","navigation_start","navigation_return","stylesheet_mime_rejected","websocket_callback_entered","websocket_closed","functional_checks_start","functional_checks_complete","relay_drain_start","relay_drain_complete","screenshot_start","terminal_ready","renderer_failed"]);
    const thumbnailFailureCodes=new Set(["BROWSER_RELAY_FAILURE","BROWSER_RESOURCE_UNAVAILABLE","BROWSER_RESOURCE_CONTENT_TYPE","BROWSER_PAGE_EXCEPTION","BROWSER_DOCUMENT_INCOMPLETE","JPEG_SIZE"]);
    const thumbnailExceptionCodes=new Set(["hydration","secure-context-api","module-load","websocket","reference","type","other"]);
    const seenPhases=new Set<string>();
    stderr.on("data",(chunk:Buffer)=>{
      for(const character of chunk.toString("utf8")){
        if(character==="\n"){
          if(input.mode==="verification"&&!discardLine&&input.onBrowserProgress&&!input.debug){
            const step=browserProgressMarker(stderrLine,input.browserChecks);
            if(step){try{input.onBrowserProgress(step);}catch{/* activity cannot change verification */}}
          }
          const phase=stderrLine.startsWith("ZOE_FIXTURE_STAGE=")?stderrLine.slice("ZOE_FIXTURE_STAGE=".length):"";
          // Capability is emitted by trusted renderer code before readiness.
          // Legacy pinned renderers ignore/omit it and keep bounded one-frame replies.
          if(!discardLine&&!rendererReady&&phase==="compiled_asset_chunks_v1")assetChunksSupported=true;
          if(input.mode==="thumbnail"&&!discardLine&&phase.startsWith("thumbnail_failure_")){
            const code=phase.slice("thumbnail_failure_".length);
            if(thumbnailFailureCodes.has(code))thumbnailFailure=code;
          }
          if(input.mode==="thumbnail"&&!discardLine&&thumbnailException===null&&phase.startsWith("thumbnail_exception_")){
            const code=phase.slice("thumbnail_exception_".length);
            if(thumbnailExceptionCodes.has(code))thumbnailException=code;
          }
          if(!discardLine&&phases.has(phase)&&!seenPhases.has(phase)){
            seenPhases.add(phase);
            // Keep the last actionable phase for both modes, not terminal markers.
            if(phase!=="terminal_ready"&&phase!=="renderer_failed")lastPhase=phase;
            if(input.mode==="verification")console.info("[ZOE-WORKER-BROWSER-PHASE]",{containerId:container?.id,phase,elapsedMs:Math.round(windowMs-(deadline-performance.now()))});
          }
          stderrLine="";discardLine=false;
        }else if(!discardLine){if(stderrLine.length<128)stderrLine+=character;else discardLine=true;}
      }
    });
    const result=new Promise<RendererResult>((resolve,reject)=>{
      let buffer=Buffer.alloc(0),busy=false,finished=false;
      const debugProtocol=input.debug?createDebugCandidateBrowserProtocol():undefined;
      const accept=debugProtocol?.accept??(input.mode==="verification"?createCandidateBrowserProtocol({stateful:!!input.statefulRead,commerce:!!input.commerceRead}):createThumbnailProtocol());
      const fail=(failure:RendererHostFailure|RendererReadPolicyError="BROWSER_RENDERER_UNAVAILABLE", reason="channel")=>{
        if(!finished){protocolFailure=reason;finished=true;reject(typeof failure==="string"?new RendererHostError(failure):failure);}
      };
      timer=setTimeout(()=>fail("BROWSER_VERIFICATION_DEADLINE","deadline"),Math.max(1,deadline-performance.now()));
      channel.on("error",()=>fail());channel.on("close",()=>fail("BROWSER_RENDERER_UNAVAILABLE","channel-closed"));stdout.on("error",()=>fail());stderr.on("error",()=>fail());
      stdout.on("data",(chunk:Buffer)=>{
        if(finished)return;
        if(busy||buffer.length+chunk.length>MAX_LINE){fail("BROWSER_RENDERER_UNAVAILABLE","frame-boundary");return;}
        buffer=Buffer.concat([buffer,chunk]);
        const newline=buffer.indexOf(10);if(newline<0)return;
        if(newline!==buffer.length-1){fail("BROWSER_RENDERER_UNAVAILABLE","frame-boundary");return;}
        const line=buffer.toString("utf8",0,newline);buffer=Buffer.alloc(0);busy=true;
        void (async()=>{
          let operation="message-validation";
          try {
            if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
            const msg=accept(line);
            if(msg.kind==="failed"){operation="renderer-rejected";throw new Error("Renderer failed.");}
            if(msg.kind==="ready"){
              rendererReady=true;busy=false;
              channel.write(input.mode==="verification"?JSON.stringify({...(input.debug?{kind:"debug-stateful"}:input.statefulRead||input.commerceRead?{kind:"verify-direct",stateful:!!input.statefulRead,commerce:!!input.commerceRead}:{kind:"verify"}),...(input.browserChecks?{checks:input.browserChecks}:{})})+"\n":'{"kind":"start"}\n',(error?:Error|null)=>{if(error)fail();});
              return;
            }
            if(msg.kind==="debug-observation"){
              if(!input.debug||!debugProtocol||!input.browserChecks)throw Error("Unexpected debug observation.");
              if(msg.state.route!==null&&msg.state.route!=="/"&&!input.browserChecks.some(s=>(s.op==="navigate"||s.op==="assert-route")&&s.path===msg.state.route))throw Error("Unbound debug observation.");
              operation="relay-total-budget";
              relayBytes+=Buffer.byteLength(msg.text,"utf8")+Buffer.byteLength(msg.accessibility,"utf8")+Math.ceil((msg.jpeg?.length??0)*3/4);
              if(relayBytes>maxRelayBytes)throw Error("Debug observation budget.");
              const command=parseBrowserDebugCommand(await input.debug(msg),input.browserChecks);
              if(finished)return;
              if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
              busy=false;channel.write(JSON.stringify(debugProtocol.command(command))+"\n",(error?:Error|null)=>{if(error)fail();});return;
            }
            if(msg.kind==="debug-closed"){
              if(!input.debug)throw Error("Unexpected debug close.");
              finished=true;resolve(msg);return;
            }
            if(msg.kind==="commerce-read"||msg.kind==="commerce-image"){
              if(!input.commerceRead)throw Error("Commerce browser denied.");
              const response=await input.commerceRead(msg);
              if(finished)return;
              if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
              operation="relay-response-budget";
              responseBytes=decodedRelayBytes(response.bodyBase64);
              if(responseBytes>limits.responseBodyBytes)throw Error("Renderer response budget.");
              operation="relay-total-budget";relayBytes+=responseBytes;
              if(relayBytes>maxRelayBytes)throw Error("Commerce relay budget.");
              operation="relay-frame-budget";
              const frame=JSON.stringify(response)+"\n";replyFrameBytes=Buffer.byteLength(frame);
              if(replyFrameBytes>MAX_REPLY)throw Error("Commerce reply budget.");
              busy=false;channel.write(frame,(error?:Error|null)=>{if(error)fail();});return;
            }
            if(msg.kind==="browser-request"){
              if(!input.statefulRead)throw new Error("Stateful browser denied.");
              const response=await input.statefulRead(msg);
              if(finished)return;
              if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
              operation="relay-response-budget";
              responseBytes=decodedRelayBytes(response.bodyBase64);
              if(responseBytes>limits.responseBodyBytes)throw Error("Renderer response budget.");
              operation="relay-total-budget";relayBytes+=responseBytes;
              if(relayBytes>maxRelayBytes)throw new Error("Browser relay budget.");
              operation="relay-frame-budget";
              const frame=JSON.stringify(response)+"\n";replyFrameBytes=Buffer.byteLength(frame);
              if(replyFrameBytes>MAX_REPLY)throw new Error("Browser reply budget.");
              busy=false;channel.write(frame,(error?:Error|null)=>{if(error)fail();});return;
            }
            if(msg.kind!=="get"){
              operation="terminal-verification";
              input.verifyTerminal(msg);
              if(!finished){finished=true;resolve(msg);}return;
            }
            if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
            operation="preview-read";
            const response=await input.read(msg.path,msg.accept);
            if(finished)return;
            completedReads++;
            if(performance.now()>=deadline){fail("BROWSER_VERIFICATION_DEADLINE");return;}
            operation="relay-response-budget";
            responseBytes=decodedRelayBytes(response.bodyBase64);
            const large=responseBytes>limits.responseBodyBytes;
            if(large&&(input.mode!=="verification"||response.compiledAsset!==true||response.status!==200||responseBytes>limits.compiledAssetBytes))throw Error("Renderer response budget.");
            operation="relay-total-budget";relayBytes+=responseBytes;
            if(relayBytes>maxRelayBytes)throw new Error("Browser relay budget.");
            const contentType=response.headers["content-type"];
            if(large){
              operation="relay-compiled-asset-capability";
              if(!assetChunksSupported||!contentType)throw Error("Renderer compiled asset protocol unavailable.");
              operation="relay-compiled-asset-chunks";
              const writePart=async(value:object,last:boolean)=>{
                if(finished||performance.now()>=deadline)throw Error("Renderer deadline.");
                const frame=JSON.stringify(value)+"\n";replyFrameBytes=Buffer.byteLength(frame);
                if(replyFrameBytes>MAX_REPLY)throw Error("Renderer frame budget.");
                // Backpressure on every frame. The next request may arrive as
                // soon as the last chunk is received, not after its callback.
                if(last)busy=false;
                await new Promise<void>((resolve,reject)=>channel.write(frame,(error?:Error|null)=>error?reject(error):resolve()));
              };
              await writePart({status:200,contentType,compiledAssetBytes:responseBytes},false);
              let sent=0;
              for(const chunk of compiledAssetBase64Chunks(response.bodyBase64)){
                sent+=decodedRelayBytes(chunk);
                await writePart({bodyBase64:chunk},sent===responseBytes);
              }
              return;
            }
            const reply=response.status===200&&contentType?{status:200,contentType,bodyBase64:response.bodyBase64}:{status:404};
            operation="relay-frame-budget";
            const frame=JSON.stringify(reply)+"\n";replyFrameBytes=Buffer.byteLength(frame);
            if(replyFrameBytes>MAX_REPLY)throw new Error("Thumbnail reply budget.");
            busy=false;
            channel.write(frame,(error?:Error|null)=>{if(error)fail();});
          } catch(error) {
            // A valid but forbidden GET must never become a host availability
            // error. Abort the exchange; do not reply with data or retry it.
            fail(input.mode==="verification"&&error instanceof RendererReadPolicyError?error:undefined,operation);
          }
        })();
      });
      docker.modem.demuxStream(channel,stdout,stderr);
    });
    // Attach before start so no initial GET can be lost. Always observe rejection.
    void result.catch(()=>{});
    if(performance.now()>=deadline)throw new RendererHostError("BROWSER_VERIFICATION_DEADLINE");
    hostStage="container-start";await container.start();
    hostStage="renderer-protocol";return await result;
  } catch(error){
    console.info("[ZOE-RENDERER-HOST]",{mode:input.mode,stage:hostStage,code:rendererFailureCode(error),dockerStatus:dockerStatus(error)??null,lastPhase,protocolFailure,completedReads,relayBytes,responseBytes,replyFrameBytes,maxRelayBytes,...(thumbnailFailure?{thumbnailFailure}:{}),...(thumbnailException?{thumbnailException}:{})});
    // Before container creation there is no ambiguous application execution,
    // relay, network denial or cleanup to classify as a service interruption.
    if((hostStage==="engine-inspect"||hostStage==="image-inspect")&&dockerStatus(error)===503)
      throw new TemporaryEngineFailure();
    throw error;
  } finally {
    if(timer)clearTimeout(timer);
    try {(stream as (NodeJS.ReadWriteStream & {destroy?:()=>void})|undefined)?.destroy?.();}catch{/* Docker removal remains mandatory. */}
    if(createAttempted&&!container)cleanupUnverified=true;
    if(container){
      try {await verifyThumbnailRemoval(container); await input.onContainerRemoved?.();}
      catch {cleanupUnverified=true;console.info("[ZOE-RENDERER-HOST]",{mode:input.mode,stage:"container-cleanup",code:"BROWSER_RENDERER_UNAVAILABLE"});}
    }
    release();
    if(cleanupUnverified)throw new Error("Thumbnail cleanup unavailable.");
  }
}

/** Existing owner/revision-fenced lease only. */
export async function captureTanstackPreviewThumbnail(identity:Identity):Promise<string> {
  let before:ReturnType<typeof sharedFullStackPreviews.assertDevelopmentReadOpen>;
  try{before=sharedFullStackPreviews.assertDevelopmentReadOpen(identity);}
  catch(error){console.info("[ZOE-RENDERER-HOST]",{mode:"thumbnail",stage:"preview-authority",code:"BROWSER_RENDERER_UNAVAILABLE"});throw error;}
  const result=await runIsolatedRenderer({mode:"thumbnail",
    read:async(path,accept)=>(await readOwnedTanstackDevelopmentPreview({...identity,path,method:"GET",accept})).response,
    verifyTerminal:()=>{
      const after=sharedFullStackPreviews.assertDevelopmentReadOpen(identity);
      if(after.containerId!==before.containerId||after.identity.fingerprint!==before.identity.fingerprint)throw new Error();
    }});
  if(result.kind!=="jpeg")throw new Error("Thumbnail receipt mismatch.");
  return result.bodyBase64;
}

/** Restrict the browser to the compiled artifact and explicitly planned GET
 * documents in the same isolated runtime. No API/RPC, network or POST. */
export function createCandidateBrowserReader(artifact:TanstackWorkerArtifactV1,
  get:(path:string,accept:string)=>Promise<RendererReply>,browserChecks?:BrowserFunctionalChecks,statefulGet?:(request:StandaloneBrowserRequest)=>Promise<StandaloneBrowserReply>,commerceGet?:(frame:CandidateCommerceFrame)=>Promise<CandidateCommerceReply>,readOnlySmoke=false){
  const checks=browserChecks?parseBrowserFunctionalChecks(browserChecks):undefined;
  if(readOnlySmoke&&(!statefulGet||!isStandaloneRenderSmokeChecks(checks)))throw Error("Invalid standalone rendering plan.");
  const documents=new Set(["",...(checks??[]).flatMap(s=>s.op==="navigate"||s.op==="assert-route"?[s.path.slice(1)]:[])]);
  const members=new Map(artifact.files.filter(f=>f.path.startsWith("client/")).map(f=>[f.path.slice(7),f] as const));
  const assets=new Map(artifact.files.filter(f=>/^client\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(f.path) &&
    !f.path.split("/").some(s=>s==="."||s==="..")).map(f=>[f.path.slice(7),f] as const));
  let homeSeen=false,scriptSeen=false,mutationSeen=false,commerceSeen=false;
  let denied:TanstackWorkerBrowserDiagnosticV1|undefined;
  let missing:MissingPassiveResource|null=null;
  return {
    read:async(path:string,accept:"*/*"|"text/css"):Promise<RendererReply>=>{
      const resource=publicMediaResource(path);
      const key=resource?.path??path;
      const asset=resource?members.get(key):assets.get(key);
      const evidence=()=>({...publicResourceEvidence(path),artifactSha256:artifact.sha256,
        artifactMember:members.has(publicMediaResource(path.split("?",1)[0]!)?.path??path.split("?",1)[0]!)});

      const document=documents.has(path);
      // Defense in depth even when called outside the line protocol.
      if(path!=="" && /^(?:api|_serverfn)(?:\/|$)/i.test(path)) {
        denied="BROWSER_POLICY_ENDPOINT";throw new Error("Candidate browser read denied.");
      }
      if(!document && !asset) {
        missing=!denied&&homeSeen&&resource&&!members.has(key)?missingPassiveResource(path,"absent-from-artifact"):null;
        denied="BROWSER_RESOURCE_UNAVAILABLE";
        const detail=evidence();
        console.info("[ZOE-WORKER-BROWSER-RESOURCE]",{...detail,stage:detail.artifactMember?"relay-policy":"absent-from-artifact"});
        throw new Error("Candidate browser read denied.");
      }
      const reply=await get("/"+(resource?.wire??path),document?"text/html":accept).catch(error=>{
        denied="BROWSER_RELAY_FAILURE";
        console.info("[ZOE-WORKER-BROWSER-RESOURCE]",{...evidence(),stage:"relay-transport"});
        throw error;
      });
      const mime=reply.headers["content-type"]??"";
      if(reply.status!==200||!mime||mime.length>180||/[^\x20-\x7e]/.test(mime)||
        (resource && mime.split(";",1)[0]!.trim().toLowerCase()!==resource.mime) ||
        (asset && reply.bodyBase64!==asset.data) || (document && !/^text\/html(?:\s*;|$)/i.test(mime))) {
        denied="BROWSER_RELAY_FAILURE";
        console.info("[ZOE-WORKER-BROWSER-RELAY-MISMATCH]",{...evidence(),lane:"get",resource:document?"document":"asset",status:reply.status,mimePresent:!!mime,mimeSafe:!!mime&&mime.length<=180&&!/[^\x20-\x7e]/.test(mime),htmlMime:/^text\/html(?:\s*;|$)/i.test(mime),assetBytesMatch:asset?reply.bodyBase64===asset.data:null});
        throw new Error("Candidate browser asset mismatch.");
      }
      if(path==="")homeSeen=true;
      if(asset && /\.(?:js|mjs)$/i.test(path) && /^(?:text|application)\/(?:javascript|ecmascript)(?:\s*;|$)/i.test(mime))scriptSeen=true;
      // The marker is derived here, never from upstream headers or browser input.
      return {status:reply.status,headers:reply.headers,bodyBase64:reply.bodyBase64,...(asset&&!document&&decodedRelayBytes(reply.bodyBase64)>limits.responseBodyBytes?{compiledAsset:true as const}:{})};
    },
    statefulRead:async(raw:StandaloneBrowserRequest):Promise<StandaloneBrowserReply>=>{
      const request=parseStandaloneBrowserRequest(raw);
      const rpc=isStandaloneBrowserRpc(request.path),document=documents.has(request.path);
      if(!statefulGet||(readOnlySmoke&&request.method!=="GET")||(!rpc&&!document)||(!rpc&&request.method!=="GET")){
        denied=readOnlySmoke&&request.method!=="GET"?"BROWSER_POLICY_METHOD":
          statefulGet&&!rpc&&!document?"BROWSER_POLICY_NAVIGATION":"BROWSER_REQUEST_POLICY_BLOCKED";
        throw Error("Stateful browser read denied.");
      }
      const reply=await statefulGet(request);
      if(document&&(reply.status!==200||!/^text\/html(?:\s*;|$)/i.test(reply.headers["content-type"]??""))){
        denied="BROWSER_RELAY_FAILURE";
        console.info("[ZOE-WORKER-BROWSER-RELAY-MISMATCH]",{lane:"stateful",resource:"document",status:reply.status,htmlMime:/^text\/html(?:\s*;|$)/i.test(reply.headers["content-type"]??"")});
        throw Error("Candidate document mismatch.");
      }
      if(request.path==="")homeSeen=true;
      if(rpc&&request.method==="POST"&&reply.status>=200&&reply.status<300)mutationSeen=true;
      return reply;
    },
    commerceRead:async(raw:CandidateCommerceFrame):Promise<CandidateCommerceReply>=>{
      if(!commerceGet||!homeSeen){denied="BROWSER_REQUEST_POLICY_BLOCKED";throw Error("Candidate commerce denied.");}
      try{
        const frame=parseCandidateCommerceFrame(raw),reply=parseCandidateCommerceReply(await commerceGet(frame),frame);
        if(frame.kind==="commerce-read")commerceSeen=true;
        return reply;
      }catch{denied="BROWSER_RELAY_FAILURE";throw Error("Candidate commerce relay denied.");}
    },
    failureCode:()=>denied,
    missing:()=>missing,
    verifyTerminal:(message:RendererTerminal)=>{
      // Positive and repair-authorizing results still require actual script
      // delivery. Non-repair failure evidence only needs the bound home document.
      if(denied||!homeSeen||message.kind==="jpeg"||
        (!scriptSeen && (message.kind==="verified" || message.code==="BROWSER_PAGE_EXCEPTION" || message.code==="BROWSER_HYDRATION_MISMATCH" || message.code==="BROWSER_FUNCTIONAL_STEP_FAILED")))
        throw new Error("Incomplete candidate browser evidence.");
      if(message.kind==="verified" && (message.functionalSteps!==checks?.length||(statefulGet&&!readOnlySmoke&&!mutationSeen)||(commerceGet&&!commerceSeen)))
        throw new Error("Incomplete functional verification.");
      if(message.kind==="verification-rejected" && message.code==="BROWSER_FUNCTIONAL_STEP_FAILED" &&
        (!checks || message.functionalStep===undefined || message.functionalStep>=checks.length))
        throw new Error("Invalid functional failure evidence.");
      if(message.kind==="verification-rejected"&&message.observation){
        const route=message.observation.route;
        if(!statefulGet||(route!==null&&route!=="/"&&!checks?.some(s=>(s.op==="navigate"||s.op==="assert-route")&&s.path===route)))throw Error("Unbound browser observation.");
      }
    },
  };
}

export async function verifyTanstackWorkerBrowser(input:Readonly<{
  artifact:TanstackWorkerArtifactV1;get:(path:string,accept:string)=>Promise<RendererReply>;
  windowMs:number;onContainerCreated:(id:string)=>Promise<void>;onContainerRemoved:()=>Promise<void>;
  browserChecks?:BrowserFunctionalChecks;
  statefulGet?:(request:StandaloneBrowserRequest)=>Promise<StandaloneBrowserReply>;
  commerceRead?:(frame:CandidateCommerceFrame)=>Promise<CandidateCommerceReply>;
  onBrowserProgress?:(step:BrowserProgressStep)=>void;
  readOnlySmoke?:true;
}>):Promise<BrowserTerminal> {
  const reader=createCandidateBrowserReader(input.artifact,input.get,input.browserChecks,input.statefulGet,input.commerceRead,input.readOnlySmoke);
  const result=await runIsolatedRenderer({mode:"verification",browserChecks:input.browserChecks,read:reader.read,...(input.statefulGet?{statefulRead:reader.statefulRead}:{}),...(input.commerceRead?{commerceRead:reader.commerceRead}:{}),verifyTerminal:reader.verifyTerminal,windowMs:input.windowMs,
    onContainerCreated:input.onContainerCreated,onContainerRemoved:input.onContainerRemoved,...(input.onBrowserProgress?{onBrowserProgress:input.onBrowserProgress}:{})}).catch(error=>{
      // The host refused the exact artifact read. Report only its closed
      // classification, and never turn unverified cleanup into a receipt.
      const code=reader.failureCode();
      if(cleanupUnverified)throw error;
      const classification=code??rendererFailureCode(error);
      console.info("[ZOE-WORKER-BROWSER-FAILURE]",{code:classification});
      const missing=reader.missing();
      return {kind:"verification-rejected",code:classification,
        ...(error instanceof TemporaryEngineFailure?{temporaryHostFailure:"engine-503" as const}:{}),
        ...(classification==="BROWSER_RESOURCE_UNAVAILABLE"&&missing?{missing}:{})} as const;
    });
  if(result.kind==="jpeg"||result.kind==="debug-closed")throw new Error("Candidate browser receipt mismatch.");
  return result;
}

/** Internal synthetic-fixture integration seam. The trusted caller must own an
 * isolated synthetic runtime, keep its lease open for this call, and remove it
 * afterwards. No route, agent registration, or copied-data admission is added.
 * Debug close is not a verification receipt; independent verification is required. */
export async function runSyntheticCandidateBrowserDebug(input:Readonly<{
  artifact:TanstackWorkerArtifactV1;get:(path:string,accept:string)=>Promise<RendererReply>;
  statefulGet:(request:StandaloneBrowserRequest)=>Promise<StandaloneBrowserReply>;
  browserChecks:BrowserFunctionalChecks;windowMs:number;
  onContainerCreated:(id:string)=>Promise<void>;onContainerRemoved:()=>Promise<void>;
  nextCommand:(observation:BrowserDebugObservation)=>Promise<BrowserDebugCommand>;
}>):Promise<void> {
  const checks=parseBrowserFunctionalChecks(input.browserChecks);
  const reader=createCandidateBrowserReader(input.artifact,input.get,checks,input.statefulGet);
  const result=await runIsolatedRenderer({mode:"verification",browserChecks:checks,read:reader.read,
    statefulRead:reader.statefulRead,debug:input.nextCommand,verifyTerminal:()=>{throw Error("Debug cannot verify.");},
    windowMs:input.windowMs,onContainerCreated:input.onContainerCreated,onContainerRemoved:input.onContainerRemoved});
  if(result.kind!=="debug-closed"||reader.failureCode())throw Error("Browser debug session unavailable.");
}
