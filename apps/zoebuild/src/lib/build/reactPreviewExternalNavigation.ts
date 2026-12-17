import {CHECKOUT_REDEEM_PATH,NAVIGATION_TTL_MS,parseNavigationFrameMessage,publicNavigationDestination,type NavigationPurpose} from "./reactPreviewExternalNavigationProtocol";
/** The exact active iframe is the only sender. No additional sandbox permission or server-side URL fetch. */
export function attachPreviewExternalNavigation(input:Readonly<{origin:string;frame:()=>HTMLIFrameElement|null;window:Window}>){
 const host=input.window;
 type Pending={intent:string;purpose:NavigationPurpose;frame:Window;tab:Window;timer:ReturnType<typeof setTimeout>;controller:AbortController;redeeming:boolean};
 let pending:Pending|null=null;
 let authenticationReturn:{frame:Window;intent:string;expires:number}|null=null;
 const excluded=()=>[input.origin,host.location.origin];
 function reply(frame:Window,intent:string,kind:"reserved"|"opened"|"failed"|"authentication-return"){
  try{frame.postMessage({kind:"zoebuild-navigation-"+kind,intent},input.origin);}catch{/* retired frame */}
 }
 function isCurrent(frame:Window){const f=input.frame();return Boolean(f?.isConnected&&f.contentWindow===frame);}
 function finish(p:Pending,ok:boolean){
  if(pending!==p)return;pending=null;clearTimeout(p.timer);p.controller.abort();
  if(!ok)try{p.tab.close();}catch{/* already gone */}
  reply(p.frame,p.intent,ok?"opened":"failed");
 }
 function navigate(p:Pending,url:URL){
  if(pending!==p||p.tab.closed||!isCurrent(p.frame))throw Error();
  // Retain the blank window only as a navigation handle. Suppress referrer and reverse tabnabbing.
  const link=p.tab.document.createElement("a");link.href=url.href;link.target="_self";link.rel="noreferrer noopener";
  p.tab.document.body.append(link);link.click();
  if(p.purpose==="authentication")authenticationReturn={frame:p.frame,intent:p.intent,expires:Date.now()+15*60_000};
  finish(p,true);
 }
 async function redeem(p:Pending,ticket:string){
  try{
   const response=await host.fetch(CHECKOUT_REDEEM_PATH,{method:"POST",credentials:"same-origin",cache:"no-store",redirect:"error",headers:{"Content-Type":"application/json"},body:JSON.stringify({ticket,intent:p.intent,applicationOrigin:input.origin}),signal:p.controller.signal});
   if(!response.ok)throw Error();const value:unknown=await response.json();
   if(!value||typeof value!=="object"||Array.isArray(value))throw Error();
   const v=value as Record<string,unknown>;
   const url=v.ok===true?publicNavigationDestination(v.url,excluded()):null;
   if(!url||url.hash||url.pathname==="/")throw Error();
   navigate(p,url);
  }catch{finish(p,false);}
 }
 function reserve(child:Window,intent:string,purpose:NavigationPurpose):Pending|null{
  if(pending||!host.navigator.userActivation?.isActive||host.document.activeElement!==input.frame()){reply(child,intent,"failed");return null;}
  let tab:Window|null=null;
  try{
   tab=host.open("about:blank","_blank");if(!tab){reply(child,intent,"failed");return null;}
   tab.opener=null;tab.document.title="Opening link";tab.document.body.textContent="Opening…";
   const p:Pending={intent,purpose,frame:child,tab,controller:new AbortController(),redeeming:false,timer:setTimeout(()=>{if(pending===p)finish(p,false);},NAVIGATION_TTL_MS)};
   pending=p;return p;
  }catch{try{tab?.close();}catch{}reply(child,intent,"failed");return null;}
 }
 function accept(event:MessageEvent){
  const frame=input.frame(),child=frame?.contentWindow;
  if(!frame?.isConnected||!child||event.source!==child||event.origin!==input.origin)return;
  const value=parseNavigationFrameMessage(event.data);if(!value)return;
  if(value.kind==="zoebuild-navigation-open"){
   const url=publicNavigationDestination(value.url,excluded());
   if(!url){reply(child,value.intent,"failed");return;}
   const p=reserve(child,value.intent,"external");if(p)try{navigate(p,url);}catch{finish(p,false);}return;
  }
  if(value.kind==="zoebuild-navigation-reserve"){
   const p=reserve(child,value.intent,value.purpose);if(p)reply(child,p.intent,"reserved");return;
  }
  const p=pending;if(!p||p.intent!==value.intent||p.frame!==child)return;
  if(value.kind==="zoebuild-navigation-abort"){finish(p,false);return;}
  if(p.redeeming)return;
  if(value.kind==="zoebuild-navigation-checkout"&&p.purpose==="checkout"){p.redeeming=true;void redeem(p,value.ticket);return;}
  if(value.kind==="zoebuild-navigation-destination"&&p.purpose!=="checkout"){
   const url=publicNavigationDestination(value.url,excluded());
   if(!url){finish(p,false);return;}p.redeeming=true;try{navigate(p,url);}catch{finish(p,false);}
  }
 }
 const observedFrame=input.frame();
 const onLoad=()=>{authenticationReturn=null;if(pending)finish(pending,false);};
 // Focus is only a hint to re-read application-owned session state; never proof of authentication.
 const onFocus=()=>{const a=authenticationReturn;if(!a)return;if(Date.now()>=a.expires||!isCurrent(a.frame)){authenticationReturn=null;return;}reply(a.frame,a.intent,"authentication-return");};
 observedFrame?.addEventListener("load",onLoad);
 host.addEventListener("message",accept);host.addEventListener("focus",onFocus);
 return ()=>{observedFrame?.removeEventListener("load",onLoad);host.removeEventListener("message",accept);host.removeEventListener("focus",onFocus);authenticationReturn=null;if(pending)finish(pending,false);};
}
