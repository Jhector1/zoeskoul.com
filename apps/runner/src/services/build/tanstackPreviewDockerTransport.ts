import { publicMediaResource, ZOEBUILD_PREVIEW_TRANSPORT_LIMITS, ZOEBUILD_RENDERER_LIMITS, ZOEBUILD_TIMING, ZOEBUILD_PREVIEW_CAPACITY } from "@zoeskoul/build-executor-contracts";
import {DATABASE_PROBE_WORKER_MS,PUBLICATION_DATABASE_PROBE_WORKER_MS} from "./publicationRuntimeAuthorityBudget.js";
import {parseStandalonePrivateApiChecks,standalonePrivateApiPlanSha256,type StandalonePrivateApiCheck,type StandalonePrivateApiEvidence} from "./standalonePrivateApiChecks.js";
import {parseStandaloneBrowserRequest,parseStandaloneBrowserReply,type StandaloneBrowserRequest} from "./standaloneBrowserTransport.js";
import {parseNativeApplicationHttpReply,parseNativeApplicationHttpRequest,type NativeApplicationHttpRequest} from "./tanstackNativeApplicationHttp.js";
import { PassThrough } from "node:stream";
import {createHash} from "node:crypto";
import {compiledAssetBase64Chunks, decodedAssetBytes} from "./compiledAssetRelay.js";
import { performance } from "node:perf_hooks";
import { docker } from "../docker/dockerClient.js";
import { TANSTACK_PREVIEW_HTTP_WORKER } from "./tanstackPreviewHttpWorker.js";
import {
  normalizeTanstackPreviewHttpResponse,
  TANSTACK_JSON_GET_RPC,
  type TanstackPreviewTransportRequest,
} from "./tanstackPreviewHttpBoundary.js";
import { boundedPreviewDuration, previewObservability } from "./previewObservability.js";

export type TanstackPreviewTransportFailureStage =
  | "docker_exec_create"
  | "docker_exec_attach"
  | "queue_capacity"
  | "worker_protocol"
  | "loopback_connection"
  | "vite_request"
  | "vite_response"
  | "deadline";

/** A bounded, source-free failure category. Never attach the underlying
 * Docker, HTTP, path, response, or capability error to this exception. */
export class TanstackPreviewTransportError extends Error {
  constructor(readonly stage: TanstackPreviewTransportFailureStage) {
    super("Isolated preview transport failed.");
    this.name = "TanstackPreviewTransportError";
  }
}

const workerFailureStages = new Set<TanstackPreviewTransportFailureStage>([
  "worker_protocol", "loopback_connection", "vite_request", "vite_response", "deadline",
]);

/** Validate the one-line worker envelope without surfacing worker-controlled
 * text. Exported for protocol regression tests; it performs no I/O. */
export function validateTanstackPreviewWorkerReply(value: unknown, expectedId = 1): object {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !Number.isSafeInteger(expectedId) || expectedId < 1 ||
      (value as { id?: unknown }).id !== expectedId) {
    throw new TanstackPreviewTransportError("worker_protocol");
  }
  const error = (value as { error?: unknown }).error;
  if (error !== undefined) {
    const stage = typeof error === "string" &&
      workerFailureStages.has(error as TanstackPreviewTransportFailureStage)
      ? error as TanstackPreviewTransportFailureStage : "worker_protocol";
    throw new TanstackPreviewTransportError(stage);
  }
  return value;
}

type PendingReply = {
  resolve: (reply: object) => void;
  reject: (error: TanstackPreviewTransportError) => void;
  timer: ReturnType<typeof setTimeout>;
  expired: boolean;
};
type WorkerRequest =
  | TanstackPreviewTransportRequest
  | ListenerProbeRequest
  | Readonly<{operation:"probe-application-database"|"probe-publication-database";deadlineMs:number}>
  | PrivateApiRequest
  | StatefulBrowserWorkerRequest
  | NativeApplicationWorkerRequest
  | Readonly<{operation:"verify-compiled-asset";path:string;accept:string;byteLength:number;sha256:string;deadlineMs:number}>;
