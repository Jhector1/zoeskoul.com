import { ZOEBUILD_TIMING as timing, type PreviewSetupFailure } from "@zoeskoul/build-executor-contracts";
/**
 * Phase 4E3A — browser-only control-plane session; opt-in integration pending.
 *
 * Sends ONLY a persisted sourceVersion to the authenticated ZoeBuild API.
 * A development lease is mutable and must never be treated like an immutable
 * preview. The Runner permits strictly newer complete saved snapshots; exact prior
 * lease CAS and current DB authorization remain mandatory on every update.
 *
 * Browser URLs are stable project origins and intentionally never include
 * Docker/Vite capabilities or credentials. POST admission establishes the
 * browser's host-only application session. WebSocket HMR is not handled here.
 */

import { observeNativePreviewProgress } from "./reactPreviewStartupProgress";
import { developmentCapacityFailure, developmentFailureRequestId } from "./reactPreviewDevelopmentFailure";
import { mayAutoRecoverReactPreviewDependencies } from "./reactPreviewDependencyRecovery";

const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PREVIEW_ID = /^preview_[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Renew before the durable grant's thirty-minute idle fence. The server and
// database remain the authority; this browser interval only requests a fresh
// owner-authorized one-time admission challenge.
export const DEVELOPMENT_BROWSER_GRANT_RENEW_MS = timing.authorization.grantRenewMs;

export type DevelopmentBrowserSession = Readonly<{
  previewId: string;
  sourceVersion: number;
  documentUrl: string;
  admissionUrl?: string;
  admissionChallenge?: string;
  grantIssuedAt: number;
}>;

export class DevelopmentBrowserSessionError extends Error {
  constructor(readonly code: "INVALID_REVISION" | "RESTART_REQUIRED" |
    "RETRYABLE_UPDATE" | "BUSY" | "UNAVAILABLE" | "CLOSED" | "ACCESS_DENIED" |
    "START_CONFLICT" | "DEPENDENCY_PREPARATION_REQUIRED" | "START_UNAVAILABLE" | "PROJECT_DRAINING" |
    PreviewSetupFailure | "BUILD_PREVIEW_CAPACITY" | "BUILD_PREVIEW_OWNER_LIMIT" | "BUILD_PREVIEW_USER_PAUSED" | "CAPACITY_WAIT_CANCELED" | "RUNNER_DISK_LOW" | "RUNNER_WORKSPACE_STORAGE_LIMIT" | "FLY_PREVIEW_CAPACITY_FULL" | "BUILD_PREVIEW_ORIGIN_CAPACITY" | "ORIGIN_PROVISIONING", message: string,
    readonly httpStatus?: number, readonly requestId?: string, readonly sourceVersion?: number,
    readonly preAllocationCapacity=false) {
    super(message);
    this.name = "DevelopmentBrowserSessionError";
  }
}

type FetchClient = (input: string, init: RequestInit) => Promise<Response>;
type ResponseObject = Record<string, unknown>;

function positiveRevision(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
}
function exactKeys(v: unknown, keys: readonly string[]): v is ResponseObject {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const record = v as ResponseObject;
  return keys.every(key => Object.prototype.hasOwnProperty.call(record, key));
}
function publicReadPath(project: string, preview: string, url: unknown): url is string {
  if(typeof url!=="string"||url.length>400||!PROJECT_ID.test(project)||!PREVIEW_ID.test(preview))return false;
  try{const parsed=new URL(url);return parsed.protocol==="https:"&&!parsed.username&&!parsed.password&&!parsed.port&&
    parsed.pathname==="/"&&!parsed.search&&!parsed.hash&&/^p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9.-]+$/.test(parsed.hostname);}
  catch{return false;}
}
async function postRevision(fetchClient: FetchClient, path: string, sourceVersion: number, attemptId?:string, signal?:AbortSignal): Promise<ResponseObject> {
  const started = Date.now();
  const suffix = path.split("/").pop();
  const operation = suffix && ["start", "read-access", "update"].includes(suffix)
    ? suffix : "unknown";
  const diagnostic = (event: string, status: number | null = null, accepted: boolean | null = null) => {
    if (process.env.NODE_ENV === "development")
      console.info("[ZOE-HMR]", JSON.stringify({event, operation, sourceVersion, status, accepted, elapsedMs: Date.now()-started}));
  };
  diagnostic("control_request");
  let response: Response;
  try {
    response = await fetchClient(path, {
    method: "POST", credentials: "same-origin", cache: "no-store",
    headers: { "Content-Type": "application/json", "Accept": "application/json", ...(attemptId?{"x-zoe-preview-attempt":attemptId}:{}) },
    body: JSON.stringify({ sourceVersion }), ...(signal ? {signal} : {}),
    });
  } catch (error) {
    diagnostic("control_transport_failure");
    throw new DevelopmentBrowserSessionError("UNAVAILABLE", "Development preview transport unavailable.");
  }
  let body: unknown = null;
  if ((response.headers.get("content-type") ?? "").startsWith("application/json")) {
    body = await response.json().catch(() => null);
  }
  diagnostic("control_response", response.status, response.ok && exactKeys(body, ["ok"]) && body.ok === true);
  if (operation === "update" && response.status === 409 &&
      process.env.NODE_ENV === "development" && exactKeys(body, ["code"]) &&
      ["BUILD_PREVIEW_RESTART_REQUIRED", "BUILD_PREVIEW_SOURCE_CONFLICT"].includes(String(body.code))) {
    console.info("[ZOE-HMR]", JSON.stringify({event:"update_conflict_classified",
      operation, sourceVersion, code:body.code}));
  }
  // The editor API is authenticated. Do not turn a denied request into
  // another automatic admission; a missing lease has its own typed response.
  if(response.status===401 || response.status===403)
    throw new DevelopmentBrowserSessionError("ACCESS_DENIED", "Preview access is unavailable. Check your session and retry.",
      response.status, developmentFailureRequestId((exactKeys(body,["requestId"])?body.requestId:undefined)??response.headers.get("X-Request-Id"))??undefined, sourceVersion);
  if(operation==="read-access"&&response.status===202&&exactKeys(body,["ok","code"])&&body.ok===false&&body.code==="BUILD_PREVIEW_ORIGIN_PROVISIONING")
    throw new DevelopmentBrowserSessionError("ORIGIN_PROVISIONING","Preparing isolated preview origin.",202);
  if (response.status === 429 && exactKeys(body,["ok","code"]) && body.ok === false && (body.code==="BUILD_PREVIEW_CAPACITY" || body.code==="BUILD_PREVIEW_OWNER_LIMIT")) {
    const capacity=developmentCapacityFailure(body.code)!;
    throw new DevelopmentBrowserSessionError(capacity.code,capacity.message,429,
      developmentFailureRequestId(body.requestId ?? response.headers.get("X-Request-Id")) ?? undefined,sourceVersion,operation==="start" && body.code==="BUILD_PREVIEW_CAPACITY");
  }
  if (response.status === 503 && exactKeys(body,["ok","code"]) && body.ok === false) {
    const failure = developmentCapacityFailure(body.code);
    if (failure) throw new DevelopmentBrowserSessionError(failure.code, failure.message,
      503, developmentFailureRequestId(body.requestId) ?? undefined);
    if (operation === "start" && body.code === "BUILD_PREVIEW_PROJECT_DRAINING")
      throw new DevelopmentBrowserSessionError("PROJECT_DRAINING",
        "Waiting for project maintenance to finish.",503,
        developmentFailureRequestId(body.requestId ?? response.headers.get("X-Request-Id")) ?? undefined,sourceVersion);
    if (operation === "start" && body.code === "BUILD_PREVIEW_START_UNAVAILABLE")
      throw new DevelopmentBrowserSessionError("START_UNAVAILABLE",
        "Saved development preview could not start.",503,
        developmentFailureRequestId(body.requestId ?? response.headers.get("X-Request-Id")) ?? undefined,sourceVersion);
  }
  // An admission conflict is not a running-container restart. Unknown/empty
  // 409 responses may reconcile source, but never authorize dependency work.
  if (operation === "start" && response.status === 409) {
    const record = exactKeys(body, ["ok", "code"]) && body.ok === false ? body : null;
    const prepare = mayAutoRecoverReactPreviewDependencies({status:409,
      code: typeof record?.code === "string" ? record.code : undefined,
      message: typeof record?.message === "string" ? record.message : undefined});
    throw new DevelopmentBrowserSessionError(
      prepare ? "DEPENDENCY_PREPARATION_REQUIRED" : "START_CONFLICT",
      prepare ? "Preparing saved project dependencies." : "Saved preview admission conflict.",
      409, developmentFailureRequestId(record?.requestId ?? response.headers.get("X-Request-Id")) ?? undefined);
  }
  // Only a normalized missing-lease response from update or grant renewal
  // authorizes the existing planned saved-source restart. An untyped 404,
  // missing project, or failed initial admission is not proof of lease loss.
  if ((operation === "update" || operation === "read-access") && response.status === 404 &&
      exactKeys(body,["ok","code"]) && body.ok === false && body.code === "BUILD_PREVIEW_NOT_FOUND")
    throw new DevelopmentBrowserSessionError("RESTART_REQUIRED",
      "The previous preview lease is no longer available. Reopening the saved revision.",404,
      developmentFailureRequestId(body.requestId ?? response.headers.get("X-Request-Id")) ?? undefined,sourceVersion);
  if (!response.ok || !exactKeys(body, ["ok"]) || body.ok !== true)
    throw new DevelopmentBrowserSessionError(
      response.status === 409 ? "RESTART_REQUIRED" :
        operation === "update" && response.status === 503 && exactKeys(body,["code"]) &&
          body.code === "BUILD_PREVIEW_UPDATE_RETRYABLE" ? "RETRYABLE_UPDATE" : "UNAVAILABLE",
      response.status === 409 ? "Saved preview revision must restart." :
        operation === "update" && response.status === 503 && exactKeys(body,["code"]) &&
          body.code === "BUILD_PREVIEW_UPDATE_RETRYABLE" ?
          "Development preview update was not applied." : "Development preview unavailable.",
      response.status, developmentFailureRequestId((exactKeys(body,["requestId"])?body.requestId:undefined)??response.headers.get("X-Request-Id"))??undefined, sourceVersion,
    );
  return body;
}

