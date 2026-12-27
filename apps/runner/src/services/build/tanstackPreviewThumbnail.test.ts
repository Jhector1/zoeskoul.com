import { describe,expect,it,vi } from "vitest";
import { createHash } from "node:crypto";
import { THUMBNAIL_SECCOMP_PROFILE } from "./thumbnailSeccompProfile.js";
import { EventEmitter } from "node:events";
import { browserVerificationWindowMs } from "./tanstackBrowserVerificationPolicy.js";
const previewAuthority=vi.hoisted(()=>({assertDevelopmentReadOpen:vi.fn()}));
const rendererDocker=vi.hoisted(()=>({version:vi.fn(),getImage:vi.fn(),createContainer:vi.fn(),modem:{demuxStream:vi.fn()}}));
vi.mock("../docker/dockerClient.js",()=>({docker:rendererDocker}));
vi.mock("./sharedPreviewRegistry.js",()=>({sharedFullStackPreviews:previewAuthority}));
vi.mock("./tanstackPreviewDockerTransport.js",()=>({fetchTanstackHttpInsideSandbox:vi.fn()}));
import {ZOEBUILD_RENDERER_LIMITS as limits} from "@zoeskoul/build-executor-contracts";
import {decodedRelayBytes,parseCandidateBrowserMessage,parseThumbnailMessage,thumbnailContainerOptions,createThumbnailProtocol,verifyThumbnailRemoval,createCandidateBrowserProtocol,createCandidateBrowserReader,verifyTanstackWorkerBrowser,captureTanstackPreviewThumbnail} from "./tanstackPreviewThumbnail.js";

describe("private thumbnail worker boundary",()=>{
  it("requires an exact local image and a credential-free isolated worker",()=>{
    expect(()=>thumbnailContainerOptions("renderer:latest")).toThrow();
    const opts=thumbnailContainerOptions("sha256:"+"a".repeat(64));
    expect(opts.User).toBe("1000:1000");
    expect(opts.HostConfig).toMatchObject({NetworkMode:"none",ReadonlyRootfs:true,Privileged:false,CapDrop:["ALL"],SecurityOpt:["no-new-privileges",`seccomp=${THUMBNAIL_SECCOMP_PROFILE}`],AutoRemove:true});
    expect(opts.HostConfig).toMatchObject({Memory:1024*1024*1024,MemorySwap:1024*1024*1024,CpuPeriod:100000,CpuQuota:150000,PidsLimit:256,ShmSize:64*1024*1024});
    expect(opts.HostConfig).not.toHaveProperty("Binds");
    expect(opts.Env).toEqual(["HOME=/tmp","PYTHONUNBUFFERED=1","PYTHONDONTWRITEBYTECODE=1"]);
  });
  it("pins the exact sandbox profile from the successful VM fixture",()=>{
    expect(createHash("sha256").update(THUMBNAIL_SECCOMP_PROFILE).digest("hex")).toBe("2d5a038bdb9482390782c912233e30e80ebf3b7dd7bb37f25e1d3e1b283ba487");
    const profile=JSON.parse(THUMBNAIL_SECCOMP_PROFILE);
    expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
    const allowed=profile.syscalls.filter((r:{action:string})=>r.action==="SCMP_ACT_ALLOW").flatMap((r:{names:string[]})=>r.names);
    for(const name of ["socketcall","io_uring_setup","io_uring_enter","io_uring_register"])expect(allowed).not.toContain(name);
    expect(profile.syscalls).toContainEqual({names:["unshare"],action:"SCMP_ACT_ALLOW",args:[{index:0,value:0x0e020080,valueTwo:0,op:"SCMP_CMP_MASKED_EQ"}],includes:{arches:["amd64"]}});
  });
  it("accepts only bounded relative GET relay requests",()=>{
    expect(parseThumbnailMessage('{"kind":"get","accept":"*/*","path":""}')).toEqual({kind:"get",accept:"*/*",path:""});
    expect(parseThumbnailMessage('{"kind":"get","accept":"*/*","path":"src/main.tsx?t=1"}')).toEqual({kind:"get",accept:"*/*",path:"src/main.tsx?t=1"});
    for(const path of ["https://other.invalid/","/etc/passwd","../secret","%252e%252e/x","@fs/etc/passwd","api/secret","_serverFn/foo"]){
      expect(()=>parseThumbnailMessage(JSON.stringify({kind:"get",path,accept:"*/*"}))).toThrow();
    }
    expect(()=>parseThumbnailMessage('{"kind":"get","accept":"*/*","path":"","method":"POST"}')).toThrow();
    expect(parseThumbnailMessage('{"kind":"get","path":"src/styles.css","accept":"text/css"}')).toEqual({kind:"get",path:"src/styles.css",accept:"text/css"});
    for(const accept of ["text/html","text/css,*/*","text/css\r\nCookie: x",null,{}]){
      expect(()=>parseThumbnailMessage(JSON.stringify({kind:"get",path:"src/styles.css",accept}))).toThrow();
    }
    expect(()=>parseThumbnailMessage('{"kind":"get","path":"src/styles.css"}')).toThrow();
  });
  it("requires readiness before GET and accepts it only once",()=>{
    const protocol=createThumbnailProtocol();
    expect(()=>protocol('{"kind":"get","accept":"*/*","path":""}')).toThrow();
    expect(protocol('{"kind":"ready"}')).toEqual({kind:"ready"});
    expect(()=>protocol('{"kind":"ready"}')).toThrow();
    expect(protocol('{"kind":"get","accept":"*/*","path":""}')).toEqual({kind:"get",accept:"*/*",path:""});
    expect(protocol('{"kind":"failed"}')).toEqual({kind:"failed"});
    expect(()=>protocol('{"kind":"get","accept":"*/*","path":""}')).toThrow();
    expect(()=>parseThumbnailMessage('{"kind":"ready","extra":true}')).toThrow();
  });
  it("keeps the original request budget after the handshake",()=>{
    const protocol=createThumbnailProtocol();
    protocol('{"kind":"ready"}');
    for(let i=0;i<limits.maxRequests;i++)protocol('{"kind":"get","accept":"*/*","path":""}');
    expect(()=>protocol('{"kind":"get","accept":"*/*","path":""}')).toThrow();
  });
  it("accepts automatic cleanup only after exact absence is verified",async()=>{
    const inspect=vi.fn().mockRejectedValue({statusCode:404});
    const remove=vi.fn();
    await verifyThumbnailRemoval({inspect,remove});
    expect(inspect).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
  });
  it("waits through an AutoRemove conflict, then requires 404",async()=>{
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout","performance"]});
    try{
      const inspect=vi.fn().mockResolvedValue({});
      const remove=vi.fn().mockImplementation(async()=>{inspect.mockRejectedValue({statusCode:404});throw {statusCode:409};});
      const result=verifyThumbnailRemoval({inspect,remove});
      await vi.advanceTimersByTimeAsync(2500);
      await result;
      expect(remove).toHaveBeenCalledWith({force:true});
      expect(inspect.mock.calls.length).toBeGreaterThan(1);
    }finally{vi.useRealTimers();}
  });
  it("fails closed for unexpected cleanup errors",async()=>{
    const inspect=vi.fn().mockRejectedValue({statusCode:500});
    const remove=vi.fn();
    await expect(verifyThumbnailRemoval({inspect,remove})).rejects.toEqual({statusCode:500});
    expect(remove).not.toHaveBeenCalled();
  });
  it("rejects non-JPEG, malformed base64 and oversized worker outputs",()=>{
    const jpeg=Buffer.from([255,216,255,192,0,11,8,2,208,5,0,1,1,17,0,255,218,0,8,1,1,0,0,63,0,1,255,217]).toString("base64");
    const frame=JSON.stringify({kind:"jpeg",bodyBase64:jpeg});
    expect(parseThumbnailMessage(frame)).toEqual({kind:"jpeg",bodyBase64:jpeg});
    const protocol=createThumbnailProtocol();
    expect(()=>protocol(frame)).toThrow();
    protocol('{"kind":"ready"}');
    expect(()=>protocol(frame)).toThrow();
    protocol('{"kind":"get","accept":"*/*","path":""}');
    expect(protocol(frame)).toEqual({kind:"jpeg",bodyBase64:jpeg});
    expect(()=>protocol(frame)).toThrow();
    for(const bodyBase64 of ["PGh0bWw+","!!!!", "A".repeat(800000)])expect(()=>parseThumbnailMessage(JSON.stringify({kind:"jpeg",bodyBase64}))).toThrow();
  });
});