type QueuedRequest = {
  request: WorkerRequest;
  resolve: (reply: object) => void;
  reject: (error: TanstackPreviewTransportError) => void;
  timer: ReturnType<typeof setTimeout>;
  expiresAt: number;
};
type OpeningWaiter = {
  resolve: (worker: PreviewHttpWorker) => void;
  reject: (error: TanstackPreviewTransportError) => void;
  timer: ReturnType<typeof setTimeout> | undefined;
};
type WorkerRegistration = {
  result: Promise<PreviewHttpWorker>;
  cancel: () => void;
  openingWaiters: Set<OpeningWaiter>;
  worker?: PreviewHttpWorker;
};
type PreviewHttpWorker = {
  containerId: string;
  stream: NodeJS.ReadWriteStream & Readonly<{destroy():void}>;
  stdout: PassThrough;
  stderr: PassThrough;
  pending: Map<number,PendingReply>;
  queued: QueuedRequest[];
  buffer: Buffer;
  nextId: number;
  closed: boolean;
  backpressured: boolean;
  pumping: boolean;
  registration?: WorkerRegistration;
};
const MAX_REPLY = ZOEBUILD_PREVIEW_TRANSPORT_LIMITS.responseFrameBytes;
// Keep only the canonical Python thread count of operations in
// its executor and absorb a bounded browser module-graph burst in Node. This
// avoids both the Python executor's unbounded internal queue and false
// worker-protocol failures when a cold Vite graph fans out concurrently.
const MAX_ACTIVE = ZOEBUILD_PREVIEW_CAPACITY.httpWorkerActive;
const MAX_QUEUED = ZOEBUILD_PREVIEW_CAPACITY.httpWorkerQueued;
const MAX_OPENING_WAITERS = MAX_ACTIVE + MAX_QUEUED;
const REQUEST_DEADLINE_MS = ZOEBUILD_TIMING.httpWorker.requestDeadlineMs;
const verificationTiming=ZOEBUILD_TIMING.privateVerification;
// A timed-out operation may still produce a reply. Keep its slot occupied
// until that reply arrives, or retire the entire stuck worker after a bounded
// grace period. This is not cancellation of the upstream operation.
const EXPIRED_REPLY_GRACE_MS = ZOEBUILD_TIMING.httpWorker.expiredReplyGraceMs;
const workers = new Map<string,WorkerRegistration>();

function failWorker(worker:PreviewHttpWorker,error:TanstackPreviewTransportError) {
  if(worker.closed)return;
  worker.closed=true;
  worker.stdout.destroy();worker.stderr.destroy();worker.stream.destroy();
  for(const pending of worker.pending.values()){
    clearTimeout(pending.timer);
    if(!pending.expired)pending.reject(error);
  }
  worker.pending.clear();
  for(const queued of worker.queued){
    clearTimeout(queued.timer);
    queued.reject(error);
  }
  worker.queued.length=0;
  if(worker.registration && workers.get(worker.containerId)===worker.registration)
    workers.delete(worker.containerId);
}

