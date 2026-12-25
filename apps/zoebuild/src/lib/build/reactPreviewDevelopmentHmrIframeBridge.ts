import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
/** Browser-only transport bridge. The trusted editor owns a ticketed WebSocket;
 * the sandboxed iframe receives only Vite protocol payloads and navigation
 * commands. No application HTTP, platform credentials, or Runner secrets cross
 * the port.
 */
import {DEVELOPMENT_PREVIEW_SANDBOX} from "./reactPreviewDevelopmentSandboxPolicy";

const FRAME_LIMIT = 65_536;
const NAV_ROUTE = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/;
function validNavigationRoute(route:unknown):route is string {
  return typeof route==="string" && route.length<=512 && NAV_ROUTE.test(route);
}
export type DevelopmentNavigationState=Readonly<{route:string;canGoBack:boolean;canGoForward:boolean;failed:boolean}>;
export type DevelopmentNavigationCommand=Readonly<{action:"navigate";route:string}|{action:"back"|"forward"}>;
type NavigationBinding={state:()=>DevelopmentNavigationState|null;send:(command:DevelopmentNavigationCommand)=>boolean};
const navigationBindings=new Map<string,Set<NavigationBinding>>();
const navigationObservers=new Map<string,Set<(state:DevelopmentNavigationState|null)=>void>>();
function navigationBinding(root:string):NavigationBinding|undefined {
  const bindings=navigationBindings.get(root);
  return bindings?.size===1?bindings.values().next().value:undefined;
}
function notifyNavigation(root:string) {
  const state=navigationBinding(root)?.state()??null;
  for(const observer of navigationObservers.get(root)??[])observer(state);
}
export function subscribeDevelopmentNavigation(root:string,observer:(state:DevelopmentNavigationState|null)=>void):()=>void {
  const observers=navigationObservers.get(root)??new Set();
  observers.add(observer);navigationObservers.set(root,observers);
  observer(navigationBinding(root)?.state()??null);
  return ()=>{observers.delete(observer);if(!observers.size)navigationObservers.delete(root);};
}
export function sendDevelopmentNavigation(root:string,command:DevelopmentNavigationCommand):boolean {
  if(command.action==="navigate"?!validNavigationRoute(command.route):command.action!=="back"&&command.action!=="forward")return false;
  return navigationBinding(root)?.send(command)??false;
}
const NONCE = /^[0-9a-f]{32}$/;
const PUBLIC_DOC = /^https:\/\/p-[a-z2-7]{2,50}-[a-f0-9]{10}\.[a-z0-9.-]+\/$/;
const VITE_KINDS = new Set(["connected", "update", "full-reload", "prune", "error", "custom"]);
export const PUBLIC_BASE_MARKER = "/__zoebuild_dev_preview_public_base__/";