describe("isolated candidate browser protocol",()=>{
  it("only accepts closed verification messages after readiness and a GET",()=>{
    const protocol=createCandidateBrowserProtocol();
    expect(()=>protocol('{"kind":"verified"}')).toThrow();
    protocol('{"kind":"ready"}');
    expect(()=>protocol('{"kind":"verified"}')).toThrow();
    protocol('{"kind":"get","path":"","accept":"*/*"}');
    expect(()=>protocol('{"kind":"verification-rejected","code":"BROWSER_PAGE_EXCEPTION","message":"private"}')).toThrow();
    expect(protocol('{"kind":"verification-rejected","code":"BROWSER_PAGE_EXCEPTION"}')).toEqual({kind:"verification-rejected",code:"BROWSER_PAGE_EXCEPTION"});
    expect(()=>protocol('{"kind":"verified"}')).toThrow();
    const thumbnail=createThumbnailProtocol();
    thumbnail('{"kind":"ready"}');
    expect(()=>thumbnail('{"kind":"verified"}')).toThrow();
  });
  it("rejects renderer attempts to impersonate host failure classifications",()=>{
    for(const code of ["BROWSER_RENDERER_BUSY","BROWSER_RENDERER_UNAVAILABLE","BROWSER_VERIFICATION_DEADLINE"]){
      const protocol=createCandidateBrowserProtocol();protocol('{"kind":"ready"}');protocol('{"kind":"get","path":"","accept":"*/*"}');
      expect(()=>protocol(JSON.stringify({kind:"verification-rejected",code}))).toThrow();
    }
  });
  it("accepts bounded resource failure codes without leaking URLs or treating them as success",()=>{
    for(const code of ["BROWSER_EXTERNAL_RESOURCE_BLOCKED","BROWSER_REQUEST_POLICY_BLOCKED","BROWSER_POLICY_NAVIGATION","BROWSER_POLICY_METHOD","BROWSER_POLICY_ENDPOINT","BROWSER_POLICY_REQUEST_SHAPE","BROWSER_RESOURCE_UNAVAILABLE","BROWSER_RESOURCE_CONTENT_TYPE","BROWSER_RELAY_FAILURE","BROWSER_WEBSOCKET_BLOCKED","BROWSER_NAVIGATION_UNVERIFIED","BROWSER_DOCUMENT_INCOMPLETE"]){
      const protocol=createCandidateBrowserProtocol();protocol('{"kind":"ready"}');protocol('{"kind":"get","path":"","accept":"*/*"}');
      expect(()=>protocol(JSON.stringify({kind:"verification-rejected",code,url:"https://private.invalid"}))).toThrow();
      expect(protocol(JSON.stringify({kind:"verification-rejected",code}))).toEqual({kind:"verification-rejected",code});
    }
  });
  const js=Buffer.from("export {};").toString("base64");
  const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:10,
    files:[{path:"client/assets/app.js",encoding:"base64",data:js}]} as const;
  const reply=(bodyBase64:string,contentType:string)=>({status:200,headers:{"content-type":contentType},bodyBase64});
  it("serves only root and exact client artifact bytes and requires actual script delivery",async()=>{
    const get=vi.fn(async(path:string)=>path==="/"?reply(Buffer.from("<html/>").toString("base64"),"text/html"):reply(js,"text/javascript"));
    const reader=createCandidateBrowserReader(artifact,get);
    await reader.read("","*/*");
    expect(()=>reader.verifyTerminal({kind:"verified"})).toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_PAGE_EXCEPTION"})).toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_HYDRATION_MISMATCH"})).toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_EXTERNAL_RESOURCE_BLOCKED"})).not.toThrow();
    await reader.read("assets/app.js","*/*");
    expect(()=>reader.verifyTerminal({kind:"verified"})).not.toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_HYDRATION_MISMATCH"})).not.toThrow();
    expect(get.mock.calls.map(call=>call[0])).toEqual(["/","/assets/app.js"]);
    await expect(reader.read("api/health","*/*")).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(2);
    expect(reader.failureCode()).toBe("BROWSER_POLICY_ENDPOINT");
    expect(()=>reader.verifyTerminal({kind:"verified"})).toThrow();
  });
  it("refuses arbitrary paths, query strings and corrupted artifact bytes",async()=>{
    const get=vi.fn(async()=>reply("wrong","text/javascript"));
    for(const path of ["../secret","_serverFn/private","assets/app.js?x=1","https://external.invalid/"]){
      const reader=createCandidateBrowserReader(artifact,get);
      await expect(reader.read(path,"*/*")).rejects.toThrow();
    }
    expect(get).not.toHaveBeenCalled();
    const missing=createCandidateBrowserReader(artifact,get);
    await expect(missing.read("images/missing.webp","*/*")).rejects.toThrow();
    expect(missing.failureCode()).toBe("BROWSER_RESOURCE_UNAVAILABLE");
    const corrupted=createCandidateBrowserReader(artifact,get);
    await expect(corrupted.read("assets/app.js","*/*")).rejects.toThrow();
    expect(corrupted.failureCode()).toBe("BROWSER_RELAY_FAILURE");
  });
  it("admits only declared document paths and binds the functional terminal to the plan",async()=>{
    const checks=[{op:"navigate",path:"/checkout"},{op:"assert-text",text:"Ready"}] as const;
    const get=vi.fn(async(path:string)=>path==="/assets/app.js"?reply(js,"text/javascript"):reply(Buffer.from("<html/>").toString("base64"),"text/html"));
    const reader=createCandidateBrowserReader(artifact,get,checks);
    await reader.read("","*/*");await reader.read("assets/app.js","*/*");await reader.read("checkout","*/*");
    expect(get.mock.calls.at(-1)).toEqual(["/checkout","text/html"]);
    expect(()=>reader.verifyTerminal({kind:"verified"})).toThrow();
    expect(()=>reader.verifyTerminal({kind:"verified",functionalSteps:1})).toThrow();
    expect(()=>reader.verifyTerminal({kind:"verified",functionalSteps:2})).not.toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:1})).not.toThrow();
    expect(()=>reader.verifyTerminal({kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:2})).toThrow();
    await expect(reader.read("unplanned","*/*")).rejects.toThrow();
    expect(get).toHaveBeenCalledTimes(3);
  });
  it("accepts only closed and bounded functional result messages",()=>{
    const accept=(terminal:unknown)=>{const p=createCandidateBrowserProtocol();p('{"kind":"ready"}');p('{"kind":"get","path":"","accept":"*/*"}');return p(JSON.stringify(terminal));};
    expect(accept({kind:"verified",functionalSteps:3})).toEqual({kind:"verified",functionalSteps:3});
    expect(accept({kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:0})).toMatchObject({functionalStep:0});
    for(const msg of [{kind:"verified",functionalSteps:0},{kind:"verified",functionalSteps:17},{kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED"},{kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:-1},{kind:"verification-rejected",code:"BROWSER_PAGE_EXCEPTION",functionalStep:1},{kind:"verified",functionalSteps:2,text:"private"}])
      expect(()=>accept(msg)).toThrow();
  });
});

it("rejects the retired data transport in both renderer modes",()=>{
 for(const msg of [{kind:"data",body:"{}"},{kind:"data-assert",index:0,final:false}]){
  expect(()=>parseThumbnailMessage(JSON.stringify(msg))).toThrow();
  const p=createCandidateBrowserProtocol();p('{"kind":"ready"}');expect(()=>p(JSON.stringify(msg))).toThrow();
 }
});

it("accepts bounded browser failure observations but denies extra cookie data",()=>{
 const observation={route:"/",cookieCount:0,pendingRpc:0,rpcResponses:2,postSuccess:1,postFailure:0,lastRpcStatus:200};
 const terminal={kind:"verification-rejected",code:"BROWSER_FUNCTIONAL_STEP_FAILED",functionalStep:2,observation};
 expect(parseCandidateBrowserMessage(JSON.stringify(terminal))).toEqual(terminal);
 expect(()=>parseCandidateBrowserMessage(JSON.stringify({...terminal,observation:{...observation,cookie:"secret"}}))).toThrow();
});


describe("canonical interactive debug renderer protocol",()=>{
  const checks=[{op:"navigate",path:"/purchasing"},{op:"assert-text",text:"Authenticated"}] as const;
  const state={route:"/",cookieCount:0,pendingRpc:0,rpcResponses:0,postSuccess:0,postFailure:0,lastRpcStatus:0};
  const observation=(sequence=0,extra:Record<string,unknown>={})=>JSON.stringify({kind:"debug-observation",sequence,outcome:sequence===0?"ready":"ok",state,diagnostics:[],text:"Synthetic",accessibility:"button Create account",jpeg:null,viewport:{width:1280,height:720},...extra});
  it("accepts only scoped commands and refuses executable or external input",async()=>{
    const {parseBrowserDebugCommand}=await import("./tanstackPreviewThumbnail.js");
    expect(parseBrowserDebugCommand({op:"navigate",path:"/purchasing"},checks)).toEqual(checks[0]);
    expect(parseBrowserDebugCommand({op:"resize",width:390,height:844},checks)).toEqual({op:"resize",width:390,height:844});
    for(const command of [{op:"navigate",path:"/other"},{op:"navigate",path:"https://outside.invalid"},{op:"evaluate",script:"1"},{op:"press",key:"Control+L"},{op:"wait",ms:2001}])
      expect(()=>parseBrowserDebugCommand(command,checks)).toThrow();
  });
  it("retains a single context command sequence and cannot return verification",async()=>{
    const {createDebugCandidateBrowserProtocol}=await import("./tanstackPreviewThumbnail.js");
    const p=createDebugCandidateBrowserProtocol();
    expect(()=>p.command({op:"snapshot"})).toThrow();
    p.accept('{"kind":"ready"}');
    expect(()=>p.accept(observation())).toThrow();
    p.accept('{"kind":"get","path":"","accept":"*/*"}');
    expect(p.accept(observation())).toMatchObject({kind:"debug-observation",sequence:0});
    expect(()=>p.accept(observation())).toThrow();
    expect(p.command({op:"resize",width:390,height:844})).toMatchObject({kind:"debug-command",sequence:0});
    expect(()=>p.accept(observation(0))).toThrow();
    expect(()=>p.accept(observation(1))).toThrow();
    p.accept(observation(1,{viewport:{width:390,height:844}}));
    expect(p.command({op:"close"})).toMatchObject({sequence:1});
    expect(()=>p.accept('{"kind":"verified"}')).toThrow();
    expect(p.accept('{"kind":"debug-closed","sequence":1}')).toMatchObject({kind:"debug-closed"});
    expect(()=>p.command({op:"snapshot"})).toThrow();
    const verifier=createCandidateBrowserProtocol();verifier('{"kind":"ready"}');
    expect(()=>verifier(observation())).toThrow();
  });
  it("validates dynamic JPEG dimensions without weakening thumbnail dimensions",async()=>{
    const {parseBrowserDebugMessage}=await import("./tanstackPreviewThumbnail.js");
    // Minimal structurally valid JPEG marker sequence; no full image decoder is claimed.
    const jpeg=Buffer.from([255,216,255,192,0,8,8,3,76,1,134,1,255,218,0,2,1,255,217]);
    const encoded=jpeg.toString("base64");
    expect(parseBrowserDebugMessage(JSON.parse(observation(1,{viewport:{width:390,height:844},jpeg:encoded})))).toMatchObject({jpeg:encoded});
    expect(()=>parseBrowserDebugMessage(JSON.parse(observation(1,{jpeg:encoded})))).toThrow();
    expect(()=>parseThumbnailMessage(JSON.stringify({kind:"jpeg",bodyBase64:encoded}))).toThrow();
    expect(()=>parseBrowserDebugMessage(JSON.parse(observation(1,{state:{...state,cookie:"private"}})))).toThrow();
  });
});

it("binds source-free renderer activity to actual plan indices",async()=>{
  const {browserProgressMarker}=await import("./tanstackPreviewThumbnail.js");
  const checks=[{op:"fill",label:"Password",value:"synthetic-secret"},{op:"assert-route",path:"/"}] as const;
  expect(browserProgressMarker("ZOE_BROWSER_STEP=0:running",checks)).toEqual({index:0,operation:"fill",state:"running"});
  expect(browserProgressMarker("ZOE_BROWSER_STEP=1:completed",checks)).toEqual({index:1,operation:"assert-route",state:"completed"});
  for(const line of ["ZOE_BROWSER_STEP=2:running","ZOE_BROWSER_STEP=00:running","ZOE_BROWSER_STEP=0:running:secret","ZOE_BROWSER_STEP=0:passed","application log"]){expect(browserProgressMarker(line,checks)).toBeNull();}
});

it("classifies denied publication-smoke POST and unplanned GET without calling the runtime",async()=>{
 const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:0,files:[]} as const;
 const get=vi.fn(); const stateful=vi.fn();
 const checks=[{op:"navigate",path:"/"},{op:"assert-route",path:"/"}] as const;
 const frame={kind:"browser-request",accept:"*/*",cookie:"",bodyBase64:"",contentType:"",method:"GET",path:"login"} as const;
 const reader=createCandidateBrowserReader(artifact,get,checks,stateful,undefined,true);
 await expect(reader.statefulRead(frame)).rejects.toThrow();
 expect(reader.failureCode()).toBe("BROWSER_POLICY_NAVIGATION");
 const fresh=createCandidateBrowserReader(artifact,get,checks,stateful,undefined,true);
 await expect(fresh.statefulRead({...frame,path:"_serverFn/"+"a".repeat(64),method:"POST",contentType:"application/json",bodyBase64:Buffer.from("{}").toString("base64")})).rejects.toThrow();
 expect(fresh.failureCode()).toBe("BROWSER_POLICY_METHOD");
 expect(stateful).not.toHaveBeenCalled();expect(get).not.toHaveBeenCalled();
});

