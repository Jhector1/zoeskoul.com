"use client";

import {DEVELOPMENT_PREVIEW_SANDBOX} from "@/lib/build/reactPreviewDevelopmentSandboxPolicy";
import {attachPreviewExternalNavigation} from "@/lib/build/reactPreviewExternalNavigation";
import {useCallback, useEffect, useId, useRef, useState} from "react";
import { ZoeBuildSkeleton } from "./ZoeBuildSkeleton";
import revealStyles from "./DevelopmentRemoteWebPreview.module.css";
import {isDevelopmentPreviewDeliveryAck} from "@/lib/build/reactDevelopmentPreviewDocumentVerification";
import type {ThumbnailStatus} from "@/lib/build/projectThumbnailRetry";
import { registerDevelopmentHmrDocument, subscribeDevelopmentNavigation, sendDevelopmentNavigation, type DevelopmentNavigationState } from "@/lib/build/reactPreviewDevelopmentHmrIframeBridge";
import {PreviewAddressBar} from "@zoeskoul/learner-workspace/runner/components/RemoteWebPreview";
import type {RemoteWebPreviewDescriptor} from "@zoeskoul/learner-workspace/runner/remotePreview";
import {
  developmentPreviewDocumentUrl, isTrustedDevelopmentPreviewRoot,
} from "@/lib/build/reactDevelopmentPreviewDocumentRoot";

