import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {requireOwnedReactPreviewHead} from "./reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {proxyNativeDevelopmentApplicationAtRunner} from "./reactPreviewRunnerClient";
import {DurablePreviewGrantError,checkDurablePreviewGrant,lookupDurablePreviewGrant,touchDurablePreviewGrant} from "./reactPreviewDevelopmentDurableGrant";
import {NATIVE_PREVIEW_SESSION_COOKIE} from "./reactPreviewApplicationAdmission";
import {nativePreviewApplicationOrigin} from "./reactPreviewApplicationOrigin";
import {serveNativePreviewApplication} from "./reactPreviewApplicationGateway";
import {resolveLargeNativePreviewMedia,matchesNativePreviewMediaHead,streamNativePreviewManagedMedia} from "./nativePreviewManagedMedia";
import {RunnerHttpError} from "@zoeskoul/platform-server/server/runnerClient";
vi.mock("server-only",()=>({}));
vi.mock("./nativePreviewManagedMedia",()=>({resolveLargeNativePreviewMedia:vi.fn(),matchesNativePreviewMediaHead:vi.fn(),streamNativePreviewManagedMedia:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("./reactPreviewServer",()=>({ReactPreviewRequestError:class extends Error {},requireOwnedReactPreviewHead:vi.fn()}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:vi.fn()}));
vi.mock("./reactPreviewRunnerClient",()=>({proxyNativeDevelopmentApplicationAtRunner:vi.fn()}));
vi.mock("./reactPreviewDevelopmentDurableGrant",()=>({DurablePreviewGrantError:class extends Error {},lookupDurablePreviewGrant:vi.fn(),checkDurablePreviewGrant:vi.fn(),touchDurablePreviewGrant:vi.fn(),revokeDurablePreviewGrantToken:vi.fn()}));
vi.mock("@/lib/commerce/nativePreviewCommerce",()=>({serveNativePreviewCommerce:vi.fn(async (input:{verify:()=>Promise<void>;complete:()=>Promise<void>})=>{try{await input.verify();await input.complete();return new Response("commerce",{status:200});}catch{return new Response("denied",{status:503});}})}));
const project="project_1",previewId="preview_11111111-1111-4111-8111-111111111111",token="dpg1."+"a".repeat(43);
const grant={id:"f".repeat(64),userId:"owner_1",buildProjectId:project,previewId,sourceVersionFloor:7,expiresAt:new Date(Date.now()+100000),absoluteExpiresAt:new Date(Date.now()+1000000),revokedAt:null};
const identity={userId:grant.userId,buildProjectId:project,previewId,sourceVersion:8};
let origin:string,host:string;
const response=(sourceVersion=8,contentType="text/plain",body="ok")=>({sourceVersion,response:{status:200,headers:{"content-type":contentType},bodyBase64:Buffer.from(body).toString("base64"),setCookies:[]}});
function read(path="/",init:RequestInit={},cookie:string|null=`${NATIVE_PREVIEW_SESSION_COOKIE}=${token}; session=app`){const headers=new Headers(init.headers);if(cookie!==null)headers.set("cookie",cookie);const url=new URL(origin+path);return serveNativePreviewApplication(new Request(origin+"/api/internal/build/application-preview/"+project,{...init,headers}),project,host,url.pathname,url.search);}
beforeEach(()=>{vi.resetAllMocks();vi.stubEnv("ZOEBUILD_EDITOR_ORIGIN","https://editor.example.com");vi.stubEnv("ZOEBUILD_APPLICATION_PREVIEW_ORIGIN","https://preview-example.net");origin=nativePreviewApplicationOrigin(project);host=new URL(origin).hostname;vi.mocked(lookupDurablePreviewGrant).mockResolvedValue(grant);vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:8} as never);vi.mocked(requireRunnerActorKey).mockResolvedValue("u:"+"a".repeat(64));vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValue(response() as never);});
afterEach(()=>vi.unstubAllEnvs());
describe("native application gateway ownership and revision fences",()=>{
 it.each(["","?q="])("preserves media targets in SSR markup, inline styles and external CSS (%s)",async search=>{
   const css=`@font-face{src:url('/media/font.woff2${search}')}body{background:url(/media/bg.jpg${search})}`;
   const markup=`<style>${css}</style></head><body><img src="/media/photo.jpg${search}"><video src="/media/movie.mp4${search}"></video></body></html>`;
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner)
     .mockResolvedValueOnce(response(8,"text/html","<html><head>"+markup) as never)
     .mockResolvedValueOnce(response(8,"text/css",css) as never);
   const html=await (await read("/",{headers:{"sec-fetch-dest":"iframe"}})).text();
   expect(html).toContain("__zoebuildHmrInstalled");
   expect(html.endsWith(markup)).toBe(true);
   expect(await (await read("/styles.css")).text()).toBe(css);
 });
 it("checks owner and current revision, strips platform cookie and touches the grant after Runner response",async()=>{expect(await (await read("/inventory?x=1")).text()).toBe("ok");expect(checkDurablePreviewGrant).toHaveBeenCalledWith(token,identity);expect(requireOwnedReactPreviewHead).toHaveBeenCalledTimes(2);expect(touchDurablePreviewGrant).toHaveBeenCalledWith(token,identity);expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({buildProjectId:project,previewId,sourceVersion:8,request:expect.objectContaining({path:"/inventory?x=1",cookie:"session=app",host,origin})}));});
 it("emits numeric native timing only on the authorized response, with no generated timing or cross-origin disclosure",async()=>{
   const upstream=response();
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce({...upstream,response:{...upstream.response,headers:{...upstream.response.headers,"server-timing":"untrusted;desc=private","timing-allow-origin":"*"}}} as never);
   const result=await read("/assets/main.js");
   expect(result.headers.get("server-timing")).toMatch(/^gateway;dur=\d+\.\d, authorization;dur=\d+\.\d, runner_roundtrip;dur=\d+\.\d, postcheck;dur=\d+\.\d$/);
   expect(result.headers.has("timing-allow-origin")).toBe(false);
   expect(touchDurablePreviewGrant).toHaveBeenCalledWith(token,identity);
   vi.mocked(touchDurablePreviewGrant).mockRejectedValueOnce(Error("revoked"));
   const denied=await read();expect(denied.status).toBe(502);expect(denied.headers.has("server-timing")).toBe(false);
 });
 it("adds the edit badge only to eligible external preview documents",async()=>{
   const html="<html><head></head><body>Customer</body></html>";
   const document=response(8,"text/html",html);
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValue(document as never);
   const external=await (await read("/",{headers:{"sec-fetch-dest":"document"}})).text();
   expect(external).toContain('data-zoebuild-branding');
   expect(external).toContain('https://editor.example.com/en/projects/project_1');
   expect(external).toContain('Edit with ZoeBuild');
   expect(await (await read("/",{headers:{"sec-fetch-dest":"iframe"}})).text()).not.toContain('data-zoebuild-branding');
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValue({...document,response:{...document.response,headers:{...document.response.headers,"content-disposition":"attachment"}}} as never);
   expect(await (await read("/")).text()).not.toContain('data-zoebuild-branding');
 });
 it("rejects absent and duplicate platform cookies before Runner",async()=>{expect((await read("/",{},null)).status).toBe(401);expect((await read("/",{},`${NATIVE_PREVIEW_SESSION_COOKIE}=${token}; ${NATIVE_PREVIEW_SESSION_COOKIE}=${token}`)).status).toBe(401);expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();});
 it("denies foreign project, revoked grant and regressed source",async()=>{vi.mocked(lookupDurablePreviewGrant).mockResolvedValueOnce({...grant,buildProjectId:"other"});expect((await read()).status).toBe(403);vi.mocked(checkDurablePreviewGrant).mockRejectedValueOnce(new DurablePreviewGrantError());expect((await read()).status).toBe(403);vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:6} as never);expect((await read()).status).toBe(404);expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();});
 it("discards bytes on stale Runner revision, changed saved head or mid-flight grant revocation",async()=>{vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce(response(7) as never);expect((await read()).status).toBe(502);vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:8} as never).mockResolvedValueOnce({sourceVersion:9} as never);expect((await read()).status).toBe(502);vi.mocked(touchDurablePreviewGrant).mockRejectedValueOnce(Error("revoked"));expect((await read()).status).toBe(502);});
 it("classifies document authority outages as temporary without weakening typed denials",async()=>{
   vi.mocked(lookupDurablePreviewGrant).mockRejectedValueOnce(Error("private database detail"));
   const failed=await read();expect(failed.status).toBe(503);expect(failed.headers.get("x-request-id")).toBeTruthy();
   expect(await failed.text()).not.toContain("private database detail");
   vi.mocked(requireOwnedReactPreviewHead).mockRejectedValueOnce(Error("database unavailable"));expect((await read()).status).toBe(503);
   vi.mocked(checkDurablePreviewGrant).mockRejectedValueOnce(Error("database unavailable"));expect((await read()).status).toBe(503);
   vi.mocked(lookupDurablePreviewGrant).mockRejectedValueOnce(new DurablePreviewGrantError());expect((await read()).status).toBe(403);
   expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
 });
 it("does not dispatch a mutation after a pending ownership read is canceled",async()=>{
   const stop=new AbortController();let finish!:(value:typeof grant)=>void;let entered!:()=>void;
   const started=new Promise<void>(resolve=>{entered=resolve;});
   vi.mocked(lookupDurablePreviewGrant).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;entered();}));
   const pending=read("/api/order",{method:"POST",headers:{origin},body:"x",signal:stop.signal});
   await started;stop.abort();expect((await pending).status).toBe(408);
   finish(grant);await Promise.resolve();expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
 });
 it("does not replay a failed mutation or resource request",async()=>{vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(Error("transition"));expect((await read("/api/order",{method:"POST",headers:{origin},body:"x"})).status).toBe(502);expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledTimes(1);vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(Error("transition"));expect((await read("/assets/a.png")).status).toBe(502);expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledTimes(2);});
 it("preserves bounded transport backpressure and deadlines without retrying requests",async()=>{
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   fetch.mockRejectedValueOnce(new RunnerHttpError(503,"private detail","PREVIEW_TRANSPORT_UNAVAILABLE"));
   const busy=await read("/assets/main.js");
   expect(busy.status).toBe(503);
   expect(busy.headers.get("retry-after")).toBe("1");
   expect(await busy.text()).toBe("Preview unavailable.");
   fetch.mockRejectedValueOnce(new RunnerHttpError(504,"private detail","PREVIEW_TRANSPORT_UNAVAILABLE"));
   const deadline=await read("/api/order",{method:"POST",headers:{origin},body:"x"});
   expect(deadline.status).toBe(504);
   expect(deadline.headers.has("retry-after")).toBe(false);
   expect(fetch).toHaveBeenCalledTimes(2);
 });
 it("signals stale ingress recovery without replaying the failed request",async()=>{
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   fetch.mockRejectedValueOnce(new RunnerHttpError(410,"private detail","PREVIEW_ROUTE_STALE"));
   const result=await read("/_serverFn/save",{method:"POST",headers:{origin},body:"x"});
   expect(result.status).toBe(503);
   expect(result.headers.get("x-zoebuild-preview-recovery")).toBe("stale-route");
   expect(result.headers.has("retry-after")).toBe(false);
   expect(fetch).toHaveBeenCalledTimes(1);
 });
 it("checks native HTTP and touches the grant without navigating or forwarding an application mutation",async()=>{
   const path="/.well-known/zoebuild/health",init={method:"HEAD",headers:{"sec-fetch-site":"same-origin"}};
   const result=await read(path,init);
   expect(result.status).toBe(204);expect(result.headers.get("x-zoebuild-preview-version")).toBe("8");
   expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledTimes(1);
   expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({request:expect.objectContaining({method:"HEAD",path:"/",cookie:"",serverFn:false,bodyBase64:""})}));
   expect(touchDurablePreviewGrant).toHaveBeenCalledWith(token,identity);
 });
 it("denies foreign or stale health probes and never uses them to replay requests",async()=>{
   const path="/.well-known/zoebuild/health",init={method:"HEAD",headers:{"sec-fetch-site":"same-origin"}};
   expect((await read(path,{method:"HEAD",headers:{"sec-fetch-site":"cross-site"}})).status).toBe(403);
   expect((await read(path,{method:"POST",headers:{origin,"sec-fetch-site":"same-origin"},body:"x"})).status).toBe(403);
   expect((await read(path,init,null)).status).toBe(401);expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockRejectedValueOnce(new RunnerHttpError(410,"private detail","PREVIEW_ROUTE_STALE"));
   expect((await read(path,init)).status).toBe(503);expect(touchDurablePreviewGrant).not.toHaveBeenCalled();expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledTimes(1);
 });
 it("distinguishes missing, denied and unavailable health authority without weakening the fence",async()=>{
   const path="/.well-known/zoebuild/health",init={method:"HEAD",headers:{"sec-fetch-site":"same-origin"}};
   const log=vi.spyOn(console,"warn").mockImplementation(()=>{});
   try{
     vi.mocked(lookupDurablePreviewGrant).mockRejectedValueOnce(new DurablePreviewGrantError());
     const denied=await read(path,init);expect(denied.status).toBe(403);expect(denied.headers.get("x-request-id")).toBeTruthy();
     vi.mocked(lookupDurablePreviewGrant).mockRejectedValueOnce(Error("private database detail"));
     expect((await read(path,init)).status).toBe(503);
     vi.mocked(requireOwnedReactPreviewHead).mockRejectedValueOnce(Error("private database detail"));
     expect((await read(path,init)).status).toBe(503);
     vi.mocked(checkDurablePreviewGrant).mockRejectedValueOnce(new DurablePreviewGrantError());
     expect((await read(path,init)).status).toBe(403);
     vi.mocked(checkDurablePreviewGrant).mockRejectedValueOnce(Error("private database detail"));
     expect((await read(path,init)).status).toBe(503);
     expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
     expect(log.mock.calls.map(([,value])=>(value as {stage:string}).stage)).toEqual(["grant-denied","grant-unavailable","project-unavailable","grant-check-denied","grant-check-unavailable"]);
     expect(JSON.stringify(log.mock.calls)).not.toContain("private database detail");
     expect(JSON.stringify(log.mock.calls)).not.toContain(token);
   }finally{log.mockRestore();}
 });
 it("rejects a foreign mutation origin before grant lookup",async()=>{expect((await read("/api/order",{method:"POST",headers:{origin:"https://other.example.net"},body:"x"})).status).toBe(403);expect(lookupDurablePreviewGrant).not.toHaveBeenCalled();});
 it("forwards verified browser metadata unchanged for TanStack's CSRF middleware",async()=>{
   const path="/_serverFn/loader";
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   await read(path,{headers:{"sec-fetch-site":"same-origin","x-tsr-serverfn":"true"}});
   expect(fetch.mock.calls.at(-1)?.[0].request).toMatchObject({fetchSite:"same-origin",serverFn:true});
   await read(path,{headers:{"sec-fetch-site":"cross-site","x-tsr-serverfn":"true"}});
   expect(fetch.mock.calls.at(-1)?.[0].request).toMatchObject({fetchSite:"cross-site"});
   await read(path);
   expect(fetch.mock.calls.at(-1)?.[0].request).not.toHaveProperty("fetchSite");
 });
 it("forwards native media range requests through the current fenced Runner",async()=>{vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce({sourceVersion:8,response:{status:206,headers:{"content-type":"video/mp4","content-range":"bytes 0-1/4"},bodyBase64:"AQI=",setCookies:[]}} as never);const result=await read("/videos/demo.mp4",{headers:{range:"bytes=0-1"}});expect(result.status).toBe(206);expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([1,2]));expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({request:expect.objectContaining({range:"bytes=0-1",path:"/videos/demo.mp4"})}));});
 it.each(["","?q=","?v=123"])("streams only an exact oversized saved AV GET after live HEAD and revision/grant checks (%s)",async search=>{
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   const media={scope:{ownerId:grant.userId,buildProjectId:project},binding:{path:"public/media/8be1a89cb529b8e0f2c10265.mp4",byteLength:19943427,mimeType:"video/mp4"},fileName:"8be1a89cb529b8e0f2c10265.mp4"} as never;
   vi.mocked(resolveLargeNativePreviewMedia).mockResolvedValueOnce(media);
   vi.mocked(matchesNativePreviewMediaHead).mockReturnValueOnce(true);
   fetch.mockResolvedValueOnce({sourceVersion:8,response:{status:200,headers:{"content-type":"video/mp4","content-length":"19943427"},bodyBase64:"",setCookies:[]}});
   vi.mocked(streamNativePreviewManagedMedia).mockResolvedValueOnce(new Response("verified bytes"));
   expect(await (await read("/media/8be1a89cb529b8e0f2c10265.mp4"+search)).text()).toBe("verified bytes");
   expect(resolveLargeNativePreviewMedia).toHaveBeenCalledWith({ownerId:grant.userId,buildProjectId:project},8,"public/media/8be1a89cb529b8e0f2c10265.mp4");
   expect(fetch).toHaveBeenCalledTimes(1);
   expect(fetch).toHaveBeenCalledWith(expect.objectContaining({sourceVersion:8,request:expect.objectContaining({method:"HEAD",path:"/media/8be1a89cb529b8e0f2c10265.mp4"+search})}));
   expect(requireOwnedReactPreviewHead).toHaveBeenCalledTimes(3);
   expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(2);
   expect(touchDurablePreviewGrant).toHaveBeenCalledWith(token,identity);
 });
 it("does not serve R2 bytes for stale runtime, mismatched HEAD, or noneligible AV requests",async()=>{
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   const media={} as never;
   vi.mocked(resolveLargeNativePreviewMedia).mockResolvedValueOnce(media);
   fetch.mockResolvedValueOnce(response(7) as never);
   expect((await read("/media/8be1a89cb529b8e0f2c10265.mp4")).status).toBe(502);
   expect(streamNativePreviewManagedMedia).not.toHaveBeenCalled();
   vi.mocked(resolveLargeNativePreviewMedia).mockResolvedValueOnce(media);
   vi.mocked(matchesNativePreviewMediaHead).mockReturnValueOnce(false);
   expect(await (await read("/media/8be1a89cb529b8e0f2c10265.mp4")).text()).toBe("ok");
   expect(fetch.mock.calls.slice(-2).map(([arg])=>arg.request)).toEqual([expect.objectContaining({method:"HEAD"}),expect.objectContaining({method:"GET"})]);
   for(const search of ["?url&import","?q","?q=1","?q=&import","?q=&q=","?q=&raw","?other="])await read("/media/8be1a89cb529b8e0f2c10265.mp4"+search);
   await read("/media/8be1a89cb529b8e0f2c10265.mp4?q=",{headers:{"x-tsr-serverfn":"true"}});
   await read("/media/8be1a89cb529b8e0f2c10265.mp4?q=",{headers:{range:"bytes=0-5"}});
   await read("/media/8be1a89cb529b8e0f2c10265.mp4",{headers:{range:"bytes=0-5"}});
   await read("/media/8be1a89cb529b8e0f2c10265.mp4",{method:"HEAD"});
   expect(resolveLargeNativePreviewMedia).toHaveBeenCalledTimes(2);
   expect(streamNativePreviewManagedMedia).not.toHaveBeenCalled();
 });
 it("cancels the prepared private stream if the saved head or grant changes before delivery",async()=>{
   for(const changed of ["head","grant"]){
     const cancel=vi.fn();
     vi.mocked(resolveLargeNativePreviewMedia).mockResolvedValueOnce({} as never);
     vi.mocked(matchesNativePreviewMediaHead).mockReturnValueOnce(true);
     vi.mocked(streamNativePreviewManagedMedia).mockResolvedValueOnce(new Response(new ReadableStream({cancel})));
     if(changed==="head")vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:8,commerceEnabled:false}).mockResolvedValueOnce({sourceVersion:8,commerceEnabled:false}).mockResolvedValueOnce({sourceVersion:9,commerceEnabled:false});
     else vi.mocked(touchDurablePreviewGrant).mockRejectedValueOnce(Error("revoked"));
     expect((await read("/media/8be1a89cb529b8e0f2c10265.mp4")).status).toBe(502);
     expect(cancel).toHaveBeenCalledTimes(1);
   }
 });
 it("retains media representation length on HEAD and the verified range length on GET",async()=>{
   const fetch=vi.mocked(proxyNativeDevelopmentApplicationAtRunner);
   fetch.mockResolvedValueOnce({sourceVersion:8,response:{status:200,headers:{"content-type":"audio/mp4","content-length":"1048576","accept-ranges":"bytes"},bodyBase64:"",setCookies:[]}} as never);
   const head=await read("/media/clip.m4a",{method:"HEAD"});
   expect(head.status).toBe(200);expect(head.headers.get("content-length")).toBe("1048576");expect(await head.arrayBuffer()).toHaveProperty("byteLength",0);
   fetch.mockResolvedValueOnce({sourceVersion:8,response:{status:206,headers:{"content-type":"audio/mp4","content-length":"2","content-range":"bytes 0-1/1048576","accept-ranges":"bytes"},bodyBase64:"AQI=",setCookies:[]}} as never);
   const range=await read("/media/clip.m4a",{headers:{range:"bytes=0-1"}});
   expect(range.status).toBe(206);expect(range.headers.get("content-length")).toBe("2");expect(range.headers.get("content-range")).toBe("bytes 0-1/1048576");expect(new Uint8Array(await range.arrayBuffer())).toEqual(new Uint8Array([1,2]));
 });
 it("passes bare Vite flags through verbatim without using the rewritten URL",async()=>{
   expect((await read("/src/styles.css?url&import&t=7&ref=%2Finventory")).status).toBe(200);
   expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({
     request:expect.objectContaining({path:"/src/styles.css?url&import&t=7&ref=%2Finventory"}),
   }));
 });
 it("never forwards the reserved commerce path to application code, and requires an enabled owned head",async()=>{
   const path="/.well-known/zoebuild/commerce",init={method:"POST",headers:{origin,"sec-fetch-site":"same-origin"},body:"{}"};
   expect((await read(path,init)).status).toBe(404);expect(proxyNativeDevelopmentApplicationAtRunner).not.toHaveBeenCalled();
   vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:8,commerceEnabled:true});
   expect((await read(path,init)).status).toBe(200);expect(proxyNativeDevelopmentApplicationAtRunner).toHaveBeenCalledWith(expect.objectContaining({request:expect.objectContaining({method:"HEAD",path:"/"})}));
   vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce(response(7) as never);expect((await read(path,init)).status).toBe(503);
 });
 it("stamps the current source revision into the HTML document",async()=>{vi.mocked(proxyNativeDevelopmentApplicationAtRunner).mockResolvedValueOnce(response(8,"text/html","<html><head></head><body>ok</body></html>") as never);const result=await read();expect(result.status).toBe(200);expect(await result.text()).toContain("const documentSourceVersion = 8;");});
});