it("requires real authorized commerce response before a candidate browser receipt",async()=>{
 const js=Buffer.from("export {};").toString("base64");
 const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:10,files:[{path:"client/assets/app.js",encoding:"base64",data:js}]} as const;
 const get=vi.fn(async(path:string)=>({status:200,headers:{"content-type":path==="/"?"text/html":"text/javascript"},bodyBase64:path==="/"?Buffer.from("<html/>").toString("base64"):js}));
 const frame={kind:"commerce-read",bodyBase64:Buffer.from('{"method":"products.list","input":{}}').toString("base64")} as const;
 const commerce=vi.fn(async()=>({status:200 as const,contentType:"application/json",bodyBase64:Buffer.from('{"ok":true,"result":[]}').toString("base64")}));
 const reader=createCandidateBrowserReader(artifact,get,undefined,undefined,commerce);
 await reader.read("","*/*");await reader.read("assets/app.js","*/*");
 expect(()=>reader.verifyTerminal({kind:"verified"})).toThrow();
 await reader.commerceRead(frame);expect(()=>reader.verifyTerminal({kind:"verified"})).not.toThrow();
 expect(commerce).toHaveBeenCalledTimes(1);
 const denied=createCandidateBrowserReader(artifact,get);await denied.read("","*/*");await expect(denied.commerceRead(frame)).rejects.toThrow();
 expect(denied.failureCode()).toBe("BROWSER_REQUEST_POLICY_BLOCKED");
});


