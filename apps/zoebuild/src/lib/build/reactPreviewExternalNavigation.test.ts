import {describe,it,expect,vi} from "vitest";
import {attachPreviewExternalNavigation} from "./reactPreviewExternalNavigation";
import {injectNativeIframeHmrBootstrap} from "./reactPreviewDevelopmentNativeIframeHmr";
import {runInNewContext} from "node:vm";
const origin="https://p-me-ca978112ca.preview.test",intent="a".repeat(32),ticket="pco1."+"b".repeat(80),url="https://shop.myshopify.com/checkouts/fixture?key=private";
const reserve={kind:"zoebuild-navigation-reserve",intent,purpose:"checkout"},complete={kind:"zoebuild-navigation-checkout",intent,ticket};
function setup(){
 const child={postMessage:vi.fn()};
 const handlers=new Map<string,(e:MessageEvent)=>void>();
 const frame={isConnected:true,contentWindow:child,addEventListener:vi.fn((_kind:string,_cb:()=>void)=>{}),removeEventListener:vi.fn()};
 const link={href:"",target:"",rel:"",click:vi.fn()};
 const tab={opener:{},closed:false,close:vi.fn(),document:{title:"",body:{textContent:"",append:vi.fn()},createElement:vi.fn(()=>link)}};
 const host={document:{activeElement:frame as unknown},location:{origin:"https://editor.test"},navigator:{userActivation:{isActive:true}},open:vi.fn(()=>tab as unknown as Window),fetch:vi.fn(async()=>Response.json({ok:true,url})),addEventListener:(k:string,h:(e:MessageEvent)=>void)=>handlers.set(k,h),removeEventListener:(k:string)=>handlers.delete(k)};
 const stop=attachPreviewExternalNavigation({origin,frame:()=>frame as unknown as HTMLIFrameElement,window:host as unknown as Window});
 const send=(data:unknown,o=origin,source:unknown=child)=>handlers.get("message")?.({data,origin:o,source} as MessageEvent);
 return {child,frame,link,tab,host,send,stop,handlers};
}
async function settled(){await new Promise(r=>setTimeout(r,0));}
describe("native checkout tab lifecycle",()=>{
 it("opens one tab on the original activated frame message before redeeming an authenticated receipt",async()=>{const x=setup();try{x.send(reserve);expect(x.host.open).toHaveBeenCalledTimes(1);expect(x.tab.opener).toBeNull();expect(x.child.postMessage).toHaveBeenCalledWith({kind:"zoebuild-navigation-reserved",intent},origin);expect(x.host.fetch).not.toHaveBeenCalled();x.send(complete);x.send(complete);await settled();expect(x.host.fetch).toHaveBeenCalledTimes(1);expect(x.link.href).toBe(url);expect(x.link.rel).toBe("noreferrer noopener");expect(x.link.click).toHaveBeenCalledTimes(1);expect(x.child.postMessage).toHaveBeenLastCalledWith({kind:"zoebuild-navigation-opened",intent},origin);expect(x.tab.close).not.toHaveBeenCalled();}finally{x.stop();}});
 it("rejects wrong origin/window, absent activation, raw destinations and unsolicited completions",()=>{const x=setup();try{x.send(reserve,"https://other.test");x.send(reserve,origin,{});x.send(complete);x.send({...reserve,url});x.host.navigator.userActivation.isActive=false;x.send(reserve);expect(x.host.open).not.toHaveBeenCalled();expect(x.host.fetch).not.toHaveBeenCalled();expect(x.child.postMessage).toHaveBeenCalledWith({kind:"zoebuild-navigation-failed",intent},origin);}finally{x.stop();}});
 it("closes the reserved tab when redemption is denied; never navigates or retries",async()=>{const x=setup();try{x.host.fetch.mockResolvedValueOnce(Response.json({ok:false},{status:403}));x.send(reserve);x.send(complete);await settled();expect(x.host.fetch).toHaveBeenCalledTimes(1);expect(x.tab.close).toHaveBeenCalledTimes(1);expect(x.link.click).not.toHaveBeenCalled();expect(x.child.postMessage).toHaveBeenLastCalledWith({kind:"zoebuild-navigation-failed",intent},origin);}finally{x.stop();}});
 it("does not send a reserved acknowledgement when the popup is blocked",()=>{const x=setup();try{x.host.open.mockReturnValueOnce(null as unknown as Window);x.send(reserve);expect(x.child.postMessage).toHaveBeenCalledTimes(1);expect(x.child.postMessage).toHaveBeenCalledWith({kind:"zoebuild-navigation-failed",intent},origin);expect(x.host.fetch).not.toHaveBeenCalled();}finally{x.stop();}});
 it("aborts and closes an unfinished reservation on preview reload or retirement",()=>{for(const reload of [false,true]){const x=setup();x.send(reserve);if(reload)x.frame.addEventListener.mock.calls.find(c=>c[0]==="load")?.[1]?.();else x.stop();expect(x.tab.close).toHaveBeenCalledTimes(1);expect(x.link.click).not.toHaveBeenCalled();x.stop();}});
 it("exposes an explicit iframe API without replacing native fetch or widening sandbox permissions",async()=>{
  const messages:unknown[][]=[],handlers:((e:unknown)=>void)[]=[];const parent={postMessage:(...args:unknown[])=>messages.push(args)};
  const nativeFetch=vi.fn(async()=>Response.json({ok:true,navigationTicket:ticket}));const w={parent,location:{pathname:"/"},navigator:{userActivation:{isActive:false}},fetch:nativeFetch,WebSocket:class {},addEventListener:(k:string,h:(e:unknown)=>void)=>{if(k==="message")handlers.push(h);}};
  const html=injectNativeIframeHmrBootstrap("<html><head></head><body></body></html>","https://editor.test");
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)![1],{window:w,crypto:{getRandomValues:(b:Uint8Array)=>b.fill(0xaa)},EventTarget,AbortController,setTimeout,clearTimeout,setInterval:()=>0,clearInterval:()=>{}});
  const api=(w as typeof w&{__ZOEBUILD_NAVIGATION__:{beginCheckout(id:string):Promise<void>}}).__ZOEBUILD_NAVIGATION__;
  await expect(api.beginCheckout("opaque")).rejects.toThrow("PREVIEW_EXTERNAL_NAVIGATION_UNAVAILABLE");expect(nativeFetch).not.toHaveBeenCalled();expect(w.fetch).toBe(nativeFetch);
  w.navigator.userActivation.isActive=true;messages.length=0;const p=api.beginCheckout("opaque");expect(messages).toEqual([[reserve,"https://editor.test"]]);expect(nativeFetch).not.toHaveBeenCalled();
  const dispatch=(kind:string,source:unknown=parent,o="https://editor.test")=>handlers.forEach(h=>h({source,origin:o,data:{kind,intent}}));
  dispatch("zoebuild-navigation-reserved",{});dispatch("zoebuild-navigation-reserved",parent,"https://evil.test");expect(nativeFetch).not.toHaveBeenCalled();
  dispatch("zoebuild-navigation-reserved");dispatch("zoebuild-navigation-reserved");await settled();expect(nativeFetch).toHaveBeenCalledTimes(1);expect(messages.at(-1)).toEqual([complete,"https://editor.test"]);dispatch("zoebuild-navigation-opened");await p;
 });
});

