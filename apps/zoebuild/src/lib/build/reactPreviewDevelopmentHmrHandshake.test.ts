import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createDevelopmentHmrIframeBridge, registerDevelopmentHmrDocument, subscribeDevelopmentNavigation, sendDevelopmentNavigation, type DevelopmentNavigationState } from "./reactPreviewDevelopmentHmrIframeBridge";
import { injectNativeIframeHmrBootstrap } from "./reactPreviewDevelopmentNativeIframeHmr";

const doc="https://p-me-ca978112ca.preview.test/";
const editor="https://build.example";
const connected=JSON.stringify({type:"connected"});
const update=JSON.stringify({type:"update",updates:[]});
type WireMessage={kind:string;text?:string;nonce?:string;generation?:number;route?:string;canGoBack?:boolean;canGoForward?:boolean;failed?:boolean};
type WireEvent={data:WireMessage;source?:unknown;origin?:string;ports?:FakePort[]};
class FakePort {
  peer:FakePort|null=null;
  closed=false;
  onmessage:((event:WireEvent)=>void)|null=null;
  constructor(private tasks:(()=>void)[]) {}
  start() {}
  close() {this.closed=true;}
  postMessage(data:WireMessage) {
    const peer=this.peer;
    if(!this.closed && peer) this.tasks.push(()=>{if(!peer.closed)peer.onmessage?.({data});});
  }
}
function harness(run:(f:ReturnType<typeof setup>)=>void|Promise<void>,versioned=false,navigation=false,canonicalRoot=false,admissionMode:"src"|"admission-post"|"unregistered-blank"="src") {
  const keys=["window","document","MessageChannel"] as const;
  const old=keys.map(key=>Object.getOwnPropertyDescriptor(globalThis,key));
  const f=setup(versioned,navigation,canonicalRoot,admissionMode);
  const cleanup=()=>{f.bridge.close();f.unregister();keys.forEach((key,i)=>{const value=old[i];if(value)Object.defineProperty(globalThis,key,value);else Reflect.deleteProperty(globalThis,key);});};
  try {const result=run(f);if(result)return result.finally(cleanup);cleanup();}catch(error){cleanup();throw error;}
}
function setup(versioned=false,navigation=false,canonicalRoot=false,admissionMode:"src"|"admission-post"|"unregistered-blank"="src") {
  const tasks:(()=>void)[]=[];
  const flush=()=>{let n=0;while(tasks.length){assert.ok(++n<1000);tasks.shift()!();}};
  let parentListener:((event:WireEvent)=>void)|null=null;
  let childListener:((event:WireEvent)=>void)|null=null;
  let nonce=0, bound=0, ready=0, failures=0, reloads=0;
  const connectionStates:string[]=[];
  const applicationStates:string[]=[];
  let revisionReady=true;
  let revision=9;
  let childLoad:(()=>void)|undefined;
  let childPort:FakePort|null=null;
  const healthRequests:Array<{path:string;method:string}>=[];
  let healthStatus=204;
  let websiteNavigate:(route:string)=>void=()=>undefined;
  let routerNotifications=0;
  const parent={postMessage(data:WireMessage){tasks.push(()=>parentListener?.({data,source:child,origin:new URL(doc).origin}));}};
  const child={postMessage(data:WireMessage,_origin:string,ports:FakePort[]){tasks.push(()=>childListener?.({data,source:parent,origin:editor,ports}));}};
  const parentWindow={location:{href:editor+"/editor"},addEventListener(_kind:string,fn:(event:WireEvent)=>void){parentListener=fn;},removeEventListener(){parentListener=null;}};
  let documentPath=doc;
  let blank=admissionMode!=="src";
  const frame={get src(){return blank?"":documentPath;},set src(value:string){assert.equal(new URL(value).origin,new URL(doc).origin);documentPath=value;blank=false;reloads++;},contentWindow:child,isConnected:true,getAttribute:(name:string)=>name==="sandbox"?"allow-scripts allow-same-origin allow-forms":name==="src"&&!blank?documentPath:null};
  const parentDocument={querySelectorAll(){return [frame];}};
  class FakeChannel {port1=new FakePort(tasks);port2=new FakePort(tasks);constructor(){this.port1.peer=this.port2;this.port2.peer=this.port1;childPort=this.port2;}}
  for(const [key,value] of Object.entries({window:parentWindow,document:parentDocument,MessageChannel:FakeChannel}))Object.defineProperty(globalThis,key,{value,writable:true,configurable:true});
  let unregister=registerDevelopmentHmrDocument(doc,documentPath,frame as unknown as HTMLIFrameElement,admissionMode==="admission-post"?"admission-post":"src");
  const bridge=createDevelopmentHmrIframeBridge({documentUrl:doc,onConnectionState:state=>connectionStates.push(state),onApplicationState:state=>applicationStates.push(state),onBound:()=>bound++,onClientReady:()=>ready++,onDeliveryFailure:()=>failures++,canDeliverFrames:()=>revisionReady,...(versioned?{getReadySourceVersion:()=>revisionReady?revision:null}:{})});
  function newDocument(sourceVersion=revision){
    childLoad=undefined;
    const listeners=new Map<string,(()=>void)[]>();
    const location=new URL(documentPath);
    let cursor=0;
    const entries=[{url:location.href,state:{__TSR_index:0}}];
    function event(name:string){for(const fn of listeners.get(name)??[])fn();}
    const history={get state(){return entries[cursor]!.state;},pushState(state:{__TSR_index:number},_unused:string,url:string){
      location.href=new URL(url,location.href).href;entries.splice(cursor+1);entries.push({url:location.href,state});cursor++;
    },replaceState(state:{__TSR_index:number},_unused:string,url:string){location.href=new URL(url,location.href).href;entries[cursor]={url:location.href,state};},
    back(){if(cursor>0){cursor--;location.href=entries[cursor]!.url;event("popstate");}},forward(){if(cursor<entries.length-1){cursor++;location.href=entries[cursor]!.url;event("popstate");}}};
    const win={parent,location,fetch:async(path:string,init:RequestInit)=>{healthRequests.push({path,method:init.method!});return {status:healthStatus,headers:{get:()=>String(sourceVersion)}};},WebSocket:class Native extends EventTarget {},...(navigation?{history,dispatchEvent(e:Event){event(e.type);return true;}}:{}),addEventListener(type:string,fn:(event:WireEvent)=>void){if(type==="load")childLoad=()=>fn({data:{kind:"load"}});else if(type==="message")childListener=fn;else {const list=listeners.get(type)??[];list.push(()=>fn({data:{kind:type}}));listeners.set(type,list);}}};
    const script=injectNativeIframeHmrBootstrap("<head></head>",editor,versioned?sourceVersion:undefined).split("<script>")[1]!.split("</script>")[0]!;
    runInNewContext(script,{window:win,AbortSignal,EventTarget,Event,MessageEvent,PopStateEvent:class extends Event {},DOMException,CloseEvent:class extends Event {},crypto:{getRandomValues(bytes:Uint8Array){bytes.fill(++nonce);return bytes;}},setTimeout(fn:()=>void){tasks.push(fn);return 1;},setInterval(){return 1;},clearInterval(){}});
    if(navigation){
      // Model TanStack's external-history notification: it wraps pushState
      // after the trusted bootstrap and notifies subscribers exactly once.
      const push=history.pushState;
      history.pushState=function(...args){push.apply(this,args);routerNotifications++;};
      listeners.set("popstate",[...(listeners.get("popstate")??[]),()=>routerNotifications++]);
      websiteNavigate=route=>history.pushState({__TSR_index:cursor+1},"",canonicalRoot&&route==="/"?doc.slice(0,-1):doc+route.slice(1));
    }
    return (oj=false)=>{
      const socket=Reflect.construct(win.WebSocket,oj?["wss://"+location.host+"/@oj-start/hmr?g=123&h=0"]:["ws://example.test/","vite-hmr"]) as EventTarget & {readyState:number;close():void};
      const events:string[]=[];
      socket.addEventListener("open",()=>events.push("open"));
      socket.addEventListener("message",event=>events.push(oj?(event as MessageEvent).data:JSON.parse((event as MessageEvent).data).type));
      socket.addEventListener("close",()=>events.push("close"));
      return {socket,events};
    };
  }
  return {bridge,flush,newDocument,documentPath:()=>documentPath,healthRequests,setHealthStatus:(status:number)=>{healthStatus=status;},connectionStates,applicationStates,websiteNavigate:(route:string)=>websiteNavigate(route),routerNotifications:()=>routerNotifications,unregister:()=>unregister(),navigate:(path:string)=>{unregister();documentPath=path;blank=false;unregister=registerDevelopmentHmrDocument(doc,path,frame as unknown as HTMLIFrameElement);},announce:(nonce:string)=>parent.postMessage({kind:"zoebuild-hmr-iframe-ready",nonce}),setRevisionReady:(value:boolean)=>{revisionReady=value;},setRevision:(value:number)=>{revision=value;},load:()=>childLoad?.(),sendFromIframe:(data:WireMessage)=>childPort?.postMessage(data),counts:()=>({bound,ready,failures,reloads})};
}