export function safeViteIframeFrame(raw: unknown, publicBase: string): string | null {
  if (typeof raw !== "string" || raw.length > FRAME_LIMIT || !PUBLIC_DOC.test(publicBase)) return null;
  let value: unknown;
  try {value=JSON.parse(raw);} catch {return null;}
  if (!value || typeof value!=="object" || Array.isArray(value) ||
      !VITE_KINDS.has((value as {type?:unknown}).type as string)) return null;
  if (/\/api\/build\/projects\/[A-Za-z0-9_-]+\/preview\/preview_[a-f0-9-]+\/content\/[A-Za-z0-9_-]{32}\//i.test(raw)) return null;
  const normalized=raw.split(PUBLIC_BASE_MARKER).join("/");
  return normalized.length <= FRAME_LIMIT ? normalized : null;
}

// Only the trusted React renderer may register the precise document it created.
// A same-origin URL prefix alone is NOT proof of iframe ownership.
type DocumentNavigation = "src" | "admission-post";
type RegisteredDocument = Readonly<{frame:HTMLIFrameElement; url:string; navigation:DocumentNavigation}>;
function matchesRegisteredNavigation(frame:HTMLIFrameElement,url:string,navigation:DocumentNavigation):boolean {
  if(frame.getAttribute("sandbox")!==DEVELOPMENT_PREVIEW_SANDBOX || frame.getAttribute("srcdoc")!==null)return false;
  // A trusted form POST targets a blank frame; its subsequent 303 navigation
  // does not mutate the iframe's src attribute. Actual document identity is
  // still proved by the exact-origin, WindowProxy and nonce handshake below.
  return navigation==="admission-post" ? frame.getAttribute("src")===null : frame.src===url;
}
const documents=new Map<string, Map<RegisteredDocument,symbol>>();
const documentIdentity=new WeakMap<HTMLIFrameElement,RegisteredDocument>();
const exactReloads=new WeakMap<RegisteredDocument,string>();
const documentObservers=new Map<string,Set<()=>void>>();
function notifyDocuments(root:string) {for(const notify of documentObservers.get(root)??[])notify();}
export function registerDevelopmentHmrDocument(root:string, documentUrl:string, frame:HTMLIFrameElement,navigation:DocumentNavigation="src"):()=>void {
  if (!PUBLIC_DOC.test(root)) return ()=>undefined;
  const base=new URL(root,window.location.href);
  const url=new URL(documentUrl,window.location.href);
  const previous=documentIdentity.get(frame);
  const entry=previous?.url===url.href&&previous.navigation===navigation?previous:{frame,url:url.href,navigation};
  if (url.origin!==base.origin || url.username || url.password ||
      !url.pathname.startsWith(base.pathname) ||
      (navigation==="admission-post" && url.href!==base.href) ||
      !matchesRegisteredNavigation(frame,exactReloads.get(entry)??url.href,exactReloads.has(entry)?"src":navigation)) return ()=>undefined;
  documentIdentity.set(frame,entry);
  const entries=documents.get(root)??new Map<RegisteredDocument,symbol>();
  const generation=Symbol();entries.set(entry,generation);documents.set(root,entries);notifyDocuments(root);
  return ()=>{
    if(entries.get(entry)!==generation)return;
    entries.delete(entry);if(!entries.size && documents.get(root)===entries)documents.delete(root);notifyDocuments(root);
  };
}
function uniqueDocument(root:string):RegisteredDocument|null {
  const entries=documents.get(root);
  if(!entries || entries.size!==1)return null;
  const entry=entries.keys().next().value;
  return entry && entry.frame.isConnected && matchesRegisteredNavigation(entry.frame,exactReloads.get(entry)??entry.url,exactReloads.has(entry)?"src":entry.navigation) ? entry : null;
}

export function createDevelopmentHmrIframeBridge(input: Readonly<{
  documentUrl:string;
  onBound?:()=>void;
  onActivity?:()=>void;
  onClientReady?:()=>void;
  onApplicationState?:(state:"loading"|"hydrated"|"interactive")=>void;
  onConnectionState?:(state:"connecting"|"live"|"reconnecting")=>void;
  onDeliveryFailure?:(reason:"document_rebind_timeout"|"document_reload_failed"|"frame_buffer_overflow")=>void;
  onResync?:(reason:"transport_gap"|"document_boot_revision")=>void;
  getReadySourceVersion?:()=>number|null;
  getNavigationRoutes?:()=>readonly string[];
  canDeliverFrames?:()=>boolean;
}>) {
  if (!PUBLIC_DOC.test(input.documentUrl)) throw new Error("Invalid HMR document grant.");
  let closed=false;
  let connected=false;
  let connectionGeneration=0;
  let port: MessagePort | null=null;
  let probeSequence=0;
  let probe: {id:number;version:number;finish:(ok:boolean|null)=>void}|null=null;
  function finishProbe(ok:boolean|null){const pending=probe;probe=null;pending?.finish(ok);}
  // Same registered document and owner controller, even when Vite is disconnected.
  function probeHealth(version:number):Promise<boolean|null>|null{
    if(closed||probe||!port||!boundDocument||uniqueDocument(input.documentUrl)!==boundDocument||boundDocument.frame.closest?.("[inert]")||input.getReadySourceVersion?.()!==version)return null;
    const current=port,id=++probeSequence;
    return new Promise<boolean|null>(resolve=>{
      const timer=setTimeout(()=>{if(probe?.id===id)finishProbe(false);},timing.hmr.healthBridgeMs);
      probe={id,version,finish:ok=>{clearTimeout(timer);resolve(ok);}};
      try{current.postMessage({kind:"health-probe",id,sourceVersion:version});}catch{finishProbe(false);}
    });
  }
  const buffered: string[]=[];
  let clientReady=false;
  let connectedFrame:string|null=null;
  let connectedDelivered=false;
  let boundDocument:RegisteredDocument|null=null;
  let boundNonce:string|null=null;
  let offerSequence=0;
  let confirmedOffer=0;
  const candidates=new Map<string,{port:MessagePort;timer:ReturnType<typeof setTimeout>;offer:number}>();
  // A transport gap is not a reliable Vite event stream. Only the parent
  // may recover by loading the exact currently authorized document.
  let needsResync=false;
  let bootRevision:number|null=null;
  let bootLoadSeen=false;
  let bootSettled=false;
  let bootRevisionChanged=false;
  let applicationState:"loading"|"hydrated"|"interactive"="loading";
  // The load signal is a continuity hint, not proof of React hydration or
  // authority. Only the trusted editor's exact ready lease controls recovery.
  function checkDocumentBoot() {
    if(!input.getReadySourceVersion || bootRevision===null || bootSettled)return;
    const ready=input.getReadySourceVersion();
    if(ready===null)return;
    if(ready!==bootRevision){bootRevisionChanged=true;needsResync=true;}
    else if(bootLoadSeen)bootSettled=true;
  }
  let resyncTimer:ReturnType<typeof setTimeout>|null=null;
  let lastConnectionState:"connecting"|"live"|"reconnecting"|undefined;
  let everLive=false;
  let navigationState:DevelopmentNavigationState|null=null;
  let lastKnownRoute:{document:RegisteredDocument;route:string}|null=null;
  let sentRoutes:string|null=null;
  function liveConnection() {
    return !closed && connected && clientReady && connectedDelivered && !needsResync &&
      !!boundDocument && uniqueDocument(input.documentUrl)===boundDocument &&
      (!input.getReadySourceVersion || bootSettled) && input.canDeliverFrames?.()!==false;
  }
  const navigation:NavigationBinding={state:()=>liveConnection()?navigationState:null,send:command=>{
    if(!liveConnection()||!port||!navigationState)return false;
    if(command.action==="back"&&!navigationState.canGoBack||command.action==="forward"&&!navigationState.canGoForward)return false;
    try{port.postMessage({kind:"navigation-command",...command});return true;}catch{return false;}
  }};
  const bindings=navigationBindings.get(input.documentUrl)??new Set<NavigationBinding>();
  bindings.add(navigation);navigationBindings.set(input.documentUrl,bindings);
  notifyNavigation(input.documentUrl);
  function reportConnectionState() {
    const live=liveConnection();
    if(live)everLive=true;
    const state=live?"live":everLive?"reconnecting":"connecting";
    if(lastConnectionState!==state){lastConnectionState=state;input.onConnectionState?.(state);notifyNavigation(input.documentUrl);}
  }
  const observers=documentObservers.get(input.documentUrl)??new Set<()=>void>();
  observers.add(reportConnectionState);documentObservers.set(input.documentUrl,observers);
  function discard() {
    finishProbe(null);
    // Settle old iframe promises explicitly; never replay a sent operation.
    try {port?.postMessage({kind:"retired"});port?.close();} catch { /* iframe may have navigated */ }
    port=null;boundDocument=null;boundNonce=null;navigationState=null;sentRoutes=null;
    notifyNavigation(input.documentUrl);
    clientReady=false;
    connectedDelivered=false;
    bootRevision=null;bootLoadSeen=false;bootSettled=false;bootRevisionChanged=false;
    if(applicationState!=="loading"){
      applicationState="loading";
      input.onApplicationState?.("loading");
    }
    reportConnectionState();
  }
  function flush() {
    try {flushFrames();} finally {reportConnectionState();}
  }
  function flushFrames() {
    if (closed || !connected || !port || !connectedFrame ||
        uniqueDocument(input.documentUrl)!==boundDocument ||
        input.canDeliverFrames?.() === false) return;
    checkDocumentBoot();
    if (needsResync) {
      const document=uniqueDocument(input.documentUrl);
      if (!document?.frame.contentWindow || document!==boundDocument) return;
      const frame=document.frame;
      // The gap may have lost arbitrary Vite updates. Do not synthesize a
      // Vite reconnect, replay RPCs, or deliver buffered updates to stale JS.
      // Reload only this exact authorized iframe, not the editor or runtime.
      const target=lastKnownRoute?.document===document&&validNavigationRoute(lastKnownRoute.route)&&!/^\/(?:api|__[^/]*|_zoebuild[^/]*|media|assets|static)(?:\/|$)/i.test(lastKnownRoute.route)?new URL(lastKnownRoute.route,input.documentUrl).href:document.url;
      const reason=bootRevisionChanged?"document_boot_revision":"transport_gap";
      discard();
      buffered.length=0;
      needsResync=false;
      // Old, unconfirmed offers must not rebind after navigating the frame.
      for(const nonce of [...candidates.keys()])retireCandidate(nonce);
      input.onResync?.(reason);
      if(resyncTimer===null)resyncTimer=setTimeout(()=>{
        resyncTimer=null;close();input.onDeliveryFailure?.("document_rebind_timeout");
      },timing.hmr.bindMs);
      // The bridge alone can turn a confirmed form navigation into an exact
      // src navigation. A replaced frame or different URL cannot inherit it.
      exactReloads.set(document,target);
      try { frame.src=target; }
      catch { exactReloads.delete(document);close();input.onDeliveryFailure?.("document_reload_failed"); }
      return;
    }
    if(input.getNavigationRoutes){
      // Hints only: no permissions or transport credentials. Bound size and
      // send only on change for the exact authenticated document port.
      let routes=input.getNavigationRoutes().filter(validNavigationRoute).slice(0,512);
      if(JSON.stringify(routes).length>FRAME_LIMIT)routes=[];
      const serialized=JSON.stringify(routes);
      if(serialized.length<=FRAME_LIMIT&&serialized!==sentRoutes){port.postMessage({kind:"navigation-routes",routes});sentRoutes=serialized;}
    }
    if (!clientReady) return;
    if (!connectedDelivered) {
      port.postMessage({kind:"frame",text:connectedFrame});
      connectedDelivered=true;
    }
    // The real connected handshake may proceed, but do not deliver edit
    // frames into a document still loading its initial module graph.
    if(input.getReadySourceVersion && !bootSettled)return;
    for (const text of buffered.splice(0)) port.postMessage({kind:"frame",text});
  }
  function retireCandidate(nonce:string) {
    const candidate=candidates.get(nonce);if(!candidate)return;
    candidates.delete(nonce);clearTimeout(candidate.timer);
    try{candidate.port.postMessage({kind:"retired"});candidate.port.close();}catch{/* unbound */}
  }
  function onMessage(event:MessageEvent) {
    if (closed || event.origin!==new URL(input.documentUrl).origin || !event.data || typeof event.data!=="object" ||
        event.data.kind!=="zoebuild-hmr-iframe-ready" || typeof event.data.nonce!=="string" || !NONCE.test(event.data.nonce)) return;
    const document=uniqueDocument(input.documentUrl);
    const frame=document?.frame;
    const nonce=event.data.nonce;
    if (!document || !frame?.contentWindow || frame.contentWindow!==event.source ||
        (boundDocument===document && boundNonce===nonce) || candidates.has(nonce) || candidates.size>=4) return;
    // A WindowProxy can survive document navigation. A stale announcement may
    // arrive after a newer document is installed. Do not evict the live port
    // until the candidate proves it accepted the transfer for its own nonce.
    const channel=new MessageChannel();
    const current=channel.port1;
    const offer=++offerSequence;
    const timer=setTimeout(()=>retireCandidate(nonce),timing.hmr.documentOfferMs);
    candidates.set(nonce,{port:current,timer,offer});
    current.onmessage=(message:MessageEvent)=>{
      if(closed)return;
      if(candidates.get(nonce)?.port===current) {
        if(message.data?.kind!=="bound")return;
        const version=message.data.sourceVersion;
        if(input.getReadySourceVersion && (!Number.isSafeInteger(version)||version<1)) {
          retireCandidate(nonce);return;
        }
        if(offer<=confirmedOffer || uniqueDocument(input.documentUrl)!==document || frame.contentWindow!==event.source) {
          retireCandidate(nonce);return;
        }
        candidates.delete(nonce);clearTimeout(timer);
        // An older handshake must not retire a newer confirmed document.
        discard();
        port=current;boundDocument=document;boundNonce=nonce;confirmedOffer=offer;
        // Rebind is complete. Let the exact document finish its module graph
        // before independently reporting Vite readiness and hydration.
        if(resyncTimer!==null){clearTimeout(resyncTimer);resyncTimer=null;}
        bootRevision=input.getReadySourceVersion?version:null;
        for(const [other,candidate] of candidates)if(candidate.offer<offer)retireCandidate(other);
        input.onBound?.();
        if(connected)current.postMessage({kind:"open",generation:connectionGeneration});
        flush();return;
      }
      if(port!==current || boundDocument!==document || uniqueDocument(input.documentUrl)!==document)return;
      if (message.data?.kind==="client-ready" && connected &&
          message.data.generation===connectionGeneration) {
        if (!clientReady) input.onClientReady?.();
        clientReady=true;
        connectedDelivered=false;
        flush();
      } else if(message.data?.kind==="document-loaded" && bootRevision!==null) {
        bootLoadSeen=true;
        flush();
      } else if(message.data?.kind==="application-hydrated" && applicationState==="loading") {
        applicationState="hydrated";
        input.onApplicationState?.("hydrated");
      } else if(message.data?.kind==="application-interactive" && applicationState!=="loading") {
        if(applicationState!=="interactive"){
          applicationState="interactive";
          input.onApplicationState?.("interactive");
        }
      } else if(message.data?.kind==="application-activity"){
        input.onActivity?.();
      } else if(message.data?.kind==="health-result"){
        if(probe&&message.data.id===probe.id&&message.data.sourceVersion===probe.version&&typeof message.data.ok==="boolean")finishProbe(message.data.ok);
      } else if(message.data?.kind==="navigation-state") {
        const value=message.data;
        if(!validNavigationRoute(value.route)||typeof value.canGoBack!=="boolean"||typeof value.canGoForward!=="boolean"||typeof value.failed!=="boolean")return;
        if(!value.failed)lastKnownRoute={document,route:value.route};
        navigationState={route:value.route,canGoBack:value.canGoBack,canGoForward:value.canGoForward,failed:value.failed};
        notifyNavigation(input.documentUrl);
      }
    };
    current.start();
    try{frame.contentWindow.postMessage({kind:"zoebuild-hmr-port",nonce},new URL(input.documentUrl).origin,[channel.port2]);}
    catch{retireCandidate(nonce);}
  }
  window.addEventListener("message",onMessage);
  function setConnected(value:boolean) {
    if (closed) return;
    const changed=connected!==value;
    connected=value;
    if (changed) connectionGeneration++;
    if (!value) {
      // Do not mistake a real gap for healthy ticket rotation. Any old
      // document must be resynchronized once an actual new handshake AND
      // the exact renewed grant are available. Never signal Vite to use
      // its own opaque-origin-incompatible SharedWorker reconnection.
      if(changed)needsResync=true;
      buffered.length=0;
      connectedFrame=null;
      connectedDelivered=false;
      clientReady=false;
      port?.postMessage({kind:"disconnect"});
      reportConnectionState();
    } else {
      if (changed) port?.postMessage({kind:"open",generation:connectionGeneration});
      flush();
    }
  }
  function push(raw:unknown) {
    if (closed) return;
    const text=safeViteIframeFrame(raw,input.documentUrl);
    if (text===null) return;
    if (JSON.parse(text).type==="connected") {
      connectedFrame=text;
      flush();
      return;
    }
    if (buffered.length>=16) {
      // Never silently discard an update and claim the client is current.
      close();
      input.onDeliveryFailure?.("frame_buffer_overflow");
      return;
    }
    buffered.push(text);
    flush();
  }
  function close() {
    if (closed) return;
    closed=true;
    bindings.delete(navigation);
    if(!bindings.size && navigationBindings.get(input.documentUrl)===bindings)navigationBindings.delete(input.documentUrl);
    notifyNavigation(input.documentUrl);
    observers.delete(reportConnectionState);
    if(!observers.size && documentObservers.get(input.documentUrl)===observers)documentObservers.delete(input.documentUrl);
    if(resyncTimer!==null){clearTimeout(resyncTimer);resyncTimer=null;}
    buffered.length=0;
    connectedFrame=null;
    window.removeEventListener("message",onMessage);
    for(const nonce of [...candidates.keys()])retireCandidate(nonce);
    port?.postMessage({kind:"disconnect"});
    discard();
  }
  return {setConnected,push,close,flushReady:flush,probeHealth};
}
