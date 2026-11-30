/**
 * Phase 4E3B — opt-in editor orchestration around the saved-source-only
 * browser controller. No workspace bytes, actor key or Vite capability cross
 * this boundary. It is intentionally not a WebSocket/HMR implementation.
 */
import type {
  DevelopmentBrowserSession,
  createDevelopmentPreviewBrowserSession,
} from "./reactPreviewDevelopmentBrowserSession";
import { developmentCapacityFailure } from "./reactPreviewDevelopmentFailure";
import { DevelopmentBrowserSessionError } from "./reactPreviewDevelopmentBrowserSession";

type SessionController = ReturnType<typeof createDevelopmentPreviewBrowserSession>;
export type DevelopmentEditorLifecyclePhase="idle"|"waiting-for-save"|"starting"|
  "updating"|"retrying-update"|"reconciling"|"renewing"|"ready"|"failed"|"closed";

export type DevelopmentEditorDocument = Readonly<{
  sourceVersion: number;
  documentUrl: string;
  previewId: string;
}>;

export function createDevelopmentPreviewEditorLifecycle(input: Readonly<{
  controller: SessionController;
  onDocument: (session: DevelopmentEditorDocument) => void;
  onWaiting: () => void;
  onFailure: (failure?: DevelopmentBrowserSessionError) => void;
  recoverAdmission?: (version:number, failure:DevelopmentBrowserSessionError) =>
    Promise<"advanced" | "prepared" | "failed">;
  renewalPaused?: () => boolean;
  maxRecoveryAttempts?: number;
  recoveryDelay?: (attempt:number) => Promise<void>;
}>) {
  let disposed = false;
  let failed = false;
  let running = false;
  let pending: number | null = null;
  let selectedVersion: number | null = null;
  let selectedReady = false;
  let recoveryAttempts=0;
  const admissionRecovered = new Set<number>();
  let recovering=false;
  let retryVersion:number|null=null;
  let renewalConflict: {version:number;error:DevelopmentBrowserSessionError;reconciled:boolean}|null=null;
  let phase:DevelopmentEditorLifecyclePhase="idle";
  const maxRecoveryAttempts=input.maxRecoveryAttempts ?? 3;
  const recoveryDelay=input.recoveryDelay ??
    ((attempt:number)=>new Promise<void>(resolve=>setTimeout(resolve,Math.min(1500,250*attempt))));
  if(!Number.isSafeInteger(maxRecoveryAttempts) || maxRecoveryAttempts<0 || maxRecoveryAttempts>5)
    throw new Error("Invalid preview recovery policy.");

  const valid = (v: number): boolean => Number.isSafeInteger(v) && v >= 1;
  function fail(failure?: DevelopmentBrowserSessionError) {
    if (disposed || failed) return;
    failed = true;
    phase="failed";
    pending = null;
    input.controller.close();
    if (failure) input.onFailure(failure);
    else input.onFailure();
  }
  function publish(session: DevelopmentBrowserSession) {
    if (disposed || failed) return;
    if (!selectedReady || selectedVersion !== session.sourceVersion) {
      input.onWaiting();
      return;
    }
    phase="ready";
    input.onDocument({
      previewId: session.previewId,
      sourceVersion: session.sourceVersion,
      documentUrl: session.documentUrl,
    });
  }
  async function pump(): Promise<void> {
    if (disposed || failed || running || pending === null) return;
    running = true;
    let attemptedVersion:number|null=null;
    let attemptedAction:"start"|"update"|"restart"|"none"="none";
    try {
      while (!disposed && !failed && pending !== null) {
        const version = pending;
        pending = null;
        attemptedVersion=version;
        attemptedAction="none";
        const current = input.controller.snapshot();
        let session: DevelopmentBrowserSession;
        if(retryVersion!==null) {
          const eligibleRetry=version>=retryVersion;
          retryVersion=null;
          phase=eligibleRetry?"retrying-update":"reconciling";
          attemptedAction=eligibleRetry?"update":"restart";
          session=eligibleRetry ? await input.controller.update(version) : await input.controller.restart(version);
        } else if(recovering) {
          phase="reconciling";
          attemptedAction="restart";
          session=await input.controller.restart(version);
        } else if (!current) {
          phase="starting";
          attemptedAction="start";
          session = await input.controller.start(version);
        } else if (version === current.sourceVersion) {
          session = current;
        } else if (version > current.sourceVersion) {
          phase="updating";
          attemptedAction="update";
          session = await input.controller.update(version);
        } else {phase="reconciling";attemptedAction="restart";session = await input.controller.restart(version);}
        recovering=false;
        recoveryAttempts=0;
        if (disposed || failed) break;
        // A newer saved revision can arrive while a request is in flight.
        // Never publish the previous iframe URL as if it were current.
        if (pending === null) publish(session);
      }
    } catch(error) {
      if (error instanceof DevelopmentBrowserSessionError && developmentCapacityFailure(error.code)) {
        fail(error);
        return;
      }
      const version=selectedVersion;
      if (error instanceof DevelopmentBrowserSessionError && error.code === "START_UNAVAILABLE" &&
          (attemptedAction === "start" || attemptedAction === "restart")) {
        if (disposed || failed) return;
        // The Runner completed an unsuccessful admission. Do not repeat the
        // expensive operation or automatically switch to an immutable build.
        // A newer saved head can still be admitted; do not poison that head.
        if (selectedReady && version !== null && attemptedVersion !== null && version > attemptedVersion) {
          pending=version; recovering=false; retryVersion=null; recoveryAttempts=0;
          return;
        }
        if (!selectedReady && version !== null && attemptedVersion !== null && version > attemptedVersion) {
          recovering=false; retryVersion=null; recoveryAttempts=0;
          return;
        }
        fail(error); return;
      }
      if (error instanceof DevelopmentBrowserSessionError &&
          (error.code === "START_CONFLICT" || error.code === "DEPENDENCY_PREPARATION_REQUIRED")) {
        // No blind restart/fallback on a deterministic admission rejection.
        if (disposed || failed) return;
        if (selectedReady && version !== null && attemptedVersion !== null && version > attemptedVersion) {
          pending=version;
          return;
        }
        if (!selectedReady || attemptedVersion === null || version !== attemptedVersion ||
            admissionRecovered.has(attemptedVersion) || !input.recoverAdmission) {
          fail(error); return;
        }
        admissionRecovered.add(attemptedVersion);
        phase="reconciling";
        input.onWaiting();
        const outcome=await input.recoverAdmission(attemptedVersion,error).catch(()=>"failed" as const);
        if (disposed || failed) return;
        if (selectedReady && selectedVersion !== null && selectedVersion > attemptedVersion) {
          pending=selectedVersion; return;
        }
        if (outcome === "failed") {fail(error); return;}
        if (outcome === "prepared" && selectedReady && selectedVersion === attemptedVersion) {
          // The existing authoritative callback verified the same-version
          // lock adoption. One new admission is allowed, not an endless loop.
          pending=attemptedVersion;
        } else if (pending === attemptedVersion) {
          pending=null;
        }
        // An advanced head is supplied by the parent's savedRevision effect.
        // Do not retry the old version while React commits that rehydration.
        return;
      }
      // A saved image rename/upload/remove is intentionally classified by the
      // trusted Runner as RESTART_REQUIRED (HTTP 409). One source-fenced
      // replacement is normal, not a failed recovery or a reason to burn the
      // transient-failure budget. Only an UPDATE may take this fast path;
      // repeated start/restart failures still consume the bounded budget.
      const plannedRestart = attemptedAction==="update" && attemptedVersion!==null &&
        version!==null && version>=attemptedVersion && selectedReady &&
        error instanceof DevelopmentBrowserSessionError && error.code==="RESTART_REQUIRED";
      if(!disposed && !failed && plannedRestart) {
        retryVersion=null;
        recovering=true;
        phase="reconciling";
        pending=version;
        input.onWaiting();
      } else if(!disposed && !failed && selectedReady && version!==null &&
          recoveryAttempts<maxRecoveryAttempts) {
        recoveryAttempts++;
        // A pre-write rejection has no uncertain side effect and is the only
        // mutation failure that may be replayed. Transport loss, post-write
        // failure and generic 5xx responses must use proof-based restart /
        // durable-grant reconciliation instead.
        const retryable=attemptedVersion!==null && version>=attemptedVersion && error instanceof DevelopmentBrowserSessionError &&
          error.code==="RETRYABLE_UPDATE";
        retryVersion=retryable?attemptedVersion:null;
        recovering=!retryable;
        phase=recovering?"reconciling":"retrying-update";
        input.onWaiting();
        await recoveryDelay(recoveryAttempts);
        if(!disposed && !failed && selectedReady && selectedVersion===version)
          pending=version;
      } else fail();
    } finally {
      running = false;
      // Renewals may have been skipped while an update was in flight.
      if (!disposed && !failed && pending !== null) void pump();
    }
  }
  function savedRevision(sourceVersion: number, sourceIsSaved: boolean): void {
    if (disposed || failed) return;
    if (!valid(sourceVersion)) { fail(); return; }
    selectedVersion = sourceVersion;
    selectedReady = sourceIsSaved;
    if (!sourceIsSaved) {
      phase="waiting-for-save";
      pending = null;
      const current = input.controller.snapshot();
      if (!current || current.sourceVersion !== sourceVersion) input.onWaiting();
      return;
    }
    if (renewalConflict) {
      if (sourceVersion === renewalConflict.version) {
        pending=null; phase="waiting-for-save";
        return;
      }
      // A newer authoritative selection may consume the private update hint.
      // A regressed selection is never eligible for that hint.
      retryVersion=sourceVersion>renewalConflict.version ? renewalConflict.version+1 : null;
      renewalConflict=null; recovering=false; recoveryAttempts=0;
    }
    pending = sourceVersion;
    if(input.controller.snapshot()?.sourceVersion===sourceVersion) recoveryAttempts=0;
    void pump();
  }
  async function renewIfDue(): Promise<void> {
    if (disposed || failed || running || pending !== null || !selectedReady || input.renewalPaused?.()) return;
    if (renewalConflict) {
      const conflict=renewalConflict;
      if (conflict.reconciled || selectedVersion!==conflict.version) return;
      // A source save can commit before React receives its new revision. Wait
      // for the local apply fence to release; external changes use the existing
      // authoritative refresh exactly once, not a stale start request.
      conflict.reconciled=true;
      running=true;
      try {
        const outcome=await input.recoverAdmission?.(conflict.version,conflict.error).catch(()=>"failed" as const);
        if (!disposed && !failed && renewalConflict===conflict && outcome!=="advanced") fail(conflict.error);
      } finally {
        running=false;
        if (!disposed && !failed && pending!==null) void pump();
      }
      return;
    }
    if (!input.controller.renewalDue()) return;
    const current = input.controller.snapshot();
    if (!current || selectedVersion !== current.sourceVersion) return;
    running = true;
    phase="renewing";
    try {
      const renewed = await input.controller.renew();
      if (!disposed && !failed) publish(renewed);
    } catch(error) {
      if (disposed || failed) return;
      if (error instanceof DevelopmentBrowserSessionError && developmentCapacityFailure(error.code)) {
        fail(error);
        return;
      }
      if (error instanceof DevelopmentBrowserSessionError && error.code==="RENEW_SOURCE_CONFLICT") {
        recovering=false; recoveryAttempts=0;
        if (selectedReady && selectedVersion!==null && selectedVersion>current.sourceVersion) {
          retryVersion=current.sourceVersion+1; pending=selectedVersion;
        } else if (selectedReady && selectedVersion!==null && selectedVersion<current.sourceVersion) {
          retryVersion=null; recovering=true; pending=selectedVersion;
        } else {
          renewalConflict={version:current.sourceVersion,error,reconciled:false};
          retryVersion=null; pending=null; phase="waiting-for-save";
        }
        input.onWaiting();
        return;
      }
      if(error instanceof DevelopmentBrowserSessionError &&
          error.code==="RESTART_REQUIRED" && selectedVersion!==null) {
        recovering=true;
        pending=selectedVersion;
      } else if(recoveryAttempts<maxRecoveryAttempts && selectedVersion!==null) {
        recoveryAttempts++;
        recovering=true;
        pending=selectedVersion;
      } else fail();
    } finally {
      running = false;
      if (!disposed && !failed && pending !== null) void pump();
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    phase="closed";
    pending = null;
    // Dispose this tab's browser controller, not the Runner's owned lease.
    // The Runner's bounded idle/hard-lifetime sweeper and explicit cancel /
    // project deletion remain the resource-lifetime authorities. Browser
    // read grants expire without renewal after this tab closes.
    input.controller.close();
  }
  // Canonical browser-side readiness, not server authorization. Never
  // expose the old revision while a save/update/reconciliation is pending.
  // A same-revision periodic renewal may keep the existing grant usable.
  function readyDocument(): DevelopmentEditorDocument | null {
    if (disposed || failed || !selectedReady || pending !== null ||
        (phase !== "ready" && phase !== "renewing")) return null;
    const session = input.controller.snapshot();
    if (!session || session.sourceVersion !== selectedVersion) return null;
    return {previewId:session.previewId,sourceVersion:session.sourceVersion,
      documentUrl:session.documentUrl};
  }
  return {savedRevision,renewIfDue,dispose,readyDocument,snapshot:()=>({phase,recoveryAttempts,
    selectedVersion,selectedReady,pending,running}) as const};
}