describe("candidate renderer policy failure propagation",()=>{
  it.each(["_serverFn/"+"a".repeat(64)+"?payload=private-fixture", "api/health", "%5FserverFn/"+"b".repeat(64)])("refuses forbidden GET without reporting renderer unavailability: %s",async(path)=>{
    const image="sha256:"+"a".repeat(64);
    const arch=Object.getOwnPropertyDescriptor(process,"arch")!;
    Object.defineProperty(process,"arch",{...arch,value:"x64"});
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    vi.stubEnv("ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","true");
    vi.stubEnv("ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID",image);
    const log=vi.spyOn(console,"info").mockImplementation(()=>{});
    try{
      const js=Buffer.from("export {};").toString("base64");
      const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"c".repeat(64),totalBytes:10,files:[{path:"client/assets/app.js",encoding:"base64",data:js}]} as const;
      const get=vi.fn(async(route:string)=>({status:200,headers:{"content-type":route==="/"?"text/html":"text/javascript"},bodyBase64:route==="/"?Buffer.from("<html/>").toString("base64"):js}));
      const frames=[{kind:"ready"},{kind:"get",path:"",accept:"*/*"},{kind:"get",path:"assets/app.js",accept:"*/*"},{kind:"get",path,accept:"*/*"}];
      let stdout:NodeJS.WritableStream;
      const emitNext=()=>{const frame=frames.shift();if(frame)stdout.write(Buffer.from(JSON.stringify(frame)+"\n"));};
      const channel=Object.assign(new EventEmitter(),{
        write:vi.fn((_value:string,callback?: (error?:Error|null)=>void)=>{callback?.(null);setImmediate(emitNext);return true;}),
        destroy:vi.fn(()=>{}),
      });
      const container={id:"synthetic-renderer",attach:vi.fn(async()=>channel),start:vi.fn(async()=>{setImmediate(emitNext);}),inspect:vi.fn(async()=>{throw {statusCode:404};}),remove:vi.fn()};
      rendererDocker.version.mockResolvedValue({Version:"29.5.3",Arch:"amd64"});
      rendererDocker.getImage.mockReturnValue({inspect:async()=>({Id:image,Config:{Labels:{"com.zoeskoul.thumbnail-renderer.version":"17"}}})});
      rendererDocker.createContainer.mockResolvedValue(container);
      rendererDocker.modem.demuxStream.mockImplementation((_channel:unknown,out:NodeJS.WritableStream)=>{stdout=out;});
      const created=vi.fn(async(_id:string)=>{}),removed=vi.fn(async()=>{});
      const result=await verifyTanstackWorkerBrowser({artifact,get,windowMs:browserVerificationWindowMs(0),onContainerCreated:created,onContainerRemoved:removed});
      expect(result).toEqual({kind:"verification-rejected",code:"BROWSER_POLICY_ENDPOINT"});
      expect(get.mock.calls.map(call=>call[0])).toEqual(["/","/assets/app.js"]);
      expect(channel.write).toHaveBeenCalledTimes(3); // handshake and two allowed reads, no forbidden reply
      expect(channel.destroy).toHaveBeenCalledOnce();
      expect(container.inspect).toHaveBeenCalledOnce();
      expect(removed).toHaveBeenCalledOnce();
      expect(created).toHaveBeenCalledWith("synthetic-renderer");
      expect(log).toHaveBeenCalledWith("[ZOE-RENDERER-HOST]",expect.objectContaining({mode:"verification",stage:"renderer-protocol",code:"BROWSER_POLICY_ENDPOINT",dockerStatus:null,protocolFailure:"message-validation",completedReads:2}));
      expect(JSON.stringify(log.mock.calls)).not.toContain(path);
    }finally{
      log.mockRestore();vi.unstubAllEnvs();Object.defineProperty(process,"arch",arch);
    }
  });
  it("retains denial of malformed frames and host-impersonation",()=>{
    const protocol=createCandidateBrowserProtocol();protocol('{"kind":"ready"}');protocol('{"kind":"get","path":"","accept":"*/*"}');
    expect(()=>protocol('{"kind":"get","path":"../private","accept":"*/*"}')).toThrow();
    expect(()=>protocol('{"kind":"verification-rejected","code":"BROWSER_RENDERER_UNAVAILABLE"}')).toThrow();
    expect(()=>protocol('{"kind":"get","path":"api/private","accept":"*/*"}')).toThrow();
  });
});