async function createWorker(containerId:string, signal:AbortSignal,
  onAttaching:()=>void):Promise<PreviewHttpWorker> {
  const createOptions = {
    Cmd: ["python3", "-u", "-c", TANSTACK_PREVIEW_HTTP_WORKER],
    AttachStdin: true, AttachStdout: true, AttachStderr: false, Tty: false,
    abortSignal: signal,
  };
  const exec = await docker.getContainer(containerId).exec(createOptions)
    .catch(() => { throw new TanstackPreviewTransportError("docker_exec_create"); });
  if (signal.aborted) throw new TanstackPreviewTransportError("docker_exec_create");
  onAttaching();
  const startOptions = { hijack: true, stdin: true, abortSignal: signal };
  const stream = await exec.start(startOptions)
    .catch(() => { throw new TanstackPreviewTransportError("docker_exec_attach"); }) as
      PreviewHttpWorker["stream"];
  if (signal.aborted) {
    // A Docker client can still deliver a late socket after cancellation.
    stream.on("error", () => {});
    stream.destroy();
    throw new TanstackPreviewTransportError("docker_exec_attach");
  }
  const worker:PreviewHttpWorker={containerId,stream,stdout:new PassThrough(),stderr:new PassThrough(),
    pending:new Map(),queued:[],buffer:Buffer.alloc(0),nextId:1,closed:false,backpressured:false,pumping:false};
  docker.modem.demuxStream(stream,worker.stdout,worker.stderr);
  worker.stdout.on("data",(raw:Buffer|string)=>{
    if(worker.closed)return;
    const chunk=Buffer.isBuffer(raw)?raw:Buffer.from(raw);
    worker.buffer=worker.buffer.length ? Buffer.concat([worker.buffer,chunk]) : chunk;
    for(;;){
      const newline=worker.buffer.indexOf(10);
      if(newline<0){
        if(worker.buffer.length>MAX_REPLY)
          failWorker(worker,new TanstackPreviewTransportError("vite_response"));
        return;
      }
      if(newline>MAX_REPLY){
        failWorker(worker,new TanstackPreviewTransportError("vite_response"));return;
      }
      const line=worker.buffer.subarray(0,newline);
      worker.buffer=worker.buffer.subarray(newline+1);
      let rawReply:unknown;
      try{rawReply=JSON.parse(line.toString("utf8"));}
      catch{failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));return;}
      const id=rawReply && typeof rawReply==="object" && !Array.isArray(rawReply)
        ? (rawReply as {id?:unknown}).id : null;
      if(!Number.isSafeInteger(id) || typeof id!=="number"){
        failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));return;
      }
      const pending=worker.pending.get(id);
      if(!pending){failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));return;}
      worker.pending.delete(id);clearTimeout(pending.timer);
      pumpWorker(worker);
      if(pending.expired)continue; // Known late reply; never delivered or replayed.
      try{pending.resolve(validateTanstackPreviewWorkerReply(rawReply,id));}
      catch(error){pending.reject(error instanceof TanstackPreviewTransportError
        ? error : new TanstackPreviewTransportError("worker_protocol"));}
    }
  });
  worker.stdout.on("error",()=>failWorker(worker,new TanstackPreviewTransportError("worker_protocol")));
  stream.on("error",()=>failWorker(worker,new TanstackPreviewTransportError("docker_exec_attach")));
  stream.on("close",()=>failWorker(worker,new TanstackPreviewTransportError("worker_protocol")));
  stream.on("drain",()=>{worker.backpressured=false;pumpWorker(worker);});
  return worker;
}

function registerWorker(containerId:string):WorkerRegistration {
  const existing = workers.get(containerId);
  if (existing) return existing;

  const endDockerExec = previewObservability.beginDockerExec();
  const controller = new AbortController();
  const { signal } = controller;
  let stage: "docker_exec_create" | "docker_exec_attach" = "docker_exec_create";
  let finished = false;
  let rejectHandoff: (error: TanstackPreviewTransportError)=>void = () => {};
  const interrupted = new Promise<never>((_, reject) => { rejectHandoff = reject; });
  const cancel = () => {
    if (finished) return;
    rejectHandoff(new TanstackPreviewTransportError(stage));
    controller.abort();
  };
  const timer = setTimeout(cancel, ZOEBUILD_TIMING.httpWorker.attachDeadlineMs);
  const opening = createWorker(containerId, signal, () => { stage = "docker_exec_attach"; });
  const result = Promise.race([opening, interrupted]).finally(() => {
    finished = true;
    clearTimeout(timer);
  });
  const registration: WorkerRegistration = {result, cancel, openingWaiters:new Set()};
  workers.set(containerId, registration);
  void result.then(worker => {
    worker.registration = registration;
    registration.worker = worker;
    for(const waiter of registration.openingWaiters){
      if(waiter.timer!==undefined)clearTimeout(waiter.timer);
      if(worker.closed)waiter.reject(new TanstackPreviewTransportError("worker_protocol"));
      else waiter.resolve(worker);
    }
    registration.openingWaiters.clear();
    endDockerExec("ok");
    if (worker.closed && workers.get(containerId) === registration) workers.delete(containerId);
  }, error => {
    const safe=error instanceof TanstackPreviewTransportError?error:new TanstackPreviewTransportError("worker_protocol");
    for(const waiter of registration.openingWaiters){
      if(waiter.timer!==undefined)clearTimeout(waiter.timer);
      waiter.reject(safe);
    }
    registration.openingWaiters.clear();
    endDockerExec("error");
    if (workers.get(containerId) === registration) workers.delete(containerId);
  });
  return registration;
}

function remainingTransportMs(deadline: number | undefined, maximum: number): number {
  if (deadline === undefined) return maximum;
  const remaining = Math.floor(deadline - performance.now());
  if (!Number.isFinite(remaining) || remaining < 1) throw new TanstackPreviewTransportError("deadline");
  return Math.min(remaining, maximum);
}