/**
 * UI-independent orchestrator. Use one instance per project/active tab.
 * It refuses concurrent mutations rather than letting stale replies rebind
 * an iframe. It never caches a grant across a saved revision transition.
 * This is a control-plane foundation; no editor enables it yet.
 */
export function createDevelopmentPreviewBrowserSession(input: Readonly<{
  buildProjectId: string;
  fetchClient: FetchClient;
  now?: () => number;
  onStartupProgress?: (sourceVersion:number,percent:number)=>void;
  /** One-shot, in-memory handoff from this mounted editor's retired controller. */
  takeRecoverySession?: () => DevelopmentBrowserSession | null;
}>) {
  if (!PROJECT_ID.test(input.buildProjectId) || typeof input.fetchClient !== "function")
    throw new DevelopmentBrowserSessionError("UNAVAILABLE", "Invalid preview project.");
  const now = input.now ?? Date.now;
  const root = `/api/build/projects/${encodeURIComponent(input.buildProjectId)}/preview`;
  let current: DevelopmentBrowserSession | null = null;
  // A pre-write rejection is a retry capability, NOT a renderable document.
  let retry: {lease: DevelopmentBrowserSession; sourceVersion: number} | null = null;
  let busy = false;
  let closed = false;
  let generation = 0;
  let stopProgress:(()=>void)|null=null;
  let pendingGrant:AbortController|null=null;

  function begin() {
    if (closed) throw new DevelopmentBrowserSessionError("CLOSED", "Preview session closed.");
    if (busy) throw new DevelopmentBrowserSessionError("BUSY", "Preview update is in progress.");
    busy = true;
    return generation;
  }
  function end() { busy = false; }
  function assertActive(snapshot: number) {
    if (closed || generation !== snapshot)
      throw new DevelopmentBrowserSessionError("CLOSED", "Preview session closed.");
  }
  function revision(inputRevision: unknown): asserts inputRevision is number {
    if (!positiveRevision(inputRevision))
      throw new DevelopmentBrowserSessionError("INVALID_REVISION", "Invalid saved revision.");
  }
  async function readGrant(previewId: string, sourceVersion: number, snapshot: number): Promise<DevelopmentBrowserSession> {
    const path=`${root}/${encodeURIComponent(previewId)}/development/read-access`;
    // One absolute budget covers every pending-origin response, body read and
    // delay. Closing this browser controller cancels observation, not the
    // server-owned preview lease. Never renew the budget on a pending reply.
    const abort=new AbortController();
    pendingGrant=abort;
    const budget=timing.startup.originProvisionDeadlineMs;
    const deadline=performance.now()+budget;
    const timeoutError=()=>new DevelopmentBrowserSessionError("UNAVAILABLE", "Preview access preparation timed out.", undefined, undefined, sourceVersion);
    let delayTimer:ReturnType<typeof setTimeout>|undefined;
    let rejectAbort!:(reason:unknown)=>void;
    const canceled=new Promise<never>((_,reject)=>{rejectAbort=reject;});
    const onAbort=()=>rejectAbort(closed||generation!==snapshot
      ? new DevelopmentBrowserSessionError("CLOSED", "Preview session closed.") : timeoutError());
    abort.signal.addEventListener("abort",onAbort,{once:true});
    const timer=setTimeout(()=>abort.abort(),budget);
    const checkBudget=()=>{
      assertActive(snapshot);
      if(abort.signal.aborted||performance.now()>=deadline)throw timeoutError();
    };
    let data:ResponseObject;
    try{
      for(;;){
        checkBudget();
        try{
          data=await Promise.race([postRevision(input.fetchClient,path,sourceVersion,undefined,abort.signal),canceled]);
          checkBudget();
          break;
        }catch(error){
          checkBudget();
          if(!(error instanceof DevelopmentBrowserSessionError)||error.code!=="ORIGIN_PROVISIONING")throw error;
          const delay=Math.min(timing.startup.originProvisionPollMs,Math.max(0,deadline-performance.now()));
          await Promise.race([new Promise<void>(resolve=>{delayTimer=setTimeout(resolve,delay);}),canceled]);
          clearTimeout(delayTimer);delayTimer=undefined;
        }
      }
    }finally{
      clearTimeout(timer);clearTimeout(delayTimer);
      abort.signal.removeEventListener("abort",onAbort);
      if(pendingGrant===abort)pendingGrant=null;
    }
    assertActive(snapshot);
    if (data.sourceVersion !== sourceVersion ||
        !publicReadPath(input.buildProjectId, previewId, data.documentUrl) ||
        data.basePath !== data.documentUrl || typeof data.admissionUrl!=="string" ||
        data.admissionUrl!==new URL("/.well-known/zoebuild/admit",data.documentUrl).href ||
        typeof data.challengeToken!=="string" || !/^dpa1\.[A-Za-z0-9_-]{43}$/.test(data.challengeToken) ||
        data.challengeExpiresInMs!==timing.authorization.admissionChallengeMs)
      throw new DevelopmentBrowserSessionError("UNAVAILABLE", "Untrusted preview document location.");
    return { previewId, sourceVersion, documentUrl: data.documentUrl,admissionUrl:data.admissionUrl,
      admissionChallenge:data.challengeToken,grantIssuedAt: now() };
  }
  async function admit(sourceVersion:number,snapshot:number):Promise<DevelopmentBrowserSession> {
    const report=(percent:number)=>{
      if(!closed&&generation===snapshot)input.onStartupProgress?.(sourceVersion,percent);
    };
    report(0);
    const attemptId=input.onStartupProgress&&typeof globalThis.crypto?.randomUUID==="function"
      ?globalThis.crypto.randomUUID():undefined;
    const stop=attemptId?observeNativePreviewProgress({fetchClient:input.fetchClient,
      path:`${root}/development/progress`,requestId:attemptId,sourceVersion,report}):()=>{};
    stopProgress=stop;
    let data:ResponseObject;
    try{data=await postRevision(input.fetchClient,`${root}/development/start`,sourceVersion,attemptId);}
    finally{stop();if(stopProgress===stop)stopProgress=null;}
    assertActive(snapshot);
    if (data.sourceVersion !== sourceVersion || typeof data.previewId !== "string" ||
        !PREVIEW_ID.test(data.previewId))
      throw new DevelopmentBrowserSessionError("UNAVAILABLE", "Invalid Runner preview identity.");
    report(80);
    const granted = await readGrant(data.previewId, sourceVersion, snapshot);
    assertActive(snapshot);
    report(90);
    current = granted;
    return current;
  }
  async function start(sourceVersion: number): Promise<DevelopmentBrowserSession> {
    revision(sourceVersion);
    if (current) throw new DevelopmentBrowserSessionError("RESTART_REQUIRED", "Active lease already exists.");
    const stamp = begin();
    retry=null;
    try {
      // Recovery handoff is intentionally ignored as authority. A fresh start
      // and one-time admission prove the current owner, head, and Runner lease.
      input.takeRecoverySession?.();
      return await admit(sourceVersion,stamp);
    } catch (error) {
      current = null;
      throw error;
    } finally { end(); }
  }
  async function restart(sourceVersion:number):Promise<DevelopmentBrowserSession> {
    revision(sourceVersion);
    const stamp=begin();
    current=null;
    retry=null;
    try {
      return await admit(sourceVersion,stamp);
    }
    catch(error) { current=null;throw error; }
    finally { end(); }
  }
  async function update(sourceVersion: number): Promise<DevelopmentBrowserSession> {
    revision(sourceVersion);
    const stamp = begin();
    const lease = current ?? (retry && sourceVersion >= retry.sourceVersion ? retry.lease : null);
    retry=null;
    let awaitingWrite = false;
    try {
      if (!lease || sourceVersion <= lease.sourceVersion) {
        current = null; // never continue a regressed or unknown lease
        throw new DevelopmentBrowserSessionError("RESTART_REQUIRED", "A new saved preview lease is required.");
      }
      // The previous revision's token becomes stale as soon as DB CAS advances.
      // Do not expose the old iframe URL after starting this mutation.
      current = null;
      awaitingWrite = true;
      const data = await postRevision(input.fetchClient,
        `${root}/${encodeURIComponent(lease.previewId)}/development/update`, sourceVersion);
      awaitingWrite = false;
      assertActive(stamp);
      if (data.action !== "updated" || data.sourceVersion !== sourceVersion)
        throw new DevelopmentBrowserSessionError("UNAVAILABLE", "Invalid development update response.");
      // Native origin and its host-only browser session remain stable while
      // the authorized lease advances to a newer saved revision.
      current={...lease,sourceVersion};
      return current;
    } catch (error) {
      // This bounded response is emitted only when the Runner proves that the
      // failure happened before the workspace write. Retain the exact lease so
      // the editor may retry the same or a newer authorized saved snapshot. Every other
      // failure remains uncertain or destructive and invalidates the session.
      current = null;
      if (closed || generation !== stamp) {
        retry = null;
        assertActive(stamp);
      }
      if (awaitingWrite && lease && sourceVersion > lease.sourceVersion &&
          error instanceof DevelopmentBrowserSessionError && error.code === "RETRYABLE_UPDATE") {
        retry = {lease, sourceVersion};
      }
      throw error;
    } finally { end(); }
  }
  async function renew(): Promise<DevelopmentBrowserSession> {
    const stamp = begin();
    const lease = current;
    retry=null;
    try {
      if (!lease) throw new DevelopmentBrowserSessionError("RESTART_REQUIRED", "Preview lease unavailable.");
      const renewed = await readGrant(lease.previewId, lease.sourceVersion, stamp);
      assertActive(stamp);
      current = renewed;
      return current;
    } catch (error) {
      current = null;
      throw error;
    } finally { end(); }
  }
  return {
    start, restart, update, renew,
    snapshot: (): DevelopmentBrowserSession | null => current ? { ...current } : null,
    renewalDue: (): boolean => !!current && now() >= current.grantIssuedAt &&
      now() - current.grantIssuedAt >= DEVELOPMENT_BROWSER_GRANT_RENEW_MS,
    close: () => { stopProgress?.();stopProgress=null;closed = true; generation++; pendingGrant?.abort();current = null; retry=null; },
  };
}