describe("thumbnail-only host failure diagnostics",()=>{
  const identity={ownerKey:"u:"+"a".repeat(64),buildProjectId:"project_test",previewId:"preview_11111111-1111-4111-8111-111111111111",sourceVersion:1};
  it("classifies denied preview access without exposing owner or source data",async()=>{
    previewAuthority.assertDevelopmentReadOpen.mockImplementationOnce(()=>{throw Error("private fixture denial");});
    const log=vi.spyOn(console,"info").mockImplementation(()=>{});
    try{
      await expect(captureTanstackPreviewThumbnail(identity)).rejects.toThrow();
      expect(log).toHaveBeenCalledWith("[ZOE-RENDERER-HOST]",{mode:"thumbnail",stage:"preview-authority",code:"BROWSER_RENDERER_UNAVAILABLE"});
      expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture denial");
      expect(JSON.stringify(log.mock.calls)).not.toContain(identity.ownerKey);
    }finally{log.mockRestore();}
  });
  it.each(["renderer-rejected","preview-read"] as const)("classifies %s and retains only the last allowlisted renderer phase",async(protocolFailure)=>{
    const image="sha256:"+"a".repeat(64);
    const arch=Object.getOwnPropertyDescriptor(process,"arch")!;
    Object.defineProperty(process,"arch",{...arch,value:"x64"});
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    vi.stubEnv("ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","true");
    vi.stubEnv("ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID",image);
    const log=vi.spyOn(console,"info").mockImplementation(()=>{});
    try{
      previewAuthority.assertDevelopmentReadOpen.mockReturnValueOnce({containerId:"preview",identity:{fingerprint:"fixture"}});
      if(protocolFailure==="preview-read")previewAuthority.assertDevelopmentReadOpen.mockImplementationOnce(()=>{throw Error("private fixture read denied");});
      let stdout:NodeJS.WritableStream,stderr:NodeJS.WritableStream;
      const channel=Object.assign(new EventEmitter(),{write:vi.fn(()=>{
        if(protocolFailure==="preview-read")setImmediate(()=>stdout.write(Buffer.from('{"kind":"get","path":"","accept":"*/*"}\n')));
        return true;
      }),destroy:vi.fn()});
      const container={id:"synthetic-thumbnail",attach:vi.fn(async()=>channel),start:vi.fn(async()=>{
        setImmediate(()=>{
          stderr.write(Buffer.from("ZOE_FIXTURE_STAGE=navigation_start\nZOE_FIXTURE_STAGE=thumbnail_failure_BROWSER_RESOURCE_UNAVAILABLE\nZOE_FIXTURE_STAGE=thumbnail_failure_private fixture payload\nZOE_FIXTURE_STAGE=thumbnail_exception_private fixture payload\nZOE_FIXTURE_STAGE=thumbnail_exception_module-load\nZOE_FIXTURE_STAGE=thumbnail_exception_other\nZOE_FIXTURE_STAGE=renderer_failed\n"));
          stdout.write(Buffer.from(protocolFailure==="preview-read"?'{"kind":"ready"}\n':'{"kind":"failed"}\n'));
        });
      }),inspect:vi.fn(async()=>{throw {statusCode:404};}),remove:vi.fn()};
      rendererDocker.version.mockResolvedValue({Version:"29.5.3",Arch:"amd64"});
      rendererDocker.getImage.mockReturnValue({inspect:async()=>({Id:image,Config:{Labels:{"com.zoeskoul.thumbnail-renderer.version":"17"}}})});
      rendererDocker.createContainer.mockResolvedValue(container);
      rendererDocker.modem.demuxStream.mockImplementation((_channel:unknown,out:NodeJS.WritableStream,err:NodeJS.WritableStream)=>{stdout=out;stderr=err;});
      await expect(captureTanstackPreviewThumbnail(identity)).rejects.toThrow();
      expect(log).toHaveBeenCalledWith("[ZOE-RENDERER-HOST]",expect.objectContaining({mode:"thumbnail",stage:"renderer-protocol",code:"BROWSER_RENDERER_UNAVAILABLE",dockerStatus:null,lastPhase:"navigation_start",protocolFailure,completedReads:0,thumbnailFailure:"BROWSER_RESOURCE_UNAVAILABLE",thumbnailException:"module-load"}));
      expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture payload");
      expect(JSON.stringify(log.mock.calls)).not.toContain("private fixture read denied");
      expect(container.inspect).toHaveBeenCalledOnce();
    }finally{log.mockRestore();vi.unstubAllEnvs();Object.defineProperty(process,"arch",arch);}
  });
});