/** One settlement handler per Docker registration. Expired callers are
 * removed immediately, rather than retaining Promise.race reactions until
 * a stalled attachment finally settles. Bound admission before Docker is ready. */
async function acquireWorker(containerId: string, deadline?: number):Promise<PreviewHttpWorker> {
  const remaining = remainingTransportMs(deadline, REQUEST_DEADLINE_MS);
  const registration = registerWorker(containerId);
  if(registration.worker)return registration.worker;
  if(registration.openingWaiters.size>=MAX_OPENING_WAITERS)
    throw new TanstackPreviewTransportError("queue_capacity");
  return new Promise<PreviewHttpWorker>((resolve,reject)=>{
    const waiter:OpeningWaiter={resolve,reject,timer:undefined};
    registration.openingWaiters.add(waiter);
    // The registration itself already has a bounded attach deadline. Keep
    // its Docker failure classification when the caller supplied no deadline.
    if(deadline!==undefined)waiter.timer=setTimeout(()=>{
      if(registration.openingWaiters.delete(waiter))
        reject(new TanstackPreviewTransportError("deadline"));
    },remaining);
  });
}

/** Explicit lifecycle hook. Destruction is idempotent and never exposes the
 * worker stream or waits on customer-controlled output. */
export async function retireTanstackHttpWorker(containerId:string):Promise<void> {
  const registration=workers.get(containerId);
  workers.delete(containerId);
  if(!registration)return;
  registration.cancel();
  // Cancellation settles the handoff independently of the Docker RPC. Await
  // only the local result so any already attached stream closes before removal.
  const worker=await registration.result.catch(()=>null);
  if(worker)failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));
}

type StatefulBrowserWorkerRequest=Readonly<{operation:"verify-stateful-browser";request:StandaloneBrowserRequest;deadlineMs:number}>;
type NativeApplicationWorkerRequest=NativeApplicationHttpRequest&Readonly<{deadlineMs:number}>;
type PrivateApiRequest = Readonly<{operation:"verify-private-api";checks:readonly StandalonePrivateApiCheck[];deadlineMs:number}>;

type ListenerProbeRequest = Readonly<{operation:"probe-listener";timeoutMs:number}>;

function dispatchQueuedRequest(worker:PreviewHttpWorker,queued:QueuedRequest) {
  const remaining=Math.floor(queued.expiresAt-Date.now());
  // A native execution deadline can expire before its reply grace. Never
  // dispatch the expired request merely because its reply timer is live.
  if(remaining<1 || ("deadlineMs" in queued.request && queued.request.deadlineMs<=Date.now())){
    queued.reject(new TanstackPreviewTransportError("deadline"));
    return;
  }
  const id=worker.nextId++;
  if(!Number.isSafeInteger(id) || id<1){
    queued.reject(new TanstackPreviewTransportError("worker_protocol"));
    failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));
    return;
  }
  const timer=setTimeout(()=>{
    const pending=worker.pending.get(id);
    if(worker.closed || !pending || pending.expired)return;
    pending.expired=true;
    // Reject only this caller, retain its correlated slot and bound memory.
    pending.timer=setTimeout(()=>{
      if(worker.pending.get(id)===pending)
        failWorker(worker,new TanstackPreviewTransportError("deadline"));
    },EXPIRED_REPLY_GRACE_MS);
    pending.reject(new TanstackPreviewTransportError("deadline"));
  },remaining);
  worker.pending.set(id,{resolve:queued.resolve,reject:queued.reject,timer,expired:false});
  try{if(!worker.stream.write(JSON.stringify({id,...queued.request})+"\n"))worker.backpressured=true;}
  catch{failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));}
}

function pumpWorker(worker:PreviewHttpWorker) {
  if(worker.pumping)return;
  worker.pumping=true;
  try{
    while(!worker.closed&&!worker.backpressured&&worker.pending.size<MAX_ACTIVE&&worker.queued.length){
      const queued=worker.queued.shift();
      if(!queued)break;
      clearTimeout(queued.timer);
      dispatchQueuedRequest(worker,queued);
    }
  }finally{worker.pumping=false;}
}

