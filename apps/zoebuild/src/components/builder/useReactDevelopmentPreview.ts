"use client";
import {isWorkingPreviewCursor} from "@zoeskoul/build-executor-contracts";


import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isNativePreviewTerminal } from "@/lib/build/reactPreviewDevelopmentPresentation";
import { THUMBNAIL_INITIAL_DELAY_MS, THUMBNAIL_MAX_ATTEMPTS, thumbnailRetryDelay, thumbnailCaptureDelay, isThumbnailCaptureReceipt, type ThumbnailStatus } from "@/lib/build/projectThumbnailRetry";
import type { RemoteWebPreviewDescriptor } from "@zoeskoul/learner-workspace/runner/remotePreview";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import { externalPreviewOpenAction } from "@/lib/build/reactPreviewExternalTab";
import { registeredTanstackWorkspaceRoutes } from "@/lib/build/tanstackPreviewPageCatalog";
import type { PreviewOwnerControl } from "@/lib/build/previewOwnerSessions";
import { developmentCapacityFailure, developmentFailureRequestId } from "@/lib/build/reactPreviewDevelopmentFailure";
import { requestSavedPreviewDependencyPreparation } from "@/lib/build/sharedPreviewDependencyPreparation";
import { createDevelopmentPreviewBrowserSession, type DevelopmentBrowserSession } from "@/lib/build/reactPreviewDevelopmentBrowserSession";
import { createDevelopmentPreviewEditorLifecycle } from "@/lib/build/reactPreviewDevelopmentEditorLifecycle";
import { createDevelopmentHmrBrowserSocket, DevelopmentHmrBrowserSocketError } from "@/lib/build/reactPreviewDevelopmentHmrBrowserSocket";
import { createDevelopmentHmrIframeBridge } from "@/lib/build/reactPreviewDevelopmentHmrIframeBridge";
import {
  createDevelopmentHmrRotationCoordinator,
  createDevelopmentRecoveryCircuit,
  createDevelopmentRecoveryHandoff,
} from "@/lib/build/reactPreviewDevelopmentRecoveryPolicy";

type Preview = RemoteWebPreviewDescriptor & {
  confirmedSourceVersion: number | null;
  lastVisibleSourceVersion?: number | null;
  attemptedSourceVersion: number | null;
  thumbnailStatus?: ThumbnailStatus;
  nativeAdmissionUrl?:string;
  nativeAdmissionChallenge?:string;
  nativeOpenPreviewAction?:string;
  ownerControl?:PreviewOwnerControl;
};
const RENEW_CHECK_MS = timing.authorization.grantCheckMs;
const HMR_RECOVERY_ATTEMPTS = timing.hmr.maxRecoveryFailures;
const LIFECYCLE_FAILURE_LIMIT = timing.recovery.lifecycleMaxFailures;

type Active = ReturnType<typeof createDevelopmentPreviewEditorLifecycle>;

/**
 * Canonical saved-source development preview.
 * The network never sees the unsaved workspace; it receives sourceVersion only.
 * Saved revisions update the running Vite workspace without cold startup.
 * Native HMR is separately gated and uses an editor-owned authenticated
 * WebSocket bridged to the opaque-origin iframe through a MessagePort.
 */