describe("Phase 4F5H10F virtual Vite socket handshake",()=>{
  it("delivers only encapsulated OJ frames after the authenticated handshake",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const client=f.newDocument()(true);f.flush();
    f.bridge.push(update);
    f.bridge.push(JSON.stringify({type:"custom",event:"zoebuild:oj",data:"reload"}));f.flush();
    assert.deepEqual(client.events,["open","reload"]);
  }));
  it("observes HTTP health independently of a live HMR socket without reloading or replaying mutations",()=>harness(async f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();f.load();f.flush();
    assert.equal(f.connectionStates.at(-1),"live");
    const first=f.bridge.probeHealth(9);assert.ok(first);assert.equal(f.bridge.probeHealth(9),null);f.flush();
    // The simulated fetch settles asynchronously before the queued port delivery.
    await new Promise<void>(resolve=>setImmediate(resolve));f.flush();assert.equal(await first,true);
    f.setHealthStatus(503);const second=f.bridge.probeHealth(9);assert.ok(second);f.flush();await new Promise<void>(resolve=>setImmediate(resolve));f.flush();assert.equal(await second,false);
    assert.equal(f.connectionStates.at(-1),"live");assert.equal(f.counts().reloads,0);
    assert.deepEqual(f.healthRequests,[{path:"/.well-known/zoebuild/health",method:"HEAD"},{path:"/.well-known/zoebuild/health",method:"HEAD"}]);
    const retired=f.bridge.probeHealth(9);assert.ok(retired);f.bridge.close();assert.equal(await retired,null);
  },true));

  it("reports hydration and trusted interaction as separate application states",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();
    f.sendFromIframe({kind:"application-interactive"});f.flush();
    assert.deepEqual(f.applicationStates,[]);
    f.sendFromIframe({kind:"application-hydrated"});f.flush();
    assert.deepEqual(f.applicationStates,["hydrated"]);
    f.sendFromIframe({kind:"application-interactive"});f.flush();
    assert.deepEqual(f.applicationStates,["hydrated","interactive"]);
    f.sendFromIframe({kind:"application-interactive"});f.flush();
    assert.deepEqual(f.applicationStates,["hydrated","interactive"]);
  },true));
  it("binds the exact form-navigated native iframe without a src attribute",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);const client=f.newDocument()();f.flush();
    assert.equal(f.counts().bound,1);f.load();f.flush();
    assert.equal(f.connectionStates.at(-1),"live");assert.deepEqual(client.events,["open","connected"]);
  },true,false,false,"admission-post"));
  it("rebinds the form-admitted iframe after the trusted editor reloads its exact document",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);const first=f.newDocument()();f.flush();f.load();f.flush();
    assert.equal(f.connectionStates.at(-1),"live");
    f.bridge.setConnected(false);f.bridge.setConnected(true);f.bridge.push(connected);f.flush();
    assert.equal(f.counts().reloads,1);
    const recovered=f.newDocument()();f.flush();f.load();f.flush();
    assert.equal(f.counts().bound,2);
    assert.equal(f.counts().failures,0);
    assert.equal(f.connectionStates.at(-1),"live");
    f.bridge.push(update);f.flush();
    assert.deepEqual(recovered.events,["open","connected","update"]);
    assert.ok(!first.events.includes("update"));
  },true,false,false,"admission-post"));
  it("rejects an ordinary blank iframe not registered for native admission",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();f.load();f.flush();
    assert.equal(f.counts().bound,0);assert.notEqual(f.connectionStates.at(-1),"live");
  },true,false,false,"unregistered-blank"));
  it("reports live only after the exact versioned document and Vite handshake, then clears on navigation and disconnect",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();
    assert.notEqual(f.connectionStates.at(-1),"live");
    f.load();f.flush();assert.equal(f.connectionStates.at(-1),"live");
    f.navigate(doc+"about");assert.equal(f.connectionStates.at(-1),"reconnecting");
    f.newDocument()();f.flush();assert.notEqual(f.connectionStates.at(-1),"live");
    f.load();f.flush();assert.equal(f.connectionStates.at(-1),"live");
    f.bridge.setConnected(false);assert.equal(f.connectionStates.at(-1),"reconnecting");
  },true));
  it("navigates on the existing document port, syncs website links and goes back and forward without reload",()=>harness(f=>{
    const states:(DevelopmentNavigationState|null)[]=[];
    const off=subscribeDevelopmentNavigation(doc,state=>states.push(state));
    try{
      f.bridge.setConnected(true);f.bridge.push(connected);const client=f.newDocument()();f.flush();
      assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/about"}),false);
      f.load();f.flush();assert.equal(states.at(-1)?.route,"/");
      assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/about"}),true);f.flush();
      assert.equal(states.at(-1)?.route,"/about");assert.equal(states.at(-1)?.canGoBack,true);
      assert.equal(f.routerNotifications(),1);
      f.websiteNavigate("/");f.flush();assert.equal(states.at(-1)?.route,"/");
      assert.equal(sendDevelopmentNavigation(doc,{action:"back"}),true);f.flush();
      assert.equal(states.at(-1)?.route,"/about");assert.equal(states.at(-1)?.canGoForward,true);
      assert.equal(sendDevelopmentNavigation(doc,{action:"forward"}),true);f.flush();assert.equal(states.at(-1)?.route,"/");
      f.bridge.push(update);f.flush();assert.deepEqual(client.events,["open","connected","update"]);
      assert.equal(f.counts().bound,1);assert.equal(f.counts().reloads,0);assert.equal(f.connectionStates.at(-1),"live");
    }finally{off();}
  },true,true));
  it("recovers the last verified page on a real transport gap",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();f.load();f.flush();
    assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/users/A%20B/orders/123?view=all#details"}),true);f.flush();
    f.bridge.setConnected(false);f.bridge.setConnected(true);f.bridge.push(connected);f.flush();
    assert.equal(f.documentPath(),doc+"users/A%20B/orders/123?view=all#details");assert.equal(f.counts().reloads,1);
    f.newDocument()();f.flush();f.load();f.flush();assert.equal(f.connectionStates.at(-1),"live");
  },true,true));
  it("initializes navigation after the registered root redirects to its slashless canonical URL",()=>harness(f=>{
    const states:(DevelopmentNavigationState|null)[]=[];
    const off=subscribeDevelopmentNavigation(doc,state=>states.push(state));
    try{
      f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();f.load();f.flush();
      assert.equal(f.connectionStates.at(-1),"live");assert.equal(states.at(-1)?.route,"/");
      assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/about"}),true);f.flush();
      assert.equal(states.at(-1)?.route,"/about");
      f.websiteNavigate("/");f.flush();assert.equal(states.at(-1)?.route,"/");
      assert.equal(sendDevelopmentNavigation(doc,{action:"back"}),true);f.flush();assert.equal(states.at(-1)?.route,"/about");
      assert.equal(sendDevelopmentNavigation(doc,{action:"forward"}),true);f.flush();assert.equal(states.at(-1)?.route,"/");
      assert.equal(f.counts().reloads,0);assert.equal(f.counts().bound,1);
    }finally{off();}
  },true,true,true));
  it("rejects unsafe navigation and fences commands on revision transition or retired port",()=>harness(f=>{
    const states:(DevelopmentNavigationState|null)[]=[];
    const off=subscribeDevelopmentNavigation(doc,state=>states.push(state));
    try{
      f.bridge.setConnected(true);f.bridge.push(connected);f.newDocument()();f.flush();f.load();f.flush();
      for(const route of ["//external.test","/../x","/a%2fb","https://external.test/","/api?token=x","/a\\b"])
        assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route}),false);
      f.sendFromIframe({kind:"navigation-state",route:"//external.test",canGoBack:true,canGoForward:true,failed:false});f.flush();assert.equal(states.at(-1)?.route,"/");
      f.setRevisionReady(false);f.bridge.flushReady();assert.equal(states.at(-1),null);
      assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/about"}),false);
      f.setRevisionReady(true);f.bridge.flushReady();f.bridge.setConnected(false);
      assert.equal(sendDevelopmentNavigation(doc,{action:"navigate",route:"/about"}),false);
      f.bridge.close();assert.equal(states.at(-1),null);assert.equal(f.counts().reloads,0);
    }finally{off();}
  },true,true));
  it("does not report live without a real connected frame or a current revision grant",()=>harness(f=>{
    f.bridge.setConnected(true);f.newDocument()();f.flush();f.load();f.flush();
    assert.notEqual(f.connectionStates.at(-1),"live");
    f.bridge.push(connected);f.flush();assert.equal(f.connectionStates.at(-1),"live");
    f.setRevisionReady(false);f.bridge.flushReady();assert.equal(f.connectionStates.at(-1),"reconnecting");
    f.setRevisionReady(true);f.bridge.flushReady();assert.equal(f.connectionStates.at(-1),"live");
  },true));
  it("does not lose early frames when the port opens before Vite constructs its socket",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);f.bridge.push(update);
    const create=f.newDocument();f.flush();
    assert.equal(f.counts().bound,1);assert.equal(f.counts().ready,0);
    const c=create();assert.equal(c.socket.readyState,0);f.flush();
    assert.deepEqual(c.events,["open","connected","update"]);
  }));
  it("holds frames when iframe binds before the real connection opens",()=>harness(f=>{
    f.bridge.push(connected);f.bridge.push(update);
    const create=f.newDocument();const c=create();f.flush();
    assert.deepEqual(c.events,[]);
    f.bridge.setConnected(true);f.flush();
    assert.deepEqual(c.events,["open","connected","update"]);
  }));
  it("replays the actual connected frame to a new document without a new Runner socket",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const first=f.newDocument()();f.flush();assert.deepEqual(first.events,["open","connected"]);
    const second=f.newDocument()();f.flush();
    assert.deepEqual(second.events,["open","connected"]);
    f.bridge.push(update);f.flush();assert.deepEqual(second.events,["open","connected","update"]);
    assert.deepEqual(first.events,["open","connected"]);
  }));
  it("binds the exact renderer-registered About document and preserves it during gap reload",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const old=f.newDocument()();f.flush();
    f.navigate(doc+"about");
    const about=f.newDocument()();f.flush();
    f.bridge.push(update);f.flush();
    assert.deepEqual(old.events,["open","connected"]);
    assert.deepEqual(about.events,["open","connected","update"]);
    f.bridge.setConnected(false);f.bridge.setConnected(true);f.bridge.push(connected);f.flush();
    assert.equal(f.counts().reloads,1);
  }));
  it("does not retire an acknowledged document for an unacknowledged stale nonce",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();
    f.announce("ff".repeat(16));f.flush();
    f.bridge.push(update);f.flush();
    assert.deepEqual(c.events,["open","connected","update"]);
    assert.equal(f.counts().bound,1);
  }));
  it("does not fabricate a connected frame or release updates before an actual one arrives",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(update);
    const c=f.newDocument()();f.flush();assert.deepEqual(c.events,["open"]);
    f.bridge.push(connected);f.flush();assert.deepEqual(c.events,["open","connected","update"]);
  }));
  it("does not duplicate a connected event on a healthy socket during rotation",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();f.bridge.setConnected(true);f.bridge.push(connected);f.bridge.push(update);f.flush();
    assert.deepEqual(c.events,["open","connected","update"]);
  }));
  it("suspends Vite on a real gap and reloads exactly once after the new handshake",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const old=f.newDocument()();f.flush();
    f.bridge.setConnected(false);f.flush();
    assert.deepEqual(old.events,["open","connected"]);
    assert.equal(f.counts().reloads,0);
    f.bridge.setConnected(true);f.flush();
    assert.equal(f.counts().reloads,0);
    f.bridge.push(connected);f.flush();
    assert.equal(f.counts().reloads,1);
    assert.deepEqual(old.events,["open","connected"]);
    const fresh=f.newDocument()();f.flush();
    assert.deepEqual(fresh.events,["open","connected"]);
    f.bridge.push(update);f.flush();
    assert.deepEqual(fresh.events,["open","connected","update"]);
    assert.equal(f.counts().reloads,1);
  }));
  it("ignores a stale client acknowledgement from the previous connection generation",()=>harness(f=>{
    f.bridge.setConnected(true);f.newDocument();f.flush();
    f.setRevisionReady(false);
    f.bridge.setConnected(false);f.bridge.setConnected(true);f.bridge.push(connected);f.bridge.push(update);
    f.sendFromIframe({kind:"client-ready",generation:1});f.flush();
    assert.equal(f.counts().ready,0);
    assert.equal(f.counts().reloads,0);
    f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    assert.equal(f.counts().reloads,1);
    const c=f.newDocument()();f.flush();assert.deepEqual(c.events,["open","connected"]);
  }));
  it("holds Vite updates until the editor confirms the renewed revision grant",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();
    assert.deepEqual(c.events,["open","connected"]);
    f.setRevisionReady(false);
    f.bridge.push(update);f.bridge.push(update);f.flush();
    f.bridge.flushReady();f.flush();
    assert.deepEqual(c.events,["open","connected"]);
    f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    assert.deepEqual(c.events,["open","connected","update","update"]);
    f.bridge.flushReady();f.flush();
    assert.deepEqual(c.events,["open","connected","update","update"]);
  }));
  it("waits for the precise revision grant after loss of fenced frames",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();
    f.setRevisionReady(false);f.bridge.push(update);f.flush();
    f.bridge.setConnected(false);f.bridge.setConnected(true);f.bridge.push(connected);f.flush();
    assert.equal(f.counts().reloads,0);
    f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    assert.equal(f.counts().reloads,1);
    assert.deepEqual(c.events,["open","connected"]);
    const fresh=f.newDocument()();f.flush();
    assert.deepEqual(fresh.events,["open","connected"]);
    assert.equal(f.counts().failures,0);
  }));
  it("does not emit an iframe close event when the parent retires the bridge",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();
    f.bridge.close();f.flush();
    assert.deepEqual(c.events,["open","connected"]);
    assert.equal(f.counts().reloads,0);
  }));
  it("still allows an explicit virtual socket close",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument()();f.flush();c.socket.close();f.flush();
    assert.deepEqual(c.events,["open","connected","close"]);
  }));
  it("fails explicitly rather than silently dropping frames on queue overflow",()=>harness(f=>{
    for(let n=0;n<17;n++)f.bridge.push(update);
    assert.equal(f.counts().failures,1);
    f.bridge.push(update);assert.equal(f.counts().failures,1);
  }));
});

