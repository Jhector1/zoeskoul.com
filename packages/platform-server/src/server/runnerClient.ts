import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES, BUILD_EXECUTOR_LIMITS } from "@zoeskoul/build-executor-contracts";
import { buildRunnerHeaders } from "@zoeskoul/curriculum-runtime";

function getRunnerBaseUrl() {
  const base =
    process.env.RUNNER_BASE_URL?.trim();
  if (!base) {
    throw new Error("Missing RUNNER_BASE_URL");
  }

  const normalized = base.replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(normalized)) {
    throw new Error(
      "RUNNER_BASE_URL must start with http:// or https://",
    );
  }

  return normalized;
}

const BUILD_FAILURE_CATEGORIES = ["timeout", "out-of-memory", "container-terminated", "filesystem-permission", "disk-space", "registry-network", "package-resolution", "dependency-state", "package-integrity", "nonzero-exit", "container-error"] as const;
const LOG_PROBES = ["available", "empty", "unavailable"] as const;
const BUNDLER_ISSUE_CODES = ["UNRESOLVED_IMPORT", "MISSING_EXPORT", "SYNTAX_ERROR", "ASSET_RESOLUTION", "BUNDLER_ERROR"] as const;
export type RunnerBundlerIssue = Readonly<{code:typeof BUNDLER_ISSUE_CODES[number];path:string|null;line:number|null;column:number|null;subject?:string}>;
export type RunnerBuildFeedback = Readonly<{tool:"vite"|"tsc";issues:readonly RunnerBundlerIssue[]}>;
export type RunnerBuildDiagnostic = Readonly<{
  stage: "install" | "build";
  category: typeof BUILD_FAILURE_CATEGORIES[number];
  exitCode: number | null;
  oomKilled: boolean;
  timedOut: boolean;
  logProbe: typeof LOG_PROBES[number];
  compilerDiagnostics: readonly Readonly<{code:string;path:string|null;line:number|null;column:number|null}>[];
  buildFeedback?: RunnerBuildFeedback;
}>;
export type RunnerVerificationDiagnostic = Readonly<{
  format:1;
  requestId:string;
  verificationId:string;
  workerExecutionId:string|null;
  candidateSha256:string;
  stage:string;
  code:string;
  classification:"recoverable-infrastructure"|"temporary-capacity"|"recoverable-compiler"|"recoverable-runtime"|"permanent-policy";
  retryable:boolean;
  elapsedMs:number;
  dependencyPreparation:"not-started"|"interrupted"|"completed"|"unknown";
  cleanup:"not-required"|"interrupted"|"completed"|"unknown";
}>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}
function positiveLocation(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000;
}
/** Decode only the authenticated production-build failure envelope. Never retain
 * raw stderr, error prose, unknown fields or a path outside the candidate. */
