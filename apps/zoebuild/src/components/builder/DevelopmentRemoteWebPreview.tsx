"use client";

import {validPreviewAddress} from "@zoeskoul/learner-workspace/runner/remotePreview";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";

import { nativePreviewProgress } from "@/lib/build/reactPreviewDevelopmentPresentation";
import { nativePreviewProgressLabel } from "@/lib/build/reactPreviewStartupProgress";
import {DEVELOPMENT_PREVIEW_SANDBOX} from "@/lib/build/reactPreviewDevelopmentSandboxPolicy";
import {isExternalPreviewRoute} from "@/lib/build/reactPreviewExternalTab";
import {attachPreviewExternalNavigation} from "@/lib/build/reactPreviewExternalNavigation";
import {useCallback, useEffect, useId, useRef, useState} from "react";

import PreviewOwnerControlPanel from "./PreviewOwnerControlPanel";
import type {PreviewOwnerControl} from "@/lib/build/previewOwnerSessions";
import revealStyles from "./DevelopmentRemoteWebPreview.module.css";
import {isDevelopmentPreviewDeliveryAck} from "@/lib/build/reactDevelopmentPreviewDocumentVerification";
import type {ThumbnailStatus} from "@/lib/build/projectThumbnailRetry";
import { registerDevelopmentHmrDocument, subscribeDevelopmentNavigation, sendDevelopmentNavigation, type DevelopmentNavigationState } from "@/lib/build/reactPreviewDevelopmentHmrIframeBridge";
import {PreviewAddressBar} from "@zoeskoul/learner-workspace/runner/components/RemoteWebPreview";
import {canNavigatePreviewRoute,isPreviewRouteTemplate,type RemoteWebPreviewDescriptor} from "@zoeskoul/learner-workspace/runner/remotePreview";
import {
  developmentPreviewDocumentUrl, isTrustedDevelopmentPreviewRoot,
} from "@/lib/build/reactDevelopmentPreviewDocumentRoot";

type Delivery = "loading" | "delivered" | "unavailable";
const ROOT_ROUTE = "/";
const buttonClass = "inline-flex h-7 w-7 items-center justify-center rounded-md border border-neutral-200 bg-white text-sm font-bold text-neutral-600 hover:bg-neutral-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:bg-neutral-900 dark:text-white/70";

/**
 * ZoeBuild development-only document viewer. Unlike RemoteWebPreview, this
 * accepts the *stable, signed* development URL directly; it never appends
 * immutable /preview-document or its legacy revision query parameters.
 *
 * An exact-origin window handshake confirms document delivery, not React rendering.
 * Actual rendering and HMR require separate evidence. The dedicated-origin
 * sandbox permits normal application cookies and forms, not top navigation.
 */