describe("canonical renderer transfer budget",()=>{
  it("counts decoded bytes including padded boundary frames without a second buffer",()=>{
    for(const n of [0,1,2,3,limits.responseBodyBytes-1,limits.responseBodyBytes]){
      expect(decodedRelayBytes(Buffer.alloc(n).toString("base64"))).toBe(n);
    }
    expect(()=>decodedRelayBytes("abc")).toThrow();
  });
  it.each([false,true])("uses the canonical cumulative budget (overflow=%s) while retaining bounded frames",async(overflow)=>{
    const image="sha256:"+"a".repeat(64);
    const arch=Object.getOwnPropertyDescriptor(process,"arch")!;
    Object.defineProperty(process,"arch",{...arch,value:"x64"});
    vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");
    vi.stubEnv("ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","true");
    vi.stubEnv("ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID",image);
    const log=vi.spyOn(console,"info").mockImplementation(()=>{});
    try{
      const js=Buffer.from("export {};").toString("base64"),html=Buffer.from("<html/>").toString("base64");
      const bytes=Math.floor(limits.responseBodyBytes*5/6),data=Buffer.alloc(bytes,1).toString("base64");
      const count=overflow?Math.floor(limits.verificationRelayBytes/bytes)+1:Math.floor(limits.verificationRelayBytes/bytes)-1;
      // Repeated reads deliberately exhaust the relay budget without making the
      // underlying artifact exceed its own admission quota.
      const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:bytes+10,files:[{path:"client/app.js",encoding:"base64",data:js},{path:"client/image.png",encoding:"base64",data}]} as const;
      const get=async(route:string)=>({status:200,headers:{"content-type":route==="/"?"text/html":route==="/app.js"?"text/javascript":"image/png"},bodyBase64:route==="/"?html:route==="/app.js"?js:data});
      const frames=[{kind:"ready"},{kind:"get",path:"",accept:"*/*"},{kind:"get",path:"app.js",accept:"*/*"},...Array.from({length:count},()=>({kind:"get",path:"image.png",accept:"*/*"})),{kind:"verified"}];
      let stdout:NodeJS.WritableStream;
      const emitNext=()=>{const frame=frames.shift();if(frame)stdout.write(Buffer.from(JSON.stringify(frame)+"\n"));};
      let maxFrame=0;
      const channel=Object.assign(new EventEmitter(),{write:(value:string,callback?:(error?:Error|null)=>void)=>{maxFrame=Math.max(maxFrame,Buffer.byteLength(value));callback?.(null);setImmediate(emitNext);return true;},destroy:vi.fn()});
      const container={id:"synthetic-budget",attach:vi.fn(async()=>channel),start:vi.fn(async()=>{setImmediate(emitNext);}),inspect:vi.fn(async()=>{throw {statusCode:404};}),remove:vi.fn()};
      rendererDocker.version.mockResolvedValue({Version:"29.5.3",Arch:"amd64"});
      rendererDocker.getImage.mockReturnValue({inspect:async()=>({Id:image,Config:{Labels:{"com.zoeskoul.thumbnail-renderer.version":"18"}}})});
      rendererDocker.createContainer.mockResolvedValue(container);
      rendererDocker.modem.demuxStream.mockImplementation((_channel:unknown,out:NodeJS.WritableStream)=>{stdout=out;});
      const result=await verifyTanstackWorkerBrowser({artifact,get,windowMs:browserVerificationWindowMs(0),onContainerCreated:async()=>{},onContainerRemoved:async()=>{}});
      expect(maxFrame).toBeLessThanOrEqual(limits.responseFrameBytes);
      if(overflow){
        expect(result).toEqual({kind:"verification-rejected",code:"BROWSER_RENDERER_UNAVAILABLE"});
        expect(log).toHaveBeenCalledWith("[ZOE-RENDERER-HOST]",expect.objectContaining({mode:"verification",protocolFailure:"relay-total-budget",maxRelayBytes:limits.verificationRelayBytes}));
      }else expect(result).toEqual({kind:"verified"});
      expect(container.inspect).toHaveBeenCalledOnce();
    }finally{log.mockRestore();vi.unstubAllEnvs();Object.defineProperty(process,"arch",arch);}
  },30_000);
});

