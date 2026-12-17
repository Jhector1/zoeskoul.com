/** Vite errors are observations, not revision-signed build receipts. Only the
 * existing owner-authorized saved-build endpoint can verify persisted source.
 * No automatic build, provider request or source mutation belongs here. */
export type ZoeDiagnosticScope = Readonly<{projectId:string;sourceVersion:number}>;
export type ZoeDiagnosticTicket = Readonly<ZoeDiagnosticScope & {epoch:number}>;

export function createZoeRevisionDiagnosticFence() {
  let epoch = 0;
  let active: ZoeDiagnosticTicket | null = null;
  return {
    begin(scope: ZoeDiagnosticScope): ZoeDiagnosticTicket | null {
      if (active || !scope.projectId || !Number.isSafeInteger(scope.sourceVersion) || scope.sourceVersion < 1) return null;
      active = {...scope,epoch};
      return active;
    },
    invalidate() { epoch++; },
    isCurrent(ticket: ZoeDiagnosticTicket, scope: ZoeDiagnosticScope, dirty: boolean) {
      return active === ticket && ticket.epoch === epoch && !dirty &&
        ticket.projectId === scope.projectId && ticket.sourceVersion === scope.sourceVersion;
    },
    finish(ticket: ZoeDiagnosticTicket) { if (active === ticket) active = null; },
    busy() { return active !== null; },
  };
}

export type ZoeCompilerLocation = Readonly<{code:string;path:string;line:number;column:number}>;
export type ZoeSavedRevisionDiagnostic = Readonly<{
  projectId:string; version:number; state:"passed"|"failed"|"not-run";
  reason:string; message:string; runtimeState?:"passed"|"failed";
  browserState?:"smoke-passed"|"smoke-failed"|"smoke-unavailable";
  compilerLocations?:readonly ZoeCompilerLocation[];
}>;

/** TanStack responses bind the isolated job to the request and exact saved
 * snapshot. Legacy verification keeps its existing result shape. Neither
 * a rejected build nor a failed smoke check proves AI caused the problem. */
export function readZoeSavedRevisionDiagnostic(raw: unknown, scope: ZoeDiagnosticScope,
  requireTanstackReceipt: boolean): ZoeSavedRevisionDiagnostic | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const body = raw as Record<string,unknown>;
  if (body.ok !== true || !body.verification || typeof body.verification !== "object" || Array.isArray(body.verification)) return null;
  const v = body.verification as Record<string,unknown>;
  if (v.sourceVersion !== scope.sourceVersion ||
      (v.state !== "passed" && v.state !== "failed" && v.state !== "not-run") ||
      typeof v.reason !== "string" || !v.reason || v.reason.length > 128) return null;
  if (requireTanstackReceipt) {
    if (typeof body.requestId !== "string" || !body.requestId || body.requestId !== v.verificationId) return null;
    const runtime=v.runtimeSmoke && typeof v.runtimeSmoke==="object" ? v.runtimeSmoke as Record<string,unknown> : null;
    if(v.browser!=="not-run" && !(runtime && runtime.artifactSha256===v.artifactSha256 && (
      (v.browser==="smoke-passed" && runtime.state==="passed" && runtime.browserSmoke==="passed") ||
      (v.browser==="smoke-failed" && runtime.state==="failed" && runtime.stage==="browser" && (runtime.browserDiagnostic==="BROWSER_PAGE_EXCEPTION" || runtime.browserDiagnostic==="BROWSER_HYDRATION_MISMATCH"))
    )))return null;
    if (v.state !== "not-run" && (typeof v.snapshotSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.snapshotSha256))) return null;
    if (v.state === "passed" && (v.reason !== "runner-passed" || typeof v.artifactSha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.artifactSha256))) return null;
    if (v.state === "failed" && v.reason !== "runner-build-rejected") return null;
  }
  // The existing authenticated Runner client has already constrained paths to
  // the exact candidate snapshot. Revalidate the bounded shape at the browser
  // boundary, and only retain build-stage source locations, never error prose.
  const rawDiagnostic = v.buildDiagnostic;
  let compilerLocations: ZoeCompilerLocation[] | undefined;
  if (requireTanstackReceipt && v.state === "failed" && rawDiagnostic && typeof rawDiagnostic === "object" && !Array.isArray(rawDiagnostic)) {
    const d = rawDiagnostic as Record<string,unknown>;
    if (d.stage === "build" && d.category === "nonzero-exit" && d.oomKilled === false && d.timedOut === false &&
        d.logProbe === "available" && typeof d.exitCode === "number" && Number.isSafeInteger(d.exitCode) && d.exitCode>0 && d.exitCode<=255 &&
        Array.isArray(d.compilerDiagnostics) && d.compilerDiagnostics.length>0 && d.compilerDiagnostics.length<=16) {
      const locations: ZoeCompilerLocation[]=[];
      for (const item of d.compilerDiagnostics) {
        if (!item || typeof item !== "object" || typeof item.code !== "string" || !/^TS\d{4,5}$/.test(item.code) ||
            typeof item.path !== "string" || !/^src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|jsx|js)$/.test(item.path) || item.path.length>240 ||
            !Number.isSafeInteger(item.line) || item.line<1 || item.line>1_000_000 ||
            !Number.isSafeInteger(item.column) || item.column<1 || item.column>1_000_000) break;
        locations.push({code:item.code,path:item.path,line:item.line,column:item.column});
      }
      if (locations.length===d.compilerDiagnostics.length) compilerLocations=locations;
    }
  }
  const smoke = v.runtimeSmoke && typeof v.runtimeSmoke === "object" ? (v.runtimeSmoke as {state?:unknown}).state : undefined;
  return {projectId:scope.projectId,version:scope.sourceVersion,state:v.state,reason:v.reason,
    message:typeof v.message === "string" ? v.message.slice(0,2000) : "",
    ...(smoke === "passed" || smoke === "failed" ? {runtimeState:smoke} : {}),
    ...(requireTanstackReceipt && (v.browser==="smoke-passed" || v.browser==="smoke-failed") ? {browserState:v.browser} :
      requireTanstackReceipt && smoke==="failed" && (v.runtimeSmoke as {stage?:unknown})?.stage==="browser" ? {browserState:"smoke-unavailable" as const} : {}),
    ...(compilerLocations ? {compilerLocations} : {})};
}