type Delivery = "loading" | "delivered" | "unavailable";
const ROOT_ROUTE = "/";
const VALID_PAGE = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;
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
  const native=preview as RemoteWebPreviewDescriptor&{nativeAdmissionUrl?:string;nativeAdmissionChallenge?:string};
  const frameName=`zoebuild-preview-${useId().replace(/:/g,"")}`;
  const admissionForm=useRef<HTMLFormElement|null>(null);
  const submittedChallenge=useRef<string|null>(null);
  const thumbnailStatus=(preview as RemoteWebPreviewDescriptor & {thumbnailStatus?:ThumbnailStatus}).thumbnailStatus;
  const thumbnailMessage=thumbnailStatus==="failed"?"Thumbnail unavailable · retry from projects":null;
  const root = isTrustedDevelopmentPreviewRoot(preview.src) ? preview.src : null;
  const [documentRoute,setDocumentRoute]=useState(ROOT_ROUTE);
  const [page,setPage]=useState(ROOT_ROUTE);
  const [navigation,setNavigation]=useState<DevelopmentNavigationState|null>(null);
  const [navigationError,setNavigationError]=useState(false);
  const [staticHistory,setStaticHistory]=useState({routes:[ROOT_ROUTE],index:0});
  const hmrOff=preview.hmrConnection==="disabled";
  const applicationRuntime=preview.applicationRuntime??"loading";
  const [refresh, setRefresh] = useState(0);
  const [delivery, setDelivery] = useState<Delivery>("loading");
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
      cancelProbe();setDelivery("delivered");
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
    .filter(item => typeof item.path === "string" && item.path.length <= 512 && VALID_PAGE.test(item.path));

  function navigate(route: string) {
    if (!root || !availableRoutes.some(item => item.path === route)) return;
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
    if (preview.state === "error") { preview.onRetry?.(); return; }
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
    },20_000);
    deliveryProbe.current={nonce,source,origin,timer};
    try{source.postMessage({kind:"zoebuild-preview-delivery-probe",nonce},origin);}
    catch{cancelProbe();setDelivery("unavailable");}
  }

  const message = !root && preview.src ? "Untrusted development preview URL." :
    preview.state === "error" ? (preview.message ?? "Preview unavailable.") :
    !root ? (preview.message ?? "Preparing saved preview…") :
    delivery === "unavailable" ? "The development document could not be verified. Retry the preview." :
    delivery === "loading" ? "Loading saved development preview…" :
    !hmrOff && applicationRuntime === "loading" ? "Development document delivered. Client hydration has not yet been confirmed." :
    "Development document delivered.";
  const status = preview.state === "error" || delivery === "unavailable" ? "Preview error" :
    preview.hmrConnection === "disabled" ? "HMR off" :
    preview.hmrConnection === "reconnecting" ? "Reconnecting" :
    preview.hmrConnection === "live" && delivery === "delivered" && applicationRuntime === "interactive" ? "Interactive" :
    preview.hmrConnection === "live" && delivery === "delivered" && applicationRuntime === "hydrated" ? "Hydrated" :
    preview.hmrConnection === "live" && delivery === "delivered" ? "HMR connected" : "Connecting";

  const waitingForPreview = !documentUrl && !preview.src && (preview.state === "starting" || preview.state === "syncing");
  // Reveal only after the existing authenticated document check and native readiness.
  // This is a presentation transition, not evidence of React hydration.
  const revealReady=preview.state==="ready" && delivery==="delivered";
  // Hydration is diagnostic evidence, not a browser input permission.
  // A verified document may scroll, navigate and use native controls before React hydrates.
  // Keep the authentication/delivery gate, never freeze a verified frame waiting for telemetry.
  const interactionReady=revealReady;

  return <div data-development-web-preview data-preview-state={preview.state}
    data-document-delivery={delivery} data-hmr-connection={preview.hmrConnection??"connecting"}
    data-application-runtime={applicationRuntime} className="flex h-full min-h-0 flex-col bg-white dark:bg-black/40">
    <div className="flex shrink-0 items-center gap-2 border-b border-neutral-200 bg-neutral-50 px-2 py-1.5 dark:border-white/10 dark:bg-neutral-950">
      <button type="button" className={buttonClass} aria-label="Preview back"
        disabled={!root || (hmrOff?staticHistory.index===0:!navigation?.canGoBack)} onClick={()=>step("back")}>←</button>
      <button type="button" className={buttonClass} aria-label="Preview forward"
        disabled={!root || (hmrOff?staticHistory.index>=staticHistory.routes.length-1:!navigation?.canGoForward)} onClick={()=>step("forward")}>→</button>
      <button type="button" className={buttonClass} aria-label="Refresh development preview"
        disabled={!root && !preview.onRetry} onClick={reload}>↻</button>
      <PreviewAddressBar routes={availableRoutes} path={page} disabled={!root || preview.state === "error" || (!navigation && preview.hmrConnection!=="disabled")} onNavigate={navigate}/>
      <span role="status" title={message}
        data-preview-runtime-status={status}
        className={`flex shrink-0 items-center gap-1 text-[11px] font-medium ${status === "Hydrated" || status === "Interactive" ? "text-green-700 dark:text-green-400" : status === "Preview error" ? "text-red-600 dark:text-red-400" : status === "Reconnecting" || status === "HMR connected" ? "text-amber-700 dark:text-amber-400" : "text-neutral-500"}`}>
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-current"/>{status}
      </span>
    </div>
    <div className="relative min-h-0 flex-1">
      {root&&native.nativeAdmissionUrl&&native.nativeAdmissionChallenge?<form ref={admissionForm}
        action={native.nativeAdmissionUrl} method="post" target={frameName} className="hidden" aria-hidden="true">
        <input type="hidden" name="challenge" value={native.nativeAdmissionChallenge}/>
      </form>:null}
      {documentUrl && preview.state !== "error" ? <iframe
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
        inert={!interactionReady}
        aria-hidden={!revealReady}
        tabIndex={interactionReady?0:-1}
        onLoad={verifyDocumentLoaded}
        onError={() => {cancelProbe();setDelivery("unavailable");}}
      /> : null}
      {(!documentUrl || preview.state === "error" || delivery === "unavailable") ? <div
        role="status" className="absolute inset-0 grid place-items-center bg-white/95 p-3 text-center text-xs text-neutral-700 dark:bg-neutral-950/95 dark:text-neutral-200">
        <div className="w-full max-w-[240px] space-y-2 rounded-xl border border-neutral-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-neutral-900" aria-busy={waitingForPreview}>{waitingForPreview ? <ZoeBuildSkeleton /> : null}<p>{message}</p>{preview.onRetry ? <button type="button"
          className="rounded-md border border-neutral-300 px-2 py-1.5 dark:border-white/20"
          onClick={() => preview.onRetry?.()}>{preview.retryLabel ?? "Retry preview"}</button> : null}</div>
      </div> : null}
      {thumbnailMessage && delivery === "delivered" ? <div role="status" className="pointer-events-none absolute bottom-2 right-2 rounded-md bg-neutral-950/80 px-2 py-1 text-xs text-white">{thumbnailMessage}</div> : null}
      {navigationError && delivery === "delivered" ? <div role="status" className="absolute bottom-2 left-2 rounded-md bg-amber-50 px-2 py-1 text-xs text-amber-900">Navigation unavailable. Retry or refresh.</div> : null}
      {documentUrl && delivery === "loading" ? <div role="status"
        className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-neutral-950/85 px-2 py-1 text-xs text-white">
        {message}
      </div> : null}
    </div>
  </div>;
}