async function requestWorker(worker:PreviewHttpWorker,
  request:WorkerRequest,
  deadlineMs: number = REQUEST_DEADLINE_MS,
) {
  if(worker.closed)throw new TanstackPreviewTransportError("worker_protocol");
  if(!Number.isFinite(deadlineMs)||deadlineMs<1)
    throw new TanstackPreviewTransportError("deadline");
  if(worker.queued.length>=MAX_QUEUED)
    throw new TanstackPreviewTransportError("queue_capacity");
  return new Promise<object>((resolve,reject)=>{
    const queued:QueuedRequest={request,resolve,reject,expiresAt:Date.now()+deadlineMs,
      timer:setTimeout(()=>{
        const index=worker.queued.indexOf(queued);
        if(index<0)return;
        worker.queued.splice(index,1);
        queued.reject(new TanstackPreviewTransportError("deadline"));
      },deadlineMs)};
    worker.queued.push(queued);
    pumpWorker(worker);
  });
}

/** Private startup-only probe. Never reachable from the application HTTP
 * request grammar. Correlates on the same isolated Docker worker. */
export async function probeTanstackListenerInsideSandbox(containerId:string, timeoutMs:number,
  readinessBudgetMs?:number):Promise<boolean> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > verificationTiming.listenerProbeMaxMs)
    throw new TanstackPreviewTransportError("worker_protocol");
  const deadline = readinessBudgetMs === undefined ? undefined : performance.now() + readinessBudgetMs;
  const worker = await acquireWorker(containerId, deadline);
  const socketTimeoutMs = remainingTransportMs(deadline, timeoutMs);
  const reply = await requestWorker(worker,{operation:"probe-listener",timeoutMs:socketTimeoutMs},
    remainingTransportMs(deadline, socketTimeoutMs + verificationTiming.listenerReplyGraceMs));
  if (Object.keys(reply).length !== 2 || !("listening" in reply) || typeof reply.listening !== "boolean")
    throw new TanstackPreviewTransportError("worker_protocol");
  return reply.listening;
}

/** Authenticated query using only the runtime-bound URL and the existing
 * sandbox transport; no caller-supplied database, query or credentials. */
export async function probeStandaloneDatabaseInsideSandbox(containerId:string,budgetMs:number=DATABASE_PROBE_WORKER_MS,publicationRuntime=false):Promise<boolean>{
  const maximum=publicationRuntime?PUBLICATION_DATABASE_PROBE_WORKER_MS:DATABASE_PROBE_WORKER_MS;
  const deadline=performance.now()+Math.min(budgetMs,maximum);
  const worker=await acquireWorker(containerId,deadline);
  const remaining=remainingTransportMs(deadline,maximum);
  const reply=await requestWorker(worker,{operation:publicationRuntime?"probe-publication-database":"probe-application-database",deadlineMs:Date.now()+remaining},remaining);
  if(Object.keys(reply).length!==2||!("databaseReady" in reply)||typeof reply.databaseReady!=="boolean")
    throw new TanstackPreviewTransportError("worker_protocol");
  return reply.databaseReady;
}

/** One bounded multiplexed worker per exact container. No socket or host port
 * is exposed; workers are never shared across containers or tenant leases.
 * This is deliberately not the HMR/WebSocket bridge. */
