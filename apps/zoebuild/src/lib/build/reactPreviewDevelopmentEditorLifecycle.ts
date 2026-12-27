import {isWorkingPreviewCursor,previewHeadSupersedes} from "@zoeskoul/build-executor-contracts";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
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
  "waiting-for-capacity"|"updating"|"retrying-update"|"reconciling"|"renewing"|"ready"|"failed"|"closed";

export type DevelopmentEditorDocument = Readonly<{
  sourceVersion: number;
  documentUrl: string;
  admissionUrl?:string;
  admissionChallenge?:string;
  previewId: string;
}>;

export function createDevelopmentPreviewEditorLifecycle(input: Readonly<{
  controller: SessionController;
  onDocument: (session: DevelopmentEditorDocument) => void;
  onWaiting: () => void;
  onCapacityWaiting?: () => void;
  onFailure: (failure?: DevelopmentBrowserSessionError) => void;
  recoverAdmission?: (version:number, failure:DevelopmentBrowserSessionError) =>
    Promise<"advanced" | "prepared" | "failed">;
  /** Browser suspension is not a server-side failure. Keep the latest
   * pending saved revision without dispatching recovery from hidden tabs. */
  admissionPaused?: () => boolean;
  renewalPaused?: () => boolean;
  /** Defer failed current-head recovery while an authenticated generation/save is active. */
  maintenancePaused?: () => boolean;
  maxRecoveryAttempts?: number;
  recoveryDelay?: (attempt:number) => Promise<void>;
  maintenanceDelay?: () => Promise<void>;
}>) {
  let disposed = false;
  let failed = false;
  let running = false;
  let pending: number | null = null;
  let selectedVersion: number | null = null;
  let selectedReady = false;
  let recoveryAttempts=0;
  let maintenanceWaits=0;
  let capacityAttempts=0;
  let capacityTimer:ReturnType<typeof setTimeout>|undefined;
  let capacityWaiting=false;
  // Only explicit pre-allocation 429s enter this bounded, jittered wait.
  // The Runner remains the sole resource admission authority.
  const clearCapacityWait=()=>{
    if(capacityTimer!==undefined)clearTimeout(capacityTimer);
    capacityTimer=undefined;capacityWaiting=false;
  };
  let deferredMaintenanceVersion:number|null=null;
  let lastPublishedVersion:number|null=null;
  const maintenanceDelay=input.maintenanceDelay??(()=>new Promise<void>(resolve=>setTimeout(resolve,timing.recovery.maintenancePollMs)));
  const admissionRecovered = new Set<number>();
  let recovering=false;
  let retryVersion:number|null=null;
  let phase:DevelopmentEditorLifecyclePhase="idle";
  const maxRecoveryAttempts=input.maxRecoveryAttempts ?? timing.recovery.admissionMaxAttempts;
  const recoveryDelay=input.recoveryDelay ??
    ((attempt:number)=>new Promise<void>(resolve=>setTimeout(resolve,Math.min(timing.recovery.admissionDelayMaxMs,timing.recovery.admissionDelayBaseMs*attempt))));
  if(!Number.isSafeInteger(maxRecoveryAttempts) || maxRecoveryAttempts<0 || maxRecoveryAttempts>timing.recovery.admissionMaxOverride)
    throw new Error("Invalid preview recovery policy.");

  const valid = (v: number): boolean => Number.isSafeInteger(v) && v >= 1;
  function fail(failure?: DevelopmentBrowserSessionError) {
    if (disposed || failed) return;
    failed = true;
    clearCapacityWait();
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
    lastPublishedVersion=session.sourceVersion;
    input.onDocument({
      previewId: session.previewId,
      sourceVersion: session.sourceVersion,
      documentUrl: session.documentUrl,
      admissionUrl:session.admissionUrl,
      admissionChallenge:session.admissionChallenge,
    });
  }
  async function pump(): Promise<void> {
    if (disposed || failed || running || pending === null || capacityTimer!==undefined || input.admissionPaused?.()) return;
    running = true;
    let attemptedVersion:number|null=null;
    let attemptedAction:"start"|"update"|"restart"|"none"="none";
    try {
      while (!disposed && !failed && pending !== null && !input.admissionPaused?.()) {
        const version = pending;
        pending = null;
        attemptedVersion=version;
        attemptedAction="none";
        const current = input.controller.snapshot();
        // Only failed recovery of a previously published head is deferred.
        // Initial admission, healthy updates and newer saved heads are not blocked.
        if((recovering||retryVersion!==null)&&version===lastPublishedVersion&&input.maintenancePaused?.()){
          deferredMaintenanceVersion=version;phase="reconciling";input.onWaiting();return;
        }
        let session: DevelopmentBrowserSession;
        if(retryVersion!==null) {
          const eligibleRetry=version>=retryVersion&&isWorkingPreviewCursor(version)===isWorkingPreviewCursor(retryVersion);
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
        } else if(isWorkingPreviewCursor(version)!==isWorkingPreviewCursor(current.sourceVersion)){
          phase="reconciling";
          attemptedAction="restart";
          session=await input.controller.restart(version);
        } else if (version > current.sourceVersion) {
          phase="updating";
          attemptedAction="update";
          session = await input.controller.update(version);
        } else {phase="reconciling";attemptedAction="restart";session = await input.controller.restart(version);}
        clearCapacityWait();
        capacityAttempts=0;
        recovering=false;
        recoveryAttempts=0;
        maintenanceWaits=0;
        deferredMaintenanceVersion=null;
        if (disposed || failed) break;
        // A newer saved revision can arrive while a request is in flight.
        // Never publish the previous iframe URL as if it were current.
        if (pending === null) publish(session);
      }
    } catch(error) {
      if(disposed||failed)return;
      if(error instanceof DevelopmentBrowserSessionError && error.code==="BUILD_PREVIEW_CAPACITY" &&
          error.httpStatus===429 && error.preAllocationCapacity && (attemptedAction==="start"||attemptedAction==="restart")){
        if(capacityAttempts>=timing.recovery.capacityMaxAttempts){fail(error);return;}
        capacityAttempts++;
        phase="waiting-for-capacity";capacityWaiting=true;
        // Never retry an obsolete or unsaved head. A source change does not
        // bypass the same controller's capacity backoff.
        pending=selectedReady?selectedVersion:null;
        const delay=Math.min(timing.recovery.capacityMaxMs,timing.recovery.capacityBaseMs*2**Math.min(3,capacityAttempts-1))+Math.floor(Math.random()*timing.recovery.capacityJitterMs);
        capacityTimer=setTimeout(()=>{capacityTimer=undefined;void pump();},delay);
        input.onCapacityWaiting?.();
        return;
      }
      if (error instanceof DevelopmentBrowserSessionError && (error.code==="ACCESS_DENIED" || developmentCapacityFailure(error.code))) {
        fail(error);
        return;
      }
      const version=selectedVersion;
      // Only the explicit pre-allocation barrier denial is safe to retry.
      // Every attempt still reauthorizes the current saved head at both services.
      // Never retry an unknown 503, infrastructure capacity fault or destructive migration.
      if(error instanceof DevelopmentBrowserSessionError && error.code==="PROJECT_DRAINING" &&
          (attemptedAction==="start"||attemptedAction==="restart")){
        if(disposed||failed)return;
        if(maintenanceWaits>=180){fail(error);return;}
        maintenanceWaits++;phase="reconciling";input.onWaiting();
        if(input.maintenancePaused?.() && attemptedVersion!==null && selectedVersion===attemptedVersion){
          deferredMaintenanceVersion=attemptedVersion;pending=null;return;
        }
        try{await maintenanceDelay();}catch{fail(error);return;}
        if(!disposed&&!failed&&selectedReady&&selectedVersion!==null)pending=selectedVersion;
        return;
      }
      if (error instanceof DevelopmentBrowserSessionError && error.code === "START_UNAVAILABLE" &&
          (attemptedAction === "start" || attemptedAction === "restart")) {
        if (disposed || failed) return;
        // The Runner completed an unsuccessful admission. Do not repeat the
        // expensive operation or automatically switch to an immutable build.
        // A newer saved head can still be admitted; do not poison that head.
        if (selectedReady && version !== null && attemptedVersion !== null && version!==attemptedVersion && !previewHeadSupersedes(attemptedVersion,version)) {
          pending=version; recovering=false; retryVersion=null; recoveryAttempts=0;
          return;
        }
        if (!selectedReady && version !== null && attemptedVersion !== null && version!==attemptedVersion && !previewHeadSupersedes(attemptedVersion,version)) {
          recovering=false; retryVersion=null; recoveryAttempts=0;
          return;
        }
        fail(error); return;
      }
      if (error instanceof DevelopmentBrowserSessionError &&
          (error.code === "START_CONFLICT" || error.code === "DEPENDENCY_PREPARATION_REQUIRED")) {
        // No blind restart/fallback on a deterministic admission rejection.
        if (disposed || failed) return;
        if (selectedReady && version !== null && attemptedVersion !== null && version!==attemptedVersion && !previewHeadSupersedes(attemptedVersion,version)) {
          pending=version;
          return;
        }
        // A working cursor is a private, advancing checkpoint, not a saved
        // revision. The exact source can change between admission and grant
        // acknowledgement. Retry only through the canonical controller with
        // bounded backoff; never bypass its owner/source authorization.
        if(error.code==="START_CONFLICT"&&selectedReady&&attemptedVersion!==null&&
          version===attemptedVersion&&isWorkingPreviewCursor(version)&&recoveryAttempts<maxRecoveryAttempts){
          recoveryAttempts++; phase="reconciling"; recovering=!!input.controller.snapshot(); input.onWaiting();
          try{await recoveryDelay(recoveryAttempts);}catch{fail(error);return;}
          if(!disposed&&!failed&&selectedReady&&selectedVersion!==null)pending=selectedVersion;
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
        if (selectedReady && selectedVersion !== null && selectedVersion!==attemptedVersion && !previewHeadSupersedes(attemptedVersion,selectedVersion)) {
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
      // A saved image rename/upload/remove or a typed missing preview lease
      // (HTTP 409 / 404) requires a fresh admission. One source-fenced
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
        const retryable=attemptedVersion!==null && version>=attemptedVersion && isWorkingPreviewCursor(version)===isWorkingPreviewCursor(attemptedVersion) && error instanceof DevelopmentBrowserSessionError &&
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
      if (!disposed && !failed && pending !== null && !input.admissionPaused?.()) void pump();
    }
  }
  function savedRevision(sourceVersion: number, sourceIsSaved: boolean): void {
    if (disposed || failed) return;
    if (!valid(sourceVersion)) { fail(); return; }
    if(sourceIsSaved && selectedReady && selectedVersion===sourceVersion &&
        phase==="ready" && pending===null && !running && input.controller.snapshot()?.sourceVersion===sourceVersion)return;
    selectedVersion = sourceVersion;
    selectedReady = sourceIsSaved;
    if (!sourceIsSaved) {
      phase="waiting-for-save";
      pending = null;
      const current = input.controller.snapshot();
      if (!current || current.sourceVersion !== sourceVersion) input.onWaiting();
      return;
    }
    if(deferredMaintenanceVersion===sourceVersion && input.maintenancePaused?.()){
      pending=null;phase="reconciling";return;
    }
    deferredMaintenanceVersion=null;
    pending = sourceVersion;
    if(input.controller.snapshot()?.sourceVersion===sourceVersion) recoveryAttempts=0;
    void pump();
  }
  async function renewIfDue(): Promise<void> {
    if (disposed || failed || running || pending !== null || !selectedReady || input.admissionPaused?.()) return;
    if(deferredMaintenanceVersion!==null){
      if(input.maintenancePaused?.())return;
      deferredMaintenanceVersion=null;
      if(selectedVersion!==null){pending=selectedVersion;await pump();}
      return;
    }
    if (input.renewalPaused?.() || !input.controller.renewalDue()) return;
    const current = input.controller.snapshot();
    if (!current || selectedVersion !== current.sourceVersion) return;
    running = true;
    phase="renewing";
    try {
      const renewed = await input.controller.renew();
      if (!disposed && !failed) publish(renewed);
    } catch(error) {
      if (disposed || failed) return;
      if (error instanceof DevelopmentBrowserSessionError && (error.code==="ACCESS_DENIED" || developmentCapacityFailure(error.code))) {
        fail(error);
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
      if (!disposed && !failed && pending !== null && !input.admissionPaused?.()) void pump();
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    clearCapacityWait();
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
      documentUrl:session.documentUrl,admissionUrl:session.admissionUrl,
      admissionChallenge:session.admissionChallenge};
  }
  function cancelCapacityWait(){
    if(!capacityWaiting||disposed||failed)return;
    fail(new DevelopmentBrowserSessionError("CAPACITY_WAIT_CANCELED","Preview waiting paused. Your project is saved."));
  }
  // Authenticated editor HMR control responses use the same terminal path as
  // admission/renewal. A late response for a replaced lease is not authority.
  function denyHmrAccess(expected:Readonly<{previewId:string;sourceVersion:number;documentUrl:string}>,status:401|403):boolean {
    const current=readyDocument();
    if(!current||current.previewId!==expected.previewId||current.sourceVersion!==expected.sourceVersion||current.documentUrl!==expected.documentUrl)return false;
    fail(new DevelopmentBrowserSessionError("ACCESS_DENIED","Preview access is unavailable. Check your session and retry.",status));
    return true;
  }
  return {savedRevision,renewIfDue,denyHmrAccess,resume:()=>{void pump();},dispose,cancelCapacityWait,readyDocument,snapshot:()=>({phase,recoveryAttempts,
    selectedVersion,selectedReady,pending,running}) as const};
}