// The legacy renderer is still valid for ordinary reads. A large verified
// asset requires its pinned successor to advertise the chunk capability.
it.each([false,true])("relays an exact oversized asset only to a chunk-capable renderer (%s)",async(capable)=>{
 const image="sha256:"+"a".repeat(64),arch=Object.getOwnPropertyDescriptor(process,"arch")!;
 Object.defineProperty(process,"arch",{...arch,value:"x64"});
 vi.stubEnv("RUNNER_EXECUTION_POOL","zoebuild");vi.stubEnv("ZOEBUILD_PROJECT_THUMBNAILS_ENABLED","true");vi.stubEnv("ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID",image);
 const log=vi.spyOn(console,"info").mockImplementation(()=>{});
 try{
  const data=Buffer.alloc(limits.responseBodyBytes+1,42).toString("base64"),js=Buffer.from("export {};").toString("base64"),html=Buffer.from("<html/>").toString("base64");
  const artifact={type:"node-server-bundle",serverOutputPath:"dist/server",assetsOutputPath:"dist/client",entrypoint:"server.js",sha256:"a".repeat(64),totalBytes:limits.responseBodyBytes+20,files:[{path:"client/app.js",encoding:"base64",data:js},{path:"client/image.png",encoding:"base64",data}]} as const;
  const get=async(route:string)=>({status:200,headers:{"content-type":route==="/"?"text/html":route==="/app.js"?"text/javascript":"image/png"},bodyBase64:route==="/"?html:route==="/app.js"?js:data});
  const messages=[{kind:"ready"},{kind:"get",path:"",accept:"*/*"},{kind:"get",path:"app.js",accept:"*/*"},{kind:"get",path:"image.png",accept:"*/*"},{kind:"verified"}];
  let stdout:NodeJS.WritableStream,stderr:NodeJS.WritableStream,remaining=0,maxFrame=0;
  const chunks:string[]=[];
  const next=()=>{const msg=messages.shift();if(msg)stdout.write(Buffer.from(JSON.stringify(msg)+"\n"));};
  const channel=Object.assign(new EventEmitter(),{write:(value:string,cb?:(error?:Error|null)=>void)=>{
   maxFrame=Math.max(maxFrame,Buffer.byteLength(value));const frame=JSON.parse(value);cb?.(null);
   if(frame.compiledAssetBytes!==undefined){remaining=frame.compiledAssetBytes;return true;}
   if(remaining>0){chunks.push(frame.bodyBase64);remaining-=decodedRelayBytes(frame.bodyBase64);if(remaining>0)return true;}
   setImmediate(next);return true;
  },destroy:vi.fn()});
  const container={id:"fixture-large-asset",attach:vi.fn(async()=>channel),start:vi.fn(async()=>{setImmediate(()=>{if(capable)stderr.write(Buffer.from("ZOE_FIXTURE_STAGE=compiled_asset_chunks_v1\n"));next();});}),inspect:vi.fn(async()=>{throw {statusCode:404};}),remove:vi.fn()};
  rendererDocker.version.mockResolvedValue({Version:"29.5.3",Arch:"amd64"});
  rendererDocker.getImage.mockReturnValue({inspect:async()=>({Id:image,Config:{Labels:{"com.zoeskoul.thumbnail-renderer.version":"18"}}})});
  rendererDocker.createContainer.mockResolvedValue(container);rendererDocker.modem.demuxStream.mockImplementation((_channel:unknown,out:NodeJS.WritableStream,err:NodeJS.WritableStream)=>{stdout=out;stderr=err;});
  const result=await verifyTanstackWorkerBrowser({artifact,get,windowMs:browserVerificationWindowMs(0),onContainerCreated:async()=>{},onContainerRemoved:async()=>{}});
  expect(maxFrame).toBeLessThanOrEqual(limits.responseFrameBytes);
  if(capable){expect(chunks.join("")).toBe(data);expect(result).toEqual({kind:"verified"});}
  else{expect(chunks).toHaveLength(0);expect(result).toEqual({kind:"verification-rejected",code:"BROWSER_RENDERER_UNAVAILABLE"});expect(log).toHaveBeenCalledWith("[ZOE-RENDERER-HOST]",expect.objectContaining({protocolFailure:"relay-compiled-asset-capability"}));}
  expect(container.inspect).toHaveBeenCalledOnce();
 }finally{log.mockRestore();vi.unstubAllEnvs();Object.defineProperty(process,"arch",arch);}
},30_000);