describe("shared external navigation",()=>{
 it("opens HTTPS destinations on one activated click, without checkout redemption",()=>{const x=setup();try{x.send({kind:"zoebuild-navigation-open",intent,url:"https://example.com/docs?q=1#start"});expect(x.host.open).toHaveBeenCalledTimes(1);expect(x.link.href).toBe("https://example.com/docs?q=1#start");expect(x.tab.opener).toBeNull();expect(x.host.fetch).not.toHaveBeenCalled();}finally{x.stop();}});
 it("does not let an unrelated activated editor control authorize a popup",()=>{const x=setup();try{x.host.document.activeElement={};x.send(reserve);x.send({kind:"zoebuild-navigation-open",intent,url:"https://example.com/"});expect(x.host.open).not.toHaveBeenCalled();}finally{x.stop();}});
 it("rejects unsafe or private literal destinations and editor or preview origins",()=>{const x=setup();try{for(const url of ["javascript:alert(1)","data:text/html,a","http://example.com","https://127.0.0.1/","https://[::1]/","https://x.localhost/","https://user@google.com/","https://example.com:8443/","https://editor.test/",origin,"https://p-other.preview.test/"])x.send({kind:"zoebuild-navigation-open",intent,url});expect(x.host.open).not.toHaveBeenCalled();}finally{x.stop();}});
 it("cannot replace a checkout receipt with a raw destination",()=>{const x=setup();try{x.send(reserve);x.send({kind:"zoebuild-navigation-destination",intent,url:"https://example.com/"});expect(x.link.click).not.toHaveBeenCalled();expect(x.host.fetch).not.toHaveBeenCalled();}finally{x.stop();}});
 it("reserves once for asynchronous OAuth, opens the destination, and signals focus as a hint only",()=>{const x=setup();try{x.send({kind:"zoebuild-navigation-reserve",intent,purpose:"authentication"});expect(x.host.open).toHaveBeenCalledTimes(1);x.send({kind:"zoebuild-navigation-destination",intent,url:"https://accounts.google.com/o/oauth2/v2/auth?state=fixture"});expect(x.link.href).toContain("accounts.google.com");expect(x.host.fetch).not.toHaveBeenCalled();x.handlers.get("focus")?.({} as MessageEvent);expect(x.child.postMessage).toHaveBeenLastCalledWith({kind:"zoebuild-navigation-authentication-return",intent},origin);}finally{x.stop();}});
});
