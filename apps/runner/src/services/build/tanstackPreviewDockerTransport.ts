import { PassThrough } from "node:stream";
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
type WorkerRegistration = Readonly<{
  result: Promise<PreviewHttpWorker>;
  cancel: () => void;
}>;
type PreviewHttpWorker = {
  containerId: string;
  stream: NodeJS.ReadWriteStream & Readonly<{destroy():void}>;
  stdout: PassThrough;
  stderr: PassThrough;
  pending: Map<number,PendingReply>;
  buffer: Buffer;
  nextId: number;
  closed: boolean;
  registration?: WorkerRegistration;
};
const MAX_REPLY = 9 * 1024 * 1024;
const MAX_PENDING = 32;
const REQUEST_DEADLINE_MS = 24_000;
// A timed-out operation may still produce a reply. Keep its slot occupied
// until that reply arrives, or retire the entire stuck worker after a bounded
// grace period. This is not cancellation of the upstream operation.
const EXPIRED_REPLY_GRACE_MS = 24_000;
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
    pending:new Map(),buffer:Buffer.alloc(0),nextId:1,closed:false};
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
      if(pending.expired)continue; // Known late reply; never delivered or replayed.
      try{pending.resolve(validateTanstackPreviewWorkerReply(rawReply,id));}
      catch(error){pending.reject(error instanceof TanstackPreviewTransportError
        ? error : new TanstackPreviewTransportError("worker_protocol"));}
    }
  });
  worker.stdout.on("error",()=>failWorker(worker,new TanstackPreviewTransportError("worker_protocol")));
  stream.on("error",()=>failWorker(worker,new TanstackPreviewTransportError("docker_exec_attach")));
  stream.on("close",()=>failWorker(worker,new TanstackPreviewTransportError("worker_protocol")));
  return worker;
}

function acquireWorker(containerId:string):Promise<PreviewHttpWorker> {
  const existing = workers.get(containerId);
  if (existing) return existing.result;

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
  const timer = setTimeout(cancel, REQUEST_DEADLINE_MS);
  const opening = createWorker(containerId, signal, () => { stage = "docker_exec_attach"; });
  const result = Promise.race([opening, interrupted]).finally(() => {
    finished = true;
    clearTimeout(timer);
  });
  const registration = {result, cancel};
  workers.set(containerId, registration);
  void result.then(worker => {
    worker.registration = registration;
    endDockerExec("ok");
    if (worker.closed && workers.get(containerId) === registration) workers.delete(containerId);
  }, () => {
    endDockerExec("error");
    if (workers.get(containerId) === registration) workers.delete(containerId);
  });
  return result;
}

function remainingTransportMs(deadline: number | undefined, maximum: number): number {
  if (deadline === undefined) return maximum;
  const remaining = Math.floor(deadline - performance.now());
  if (!Number.isFinite(remaining) || remaining < 1) throw new TanstackPreviewTransportError("deadline");
  return Math.min(remaining, maximum);
}

async function acquireReadinessWorker(containerId: string, deadline: number | undefined) {
  if (deadline === undefined) return acquireWorker(containerId);
  const remaining = remainingTransportMs(deadline, REQUEST_DEADLINE_MS);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      acquireWorker(containerId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new TanstackPreviewTransportError("deadline")), remaining);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

type ListenerProbeRequest = Readonly<{operation:"probe-listener";timeoutMs:number}>;

// Separate private operation, not part of the development request grammar.
const REFERENCE_RPC_PATH = "/_serverFn/d7d1301c09c53b5497b047b58498a2306f5c4674e7c042aed9674da299432ebb";
const REFERENCE_RPC_PROTOCOL = "tanstack-worker-reference-get-v1";
type ReferenceRpcRequest = Readonly<{
  method:"GET"; path:typeof REFERENCE_RPC_PATH; headers:Readonly<{accept:"*/*"}>;
  bodyBase64:""; applicationRpc:typeof REFERENCE_RPC_PROTOCOL;
}>;

async function requestWorker(worker:PreviewHttpWorker,
  request:TanstackPreviewTransportRequest | ListenerProbeRequest | ReferenceRpcRequest,
  deadlineMs = REQUEST_DEADLINE_MS,
) {
  if(worker.closed || worker.pending.size>=MAX_PENDING)
    throw new TanstackPreviewTransportError("worker_protocol");
  const id=worker.nextId++;
  if(!Number.isSafeInteger(id) || id<1){
    failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));
    throw new TanstackPreviewTransportError("worker_protocol");
  }
  return new Promise<object>((resolve,reject)=>{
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
    },deadlineMs);
    worker.pending.set(id,{resolve,reject,timer,expired:false});
    try{worker.stream.write(JSON.stringify({id,...request})+"\n");}
    catch{failWorker(worker,new TanstackPreviewTransportError("worker_protocol"));}
  });
}

