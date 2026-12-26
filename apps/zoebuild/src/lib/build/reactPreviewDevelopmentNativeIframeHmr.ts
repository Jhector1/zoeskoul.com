import {validPreviewAddress} from "@zoeskoul/learner-workspace/runner/remotePreview";
import {zoeBuildSiteBadgeScript} from "../../components/chrome/zoeBuildBrand";
import { ZOEBUILD_TIMING as timing } from "@zoeskoul/build-executor-contracts";
import {NATIVE_PREVIEW_HEALTH_PATH,CHECKOUT_INTENT_HEADER,CHECKOUT_TICKET,NAVIGATION_TTL_MS} from "./reactPreviewExternalNavigationProtocol";
import {NATIVE_PREVIEW_COMMERCE_PATH} from "../commerce/nativePreviewCommerceContract";
/**
 * Vite HMR's native client runs in a sandboxed, dedicated application origin.
 * The ticketed browser WebSocket stays in the trusted editor. This
 * bootstrap implements preview WebSocket delivery and navigation-state
 * reporting over a transferred MessagePort. Application HTTP is ordinary
 * browser traffic to this document's native origin.
 *
 * Must be inserted before Vite's /@vite/client module script (head first).
 */
export const ZOEBUILD_IFRAME_HMR_SCRIPT = String.raw`(function () {
  "use strict";
  if (window.__zoebuildHmrInstalled) return;
  Object.defineProperty(window, "__zoebuildHmrInstalled", {value:true,configurable:false});
  const Native = window.WebSocket;
  const nonceBytes = new Uint8Array(16);
  crypto.getRandomValues(nonceBytes);
  const nonce = Array.from(nonceBytes,b=>b.toString(16).padStart(2,"0")).join("");
  const sockets = new Set();
  let channel = null;
  let retired = false;
  let channelOpen = false;
  let channelGeneration = 0;
  const MAX = 65536;
  const editorOrigin = null;
  // Server-stamped revision of this HTML response, not an authorization claim.
  const documentSourceVersion = null;
  let documentLoaded = false;
  let applicationHydrated = false;
  let applicationInteractive = false;
  let hydrationChecks = 0;
  let hydrationTimer = null;
  function reportApplicationState(kind) {
    if(channel && !retired)channel.postMessage({kind});
  }
  function hasReactMarker(node) {
    if(!node || (typeof node!=="object"&&typeof node!=="function"))return false;
    try{
      const keys=Object.getOwnPropertyNames(node);
      // hydrateRoot marks the container before it hydrates the host tree.
      return keys.some(name=>name.startsWith("__reactFiber$")&&
        keys.includes("__reactProps$"+name.slice("__reactFiber$".length)));
    }
    catch{return false;}
  }
  function findReactMarker() {
    const doc=window.document;
    if(!doc)return false;
    const queue=[doc.documentElement,doc.body].filter(Boolean);
    for(let i=0;i<queue.length;i++){
      const node=queue[i];
      if(hasReactMarker(node))return true;
      try{
        for(const child of node.children??[]){
          if(queue.length===256)break;
          queue.push(child);
        }
      }catch{/* detached node */}
    }
    return false;
  }
  function checkApplicationHydration() {
    if(applicationHydrated||retired)return;
    if(findReactMarker()){
      applicationHydrated=true;
      if(hydrationTimer!==null){clearInterval(hydrationTimer);hydrationTimer=null;}
      reportApplicationState("application-hydrated");
    }else if(++hydrationChecks>=300&&hydrationTimer!==null){
      clearInterval(hydrationTimer);hydrationTimer=null;
    }
  }
  const reactEventProps={click:["onClick"],submit:["onSubmit"],input:["onInput","onChange"],
    change:["onChange"],keydown:["onKeyDown"],pointerdown:["onPointerDown"]};
  function hasReactEventHandler(event) {
    const names=reactEventProps[event.type];
    if(!names)return false;
    let path=[];
    try{path=typeof event.composedPath==="function"?event.composedPath():[event.target];}catch{return false;}
    for(const node of path.slice(0,24)){
      if(!node||typeof node!=="object")continue;
      let keys=[];try{keys=Object.getOwnPropertyNames(node);}catch{continue;}
      for(const key of keys){
        if(!key.startsWith("__reactProps$"))continue;
        let props;try{props=node[key];}catch{continue;}
        if(props&&names.some(name=>typeof props[name]==="function"))return true;
      }
    }
    return false;
  }
  let lastActivityReport=0;
  function observeApplicationInteraction(event) {
    if(event.isTrusted===true&&channel&&!retired&&Date.now()-lastActivityReport>=15000){lastActivityReport=Date.now();channel.postMessage({kind:"application-activity"});}
    if(!applicationHydrated||applicationInteractive||event.isTrusted!==true||!hasReactEventHandler(event))return;
    applicationInteractive=true;
    reportApplicationState("application-interactive");
  }
  if(documentSourceVersion!==null){
    hydrationTimer=setInterval(checkApplicationHydration,100);
    for(const kind of Object.keys(reactEventProps))window.addEventListener(kind,observeApplicationInteraction);
  }
  function reportDocumentLoaded() {
    documentLoaded=true;
    if(channel && !retired)channel.postMessage({kind:"document-loaded"});
    checkApplicationHydration();
  }
  if(documentSourceVersion!==null)
    window.addEventListener("load",reportDocumentLoaded,{once:true});
  // Navigation shares the nonce-confirmed document port. The route state is
  // presentation data only; it never grants authority or changes the lease.
  // The editor registers the slash-terminated root, but Next can canonicalize
  // its document URL to the same grant without the final slash (HTTP 308).
  // Match the exact grant boundary in either form, never a token prefix.
  const navRoot = "";
  const navBase = "/";
  const validRoute = (${validPreviewAddress.toString()});
  const navHistory = window.history;
  function currentRoute() {
    if(!navBase)return null;

    if(!window.location.pathname.startsWith(navBase))return null;
    const route="/"+window.location.pathname.slice(navBase.length)+(window.location.search||"")+(window.location.hash||"");
    return validRoute(route)?route:null;
  }
  let knownPages=new Set();
  let navRoutes=[currentRoute()],navIndex=0,navPending=null,navFingerprint=null;
  function reportNavigation(failed=false,force=false) {
    const route=currentRoute();
    if(!channel||retired||route===null)return;
    const state={kind:"navigation-state",route,canGoBack:navIndex>0,canGoForward:navIndex<navRoutes.length-1,failed};
    const fingerprint=JSON.stringify(state);
    if(!force&&fingerprint===navFingerprint)return;
    navFingerprint=fingerprint;channel.postMessage(state);
  }
  let bridgePush=null;
  if(navBase && navHistory) {
    const push=navHistory.pushState,replace=navHistory.replaceState;
    bridgePush=navHistory.pushState=function(...args){
      const previous=window.location.href;
      const result=push.apply(this,args);
      const route=currentRoute();
      if(route!==null&&previous!==window.location.href){navRoutes=navRoutes.slice(0,navIndex+1);navRoutes.push(route);if(navRoutes.length>100)navRoutes.shift();navIndex=navRoutes.length-1;}
      reportNavigation();return result;
    };
    navHistory.replaceState=function(...args){
      const result=replace.apply(this,args);const route=currentRoute();
      if(route!==null)navRoutes[navIndex]=route;
      reportNavigation();return result;
    };
    window.addEventListener("hashchange",()=>reportNavigation());
    window.addEventListener("popstate",()=>{
      const route=currentRoute();if(route===null)return;
      const candidate=navPending==="back"?navIndex-1:navPending==="forward"?navIndex+1:navIndex;
      if(candidate>=0&&candidate<navRoutes.length&&navRoutes[candidate]===route)navIndex=candidate;
      else if(navRoutes[navIndex]!==route){
        const found=navRoutes.lastIndexOf(route);if(found>=0)navIndex=found;else{navRoutes=[route];navIndex=0;}
      }
      navPending=null;reportNavigation(false,true);
    });
  }
  function navigateDocument(value) {
    if(!navBase||!navHistory||retired||!channelOpen||navPending!==null)return;
    try {
      if(value.action==="navigate"&&validRoute(value.route)){
        if(currentRoute()!==value.route){
          // Use the same History API / popstate contract as the immutable
          // preview bridge. No window.location assignment or iframe reload.
          const state=navHistory.state;
          const nextState=Number.isSafeInteger(state?.__TSR_index)?{__TSR_index:state.__TSR_index+1}:{};
          navHistory.pushState(nextState,"",navBase+value.route.slice(1));
          // TanStack browser history wraps pushState and notifies its own
          // subscribers. Only synthesize popstate for an unwrapped History API
          // (the same contract used by the existing immutable bridge).
          if(navHistory.pushState===bridgePush)window.dispatchEvent(new PopStateEvent("popstate",{state:navHistory.state}));
        }
        reportNavigation(false,true);
      }else if(value.action==="back"&&navIndex>0){navPending="back";navHistory.back();}
      else if(value.action==="forward"&&navIndex<navRoutes.length-1){navPending="forward";navHistory.forward();}
    }catch{navPending=null;reportNavigation(true,true);}
  }
  class VirtualViteSocket extends EventTarget {
    constructor(url, oj=false) {
      super();
      this.url = String(url);
      this.oj = oj;
      this.protocol = oj ? "" : "vite-hmr";
      this.binaryType = "blob";
      this.bufferedAmount = 0;
      this.extensions = "";
      this.readyState = 0;
      this.openScheduled = false;
      this.connectedSeen = false;
      this.onopen = null; this.onmessage = null;
      this.onclose = null; this.onerror = null;
      sockets.add(this);
      if (channelOpen) this.scheduleOpen();
    }
    emit(type, event) {
      this.dispatchEvent(event);
      const listener = this["on" + type];
      if (typeof listener === "function") listener.call(this,event);
    }
    scheduleOpen() {
      if (this.readyState !== 0 || this.openScheduled) return;
      this.openScheduled = true;
      const generation = channelGeneration;
      // WebSocket open is asynchronous. Vite must first install listeners.
      setTimeout(() => {
        this.openScheduled = false;
        if (this.readyState !== 0 || !channelOpen || !channel || generation !== channelGeneration) return;
        this.readyState = 1;
        this.emit("open",new Event("open"));
        if (this.readyState === 1) channel.postMessage({kind:"client-ready",generation});
      },0);
    }
    send(data) {
      if (this.readyState !== 1 || !channel) throw new DOMException("Not connected", "InvalidStateError");
      // The Runner only accepts native Vite ping, never arbitrary iframe input.
      if (channelOpen && data === '{"type":"ping"}') channel.postMessage({kind:"ping"});
    }
    receive(data) {
      if (this.readyState !== 1 || typeof data !== "string" || data.length > MAX) return;
      // Socket rotation or another virtual client can replay the actual
      // handshake. Deliver it only once to each open virtual socket.
      let frame;
      try {frame=JSON.parse(data);} catch {return;}
      const type=frame?.type;
      if (this.oj) {
        if (type!=="custom" || frame.event!=="zoebuild:oj" || typeof frame.data!=="string") return;
        data=frame.data;
      }
      if (type === "connected") {
        if (this.connectedSeen) return;
        this.connectedSeen = true;
      }
      this.emit("message",new MessageEvent("message",{data}));
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      sockets.delete(this);
      this.emit("close",new CloseEvent("close",{code:1000,wasClean:true}));
    }
  }
  VirtualViteSocket.CONNECTING=0;VirtualViteSocket.OPEN=1;
  VirtualViteSocket.CLOSING=2;VirtualViteSocket.CLOSED=3;
  window.WebSocket = new Proxy(Native, {
    construct(target,args) {
      const protocols = args[1];
      // Only intercept the native Start client on this exact preview host.
      // No query or socket target is relayed from the document to Runner.
      const ojUrl=(window.location.protocol==="https:"?"wss":"ws")+"://"+window.location.host+"/@oj-start/hmr";
      if (protocols===undefined && String(args[0]).split("?")[0]===ojUrl)
        return new VirtualViteSocket(args[0],true);
      if (protocols === "vite-hmr" || (Array.isArray(protocols) && protocols.length===1 && protocols[0]==="vite-hmr"))
        return new VirtualViteSocket(args[0]);
      return Reflect.construct(target,args);
    }
  });
  // One shared user-activated navigation lifecycle. Checkout uses the existing provider-bound receipt;
  // ordinary external URLs and auth starts are browser destinations, never server-side URL fetches.
  let navigationPending=null,authenticationIntent=null;
  function newNavigationIntent(){const bytes=crypto.getRandomValues(new Uint8Array(16));return Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");}
  function finishExternal(p,ok) {
    if(navigationPending!==p)return;
    navigationPending=null;clearTimeout(p.timer);p.controller.abort();
    if(ok){if(p.purpose==="authentication")authenticationIntent=p.intent;p.resolve();}
    else p.reject(new Error(p.purpose==="checkout"?"COMMERCE_CHECKOUT_NAVIGATION_UNAVAILABLE":"PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE"));
  }
  function sendExternal(kind,p,extra={}){
    window.parent.postMessage({kind:"zoebuild-navigation-"+kind,intent:p.intent,...extra},editorOrigin);
  }
  function candidateUrl(value){
    if(typeof value!=="string"||!value||value.length>4096||value!==value.trim()||/[\x00-\x20\x7f\\]/.test(value))throw Error();
    const u=new URL(value,window.location.href);
    if(u.protocol!=="https:"||u.username||u.password||u.port||u.origin===window.location.origin||u.origin===editorOrigin)throw Error();
    return u.href;
  }
  window.addEventListener("message",function(event){
    const d=event.data;
    if(event.source!==window.parent||event.origin!==editorOrigin||!d)return;
    if(d.kind==="zoebuild-navigation-authentication-return"&&authenticationIntent!==null&&d.intent===authenticationIntent){
      window.dispatchEvent(new Event("zoebuild-authentication-return"));return;
    }
    const p=navigationPending;
    if(!p||d.intent!==p.intent)return;
    if(d.kind==="zoebuild-navigation-failed"){finishExternal(p,false);return;}
    if(d.kind==="zoebuild-navigation-opened"&&p.phase==="completing"){finishExternal(p,true);return;}
    if(d.kind!=="zoebuild-navigation-reserved"||p.phase!=="reserving")return;
    p.phase="executing";
    (async()=>{
      try{
        if(p.purpose==="checkout"){
          const r=await window.fetch(${JSON.stringify(NATIVE_PREVIEW_COMMERCE_PATH)},{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",signal:p.controller.signal,
            headers:{"Content-Type":"application/json",${JSON.stringify(CHECKOUT_INTENT_HEADER)}:p.intent},body:JSON.stringify({method:"checkout.begin",input:{cartId:p.cartId}})});
          if(!r.ok)throw Error();const data=await r.json();
          if(navigationPending!==p||data?.ok!==true||typeof data.navigationTicket!=="string"||!/${CHECKOUT_TICKET.source}/.test(data.navigationTicket))throw Error();
          p.phase="completing";sendExternal("checkout",p,{ticket:data.navigationTicket});
        }else{
          const url=candidateUrl(await p.resolveDestination(p.controller.signal));
          if(navigationPending!==p)return;
          p.phase="completing";sendExternal("destination",p,{url});
        }
      }catch{if(navigationPending===p){sendExternal("abort",p);finishExternal(p,false);}}
    })();
  });
  function startNavigation(purpose,data,directUrl){
    return new Promise((resolve,reject)=>{
      if(navigationPending||retired||!window.navigator?.userActivation?.isActive||typeof editorOrigin!=="string"||window.parent===window){reject(new Error("PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE"));return;}
      const p={intent:newNavigationIntent(),purpose,...data,resolve,reject,phase:directUrl?"completing":"reserving",controller:new AbortController(),timer:null};
      p.timer=setTimeout(()=>{if(navigationPending===p){sendExternal("abort",p);finishExternal(p,false);}},${NAVIGATION_TTL_MS});
      navigationPending=p;try{if(directUrl)sendExternal("open",p,{url:directUrl});else sendExternal("reserve",p,{purpose});}catch{finishExternal(p,false);}
    });
  }
  const navigationApi=Object.freeze({
    openExternal(value){try{return startNavigation("external",{},candidateUrl(value));}catch{return Promise.reject(new Error("PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE"));}},
    beginExternal(resolveDestination){return typeof resolveDestination==="function"?startNavigation("external",{resolveDestination}):Promise.reject(new Error("PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE"));},
    beginAuthentication(resolveDestination){return typeof resolveDestination==="function"?startNavigation("authentication",{resolveDestination}):Promise.reject(new Error("PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE"));},
    beginCheckout(cartId){
      if(typeof cartId!=="string"||!cartId||cartId.length>512||cartId!==cartId.trim()||/[\x00-\x1f\x7f]/.test(cartId))return Promise.reject(new Error("COMMERCE_CHECKOUT_NAVIGATION_UNAVAILABLE"));
      return startNavigation("checkout",{cartId});
    }
  });
  Object.defineProperty(window,"__ZOEBUILD_NAVIGATION__",{configurable:false,writable:false,value:navigationApi});
  function reportExternalFailure(){window.dispatchEvent(new Event("zoebuild-external-navigation-failed"));}
  // Ordinary links: preserve application routers and same-origin hrefs, detach external HTTPS on the actual click.
  window.addEventListener("click",function(event){
    if(event.isTrusted!==true||event.defaultPrevented||event.button!==0)return;
    const anchor=event.composedPath().find(node=>node?.tagName?.toUpperCase()==="A"&&node.hasAttribute?.("href"));
    if(!anchor||anchor.hasAttribute("download"))return;
    let u;try{u=new URL(anchor.href,window.location.href);}catch{return;}
    if(u.origin===window.location.origin){
      const target=anchor.target.toLowerCase();
      if(target&&target!=="_self"){event.preventDefault();window.location.assign(u.href);return;}
      // Only ordinary page links on a hydrated router. Never intercept assets,
      // endpoints, fragments, query navigation, downloads or modified clicks.
      const route=u.pathname;
      if(applicationHydrated&&channelOpen&&!retired&&navHistory&&navHistory.pushState!==bridgePush&&Number.isSafeInteger(navHistory.state?.__TSR_index)&&navPending===null&&
          !event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&!u.search&&!u.hash&&
          !anchor.rel?.split(/\s+/).includes("external")&&knownPages.has(route)&&validRoute(route)&&route!==currentRoute()&&
          !/^\/(?:api|__[^/]*|_zoebuild[^/]*|media|assets|static)(?:\/|$)/i.test(route)){
        event.preventDefault();navigateDocument({action:"navigate",route});
      }
      return;
    }
    event.preventDefault();navigationApi.openExternal(u.href).catch(reportExternalFailure);
  });
  // GET forms such as search are safe browser navigation; external POST/password/file submissions
  // require an explicit application integration rather than replaying sensitive form bodies through the editor.
  window.addEventListener("submit",function(event){
    if(event.isTrusted!==true||event.defaultPrevented)return;
    const form=event.target,submitter=event.submitter;
    if(form?.tagName?.toUpperCase()!=="FORM")return;
    let u;try{u=new URL(submitter?.hasAttribute("formaction")?submitter.formAction:form.action,window.location.href);}catch{return;}
    if(u.origin===window.location.origin)return;
    event.preventDefault();
    const method=(submitter?.hasAttribute("formmethod")?submitter.formMethod:form.method||"get").toLowerCase();
    if(method!=="get"||form.querySelector('input[type="password"],input[type="file"]')){reportExternalFailure();return;}
    try{const entries=new FormData(form,submitter),params=new URLSearchParams();for(const [k,v] of entries){if(typeof v!=="string")throw Error();params.append(k,v);}u.search=params.toString();navigationApi.openExternal(u.href).catch(reportExternalFailure);}catch{reportExternalFailure();}
  });
  // Document delivery is separate from HMR. The editor probes the actual
  // loaded window, not an unrelated cross-origin HTTP request.
  window.addEventListener("message",function deliveryProbe(event) {
    if(event.source!==window.parent||event.origin!==editorOrigin||
       event.data?.kind!=="zoebuild-preview-delivery-probe"||
       typeof event.data.nonce!=="string"||!/^[a-f0-9]{32}$/.test(event.data.nonce))return;
    window.parent.postMessage({kind:"zoebuild-preview-delivery-ack",nonce:event.data.nonce},editorOrigin);
  });
  window.addEventListener("message",function accept(event) {
    if (event.source !== window.parent || !event.data || event.data.kind !== "zoebuild-hmr-port" ||
        event.data.nonce !== nonce || event.ports.length !== 1 || channel ||
        typeof editorOrigin!=="string" || event.origin!==editorOrigin) return;
    channel = event.ports[0];
    channel.onmessage = function(message) {
      const value=message.data;
      if (!value || typeof value!=="object") return;
      if (value.kind==="open" && Number.isSafeInteger(value.generation) && value.generation > 0) {
        channelGeneration=value.generation;
        channelOpen=true;
        for (const socket of sockets) socket.scheduleOpen();
      } else if (value.kind==="frame" && channelOpen && typeof value.text==="string" && value.text.length <= MAX) {
        for (const socket of sockets) socket.receive(value.text);
      } else if(value.kind==="health-probe"&&Number.isSafeInteger(value.id)&&value.id>0&&Number.isSafeInteger(value.sourceVersion)&&value.sourceVersion>0){
        const ownedChannel=channel,id=value.id,sourceVersion=value.sourceVersion;
        // A separate fixed HEAD probe; never replace fetch/XHR or replay app requests.
        void window.fetch(${JSON.stringify(NATIVE_PREVIEW_HEALTH_PATH)},{method:"HEAD",credentials:"same-origin",cache:"no-store",redirect:"error",signal:AbortSignal.timeout(${timing.hmr.healthFetchMs})}).then(response=>response.status===204&&response.headers.get("X-ZoeBuild-Preview-Version")===String(sourceVersion)).catch(()=>false).then(ok=>{if(!retired&&channel===ownedChannel)ownedChannel.postMessage({kind:"health-result",id,sourceVersion,ok});});
      } else if(value.kind==="navigation-routes"&&Array.isArray(value.routes)&&value.routes.length<=512){
        knownPages=new Set(value.routes.filter(validRoute));
      } else if (value.kind==="navigation-command") {
        navigateDocument(value);
      } else if (value.kind==="retired") {
        retired=true;
        channelOpen=false;channelGeneration=0;
        channel.close();
      } else if (value.kind==="disconnect") {
        channelOpen=false;
        channelGeneration=0;
        // Transport retirement/recovery belongs to the trusted parent.
        // Emitting a synthetic close here starts Vite's SharedWorker ping
        // loop, which is forbidden in this deliberately opaque iframe.
        // Keep existing virtual sockets suspended until the parent either
        // reloads this authorized document or retires the iframe. Explicit
        // application close() still has ordinary WebSocket semantics.
      }
    };
    channel.start();
    channel.postMessage({kind:"bound",...(documentSourceVersion===null?{}:{sourceVersion:documentSourceVersion})});
    if(documentLoaded)channel.postMessage({kind:"document-loaded"});
    if(applicationHydrated)channel.postMessage({kind:"application-hydrated"});
    if(applicationInteractive)channel.postMessage({kind:"application-interactive"});
    reportNavigation(false,true);
  });
  let attempts=0;
  const announce=setInterval(function () {
    if (channel || ++attempts > 20) {clearInterval(announce);return;}
    window.parent.postMessage({kind:"zoebuild-hmr-iframe-ready",nonce},editorOrigin);
  },250);
  window.parent.postMessage({kind:"zoebuild-hmr-iframe-ready",nonce},editorOrigin);
})();`;