describe("H10W2D versioned initial document recovery",()=>{
  it("holds edit frames during boot but allows the native connected handshake",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument(9)();f.flush();
    f.bridge.push(update);f.flush();
    assert.deepEqual(c.events,["open","connected"]);
    f.load();f.flush();
    assert.deepEqual(c.events,["open","connected","update"]);
    assert.equal(f.counts().reloads,0);
  },true));
  it("recovers a mixed boot only once the exact newer grant is ready",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument(9)();f.flush();
    f.setRevisionReady(false);f.setRevision(10);f.bridge.push(update);
    f.load();f.flush();assert.equal(f.counts().reloads,0);
    f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    assert.equal(f.counts().reloads,1);
    assert.deepEqual(c.events,["open","connected"]);
    const fresh=f.newDocument(10)();f.flush();f.load();f.flush();
    f.bridge.push(update);f.flush();assert.deepEqual(fresh.events,["open","connected","update"]);
    assert.equal(f.counts().reloads,1);
  },true));
  it("recovers when the old SSR document binds after a newer grant is ready",()=>harness(f=>{
    f.setRevision(10);f.bridge.setConnected(true);f.bridge.push(connected);
    f.navigate(doc+"about");f.newDocument(9)();f.flush();
    assert.equal(f.counts().reloads,1);
    const fresh=f.newDocument(10)();f.flush();f.load();f.flush();
    assert.deepEqual(fresh.events,["open","connected"]);
    assert.equal(f.counts().reloads,1);
  },true));
  it("preserves the same iframe and ordinary HMR for successive settled edits",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument(9)();f.flush();f.load();f.flush();
    for(const version of [10,11,12]){
      f.setRevisionReady(false);f.setRevision(version);f.bridge.push(update);f.flush();
      f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    }
    assert.deepEqual(c.events,["open","connected","update","update","update"]);
    assert.equal(f.counts().reloads,0);
  },true));
  it("retains a load signal that happens before the port is bound",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);
    const c=f.newDocument(9)();f.load();f.flush();
    f.bridge.push(update);f.flush();assert.deepEqual(c.events,["open","connected","update"]);
    assert.equal(f.counts().reloads,0);
  },true));
  it("does not reload for a temporary fence that returns to the same document revision",()=>harness(f=>{
    f.bridge.setConnected(true);f.bridge.push(connected);const c=f.newDocument(9)();f.flush();
    f.setRevisionReady(false);f.load();f.flush();
    f.setRevisionReady(true);f.bridge.flushReady();f.flush();
    assert.equal(f.counts().reloads,0);assert.deepEqual(c.events,["open","connected"]);
  },true));
});