export async function fetchTanstackHttpInsideSandbox(containerId: string,
  request: TanstackPreviewTransportRequest,
  options:Readonly<{purpose?:"readiness"|"application";healthProbe?:true;readinessBudgetMs?:number}>={},
): Promise<Readonly<{
    status: number;
    headers: Readonly<Record<string,string>>;
    bodyBase64: string;
    timing?: Readonly<{dockerExecMs:number;viteUpstreamMs:number|null}>;
  }>> {
  const startedAt = performance.now();
  const endRequest=previewObservability.beginTransportRequest(options.purpose??"application");
  try {
  // Reject unknown internal protocols before any Docker I/O, even if a caller
  // bypasses the TypeScript development-request type at runtime.
  if("operation" in request || (request.applicationRpc!==undefined && request.applicationRpc!==TANSTACK_JSON_GET_RPC &&
    request.applicationRpc!=="tanstack-json-post-v1"))
    throw new TanstackPreviewTransportError("worker_protocol");
  if(request.applicationRpc!==undefined ? typeof request.applicationSessionScope!=="string" || !/^[a-f0-9]{64}$/.test(request.applicationSessionScope) : request.applicationSessionScope!==undefined)
    throw new TanstackPreviewTransportError("worker_protocol");
  const deadline = options.purpose === "readiness" && options.readinessBudgetMs !== undefined
    ? startedAt + options.readinessBudgetMs : undefined;
  const worker=await acquireWorker(containerId, deadline);
  if(request.applicationRpc==="tanstack-json-post-v1" &&
    (typeof request.mutationDeadlineMs!=="number" || Date.now()>=request.mutationDeadlineMs))
    throw new TanstackPreviewTransportError("deadline");
  // Only the trusted native RPC command carries a scope. The worker checks
  // the absolute deadline before queue/lock admission and loopback dispatch.
  const wireRequest=request.applicationRpc===undefined?request:{...request,
    applicationSessionDeadlineMs:Math.min(Date.now()+verificationTiming.rpcSessionRequestMs,request.mutationDeadlineMs??Infinity)};
  const reply=await requestWorker(worker,wireRequest,remainingTransportMs(deadline, REQUEST_DEADLINE_MS));
  // No Set-Cookie, Location, or caller-supplied authentication can emerge.
  let normalized: ReturnType<typeof normalizeTanstackPreviewHttpResponse>;
  try { normalized = normalizeTanstackPreviewHttpResponse(reply,request.applicationRpc,
    options.healthProbe===true&&request.method==="GET"&&request.path==="/api/health"); }
  catch { throw new TanstackPreviewTransportError("worker_protocol"); }
  if (normalized.upstreamDurationMs !== null)
    previewObservability.observeViteUpstream(normalized.upstreamDurationMs);
  endRequest(null);
  return {
    status: normalized.status,
    headers: normalized.headers,
    bodyBase64: normalized.bodyBase64,
    timing: {
      dockerExecMs: boundedPreviewDuration(performance.now() - startedAt),
      viteUpstreamMs: normalized.upstreamDurationMs,
    },
  } as const;
  } catch (error) {
    const safe=error instanceof TanstackPreviewTransportError
      ? error : new TanstackPreviewTransportError("worker_protocol");
    endRequest(safe.stage);
    throw safe;
  }
}

/** These trusted, internal verification operations retain distinct execution
 * windows, but Docker attachment must consume the same operation budget. */
async function requestPrivateVerification(containerId:string,request:Omit<StatefulBrowserWorkerRequest,"deadlineMs">|Omit<PrivateApiRequest,"deadlineMs">|Readonly<{operation:"verify-compiled-asset";path:string;accept:string;byteLength:number;sha256:string}>,executionMs:number){
  const executionDeadline=performance.now()+executionMs;
  const replyDeadline=executionDeadline+verificationTiming.replyGraceMs;
  const worker=await acquireWorker(containerId,executionDeadline);
  const remaining=remainingTransportMs(executionDeadline,executionMs);
  const result=await requestWorker(worker,{...request,deadlineMs:Date.now()+remaining},remainingTransportMs(replyDeadline,executionMs+verificationTiming.replyGraceMs));
  remainingTransportMs(replyDeadline,executionMs+verificationTiming.replyGraceMs);
  return result;
}

/** Exact HTTP identity evidence for large compiled client assets. The existing
 * isolated worker reads bounded chunks; the already admitted artifact is reused
 * only after the actual HTTP representation has been verified. No public API. */
export async function verifyCompiledAssetHttpInsideSandbox(containerId:string,path:string,accept:string,bodyBase64:string){
  const limits=ZOEBUILD_RENDERER_LIMITS,byteLength=decodedAssetBytes(bodyBase64);
  const media=publicMediaResource(path.slice(1));
  const canonicalMedia=media&&path==="/"+media.wire;
  if(!/^[a-f0-9]{64}$/.test(containerId)||path.length>4096||(!canonicalMedia&&!/^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(path))||path.split("/").some(p=>p==="."||p==="..")||
    /^(?:\/api|\/_serverfn|\/\.well-known)(?:\/|$)/i.test(path)||(accept!=="*/*"&&accept!=="text/css")||
    byteLength<=limits.responseBodyBytes||byteLength>limits.compiledAssetBytes)throw new TanstackPreviewTransportError("worker_protocol");
  const hash=createHash("sha256");
  for(const chunk of compiledAssetBase64Chunks(bodyBase64))hash.update(Buffer.from(chunk,"base64"));
  const sha256=hash.digest("hex");
  const reply=await requestPrivateVerification(containerId,{operation:"verify-compiled-asset",path,accept,byteLength,sha256},verificationTiming.compiledAssetMs) as Record<string,unknown>;
  if(Object.keys(reply).sort().join(",")!=="byteLength,contentType,id,sha256,status"||reply.status!==200||reply.byteLength!==byteLength||reply.sha256!==sha256||
    typeof reply.contentType!=="string"||!reply.contentType||reply.contentType.length>180||/[^\x20-\x7e]/.test(reply.contentType))throw new TanstackPreviewTransportError("worker_protocol");
  return {status:200,headers:{"content-type":reply.contentType},bodyBase64};
}