export function describeZoeSavedRevisionDiagnostic(result: ZoeSavedRevisionDiagnostic): string {
  if (result.state === "not-run") return "Saved build check unavailable. A source error has not been confirmed.";
  if (result.state === "failed") return "The isolated saved build was rejected. Review the exact saved revision before repairing it.";
  if(result.browserState==="smoke-failed")return "The saved build compiled, but an isolated home-page browser exception was observed.";
  if(result.browserState==="smoke-unavailable")return "The saved build compiled, but isolated home-page browser verification could not finish. No browser source defect was confirmed.";
  if(result.browserState==="smoke-passed")return "The saved build and home-page browser smoke passed. Functional interactions are not verified.";
  if (result.runtimeState === "failed") return "The saved build compiled, but its runtime HTTP check failed. Browser behavior is not verified.";
  return "The saved build passed. This does not rule out a development or browser-only error.";
}

/** Treat endpoint failures as unavailable verification, never compiler evidence.
 * Only fixed, server-defined codes are mapped; do not display raw server text. */
export function describeZoeSavedRevisionHttpFailure(status: number, raw: unknown): string {
  const code = raw && typeof raw === "object" ? (raw as {code?:unknown}).code : null;
  if (status === 422 && code === "BUILD_VERIFY_WORKER_DISABLED")
    return "Saved-build verification is disabled for TanStack projects in this environment. No build ran.";
  if (status === 422 && code === "BUILD_VERIFY_SPECIFICATION_MISSING")
    return "This project has no saved build specification. No build ran.";
  if (status === 422 && code === "BUILD_VERIFY_STACK_UNSUPPORTED")
    return "Saved-build verification is not supported for this project or environment. No build ran.";
  if (status === 403 && code === "BUILD_AI_EDIT_NOT_ENTITLED")
    return "AI editing access is inactive. Saved-build verification requires this entitlement, but does not call AI.";
  if (status === 401) return "Reconnect your Zoéskoul session before verifying the saved build.";
  if (status === 409 && code === "BUILD_VERIFY_STALE")
    return "Source changed. Reload before verifying again.";
  if (status === 503) return "Saved-build verification is temporarily unavailable. Retry later; no source error is confirmed.";
  return "Saved build verification unavailable. Check your access or retry later.";
}