/** Fail closed rather than inserting after Vite's client has already loaded. */
export function injectNativeIframeHmrBootstrap(html: string, editorOrigin="https://build.invalid", sourceVersion?: number, badgeProjectId?: string): string {
  if (typeof html !== "string" || html.length > 6*1024*1024 || html.includes("__zoebuildHmrInstalled"))
    throw new Error("Unsafe HMR document.");
  const head=/<head(?:\s[^<>]*)?>/i.exec(html);
  if (!head || head.index === undefined) throw new Error("No safe HMR insertion point.");
  const offset=head.index+head[0].length;
  let editor:URL;try{editor=new URL(editorOrigin);}catch{throw new Error("Unsafe editor origin.");}
  if(editor.origin!==editorOrigin||editor.protocol!=="https:"||editor.pathname!=="/"||editor.search||editor.hash||editor.username||editor.password)
    throw new Error("Unsafe editor origin.");
  if(sourceVersion!==undefined && (!Number.isSafeInteger(sourceVersion)||sourceVersion<1))throw new Error("Invalid preview document revision.");
  const script=ZOEBUILD_IFRAME_HMR_SCRIPT.replace("const editorOrigin = null;","const editorOrigin = "+JSON.stringify(editorOrigin)+";");
  const stamped=sourceVersion===undefined?script:script.replace("const documentSourceVersion = null;","const documentSourceVersion = "+sourceVersion+";");
  const badge=badgeProjectId===undefined?"":zoeBuildSiteBadgeScript({mode:"preview",editorOrigin,projectId:badgeProjectId});
  return html.slice(0,offset)+"<script>"+stamped+"</script>"+badge+html.slice(offset);
}