/** Private startup-only probe. Never reachable from the application HTTP
 * request grammar. Correlates on the same isolated Docker worker. */
export async function probeTanstackListenerInsideSandbox(containerId:string, timeoutMs:number,
  readinessBudgetMs?:number):Promise<boolean> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 1000)
    throw new TanstackPreviewTransportError("worker_protocol");
  const deadline = readinessBudgetMs === undefined ? undefined : performance.now() + readinessBudgetMs;
  const worker = await acquireReadinessWorker(containerId, deadline);
  const socketTimeoutMs = remainingTransportMs(deadline, timeoutMs);
  const reply = await requestWorker(worker,{operation:"probe-listener",timeoutMs:socketTimeoutMs},
    remainingTransportMs(deadline, socketTimeoutMs + 2000));
  if (Object.keys(reply).length !== 2 || !("listening" in reply) || typeof reply.listening !== "boolean")
    throw new TanstackPreviewTransportError("worker_protocol");
  return reply.listening;
}

/** One bounded multiplexed worker per exact container. No socket or host port
 * is exposed; workers are never shared across containers or tenant leases.
 * This is deliberately not the HMR/WebSocket bridge. */
export async function fetchTanstackHttpInsideSandbox(containerId: string,
  request: TanstackPreviewTransportRequest,
  options:Readonly<{purpose?:"readiness"|"application";readinessBudgetMs?:number}>={},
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
  if(request.applicationRpc!==undefined && request.applicationRpc!==TANSTACK_JSON_GET_RPC &&
    request.applicationRpc!=="tanstack-json-post-v1")
    throw new TanstackPreviewTransportError("worker_protocol");
  const deadline = options.purpose === "readiness" && options.readinessBudgetMs !== undefined
    ? startedAt + options.readinessBudgetMs : undefined;
  const worker=await acquireReadinessWorker(containerId, deadline);
  if(request.applicationRpc==="tanstack-json-post-v1" &&
    (typeof request.mutationDeadlineMs!=="number" || Date.now()>=request.mutationDeadlineMs))
    throw new TanstackPreviewTransportError("deadline");
  const reply=await requestWorker(worker,request,remainingTransportMs(deadline, REQUEST_DEADLINE_MS));
  // No Set-Cookie, Location, or caller-supplied authentication can emerge.
  let normalized: ReturnType<typeof normalizeTanstackPreviewHttpResponse>;
  try { normalized = normalizeTanstackPreviewHttpResponse(reply,request.applicationRpc); }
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

/** Internal reference-fixture primitive. No path, headers, body or protocol
 * supplied by the caller. Not wired to any route or active runtime pilot.
 * A future caller must establish the exact trusted fixture and live container
 * identity before invoking this function; this function is not authorization. */
export async function fetchTanstackWorkerReferenceRpcInsideSandbox(containerId:string) {
  if(!/^[a-f0-9]{64}$/.test(containerId))
    throw new TanstackPreviewTransportError("worker_protocol");
  const worker=await acquireWorker(containerId);
  const request:ReferenceRpcRequest={method:"GET",path:REFERENCE_RPC_PATH,
    headers:{accept:"*/*"},bodyBase64:"",applicationRpc:REFERENCE_RPC_PROTOCOL};
  const reply=await requestWorker(worker,request);
  try {
    const raw=reply as Record<string,unknown>;
    const headers=raw.headers;
    if(raw.status!==200 || typeof raw.bodyBase64!=="string" ||
      raw.bodyBase64.length>Math.ceil(16384/3)*4 ||
      !headers || typeof headers!=="object" || Array.isArray(headers) ||
      Object.keys(headers).sort().join(",")!=="content-type,x-tss-serialized")
      throw new Error();
    // The serialized JSON format is shared, but the request grammar is not.
    const normalized=normalizeTanstackPreviewHttpResponse(reply,TANSTACK_JSON_GET_RPC);
    const bytes=Buffer.from(normalized.bodyBase64,"base64");
    if(bytes.length>16384)throw new Error();
    const value:unknown=JSON.parse(bytes.toString("utf8"));
    if(!value || typeof value!=="object" || Array.isArray(value))throw new Error();
    return normalized;
  } catch { throw new TanstackPreviewTransportError("worker_protocol"); }
}