/** Private browser relay, only callable from the fenced disposable runtime. */
export async function fetchStandaloneBrowserInsideSandbox(containerId:string,raw:unknown){
 const request=parseStandaloneBrowserRequest(raw);
 if(!/^[a-f0-9]{64}$/.test(containerId))throw new TanstackPreviewTransportError("worker_protocol");
 return parseStandaloneBrowserReply(await requestPrivateVerification(containerId,{operation:"verify-stateful-browser",request},verificationTiming.browserRequestMs));
}

/** Owner/lease authorization happens before this call. This reuses the one
 * isolated per-container HTTP worker and never exposes a container port. */
export async function fetchNativeApplicationHttpInsideSandbox(containerId:string,raw:unknown,
  options:Readonly<{purpose?:"readiness"|"application";readinessBudgetMs?:number;requestBudgetMs?:number}>={}){
  const startedAt=performance.now();
  const finish=previewObservability.beginTransportRequest(options.purpose??"application");
  try {
    const request=parseNativeApplicationHttpRequest(raw);
    const timing=ZOEBUILD_TIMING.nativeHttp;
    // Reserve reply grace within the same admission budget. Readiness callers
    // may supply a smaller absolute budget; never restart it after attach.
    const total=Math.min(options.readinessBudgetMs??timing.runnerMs,options.requestBudgetMs??timing.runnerMs,timing.runnerMs);
    if(!Number.isFinite(total)||total<1)throw new TanstackPreviewTransportError("deadline");
    const deadline=startedAt+total;
    // Small readiness probes retain their existing semantics: their caller
    // owns the tighter envelope, rather than reserving the entire reply grace.
    const executionDeadline=options.purpose==="readiness"?Math.min(deadline,startedAt+timing.executionMs):deadline-timing.replyGraceMs;
    remainingTransportMs(executionDeadline,timing.executionMs);
    const worker=await acquireWorker(containerId,executionDeadline);
    const remaining=remainingTransportMs(executionDeadline,timing.executionMs);
    const deadlineMs=Date.now()+remaining;
    const reply=await requestWorker(worker,{...request,deadlineMs},remainingTransportMs(deadline,timing.runnerMs));
    remainingTransportMs(deadline,timing.runnerMs);
    const response=parseNativeApplicationHttpReply(reply,request.method);
    finish(null);
    return response;
  } catch(error) {
    const safe=error instanceof TanstackPreviewTransportError?error:new TanstackPreviewTransportError("worker_protocol");
    finish(safe.stage);
    throw safe;
  }
}

/** Internal only. The runtime owner must establish the exact private database
 * scope and operator plan authorization before calling. No response contents. */
export async function verifyStandalonePrivateApiInsideSandbox(containerId:string,rawChecks:unknown):Promise<StandalonePrivateApiEvidence>{
  const checks=parseStandalonePrivateApiChecks(rawChecks);
  if(!/^[a-f0-9]{64}$/.test(containerId))throw new TanstackPreviewTransportError("worker_protocol");
  const reply=await requestPrivateVerification(containerId,{operation:"verify-private-api",checks},verificationTiming.privateApiMs);
  const r=reply as Record<string,unknown>;
  if(Object.keys(r).sort().join(",")==="failedStep,id"&&typeof r.failedStep==="number"&&Number.isSafeInteger(r.failedStep)&&r.failedStep>=0&&r.failedStep<checks.length)
    throw Error("APP_DATABASE_API_CHECK_FAILED_STEP_"+r.failedStep);
  if(Object.keys(r).sort().join(",")!=="id,stepsPassed"||r.stepsPassed!==checks.length)throw new TanstackPreviewTransportError("worker_protocol");
  return Object.freeze({planSha256:standalonePrivateApiPlanSha256(checks),stepsPassed:checks.length});
}