export function parseRunnerBuildDiagnostic(value: unknown, body: unknown): RunnerBuildDiagnostic | undefined {
  const d = record(value); const request = record(body);
  if (!d || request?.operation !== "production-build" || !Array.isArray(request.files) || request.files.length > BUILD_EXECUTOR_LIMITS.files ||
      (d.stage !== "install" && d.stage !== "build") ||
      !(BUILD_FAILURE_CATEGORIES as readonly unknown[]).includes(d.category) ||
      !(LOG_PROBES as readonly unknown[]).includes(d.logProbe) ||
      typeof d.oomKilled !== "boolean" || typeof d.timedOut !== "boolean" ||
      !(d.exitCode === null || (typeof d.exitCode === "number" && Number.isSafeInteger(d.exitCode) && d.exitCode >= -1 && d.exitCode <= 255)) ||
      !Array.isArray(d.compilerDiagnostics) || d.compilerDiagnostics.length > 16) return undefined;
  const paths = new Set(request.files.map(file => record(file)?.path));
  const sources=new Map(request.files.map(file=>[record(file)?.path,record(file)?.content]));
  const compilerDiagnostics: RunnerBuildDiagnostic["compilerDiagnostics"][number][] = [];
  for (const value of d.compilerDiagnostics) {
    const item = record(value);
    if (!item || typeof item.code !== "string" || !/^TS\d{4,5}$/.test(item.code)) continue;
    if (item.path === null && item.line === null && item.column === null) {
      compilerDiagnostics.push({code:item.code,path:null,line:null,column:null});
    } else if (typeof item.path === "string" && item.path.length <= 240 && paths.has(item.path) &&
        positiveLocation(item.line) && positiveLocation(item.column)) {
      compilerDiagnostics.push({code:item.code,path:item.path,line:item.line,column:item.column});
    }
  }
  const rawFeedback=record(d.buildFeedback);
  let buildFeedback:RunnerBuildFeedback|undefined;
  if(d.stage==="build" && d.category==="nonzero-exit" && d.oomKilled===false && d.timedOut===false &&
    d.logProbe==="available" && typeof d.exitCode==="number" && d.exitCode>0 && rawFeedback &&
    (rawFeedback.tool==="vite" || rawFeedback.tool==="tsc") && Array.isArray(rawFeedback.issues) && rawFeedback.issues.length<=16 &&
    (rawFeedback.tool==="vite" || rawFeedback.issues.length===0)){
    const issues:RunnerBundlerIssue[]=[];
    for(const raw of rawFeedback.issues){
      const item=record(raw);
      if(!item || !(BUNDLER_ISSUE_CODES as readonly unknown[]).includes(item.code))continue;
      const code=item.code as RunnerBundlerIssue["code"];
      if(item.path===null && item.line===null && item.column===null)issues.push({code,path:null,line:null,column:null});
      else if(typeof item.path==="string" && item.path.length<=240 && paths.has(item.path) &&
        /^[A-Za-z0-9_@.$()\[\]/-]+$/.test(item.path) && !item.path.split("/").some(p=>!p||p==="."||p===".."||p==="node_modules") &&
        (item.line===null || positiveLocation(item.line)) && (item.column===null || (positiveLocation(item.column)&&positiveLocation(item.line))))
      {
        const source=sources.get(item.path),subject=item.subject;
        const confirmed=typeof source==="string" && typeof subject==="string" && (
          (code==="UNRESOLVED_IMPORT" && /^[A-Za-z0-9_@./#-]{1,160}$/.test(subject) && !subject.startsWith("/") &&
            (source.includes(`"${subject}"`) || source.includes(`'${subject}'`))) ||
          (code==="MISSING_EXPORT" && /^[A-Za-z_$][A-Za-z0-9_$]{0,79}$/.test(subject) &&
            new RegExp(`(?:^|[^A-Za-z0-9_$])${subject.replace(/[$]/g,"\\$")}(?:$|[^A-Za-z0-9_$])`).test(source)));
        issues.push({code,path:item.path,line:item.line as number|null,column:item.column as number|null,
          ...(confirmed?{subject}:{})});
      }
    }
    buildFeedback={tool:rawFeedback.tool,issues};
  }
  return {stage:d.stage,category:d.category as RunnerBuildDiagnostic["category"],exitCode:d.exitCode as number|null,
    oomKilled:d.oomKilled,timedOut:d.timedOut,logProbe:d.logProbe as RunnerBuildDiagnostic["logProbe"],
    compilerDiagnostics:d.stage === "build" ? compilerDiagnostics : [],...(buildFeedback?{buildFeedback}:{})};
}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256=/^[a-f0-9]{64}$/;
const SAFE_DIAGNOSTIC_STAGE=/^[a-z][a-z0-9-]{1,63}$/;
const SAFE_DIAGNOSTIC_CODE=/^[A-Z][A-Z0-9_]{2,96}$/;
export function parseRunnerVerificationDiagnostic(value:unknown,expectedRequestId?:string):RunnerVerificationDiagnostic|undefined {
  const d=record(value);
  const classifications=["recoverable-infrastructure","temporary-capacity","recoverable-compiler","recoverable-runtime","permanent-policy"];
  const dependency=["not-started","interrupted","completed","unknown"];
  const cleanup=["not-required","interrupted","completed","unknown"];
  if(!d||d.format!==1||typeof d.requestId!=="string"||!UUID.test(d.requestId)||d.verificationId!==d.requestId||
    (expectedRequestId!==undefined&&d.requestId!==expectedRequestId)||
    !(d.workerExecutionId===null||(typeof d.workerExecutionId==="string"&&UUID.test(d.workerExecutionId)))||
    typeof d.candidateSha256!=="string"||!SHA256.test(d.candidateSha256)||
    typeof d.stage!=="string"||!SAFE_DIAGNOSTIC_STAGE.test(d.stage)||
    typeof d.code!=="string"||!SAFE_DIAGNOSTIC_CODE.test(d.code)||
    typeof d.classification!=="string"||!classifications.includes(d.classification)||typeof d.retryable!=="boolean"||
    typeof d.elapsedMs!=="number"||!Number.isSafeInteger(d.elapsedMs)||d.elapsedMs<0||d.elapsedMs>86_400_000||
    typeof d.dependencyPreparation!=="string"||!dependency.includes(d.dependencyPreparation)||typeof d.cleanup!=="string"||!cleanup.includes(d.cleanup))return undefined;
  // Do not spread an untrusted response envelope: unknown fields may contain
  // generated source, URLs or credentials. Pick only the validated vocabulary.
  return {format:1,requestId:d.requestId as string,verificationId:d.verificationId as string,
    workerExecutionId:d.workerExecutionId as string|null,candidateSha256:d.candidateSha256,
    stage:d.stage,code:d.code,classification:d.classification as RunnerVerificationDiagnostic["classification"],
    retryable:d.classification!=="permanent-policy"&&d.retryable,elapsedMs:d.elapsedMs,
    dependencyPreparation:d.dependencyPreparation as RunnerVerificationDiagnostic["dependencyPreparation"],
    cleanup:d.cleanup as RunnerVerificationDiagnostic["cleanup"]};
}

function boundedBuildRetryAfter(raw:string|null):number|undefined{
  if(!raw||!/^\d{1,6}$/.test(raw))return undefined;
  return Math.min(120_000,Number(raw)*1000);
}
export class RunnerHttpError extends Error {
  status: number;
  code?: string;

  constructor(status: number, message: string, code?: string, readonly buildDiagnostic?: RunnerBuildDiagnostic, readonly verificationDiagnostic?:RunnerVerificationDiagnostic, readonly retryAfterMs?:number) {
    super(message);
    this.status = status;
    if (code && /^[A-Z][A-Z0-9_]{2,96}$/.test(code)) this.code = code;
  }
}

// Fixed diagnostic vocabulary; never log raw exceptions, URLs, headers or body.
function buildTransportErrorCode(error:unknown):string {
  const e=error as {name?:unknown;code?:unknown;cause?:{code?:unknown}}|null;
  const codes=["UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT","UND_ERR_CONNECT_TIMEOUT","UND_ERR_SOCKET","UND_ERR_ABORTED","ECONNRESET","ECONNREFUSED","ETIMEDOUT","EPIPE","ENOTFOUND","EAI_AGAIN","ENETUNREACH","EHOSTUNREACH","AbortError","TimeoutError","SyntaxError"];
  for(const value of [e?.cause?.code,e?.code,e?.name])if(typeof value==="string"&&codes.includes(value))return value;
  return "UNCLASSIFIED";
}

export async function runnerPost<T>(
  path: string,
  actorKey: string,
  body?: unknown,
  options: Readonly<{ requestId?: string; detachedWorkerBody?: ArrayBuffer; signal?: AbortSignal; browserDebug?:true; publicationRuntime?:true }> = {},
): Promise<T> {
  const url = `${getRunnerBaseUrl()}${path}`;
  const requestId = options.requestId?.trim();
  if (requestId !== undefined &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new Error("Invalid Runner request correlation.");
  }

  const detached = options.detachedWorkerBody;
  if (detached !== undefined && ((path !== "/build/jobs/production-build" && path !== "/build/jobs/verification-migration" && path !== "/build/jobs/verification-runtime" && path !== "/build/jobs/verification-compile" && path !== "/build/jobs/development-migration") ||
      !(detached instanceof ArrayBuffer) || detached.byteLength < 5 || detached.byteLength > BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES))
    throw new Error("Invalid detached Worker transport.");
  if(options.browserDebug&&path!=="/build/jobs/verification-runtime")throw Error("Invalid browser debug transport.");
  if(options.publicationRuntime&&(path!=="/build/jobs/verification-runtime"||options.browserDebug))throw Error("Invalid publication runtime transport.");
  const legacyHeaders = {
    ...buildRunnerHeaders({ actorKey }),
    ...(requestId ? { "x-request-id": requestId } : {}),
    ...(options.browserDebug?{"x-zoebuild-browser-debug":"1"}:{}),
    ...(options.publicationRuntime?{"x-zoebuild-publication-runtime":"1"}:{}),
  };
  const headers = detached ? new Headers(legacyHeaders) : legacyHeaders;
  if (headers instanceof Headers) headers.set("content-type","application/vnd.zoebuild.worker-source-v1");
  let res: Response;
  const buildStarted=path==="/build/jobs/production-build"?performance.now():null;
  const reportBuildTransport=(stage:string,extra:Record<string,unknown>={})=>{
    if(buildStarted!==null)console.info("[ZOE-RUNNER-BUILD-TRANSPORT]",{requestId:requestId??null,stage,elapsedMs:Math.round(performance.now()-buildStarted),...extra});
  };
  reportBuildTransport("dispatch");
  try {
    res = await fetch(url, {
      method: "POST",
      headers,
      body: detached ?? (body == null ? undefined : JSON.stringify(body)),
      ...(detached || (path === "/build/jobs/verification-migration" || path === "/build/jobs/verification-runtime" || path === "/build/jobs/verification-compile" || path === "/build/jobs/development-migration") ? {redirect:"error" as const} : {}),
      cache: "no-store",
      ...(options.signal?{signal:options.signal}:{}),
    });
  } catch (error: any) {
    reportBuildTransport("fetch-failed",{code:buildTransportErrorCode(error)});
    // Preserve the original error contract for all other Runner operations.
    if(buildStarted!==null)throw new Error("Runner fetch failed for /build/jobs/production-build");
    if(path==="/build/jobs/dependency-lock-bootstrap")throw new Error("Runner fetch failed for /build/jobs/dependency-lock-bootstrap");
    if(path==="/build/jobs/verification-compile")throw new Error("APP_DATABASE_COMPILER_UNCONFIRMED");
    if(path==="/build/jobs/verification-runtime")throw new Error("APP_DATABASE_RUNTIME_RECONCILIATION_REQUIRED");
    if(path==="/build/jobs/development-migration")throw new Error("APP_DATABASE_DEVELOPMENT_MIGRATION_RECONCILIATION_REQUIRED");
    if(path==="/build/jobs/verification-migration")throw new Error("APP_DATABASE_MIGRATION_RECONCILIATION_REQUIRED");
    const cause = error?.cause?.message ? `: ${error.cause.message}` : "";
    throw new Error(`Runner fetch failed for ${path}${cause}`);
  }

  reportBuildTransport("headers",{status:res.status});
  let bodyFailed=false;
  const data = await res.json().catch((error:unknown) => {
    bodyFailed=true;
    reportBuildTransport("body-failed",{status:res.status,code:buildTransportErrorCode(error)});
    return {};
  });
  if(!bodyFailed)reportBuildTransport("body-complete",{status:res.status});
  // A lost/truncated success body or an undecodable gateway failure leaves
  // the production-build outcome uncertain. The caller owns reconciliation;
  // never replay this POST here. Preserve structured Runner error receipts and
  // do not reinterpret permanent HTTP refusals as transient transport loss.
  if(bodyFailed&&buildStarted!==null&&(res.ok||[502,503,504].includes(res.status)))throw new Error("Runner fetch failed for /build/jobs/production-build");

  if (!res.ok) {
    throw new RunnerHttpError(
      res.status,
      (data as any)?.error ?? `Runner error: ${res.status}`,
      typeof (data as any)?.code === "string" ? (data as any).code : undefined,
      (path === "/build/jobs/production-build" || path === "/build/jobs/verification-compile" || path === "/build/jobs/verification-runtime") &&
        ((res.status === 422 && data?.code === "BUILD_COMPILATION_REJECTED") ||
         (res.status === 502 && data?.code === "BUILD_DEPENDENCY_INSTALL_FAILED") ||
         (res.status === 504 && data?.code === "BUILD_RUNNER_STEP_TIMEOUT"))
        ? parseRunnerBuildDiagnostic(data?.buildDiagnostic, body) : undefined,
      path==="/build/jobs/production-build"?parseRunnerVerificationDiagnostic(data?.verificationDiagnostic,requestId):undefined,
      path==="/build/jobs/production-build"?boundedBuildRetryAfter(res.headers.get("retry-after")):undefined,
    );
  }

  return data as T;
}


/** Read only the authenticated ZoeBuild pool's measured deployment snapshot.
 * No user input, redirects or unbounded response. */
export async function readRunnerReadinessSnapshot(): Promise<unknown> {
  const url = new URL(`${getRunnerBaseUrl()}/health`);
  if (url.username || url.password || url.search || url.hash || !["http:", "https:"].includes(url.protocol)) return null;
  const response = await fetch(url, {
    method: "GET", headers: buildRunnerHeaders({ actorKey: "operator:zoebuild-admin-readiness-v1" }),
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
  });
  const data = record(await readBoundedAdminResponse(response));
  const observedAt=data?.observedAt;
  return data?.ok === true && typeof observedAt === "number" && Number.isSafeInteger(observedAt) && observedAt > 0 &&
    record(data.zoebuildDeployment)
    ? {observedAt,deployment:data.zoebuildDeployment} : null;
}

/** Read only a small JSON report from an already authenticated request. */
export async function readBoundedAdminResponse(response: Response): Promise<unknown> {
  if (!response.ok || !response.body || !response.headers.get("content-type")?.includes("application/json")) {
    await response.body?.cancel(); return null;
  }
  const reader = response.body.getReader(); const parts: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const {value,done} = await reader.read(); if (done) break;
      size += value.byteLength; if (size > 65536) return null;
      parts.push(value);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } catch { return null; }
  finally { await reader.cancel().catch(() => undefined); }
}

/** Private server-to-server stream. Never parse as JSON or expose to a browser. */
export async function openRunnerRuntimeDependencyStream(actorKey:string, body:unknown, signal:AbortSignal):Promise<Response> {
  if(!/^u:[a-f0-9]{64}$/.test(actorKey))throw new Error("Invalid dependency export actor.");
  const response=await fetch(`${getRunnerBaseUrl()}/build/jobs/production-build/dependencies`,{method:"POST",headers:buildRunnerHeaders({actorKey}),body:JSON.stringify(body),redirect:"error",cache:"no-store",signal});
  if(!response.ok||!response.body||response.headers.get("content-type")!=="application/vnd.zoebuild.dependency-tree-v1"){
    await response.body?.cancel().catch(()=>{});throw new Error("Verified runtime dependency export unavailable.");
  }
  return response;
}