export default function DevelopmentRemoteWebPreview({preview}: Readonly<{preview:RemoteWebPreviewDescriptor}>) {
  return <DevelopmentPreviewDocument key={preview.src ?? "pending"} preview={preview}/>;
}
function DevelopmentPreviewDocument({preview}: Readonly<{
  preview: RemoteWebPreviewDescriptor;
}>) {
  const native=preview as RemoteWebPreviewDescriptor&{nativeAdmissionUrl?:string;nativeAdmissionChallenge?:string;nativeOpenPreviewAction?:string;confirmedSourceVersion?:number|null;ownerControl?:PreviewOwnerControl};
  const frameName=`zoebuild-preview-${useId().replace(/:/g,"")}`;
  const admissionForm=useRef<HTMLFormElement|null>(null);
  const submittedChallenge=useRef<string|null>(null);
  const thumbnailStatus=(preview as RemoteWebPreviewDescriptor & {thumbnailStatus?:ThumbnailStatus}).thumbnailStatus;
  const thumbnailMessage=thumbnailStatus==="failed"?"Thumbnail unavailable · retry from projects":null;
  const root = isTrustedDevelopmentPreviewRoot(preview.src,typeof window==="undefined"?undefined:window.location.origin) ? preview.src : null;
  const [documentRoute,setDocumentRoute]=useState(ROOT_ROUTE);
  const [page,setPage]=useState(ROOT_ROUTE);
  const [navigation,setNavigation]=useState<DevelopmentNavigationState|null>(null);
  const [navigationError,setNavigationError]=useState(false);
  const [staticHistory,setStaticHistory]=useState({routes:[ROOT_ROUTE],index:0});
  const hmrOff=preview.hmrConnection==="disabled";
  const applicationRuntime=preview.applicationRuntime??"loading";
  const [refresh, setRefresh] = useState(0);
  const [delivery, setDelivery] = useState<Delivery>("loading");
  const [verifiedOnce,setVerifiedOnce]=useState(false);
  const [connectionNotice,setConnectionNotice]=useState(false);
  useEffect(()=>{
    if(preview.hmrConnection!=="reconnecting"){setConnectionNotice(false);return;}
    const timer=setTimeout(()=>setConnectionNotice(true),timing.hmr.reconnectNoticeMs);
    return ()=>clearTimeout(timer);
  },[preview.hmrConnection]);
  const unregisterFrame = useRef<(() => void) | null>(null);
  const activeFrame=useRef<HTMLIFrameElement|null>(null);
  const deliveryProbe=useRef<{nonce:string;source:Window;origin:string;timer:ReturnType<typeof setTimeout>}|null>(null);
  const cancelProbe=useCallback(()=>{
    if(deliveryProbe.current)clearTimeout(deliveryProbe.current.timer);
    deliveryProbe.current=null;
  },[]);
  useEffect(()=>{
    function accept(event:MessageEvent){
      const probe=deliveryProbe.current;
      if(!probe||!isDevelopmentPreviewDeliveryAck(event,probe))return;
      cancelProbe();setDelivery("delivered");setVerifiedOnce(true);
    }
    window.addEventListener("message",accept);
    return ()=>{window.removeEventListener("message",accept);cancelProbe();};
  },[cancelProbe]);
  // The src and key depend on explicit reload/recovery only, never on the
  // current route reported by the application.
  const documentUrl = root ? developmentPreviewDocumentUrl(root, documentRoute) : null;
  const admissionNavigation=Boolean(refresh===0&&documentRoute===ROOT_ROUTE&&native.nativeAdmissionUrl&&native.nativeAdmissionChallenge);
  const bindFrame=useCallback((frame:HTMLIFrameElement|null)=>{
    unregisterFrame.current?.();unregisterFrame.current=null;
    if(activeFrame.current!==frame)cancelProbe();
    activeFrame.current=frame;
    if(frame && root && documentUrl)unregisterFrame.current=registerDevelopmentHmrDocument(root,documentUrl,frame,admissionNavigation?"admission-post":"src");
  },[root,documentUrl,cancelProbe,admissionNavigation]);

  useEffect(()=>{
    if(!root||!documentUrl)return;
    return attachPreviewExternalNavigation({origin:new URL(root).origin,frame:()=>activeFrame.current,window});
  },[root,documentUrl,refresh,preview.revision]);
  useEffect(() => {
    setDelivery("loading");
    return cancelProbe;
  }, [documentUrl, refresh, cancelProbe]);
  useEffect(()=>{
    const challenge=native.nativeAdmissionChallenge;
    if(!root||!challenge||!native.nativeAdmissionUrl||submittedChallenge.current===challenge)return;
    submittedChallenge.current=challenge;
    setDelivery("loading");
    admissionForm.current?.requestSubmit();
  },[root,native.nativeAdmissionChallenge,native.nativeAdmissionUrl]);
  useEffect(() => {
    setDocumentRoute(ROOT_ROUTE);setPage(ROOT_ROUTE);setRefresh(0);setNavigationError(false);
    if(!root){setNavigation(null);return;}
    return subscribeDevelopmentNavigation(root,state=>{
      setNavigation(state);
      if(state){setPage(state.route);setNavigationError(state.failed);}
    });
  }, [root]);

  const availableRoutes = (preview.routes?.length ? preview.routes : [{path:ROOT_ROUTE,label:"Home"}])
    .filter(item => item.parameterized ? isPreviewRouteTemplate(item) :
      typeof item.path === "string" && item.path.length <= 512 && validPreviewAddress(item.path));

  function navigate(route: string) {
    if (!root || route.length > 512 || !validPreviewAddress(route) || !canNavigatePreviewRoute(availableRoutes,route)) return;
    if (page === route) return;
    setNavigationError(false);
    if(hmrOff) {
      const routes=[...staticHistory.routes.slice(0,staticHistory.index+1),route].slice(-40);
      setDelivery("loading");setStaticHistory({routes,index:routes.length-1});setDocumentRoute(route);setPage(route);return;
    }
    if(!sendDevelopmentNavigation(root,{action:"navigate",route}))setNavigationError(true);
  }
  function step(action:"back"|"forward") {
    if(!root)return;
    if(hmrOff){
      const index=staticHistory.index+(action==="back"?-1:1);
      const route=staticHistory.routes[index];if(!route)return;
      setDelivery("loading");setStaticHistory({...staticHistory,index});setPage(route);setDocumentRoute(route);return;
    }
    if(!sendDevelopmentNavigation(root,{action}))setNavigationError(true);
  }
  function reload() {
    if (!root || preview.state === "error") { preview.onRetry?.(); return; }
    cancelProbe();
    setDelivery("loading");
    setNavigationError(false);
    setDocumentRoute(page);
    setRefresh(value => value + 1);
  }
  function verifyDocumentLoaded() {
    if(!root||!activeFrame.current?.contentWindow)return;
    cancelProbe();setDelivery("loading");
    const source=activeFrame.current.contentWindow,origin=new URL(root).origin;
    const nonce=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,"0")).join("");
    const timer=setTimeout(()=>{
      if(deliveryProbe.current?.nonce!==nonce)return;
      cancelProbe();setDelivery("unavailable");
    },timing.startup.documentAckMs);
    deliveryProbe.current={nonce,source,origin,timer};
    try{source.postMessage({kind:"zoebuild-preview-delivery-probe",nonce},origin);}
    catch{cancelProbe();setDelivery("unavailable");}
  }

  const paused = preview.state === "paused";
  const message = paused ? (preview.message ?? "Your project is saved. Resume when you are ready.") : !root && preview.src ? "Untrusted development preview URL." :
    preview.state === "error" ? (preview.message ?? "Preview unavailable.") :
    !root ? (preview.message ?? "Preparing saved preview…") :
    delivery === "unavailable" ? "The development document could not be verified. Retry the preview." :
    delivery === "loading" ? "Loading saved development preview…" :
    !hmrOff && applicationRuntime === "loading" ? "Development document delivered. Client hydration has not yet been confirmed." :
    "Development document delivered.";
  const status = native.ownerControl?.kind==="storage" ? "Storage limit" : native.ownerControl?.kind==="limit" ? "Preview limit" : native.ownerControl?.kind==="paused" || paused ? "Paused" : native.ownerControl?.kind==="stopping" ? "Stopping…" : preview.waitingForCapacity ? "Waiting for capacity" : preview.state === "error" || delivery === "unavailable" ? "Preview error" :
    connectionNotice ? "Reconnecting" :
    preview.state === "syncing" ? "Updating" :
    preview.state === "ready" && delivery === "delivered" && (preview.hmrConnection === "live" || hmrOff) ? "Live" :
    verifiedOnce ? "Preview" : "Connecting";

  const retryReady = paused || preview.state === "error" || delivery === "unavailable" || Boolean(preview.src && !root);
  const waitingForPreview = !retryReady && ((!documentUrl && !preview.src && (preview.state === "starting" || preview.state === "syncing")) || Boolean(documentUrl && delivery === "loading"));
  // Reveal only after the existing authenticated document check and native readiness.
  // This is a presentation transition, not evidence of React hydration.
  const revealReady=preview.state==="ready" && delivery==="delivered";
  const progressPercent=nativePreviewProgress({state:preview.state,delivered:delivery==="delivered",hasRoot:Boolean(root),retryReady,startupProgress:preview.startupProgress});
  const progress=<><span className={revealStyles.progressValue}>{progressPercent}%</span>
    <span className={revealStyles.progressTrack} role="progressbar" aria-label="Preparing preview"
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressPercent}>
      <span className={revealStyles.progressSegment} style={{width:`${progressPercent}%`}} aria-hidden="true"/>
    </span></>;
  // Hydration is diagnostic evidence, not a browser input permission.
  // A verified document may scroll, navigate and use native controls before React hydrates.
  // Keep the authentication/delivery gate, never freeze a verified frame waiting for telemetry.
  const interactionReady=revealReady;
  const externalOpenReady=Boolean(interactionReady&&native.nativeOpenPreviewAction&&
    Number.isSafeInteger(native.confirmedSourceVersion)&&Number(native.confirmedSourceVersion)>0&&isExternalPreviewRoute(page));

  return <div data-development-web-preview data-preview-state={preview.state}
    data-preview-progress={progressPercent} data-document-delivery={delivery} data-hmr-connection={preview.hmrConnection??"connecting"}
    data-application-runtime={applicationRuntime} className="flex h-full min-h-0 flex-col bg-white dark:bg-black/40">
    <div className="flex shrink-0 items-center gap-2 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5 dark:border-white/10 dark:bg-neutral-950">
      <button type="button" className={buttonClass} aria-label="Preview back"
        disabled={!root || (hmrOff?staticHistory.index===0:!navigation?.canGoBack)} onClick={()=>step("back")}>←</button>
      <button type="button" className={buttonClass} aria-label="Preview forward"
        disabled={!root || (hmrOff?staticHistory.index>=staticHistory.routes.length-1:!navigation?.canGoForward)} onClick={()=>step("forward")}>→</button>
      <button type="button" className={buttonClass} aria-label="Refresh development preview"
        disabled={Boolean(native.ownerControl)||(!root && (!preview.onRetry || !retryReady))} onClick={reload}>↻</button>
      <PreviewAddressBar routes={availableRoutes} path={page} disabled={!root || preview.state === "error" || (!navigation && preview.hmrConnection!=="disabled")} onNavigate={navigate}/>
      <form action={externalOpenReady?native.nativeOpenPreviewAction:undefined} method="post" target="_blank" rel="noopener" className="shrink-0"
        onSubmit={event=>{if(!externalOpenReady)event.preventDefault();}}>
        <input type="hidden" name="sourceVersion" value={native.confirmedSourceVersion??""}/>
        <input type="hidden" name="path" value={page}/>
        <button type="submit" className={buttonClass} title="Open preview in new tab" aria-label="Open preview in new tab" disabled={!externalOpenReady}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M13 5h6v6M19 5l-9 9M19 13v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5"/></svg>
        </button>
      </form>
      {preview.onStopPreview ? <button type="button" className="shrink-0 whitespace-nowrap rounded-md border border-neutral-200 px-2 py-1 text-xs dark:border-white/20"
        title="Release this preview slot without changing the saved project"
        onClick={()=>preview.onStopPreview?.()}>Stop preview</button> : null}
      <span role="status" title={message}
        data-preview-runtime-status={status}
        className={`flex shrink-0 items-center gap-1 text-[11px] font-medium ${status === "Live" ? "text-green-700 dark:text-green-400" : status === "Preview error" ? "text-red-600 dark:text-red-400" : status === "Reconnecting" ? "text-amber-700 dark:text-amber-400" : "text-neutral-500"}`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current"/>{status}
      </span>
    </div>
    <div className="relative min-h-0 flex-1">
      {root&&native.nativeAdmissionUrl&&native.nativeAdmissionChallenge?<form ref={admissionForm}
        action={native.nativeAdmissionUrl} method="post" target={frameName} className="hidden" aria-hidden="true">
        <input type="hidden" name="challenge" value={native.nativeAdmissionChallenge}/>
      </form>:null}
      {documentUrl && !paused && preview.state !== "error" ? <iframe
        ref={bindFrame}
        key={`${documentUrl}:${refresh}`}
        title="Saved ZoeBuild development preview"
        name={frameName}
        src={admissionNavigation?undefined:documentUrl}
        sandbox={DEVELOPMENT_PREVIEW_SANDBOX}
        allow={`autoplay ${new URL(documentUrl).origin}`}
        referrerPolicy="no-referrer"
        className={`h-full w-full border-0 bg-white ${revealStyles.document}`}
        data-preview-reveal-ready={revealReady?"true":"false"}
        data-preview-revalidating={verifiedOnce?"true":"false"}
        inert={!interactionReady}
        aria-hidden={!revealReady}
        tabIndex={interactionReady?0:-1}
        onLoad={verifyDocumentLoaded}
        onError={() => {cancelProbe();setDelivery("unavailable");}}
      /> : null}
      {(!documentUrl || waitingForPreview || retryReady) ? <div
        role={native.ownerControl?undefined:"status"} className="absolute inset-0 grid place-items-center overflow-auto bg-white/95 p-3 text-center text-xs text-neutral-700 dark:bg-neutral-950/95 dark:text-neutral-200">
        {native.ownerControl?<PreviewOwnerControlPanel key={native.ownerControl.buildProjectId+":"+native.ownerControl.kind} control={native.ownerControl} onRetry={preview.onRetry??undefined}/>:<div className={revealStyles.loadingState} aria-busy={waitingForPreview}>
          {waitingForPreview ? <svg className={revealStyles.previewLoader} viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 1-9 9"/></svg> : retryReady && !paused ? <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M12 3 2 20h20L12 3Z M12 9v5 M12 17h.01"/></svg> : null}
          {preview.waitingForCapacity ? <><strong>Waiting for preview capacity</strong><p>{message}</p>{progress}{preview.onCancelWaiting ? <button type="button" className="rounded-md border border-neutral-300 px-2.5 py-1.5 dark:border-white/20" onClick={preview.onCancelWaiting}>Cancel waiting</button> : null}</> : waitingForPreview ? <><strong>Preparing preview…</strong><p>{nativePreviewProgressLabel(progressPercent)}</p>{progress}</> : <><strong>{paused?"Preview paused":retryReady?"Preview needs attention":"Development preview"}</strong><p>{message}</p></>}
          {retryReady && preview.onRetry ? <button type="button" className="inline-flex items-center gap-1.5 rounded-md border border-neutral-300 px-2.5 py-1.5 dark:border-white/20" onClick={() => preview.onRetry?.()}><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M20 12a8 8 0 1 0-2.34 5.66 M20 6v6h-6"/></svg>{preview.retryLabel ?? (paused?"Resume preview":"Retry preview")}</button> : null}
        </div>}
      </div> : null}
      {thumbnailMessage && delivery === "delivered" ? <div role="status" className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-neutral-950/80 px-2 py-1 text-xs text-white">{thumbnailMessage}</div> : null}
      {navigationError && delivery === "delivered" ? <div role="status" className="absolute bottom-2 left-2 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">Navigation unavailable. Retry or refresh.</div> : null}
    </div>
  </div>;
}