export function useReactDevelopmentPreview(input: Readonly<{
  enabled: boolean;
  buildProjectId: string;
  sourceVersion: number;
  savedSourceReady: boolean;
  thumbnailPaused?: boolean;
  thumbnailsEnabled?: boolean;
  renewalPaused?: () => boolean;
  maintenancePaused?: () => boolean;
  onDevelopmentError?: (sourceVersion:number, kind?: "vite" | "startup")=>void;
  onPreviewDocumentReady?: (sourceVersion: number) => void;
  workspace: WorkspaceStateV2;
  restoredDependencyPinned?: boolean;
  onSourceConflict?: (version:number)=>Promise<boolean>;
  onDependencyPrepared?: (version:number)=>Promise<boolean>;
}>): Preview | null {
  const routes=useMemo(()=>registeredTanstackWorkspaceRoutes(input.workspace),[input.workspace.nodes]);
  const routesRef=useRef(routes);
  routesRef.current=routes;
  const activeRef = useRef<{ projectId: string; lifecycle: Active; recover: (reason?: string) => void } | null>(null);
  // The committed editor inputs fence the old lease before passive effects
  // can schedule the next update. Bind readiness to the exact document too.
  const selectedRef = useRef({
    projectId: input.buildProjectId, sourceVersion: input.sourceVersion,
    savedSourceReady: input.savedSourceReady, active: false,
  });
  const admissionCallbacksRef=useRef(input);
  admissionCallbacksRef.current=input;
  const bridgeWakeRef = useRef<(() => void) | null>(null);
  const healthBoundRef=useRef(false);
  const recoveryCircuitRef = useRef<ReturnType<typeof createDevelopmentRecoveryCircuit> | null>(null);
  // Never persist a grant in browser storage. Only the same mounted editor
  // may carry a confirmed session across one automatic recovery handoff.
  const warmRecoveryRef=useRef<{projectId:string;lease:DevelopmentBrowserSession}|null>(null);
  const stopInFlightRef = useRef<{projectId:string;previewId:string}|null>(null);
  const [retryGeneration, setRetryGeneration] = useState(0);
  const [recoveryPlan, setRecoveryPlan] = useState<{projectId:string;delayMs:number} | null>(null);
  if (!recoveryCircuitRef.current) recoveryCircuitRef.current=createDevelopmentRecoveryCircuit({
    maxFailures:LIFECYCLE_FAILURE_LIMIT,baseDelayMs:timing.recovery.handoffBaseMs,maxDelayMs:timing.recovery.handoffMaxMs,
  });
  recoveryCircuitRef.current.bindProject(input.buildProjectId);
  const nativeHmrEnabled=true;
  const [hmrStatus,setHmrStatus]=useState<{projectId:string;url:string;state:"connecting"|"live"|"reconnecting"}|null>(null);
  const [applicationStatus,setApplicationStatus]=useState<{projectId:string;url:string;observedAt?:number|null;state:"loading"|"hydrated"|"interactive"}|null>(null);
  const [startup,setStartup]=useState<{projectId:string;sourceVersion:number;percent:number}|null>(null);
  const [result, setResult] = useState<{
    projectId: string;
    preview: (RemoteWebPreviewDescriptor&{nativeAdmissionUrl?:string;nativeAdmissionChallenge?:string;ownerControl?:PreviewOwnerControl}) | null;
    previewId: string | null;
    confirmed: number | null;
    lastVisible?: number | null;
    attempted: number | null;
  } | null>(null);

  // Both source and project changes are fenced. A different project must never
  // briefly receive a prior project's tokenized iframe URL on first render.
  const resultForProject = result?.projectId === input.buildProjectId ? result : null;
  const recovering = recoveryPlan?.projectId === input.buildProjectId;
  const blocked = isNativePreviewTerminal(resultForProject?.preview?.state);
  const active = input.enabled && !recovering && !blocked;
  // A different preview domain or a newer source can clear a stopped startup.
  // Capacity and unrelated admission errors retain their existing behavior.
  useEffect(() => {
    if (resultForProject?.preview?.state !== "error" || !input.savedSourceReady || resultForProject?.attempted == null ||
        (isWorkingPreviewCursor(input.sourceVersion)===isWorkingPreviewCursor(resultForProject.attempted)&&
         input.sourceVersion <= resultForProject.attempted)) return;
    recoveryCircuitRef.current?.resetForRetry(input.buildProjectId);
    setResult(current => current === resultForProject ? null : current);
  }, [blocked,input.savedSourceReady,input.sourceVersion,input.buildProjectId,resultForProject]);

  useLayoutEffect(() => {
    if(!input.enabled || warmRecoveryRef.current?.projectId!==input.buildProjectId) warmRecoveryRef.current=null;
    selectedRef.current = {projectId: input.buildProjectId,
      sourceVersion: input.sourceVersion, savedSourceReady: input.savedSourceReady, active};
    bridgeWakeRef.current?.();
    return () => {
      selectedRef.current = {...selectedRef.current,active:false};
    };
  }, [active,input.enabled,input.buildProjectId,input.sourceVersion,input.savedSourceReady]);

  useEffect(() => {
    if (!active) {
      if (!input.enabled) setResult(null);
      return;
    }
    let alive = true;
    const buildProjectId = input.buildProjectId;
    setStartup(null);
    const controller = createDevelopmentPreviewBrowserSession({
      buildProjectId,
      fetchClient: (path, init) => fetch(path, init),
      onStartupProgress:(sourceVersion,percent)=>{
        if(!alive||activeRef.current?.lifecycle!==lifecycle||!selectedRef.current.active||
            selectedRef.current.projectId!==buildProjectId||selectedRef.current.sourceVersion!==sourceVersion)return;
        setStartup({projectId:buildProjectId,sourceVersion,percent});
      },
      takeRecoverySession: () => {
        const candidate=warmRecoveryRef.current;
        warmRecoveryRef.current=null;
        return candidate?.projectId===buildProjectId ? candidate.lease : null;
      },
    });
    // Both lifecycle and socket failure notifications belong to this one
    // controller generation. Do not start two competing recovery lanes.
    const handoff = createDevelopmentRecoveryHandoff(() =>
      recoveryCircuitRef.current!.fail(buildProjectId));
    let deferredRecovery:{reason:string;previewId:string|null;documentUrl:string|null;sourceVersion:number|null}|null=null;
    let publishedVersion:number|null=null;
    const recover = (reason = "lifecycle_failure") => {
      if (!alive || activeRef.current?.lifecycle !== lifecycle ||
          selectedRef.current.projectId !== buildProjectId || !selectedRef.current.active) return;
      const decision = handoff.request(document.visibilityState!=="visible" || admissionCallbacksRef.current.maintenancePaused?.()===true);
      if (!decision) return;
      if(decision.kind==="deferred"){
        const lease=controller.snapshot();
        deferredRecovery??={reason,previewId:lease?.previewId??null,documentUrl:lease?.documentUrl??null,sourceVersion:lease?.sourceVersion??null};
        if(process.env.NODE_ENV==="development")console.info("[ZOE-HMR]",JSON.stringify({event:"recovery_deferred_for_generation"}));
        return;
      }
      deferredRecovery=null;
      // Fence and retire this browser controller synchronously. This does NOT
      // cancel the server lease or replay any application/workspace mutation.
      const lease=controller.snapshot();
      warmRecoveryRef.current=decision.kind==="development" && lease &&
        selectedRef.current.savedSourceReady && lease.sourceVersion===selectedRef.current.sourceVersion
        ? {projectId:buildProjectId,lease} : null;
      activeRef.current = null;
      lifecycle.dispose();
      if(process.env.NODE_ENV==="development") console.info("[ZOE-HMR]",JSON.stringify({event:"recovery_handoff",lane:decision.kind,reason}));
      if (decision.kind === "development") {
        setRecoveryPlan({projectId:buildProjectId,delayMs:decision.delayMs});
        setResult(current=>current?.projectId===buildProjectId&&current.preview?.state==="ready"&&current.preview.src
          ? {...current,confirmed:null,attempted:null,preview:{...current.preview,state:"starting",message:"Reconnecting to the saved development preview…"}}
          : {projectId:buildProjectId,previewId:null,
            preview:{src:null,state:"starting",message:"Reconnecting to the saved development preview…",
              revision:current?.projectId===buildProjectId ? current.preview?.revision??0 : 0},
            confirmed:null,attempted:null});
      } else {
        // A stopped native preview is an explicit, retryable terminal state.
        // Never hand source or media to a second execution engine.
        setRecoveryPlan(null);
        setResult({projectId:buildProjectId,previewId:null,confirmed:null,
          attempted:selectedRef.current.sourceVersion,
          preview:{src:null,state:"error",revision:0,
            message:`Development preview recovery stopped (${reason}). Your saved project is unchanged. Retry preview.`}});
      }
    };
    const lifecycle: Active = createDevelopmentPreviewEditorLifecycle({
      controller,
      admissionPaused: () => document.visibilityState!=="visible",
      renewalPaused: () => healthBoundRef.current || admissionCallbacksRef.current.renewalPaused?.() === true,
      maintenancePaused: () => admissionCallbacksRef.current.maintenancePaused?.() === true,
      onDocument: ({ sourceVersion, documentUrl,admissionUrl,admissionChallenge, previewId }) => {
        if (!alive || activeRef.current?.lifecycle !== lifecycle) return;
        // A genuinely replaced document owns its own bridge. Do not let a
        // deferred callback from the old bridge restart that new document.
        const domainChanged=publishedVersion!==null&&isWorkingPreviewCursor(publishedVersion)!==isWorkingPreviewCursor(sourceVersion);
        publishedVersion=sourceVersion;
        if(deferredRecovery&&(deferredRecovery.previewId!==previewId||deferredRecovery.documentUrl!==documentUrl||
          isWorkingPreviewCursor(deferredRecovery.sourceVersion)!==isWorkingPreviewCursor(sourceVersion)))deferredRecovery=null;
        admissionCallbacksRef.current.onPreviewDocumentReady?.(sourceVersion);
        // The controller has now confirmed the grant for this saved revision.
        // Wake the existing bridge (if still bound to that exact document).
        if(!domainChanged)bridgeWakeRef.current?.();
        // Without native HMR, a confirmed authoritative document is the
        // strongest available recovery signal. Native mode waits for bridge +
        // Vite confirmation below before resetting the persistent circuit.
        if(!nativeHmrEnabled) recoveryCircuitRef.current?.meaningfulRecovery(buildProjectId);
        setResult(current => ({
          projectId: buildProjectId,
          previewId,
          preview: {
            src: documentUrl,
            nativeAdmissionUrl:admissionUrl,
            nativeAdmissionChallenge:admissionChallenge,
            state: "ready",
            message: null,
            // A retained iframe src is not a navigation. Do not increment
            // the descriptor's refresh key for a source revision alone.
            revision: current?.projectId === buildProjectId &&
              current.preview?.src === documentUrl
              ? current.preview.revision
              : (current?.projectId === buildProjectId ? current.preview?.revision ?? 0 : 0) + 1,
          },
          confirmed: sourceVersion,
          lastVisible: sourceVersion,
          attempted: sourceVersion,
        }));
      },
      onWaiting: () => {
        if (!alive || activeRef.current?.lifecycle !== lifecycle) return;
        setResult(current => ({
          projectId: buildProjectId,
          previewId: current?.projectId === buildProjectId ? current.previewId : null,
          // Do not detach the existing iframe while the next source revision
          // is saving; Vite will deliver its update once committed.
          preview: current?.projectId === buildProjectId && current.preview?.src
            ? current.preview : {
              src: null, state: "starting",
              message: "Waiting for the saved preview revision…",
              revision: 0,
            },
          lastVisible:current?.projectId===buildProjectId&&current.preview?.src?(current.lastVisible??current.confirmed):null,
          confirmed: null,
          attempted: null,
        }));
      },
      onCapacityWaiting: () => {
        if(!alive || activeRef.current?.lifecycle!==lifecycle)return;
        setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted:null,
          preview:{src:null,state:"starting",revision:0,waitingForCapacity:true,
            message:"Your project is saved. ZoeBuild will retry automatically while this tab is active."}});
      },
      recoverAdmission: async (version,error) => {
        const current=()=>alive && activeRef.current?.lifecycle===lifecycle &&
          selectedRef.current.projectId===buildProjectId && selectedRef.current.active &&
          selectedRef.current.savedSourceReady && selectedRef.current.sourceVersion===version &&
          admissionCallbacksRef.current.buildProjectId===buildProjectId &&
          admissionCallbacksRef.current.sourceVersion===version && admissionCallbacksRef.current.savedSourceReady;
        if(!current()||isWorkingPreviewCursor(version)) return "failed";
        // Reuse the editor's authoritative refresh and unsaved-edit fences.
        if(await admissionCallbacksRef.current.onSourceConflict?.(version)) return "advanced";
        if(error.code!=="DEPENDENCY_PREPARATION_REQUIRED" || !current()) return "failed";
        const prepared=await requestSavedPreviewDependencyPreparation({buildProjectId,sourceVersion:version,
          restoredDependencyPinned:admissionCallbacksRef.current.restoredDependencyPinned===true});
        const body=await prepared.json().catch(()=>null);
        if(!current()) return "failed";
        if(prepared.status===409 && (body?.code==="BUILD_SOURCE_CONFLICT" || body?.code==="BUILD_HISTORY_STALE"))
          return await admissionCallbacksRef.current.onSourceConflict?.(version) ? "advanced" : "failed";
        if(!(prepared.ok && body?.ok===true) &&
           !(prepared.status===409 && body?.code==="BUILD_DEPENDENCY_ALREADY_APPROVED")) return "failed";
        // A successful preparation can advance the saved head; reconcile that
        // first. Same-version adoption uses the separate verified callback.
        if(await admissionCallbacksRef.current.onSourceConflict?.(version)) return "advanced";
        if(!current()) return "failed";
        return await admissionCallbacksRef.current.onDependencyPrepared?.(version) ? "prepared" : "failed";
      },
      onFailure: (error) => {
        if (!alive || activeRef.current?.lifecycle !== lifecycle) return;
        if (error?.code === "START_UNAVAILABLE") {
          activeRef.current=null;
          handoff.close();
          setRecoveryPlan(null);
          const version=error.sourceVersion ?? lifecycle.snapshot().selectedVersion;
          const requestId=developmentFailureRequestId(error.requestId);
          setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted:version,
            preview:{src:null,state:"error",revision:0,
              message:`Saved development preview could not start. Retry or contact support.${requestId ? ` (request ${requestId})` : ""}`}});
          // A generic 503 has no compiler evidence. Keep it out of source repair.
          return;
        }
        if(error?.code==="ACCESS_DENIED"){
          activeRef.current=null;handoff.close();setRecoveryPlan(null);
          const requestId=developmentFailureRequestId(error.requestId);
          setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted:null,
            preview:{src:null,state:"error",revision:0,retryLabel:"Retry preview",
              message:`Preview access is unavailable. Check your sign-in or project access and retry. Your saved project is unchanged.${requestId ? ` (request ${requestId})` : ""}`}});
          return;
        }
        if(error?.code==="CAPACITY_WAIT_CANCELED"){
          activeRef.current=null;handoff.close();setRecoveryPlan(null);
          setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted:selectedRef.current.sourceVersion,
            preview:{src:null,state:"paused",revision:0,message:"Preview paused. Your project is saved.",retryLabel:"Resume preview"}});
          return;
        }
        const capacity = developmentCapacityFailure(error?.code);
        if (error?.code === "START_CONFLICT" || error?.code === "DEPENDENCY_PREPARATION_REQUIRED") {
          activeRef.current=null;
          handoff.close();
          setRecoveryPlan(null);
          const requestId=developmentFailureRequestId(error.requestId);
          const attempted=error.sourceVersion??lifecycle.snapshot().selectedVersion;
          setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted,
            preview:{src:null,state:"error",revision:0,
              message:`${isWorkingPreviewCursor(attempted) ? "This working preview batch could not be started. A newer batch or saved revision will retry automatically." : error.code !== "DEPENDENCY_PREPARATION_REQUIRED" ? "The saved preview could not be reconciled. Save or reload your project before retrying." : "The saved dependencies could not be prepared safely. Retry preview after checking your saved source."}${requestId ? ` (request ${requestId})` : ""}`}});
          return;
        }
        if (capacity) {
          // Persistent capacity failures need operator action and manual retry.
          activeRef.current = null;
          handoff.close();
          setRecoveryPlan(null);
          const requestId = developmentFailureRequestId(error?.requestId);
          setResult({projectId:buildProjectId,previewId:null,confirmed:null,attempted:capacity.code==="BUILD_PREVIEW_USER_PAUSED"?selectedRef.current.sourceVersion:null,
            preview:{src:null,state:capacity.code==="BUILD_PREVIEW_USER_PAUSED"?"paused":"error",revision:0,
              message:`${capacity.message} (${capacity.code}${requestId ? `; request ${requestId}` : ""})`,
              ...(capacity.code==="BUILD_PREVIEW_OWNER_LIMIT"||capacity.code==="PREVIEW_STORAGE_CAPACITY_REQUIRED"||capacity.code==="BUILD_PREVIEW_USER_PAUSED"?
                {ownerControl:{kind:capacity.code==="PREVIEW_STORAGE_CAPACITY_REQUIRED"?"storage":capacity.code==="BUILD_PREVIEW_OWNER_LIMIT"?"limit":"paused",buildProjectId} as PreviewOwnerControl}:{})}});
          return;
        }
        if(process.env.NODE_ENV==="development") console.info("[ZOE-HMR]",JSON.stringify({event:"lifecycle_failure"}));
        recover();
      },
    });
    activeRef.current = { projectId: buildProjectId, lifecycle, recover };
    setResult(current => current?.projectId===buildProjectId&&current.preview?.state==="ready"&&current.preview.src
      ? current
      : {
        projectId: buildProjectId,
        previewId: null,
        preview: {src: null, state: "starting", message: "Preparing the saved development preview…", revision: 0},
        confirmed: null, attempted: null,
      });
    const resumeVisible=()=>{
      if(document.visibilityState!=="visible")return;
      if(deferredRecovery){
        if(admissionCallbacksRef.current.maintenancePaused?.()!==true)recover(deferredRecovery.reason);
        return;
      }
      lifecycle.resume();
      void lifecycle.renewIfDue();
    };
    document.addEventListener("visibilitychange",resumeVisible);
    const renewTimer = window.setInterval(() => {
      if(document.visibilityState!=="visible")return;
      if(deferredRecovery){
        if(admissionCallbacksRef.current.maintenancePaused?.()!==true)recover(deferredRecovery.reason);
        return;
      }
      void lifecycle.renewIfDue();
    }, RENEW_CHECK_MS);
    return () => {
      alive = false;
      handoff.close();
      window.clearInterval(renewTimer);
      document.removeEventListener("visibilitychange",resumeVisible);
      if (activeRef.current?.lifecycle === lifecycle) activeRef.current = null;
      lifecycle.dispose();
    };
  }, [input.buildProjectId, input.enabled, active, retryGeneration]);

  // Backoff retains the same native admission lane.
  useEffect(()=>{
    if (!recoveryPlan) return;
    if (!input.enabled || recoveryPlan.projectId !== input.buildProjectId) {
      setRecoveryPlan(current=>current===recoveryPlan ? null : current);
      return;
    }
    const timer=window.setTimeout(()=>setRecoveryPlan(current=>
      current===recoveryPlan ? null : current), recoveryPlan.delayMs);
    return ()=>window.clearTimeout(timer);
  },[recoveryPlan,input.buildProjectId,input.enabled]);

  useEffect(() => {
    if (!active) return;
    // Scheduling the first request beyond effect setup avoids a duplicate
    // development start during React Strict Mode's mount/cleanup probe.
    const timer = window.setTimeout(() => {
      const bound = activeRef.current;
      if (bound?.projectId !== input.buildProjectId) return;
      bound.lifecycle.savedRevision(input.sourceVersion, input.savedSourceReady);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [active, input.buildProjectId, input.sourceVersion, input.savedSourceReady, retryGeneration]);

  // Separate browser-only effect: no WebSocket is opened unless the entire
  // native-HMR path is explicitly enabled. The ticket remains in the editor;
  // a sandboxed iframe receives only Vite protocol messages on MessagePort.
  const currentDocumentUrl=resultForProject?.preview?.src ?? null;
  const currentPreviewId=resultForProject?.previewId ?? null;
  // A byte-identical working-to-saved promotion can retain the Runner ID and
  // native origin. Its old working ticket still must retire; fresh admission
  // submits a new challenge and binds a new socket for the saved epoch.
  const currentDocumentIsWorking=isWorkingPreviewCursor(resultForProject?.lastVisible??resultForProject?.confirmed);
  useEffect(() => {
    if (!active || !currentDocumentUrl || !currentPreviewId ||
        !nativeHmrEnabled) return;
    const origin=process.env.NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_HMR_PUBLIC_ORIGIN;
    if (!origin || !/^https:\/\/p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9.-]+\/$/.test(currentDocumentUrl)) return;
    const recoveryOwner=activeRef.current;
    if (!recoveryOwner || recoveryOwner.projectId!==input.buildProjectId) return;
    let disposed=false;
    let bound=false;
    let viteConnectedAttempt:number|null=null;
    let meaningfulReported=false;
    let applicationHydrated=false;
    let recoveryIssued=false;
    let lastActivity=Date.now(),lastProbe=0,healthFailures=0,healthRunning=false;
    const started=performance.now();
    let firstFrame=false;
    const diagnostic=(event:string)=>{
      if(process.env.NODE_ENV==="development") console.info("[ZOE-HMR]",JSON.stringify({event,bound,elapsedMs:Math.round(performance.now()-started)}));
    };
    setHmrStatus({projectId:input.buildProjectId,url:currentDocumentUrl,state:"connecting"});
    diagnostic("bridge_start");
    const requestDevelopmentRecovery=(reason:string)=>{
      if (disposed || recoveryIssued || activeRef.current!==recoveryOwner) return;
      recoveryIssued=true;
      diagnostic(reason);
      recoveryOwner.recover(reason);
    };
    type BrowserSocket=ReturnType<typeof createDevelopmentHmrBrowserSocket>;
    const rotation=createDevelopmentHmrRotationCoordinator<BrowserSocket>({
      maxFailures:HMR_RECOVERY_ATTEMPTS,baseDelayMs:timing.hmr.recoveryBaseMs,maxDelayMs:timing.hmr.recoveryMaxMs,
    });
    let activeAttempt:number|null=null;
    let activeSocket:BrowserSocket|null=null;
    const markMeaningfulRecovery=()=>{
      if(disposed || recoveryIssued || activeRef.current!==recoveryOwner || meaningfulReported || !bound ||
          !applicationHydrated ||
          activeAttempt===null || !activeSocket ||
          viteConnectedAttempt!==activeAttempt ||
          !rotation.meaningfulRecovery(activeAttempt,activeSocket))return;
      meaningfulReported=true;
      recoveryCircuitRef.current?.meaningfulRecovery(input.buildProjectId);
      diagnostic("meaningful_recovery");
    };
    const readyVersion=():number|null=>{
      const wanted=selectedRef.current;
      const bound=activeRef.current;
      if(disposed || recoveryIssued || !wanted.active || !wanted.savedSourceReady ||
          wanted.projectId!==input.buildProjectId || bound?.projectId!==wanted.projectId)
        return null;
      const ready=bound.lifecycle.readyDocument();
      return ready && ready.sourceVersion===wanted.sourceVersion &&
        ready.previewId===currentPreviewId && ready.documentUrl===currentDocumentUrl
        ? ready.sourceVersion : null;
    };
    const bridge=createDevelopmentHmrIframeBridge({
      documentUrl:currentDocumentUrl,
      onConnectionState:state=>{if(!disposed&&activeRef.current===recoveryOwner)setHmrStatus({projectId:input.buildProjectId,url:currentDocumentUrl,state});},
      canDeliverFrames:()=>readyVersion()!==null,
      getReadySourceVersion:readyVersion,
      getNavigationRoutes:()=>routesRef.current.filter(route=>!route.parameterized).map(route=>route.path),
      onActivity:()=>{lastActivity=Date.now();void healthTick();},
      onBound:()=>{bound=true;healthBoundRef.current=true;lastActivity=Date.now();applicationHydrated=false;
        setApplicationStatus({projectId:input.buildProjectId,url:currentDocumentUrl,state:"loading"});
        diagnostic("bridge_bound");markMeaningfulRecovery();},
      onClientReady:()=>diagnostic("iframe_vite_client_ready"),
      onApplicationState:state=>{
        if(disposed||activeRef.current!==recoveryOwner)return;
        applicationHydrated=state!=="loading";
        setApplicationStatus({projectId:input.buildProjectId,url:currentDocumentUrl,state,observedAt:readyVersion()});
        diagnostic(`iframe_application_${state}`);
        markMeaningfulRecovery();
      },
      onResync:reason=>{bound=false;healthBoundRef.current=false;applicationHydrated=false;meaningfulReported=false;
        setApplicationStatus({projectId:input.buildProjectId,url:currentDocumentUrl,state:"loading"});
        diagnostic(reason==="document_boot_revision"?"iframe_document_boot_revision_resync":"iframe_transport_gap_resync");},
      onDeliveryFailure:reason=>requestDevelopmentRecovery(`iframe_hmr_${reason}`),
    });
    // Only recent real editor/iframe activity keeps the runtime warm. Hidden or
    // unattended documents do not defeat Runner idle cleanup. HMR state alone
    // cannot prove that the native HTTP route and partitioned grant still work.
    const healthTick=async()=>{
      // An already-admitted saved preview may stay warm during visible AI work.
      // Hidden tabs and unsaved/revision-transition documents still cannot probe.
      const activeGeneration=admissionCallbacksRef.current.maintenancePaused?.()===true;
      if(disposed||recoveryIssued||healthRunning||!bound||document.visibilityState!=="visible"||
          (!activeGeneration&&Date.now()-lastActivity>timing.hmr.activeHealthIdleMs)||admissionCallbacksRef.current.renewalPaused?.()===true)return;
      const version=readyVersion();if(version===null||Date.now()-lastProbe<timing.hmr.healthIntervalMs)return;
      const pending=bridge.probeHealth(version);if(!pending)return;
      lastProbe=Date.now();healthRunning=true;
      const ok=await pending;healthRunning=false;
      if(ok===null||disposed||recoveryIssued||!bound||readyVersion()!==version)return;
      if(ok){healthFailures=0;return;}
      if(++healthFailures>=timing.hmr.healthMaxFailures)requestDevelopmentRecovery("native_http_health_unavailable");
    };
    const onHealthActivity=(event:Event)=>{if(event.isTrusted){lastActivity=Date.now();void healthTick();}};
    const onHealthVisible=()=>{if(document.visibilityState==="visible"){lastActivity=Date.now();void healthTick();bridgeWakeRef.current?.();}};
    document.addEventListener("pointerdown",onHealthActivity,true);
    document.addEventListener("keydown",onHealthActivity,true);
    document.addEventListener("visibilitychange",onHealthVisible);
    const healthTimer=window.setInterval(()=>void healthTick(),timing.hmr.healthIntervalMs);
    const bindTimeout=window.setTimeout(()=>{
      if (!disposed && !bound) requestDevelopmentRecovery("bridge_bind_timeout");
    },timing.hmr.bindMs);
    let socket: ReturnType<typeof createDevelopmentHmrBrowserSocket> | null=null;
    let connecting:BrowserSocket|null=null;
    let retryTimer:number|null=null;
    let rotationDeferred=false;
    const scheduleRecovery=(reason:string,attempt:number,candidate:BrowserSocket,requiresReadmission=false)=>{
      if(disposed)return;
      const decision=rotation.recordFailure(attempt,candidate,requiresReadmission);
      if(!decision.handled)return;
      candidate.close();
      if(decision.retainedActive){
        diagnostic(`${reason}_rotation_retry_${decision.attempt}`);
        // Never mark a transport gap while the previous stream is live.
        // Its lifetime/close callback still owns actual recovery.
        if(!decision.retry&&retryTimer!==null){window.clearTimeout(retryTimer);retryTimer=null;}
        if(decision.retry&&decision.delayMs!==null&&retryTimer===null)retryTimer=window.setTimeout(()=>{retryTimer=null;void connect();},decision.delayMs);
        return;
      }
      meaningfulReported=false;
      if(viteConnectedAttempt===attempt)viteConnectedAttempt=null;
      bridge.setConnected(false);
      if(socket===candidate){socket=null;activeAttempt=null;activeSocket=null;}
      diagnostic(`${reason}_retry_${decision.attempt}`);
      // A healthy socket rotation above remains independent. Once the actual
      // active transport is lost, do not request more tickets for a head that
      // the current generation may be draining or about to replace.
      if(admissionCallbacksRef.current.maintenancePaused?.()===true){
        if(retryTimer!==null){window.clearTimeout(retryTimer);retryTimer=null;}
        requestDevelopmentRecovery(reason);
        return;
      }
      if(!decision.retry || decision.delayMs===null) {
        if(retryTimer!==null){window.clearTimeout(retryTimer);retryTimer=null;}
        requestDevelopmentRecovery(reason);
        return;
      }
      if(retryTimer!==null)return;
      retryTimer=window.setTimeout(()=>{
        retryTimer=null;
        void connect();
      },decision.delayMs);
    };
    const connect=async () => {
      if (disposed || connecting || recoveryIssued) return;
      if(document.visibilityState!=="visible"){rotationDeferred=true;return;}
      const version=readyVersion();
      if (version===null) {rotationDeferred=true;return;}
      rotationDeferred=false;
      const attempt=rotation.beginAttempt();
      if(attempt===null)return;
      let connectedFrame:string|null=null;
      let next!:BrowserSocket;
      next=createDevelopmentHmrBrowserSocket({
        buildProjectId:input.buildProjectId,
        previewId:currentPreviewId,
        sourceVersion:version,
        publicIngressOrigin:origin,
        waitForVite:true,
        onRenew:()=>{if(activeSocket===next)void connect();},
        fetchClient:(path,init)=>fetch(path,init),
        openWebSocket:(url,protocol)=>new WebSocket(url,protocol) as unknown as ReturnType<Parameters<typeof createDevelopmentHmrBrowserSocket>[0]["openWebSocket"]>,
        onSignal:signal=>{
          diagnostic(`vite_signal_${signal.replace("-","_")}`);
          // Advisory only: Vite frames are not revision-signed build receipts.
          // Do not act on a candidate/retired socket or unconfirmed selection.
          if (signal === "error" && bound && activeAttempt === attempt && activeSocket === next) {
            const observedVersion = readyVersion();
            if (observedVersion !== null) admissionCallbacksRef.current.onDevelopmentError?.(observedVersion);
          }
        },
        onViteFrame:frame=>{
          if(activeSocket!==next){connectedFrame??=frame;return;}
          if(!firstFrame){firstFrame=true;diagnostic("first_vite_frame");}
          bridge.push(frame);
        },
        onStatus:status=>{
          // connect() failures are classified in its catch below. Only a
          // previously opened stream may report an asynchronous disconnect.
          if (status==="disconnected" && !disposed)
            scheduleRecovery("socket_"+status,attempt,next);
        },
      });
      connecting=next;
      try {
        await next.connect();
        if (disposed || recoveryIssued || activeRef.current!==recoveryOwner) {next.close();return;}
        // A ticket is bound to the revision selected when it was requested.
        // A save during the handshake must not promote that obsolete socket.
        if(readyVersion()!==version){next.close();rotationDeferred=true;return;}
        const promoted=rotation.promote(attempt,next);
        if(!promoted.accepted){next.close();return;}
        if(retryTimer!==null){window.clearTimeout(retryTimer);retryTimer=null;}
        socket=next;
        activeAttempt=attempt;
        activeSocket=next;
        viteConnectedAttempt=attempt;
        diagnostic("socket_connect_resolved");
        bridge.setConnected(true);
        if(connectedFrame!==null){
          if(!firstFrame){firstFrame=true;diagnostic("first_vite_frame");}
          bridge.push(connectedFrame);
        }
        promoted.retired?.close();
        markMeaningfulRecovery();
      } catch (error) {
        next.close();
        if(disposed||recoveryIssued||activeRef.current!==recoveryOwner)return;
        if(readyVersion()!==version){rotationDeferred=true;return;}
        if(error instanceof DevelopmentHmrBrowserSocketError && error.accessDeniedStatus!==undefined){
          if(recoveryOwner.lifecycle.denyHmrAccess({previewId:currentPreviewId,sourceVersion:version,documentUrl:currentDocumentUrl},error.accessDeniedStatus)){
            recoveryIssued=true;diagnostic("hmr_ticket_access_denied");
            rotation.close()?.close();bridge.setConnected(false);
            return;
          }
          rotationDeferred=true;return;
        }
        const readmit=error instanceof DevelopmentHmrBrowserSocketError && error.requiresPreviewReadmission;
        scheduleRecovery(readmit?"hmr_ticket_readmission_required":"socket_connect_failed",attempt,next,readmit);
      } finally {
        connecting=null;
        // A wake may have arrived while the superseded ticket was pending.
        if(rotationDeferred&&!disposed&&!recoveryIssued&&readyVersion()!==null&&document.visibilityState==="visible")void connect();
      }
    };
    const wake=()=>{
      if(disposed||document.visibilityState!=="visible")return;
      bridge.flushReady();
      if(readyVersion()===null)return;
      // A recovery timer may have fired while the revision was fenced.
      // Resume the connection when the exact grant is usable again.
      if((!socket||rotationDeferred) && !connecting && retryTimer===null)void connect();
    };
    bridgeWakeRef.current=wake;
    wake();
    return () => {
      disposed=true;
      if(bridgeWakeRef.current===wake)bridgeWakeRef.current=null;
      healthBoundRef.current=false;
      window.clearInterval(healthTimer);
      document.removeEventListener("pointerdown",onHealthActivity,true);
      document.removeEventListener("keydown",onHealthActivity,true);
      document.removeEventListener("visibilitychange",onHealthVisible);
      window.clearTimeout(bindTimeout);
      if(retryTimer!==null)window.clearTimeout(retryTimer);
      rotation.close()?.close();
      connecting?.close();
      bridge.close();
    };
  }, [active,input.buildProjectId,currentDocumentUrl,currentPreviewId,nativeHmrEnabled,currentDocumentIsWorking]);

  // Thumbnail work never participates in preview admission, save or HMR renewal.
  // Debounce edits, retry only transient errors, and stop on a changed revision.
  const thumbnailEligible = active && input.savedSourceReady && input.sourceVersion>=1 &&
    !isWorkingPreviewCursor(input.sourceVersion) && resultForProject?.confirmed === input.sourceVersion;
  const thumbnailReady = thumbnailEligible &&
    hmrStatus?.projectId === input.buildProjectId && hmrStatus.url === currentDocumentUrl && hmrStatus.state === "live" &&
    applicationStatus?.projectId===input.buildProjectId && applicationStatus.url===currentDocumentUrl &&
    applicationStatus.state!=="loading";
  // A transient HMR transition pauses new work, not a capture already sent.
  // The server still fences the exact preview, owner and saved revision.
  const thumbnailReadyRef = useRef(false);
  useLayoutEffect(() => {
    thumbnailReadyRef.current = thumbnailReady;
    return () => { thumbnailReadyRef.current = false; };
  }, [thumbnailReady]);
  const thumbnailKey = `${input.buildProjectId}:${input.sourceVersion}`;
  const thumbnailAttempt = useRef<{key:string;attempts:number;finished:boolean;refresh:boolean}|null>(null);
  const [thumbnailState,setThumbnailState] = useState<{key:string;status:ThumbnailStatus}|null>(null);
  useEffect(() => {
    if (input.thumbnailsEnabled !== true || !thumbnailEligible || !currentPreviewId) return;
    const url=new URL(window.location.href);
    const refresh=url.searchParams.get("refreshThumbnail")===String(input.sourceVersion);
    if (refresh || thumbnailAttempt.current?.key!==thumbnailKey) {
      thumbnailAttempt.current={key:thumbnailKey,attempts:0,finished:false,refresh};
      if(refresh){url.searchParams.delete("refreshThumbnail");window.history.replaceState(window.history.state,"",url);}
    }
    const attempt=thumbnailAttempt.current!;
    if(attempt.finished)return;
    if(attempt.attempts>=THUMBNAIL_MAX_ATTEMPTS){attempt.finished=true;setThumbnailState({key:thumbnailKey,status:"failed"});return;}
    const abort=new AbortController();
    let timer:number|undefined;
    let running=false;
    let lastActivityAt=Date.now();
    let dueAt=lastActivityAt+THUMBNAIL_INITIAL_DELAY_MS;
    const quietDelay=()=>thumbnailCaptureDelay({refresh:attempt.refresh,
      previewReady:thumbnailReadyRef.current,
      paused:admissionCallbacksRef.current.thumbnailPaused===true,idleMs:Date.now()-lastActivityAt});
    const isCurrent=()=>!abort.signal.aborted && thumbnailAttempt.current===attempt &&
      selectedRef.current.projectId===input.buildProjectId && selectedRef.current.sourceVersion===input.sourceVersion &&
      selectedRef.current.savedSourceReady && selectedRef.current.active;
    const report=(status:ThumbnailStatus)=>{if(isCurrent())setThumbnailState({key:thumbnailKey,status});};
    const schedule=(delay:number)=>{
      if(timer!==undefined)window.clearTimeout(timer);
      dueAt=Date.now()+delay;
      timer=window.setTimeout(()=>{timer=undefined;void capture();},delay);
    };
    async function capture(){
      if(!isCurrent()||running||attempt.finished||document.visibilityState!=="visible")return;
      const delayForActivity=quietDelay();
      if(delayForActivity>0){schedule(delayForActivity);return;}
      running=true;
      attempt.attempts++;
      report("capturing");
      const path=`/api/build/projects/${encodeURIComponent(input.buildProjectId)}/preview/${encodeURIComponent(currentPreviewId!)}/development/thumbnail${attempt.refresh?"?refresh=1":""}`;
      let status:number|null=null;
      const requestSignal=AbortSignal.any([abort.signal,AbortSignal.timeout(timing.thumbnail.browserRequestMs)]);
      try{
        const response=await fetch(path,{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify({sourceVersion:input.sourceVersion}),signal:requestSignal});
        status=response.status;
        // A malformed success receipt is not a transient gateway failure.
        if(status===200&&!(await isThumbnailCaptureReceipt(response,input.sourceVersion)))status=422;
        if(requestSignal.aborted)status=null;
        if(process.env.NODE_ENV==="development")console.info("[ZOE-THUMBNAIL]",JSON.stringify({sourceVersion:input.sourceVersion,status,attempt:attempt.attempts}));
      }catch{/* A failed network attempt is retryable only while this saved preview is still live. */}
      finally{running=false;}
      if(!isCurrent())return;
      if(status===200){attempt.finished=true;report("saved");return;}
      const delay=thumbnailRetryDelay(attempt.attempts,status,attempt.refresh);
      if(delay===null){attempt.finished=true;report("failed");return;}
      report("retrying");
      lastActivityAt=Date.now();
      schedule(Math.max(delay,quietDelay()));
    }
    const onActivity=()=>{lastActivityAt=Date.now();};
    const onVisible=()=>{
      if(document.visibilityState!=="visible")return;
      onActivity();
      if(!running&&timer===undefined&&!attempt.finished)
        schedule(Math.max(0,dueAt-Date.now(),quietDelay()));
    };
    report(attempt.attempts===0?"waiting":"retrying");
    schedule(Math.max(THUMBNAIL_INITIAL_DELAY_MS,quietDelay()));
    document.addEventListener("visibilitychange",onVisible);
    document.addEventListener("pointerdown",onActivity,true);
    document.addEventListener("keydown",onActivity,true);
    document.addEventListener("input",onActivity,true);
    return ()=>{
      abort.abort();if(timer!==undefined)window.clearTimeout(timer);
      document.removeEventListener("visibilitychange",onVisible);
      document.removeEventListener("pointerdown",onActivity,true);
      document.removeEventListener("keydown",onActivity,true);
      document.removeEventListener("input",onActivity,true);
    };
  }, [thumbnailEligible,currentPreviewId,input.buildProjectId,input.sourceVersion,thumbnailKey,input.thumbnailsEnabled]);

  const preview = resultForProject?.preview;
  if (!input.enabled || !preview || !resultForProject) return null;
  const ready = resultForProject.confirmed === input.sourceVersion && input.savedSourceReady;
  const stopPending = stopInFlightRef.current?.projectId===input.buildProjectId;
  // Only an explicit, exact-ID stop releases capacity. Closing a browser tab
  // alone must not cancel a preview still being used in another tab.
  const stopPreview = async () => {
    const projectId=input.buildProjectId, previewId=resultForProject.previewId;
    if (!previewId || stopInFlightRef.current || selectedRef.current.projectId!==projectId) return;
    const prior=activeRef.current;
    if (prior?.projectId===projectId && prior.lifecycle.snapshot().running) return;
    const request={projectId,previewId};
    stopInFlightRef.current=request;
    activeRef.current=null;
    prior?.lifecycle.dispose();
    warmRecoveryRef.current=null;
    setRecoveryPlan(null);
    setResult({projectId,previewId,confirmed:null,attempted:null,
      preview:{src:null,state:"error",revision:0,message:"Stopping preview…",ownerControl:{kind:"stopping",buildProjectId:projectId}}});
    let stopped=false;
    try {
      const response=await fetch(`/api/build/projects/${encodeURIComponent(projectId)}/preview/${encodeURIComponent(previewId)}/cancel`,
        {method:"POST",credentials:"same-origin",cache:"no-store",headers:{Accept:"application/json"}});
      stopped=response.ok && (await response.json()).ok===true;
    } catch { /* unknown teardown retains the exact ID for a manual stop retry */ }
    if (stopInFlightRef.current!==request) return;
    stopInFlightRef.current=null;
    if (selectedRef.current.projectId!==projectId) return;
    setResult(current=>current?.projectId===projectId && current.previewId===previewId
      ? {projectId,previewId:stopped?null:previewId,confirmed:null,attempted:null,
          preview:{src:null,state:stopped?"paused":"error",revision:0,
            message:stopped?"Preview paused. Your saved project is unchanged.":"Could not confirm preview was stopped. Retry stopping it before starting another.",
            retryLabel:stopped?"Resume preview":"Retry stop"}}
      : current);
  };
  return {
      ...preview,
      startupProgress:!blocked && startup?.projectId===input.buildProjectId&&startup.sourceVersion===input.sourceVersion?startup.percent:undefined,
      runtimeMode:"native",
      thumbnailStatus:thumbnailReady && thumbnailState?.key===thumbnailKey ? thumbnailState.status : undefined,
      hmrConnection:!nativeHmrEnabled?"disabled":active && ready && hmrStatus?.projectId===input.buildProjectId && hmrStatus.url===preview.src ? hmrStatus.state : recovering?"reconnecting":"connecting",
      applicationRuntime:applicationStatus?.projectId===input.buildProjectId&&applicationStatus.url===preview.src&&
        (!isWorkingPreviewCursor(input.sourceVersion)||applicationStatus.observedAt===input.sourceVersion)
        ? applicationStatus.state : "loading",
      nativeOpenPreviewAction: active && ready && preview.state==="ready" && resultForProject.previewId
        ? externalPreviewOpenAction(input.buildProjectId,resultForProject.previewId) : undefined,
      confirmedSourceVersion: ready ? resultForProject.confirmed : null,
      lastVisibleSourceVersion:preview.src?(resultForProject.lastVisible??resultForProject.confirmed):null,
      attemptedSourceVersion: resultForProject.attempted,
      routes,
      onCancelWaiting: preview.waitingForCapacity ? () => {
        const bound=activeRef.current;
        if(bound?.projectId===input.buildProjectId)bound.lifecycle.cancelCapacityWait();
      } : undefined,
      onStopPreview: !stopPending && active && ready && preview.state==="ready" && resultForProject.previewId
        ? () => { void stopPreview(); } : undefined,
      onRetry: stopPending ? undefined : () => {
        if (blocked && resultForProject.previewId) { void stopPreview(); return; }
        // Manual retry explicitly starts a fresh controller generation. Fence
        // late callbacks immediately; the saved-source admission remains unchanged.
        if (!selectedRef.current.active && !blocked && !recovering) return;
        if (!input.enabled || selectedRef.current.projectId !== input.buildProjectId ||
            selectedRef.current.sourceVersion !== input.sourceVersion || !selectedRef.current.savedSourceReady) return;
        warmRecoveryRef.current=null;
        const prior = activeRef.current;
        if (prior?.lifecycle.snapshot().running) return;
        activeRef.current = null;
        prior?.lifecycle.dispose();
        recoveryCircuitRef.current?.resetForRetry(input.buildProjectId);
        setRecoveryPlan(null);
        setResult(null);
        setRetryGeneration(value => value + 1);
      },
  };
}
