import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import { RunnerHttpError } from "@zoeskoul/platform-server/server/runnerClient";
vi.mock("@zoeskoul/platform-server/server/runnerClient",()=>({RunnerHttpError:class RunnerHttpError extends Error {
 constructor(public status:number,message:string,public code?:string){super(message);}
}}));
import {requireOwnedReactPreviewHead,requireOwnedReactPreviewProject} from "./reactPreviewServer";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {proxyFetchTrustedReactDevelopmentPreviewAtRunner} from "./reactPreviewRunnerClient";
import {lookupDurablePreviewGrant,checkDurablePreviewGrant,createDurablePreviewGrant} from "./reactPreviewDevelopmentDurableGrant";
import {readOwnedDevelopmentPreviewBrowserContent,issueOwnedDevelopmentPreviewBrowserRead} from "./reactPreviewDevelopmentBrowserRead";
vi.mock("server-only",()=>({}));
vi.mock("./reactPreviewServer",()=>({ReactPreviewRequestError:class ReactPreviewRequestError extends Error{
 constructor(public code:string,message:string,public status:number){super(message);}},requireOwnedReactPreviewHead:vi.fn(),requireOwnedReactPreviewProject:vi.fn()}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:vi.fn()}));
vi.mock("./reactPreviewRunnerClient",()=>({proxyFetchTrustedReactDevelopmentPreviewAtRunner:vi.fn()}));
vi.mock("./reactPreviewDevelopmentDurableGrant",()=>({lookupDurablePreviewGrant:vi.fn(),
 checkDurablePreviewGrant:vi.fn(),createDurablePreviewGrant:vi.fn()}));
const previewId="preview_11111111-1111-4111-8111-111111111111",token="dpg1."+"a".repeat(43);
const identity={userId:"owner_1",buildProjectId:"project_1",previewId,sourceVersionFloor:7,
 expiresAt:new Date(Date.now()+120000),absoluteExpiresAt:new Date(Date.now()+1_000_000),revokedAt:null,id:"f".repeat(64)};
const args={buildProjectId:"project_1",previewId,token,path:"",method:"GET" as const,accept:"*/*" as const};
beforeEach(()=>{
 vi.resetAllMocks();
 vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_BROWSER_READ_ENABLED","true");
 vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED","true");
 vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_DURABLE_GRANT_ENABLED","true");
 vi.mocked(lookupDurablePreviewGrant).mockResolvedValue(identity);
 vi.mocked(createDurablePreviewGrant).mockResolvedValue(token);
 vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:8} as never);
 vi.mocked(requireRunnerActorKey).mockResolvedValue("actor");
 vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockResolvedValue({
  sourceVersion:8,response:{status:200,headers:{"content-type":"text/html"},bodyBase64:Buffer.from("<html>ok</html>").toString("base64")}});
});afterEach(()=>vi.unstubAllEnvs());
describe("Phase 4E3C4B2 durable preview asset security",()=>{
 it("does DB/token and Runner revision checks before and after content fetch",async()=>{
  const response=await readOwnedDevelopmentPreviewBrowserContent(args);
  expect(response.status).toBe(200);
  expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(2);
  expect(requireOwnedReactPreviewHead).toHaveBeenCalledTimes(2);
  expect(requireOwnedReactPreviewProject).not.toHaveBeenCalled();
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledWith(expect.objectContaining({sourceVersion:8}));
 });
 it("rejects foreign token identity before reading Runner",async()=>{
  vi.mocked(lookupDurablePreviewGrant).mockResolvedValueOnce({...identity,buildProjectId:"other"});
  await expect(readOwnedDevelopmentPreviewBrowserContent(args)).rejects.toMatchObject({status:404});
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).not.toHaveBeenCalled();
 });
 it("rejects mid-read revocation or expired DB grant after Runner fetch",async()=>{
  vi.mocked(checkDurablePreviewGrant).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("revoked"));
  await expect(readOwnedDevelopmentPreviewBrowserContent(args)).rejects.toThrow("revoked");
  expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(2);
 });
 it("issues opaque durable bearer only when both read and stable flags enabled",async()=>{
  const access={userId:"owner_1"} as never;
  vi.mocked(requireOwnedReactPreviewHead).mockResolvedValue({sourceVersion:8} as never);
  const minted=await issueOwnedDevelopmentPreviewBrowserRead({access,buildProjectId:"project_1",previewId,sourceVersion:8});
  expect(minted.documentUrl).toContain(token);
  vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED","false");
  await expect(issueOwnedDevelopmentPreviewBrowserRead({access,buildProjectId:"project_1",previewId,sourceVersion:8}))
   .rejects.toMatchObject({status:503});
  expect(createDurablePreviewGrant).toHaveBeenCalledTimes(1);
 });
});


describe("Phase 4F5H10P bounded durable resource revision retry",()=>{
 const moduleArgs={...args,path:"node_modules/.pnpm/pkg@1/node_modules/pkg/index.js?v=123"};
 const transition=()=>new RunnerHttpError(409,"Preview unavailable.","REVISION_TRANSITION");
 it("rechecks current ownership and grant before a retry of a Vite module",async()=>{
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(transition());
  expect((await readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).status).toBe(200);
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(2);
  expect(lookupDurablePreviewGrant).toHaveBeenCalledTimes(2);
  expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(3);
  expect(requireOwnedReactPreviewHead).toHaveBeenCalledTimes(3);
 });
 it("re-resolves the current committed revision instead of replaying the stale version",async()=>{
  vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:8} as never).mockResolvedValue({sourceVersion:9} as never);
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(transition()).mockResolvedValue({sourceVersion:9,response:{status:200,headers:{"content-type":"text/javascript"},bodyBase64:Buffer.from("export default 9").toString("base64")}});
  expect((await readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).status).toBe(200);
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenNthCalledWith(1,expect.objectContaining({sourceVersion:8}));
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenNthCalledWith(2,expect.objectContaining({sourceVersion:9}));
 });
 it.each(["images/red.png","images/nested/blue.webp","assets/logo.svg","fonts/site.woff2","static/hero.avif"])(
  "revalidates ownership, grant, and new revision on a public asset transition: %s",async(path)=>{
   vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner)
     .mockRejectedValueOnce(transition())
     .mockResolvedValue({sourceVersion:8,response:{status:200,
       headers:{"content-type":"image/png"},bodyBase64:Buffer.from("asset").toString("base64")}});
   const response=await readOwnedDevelopmentPreviewBrowserContent({...args,path});
   expect(response.status).toBe(200);
   expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(2);
   expect(lookupDurablePreviewGrant).toHaveBeenCalledTimes(2);
   expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(3);
   expect(requireOwnedReactPreviewHead).toHaveBeenCalledTimes(3);
  });
 it.each(["public/images/a.png","_serverFn/images/a.png","images/../a.png","images/./a.png",
  "images/nested/../../a.png","images/%2e%2e/a.png","images/nested\\a.png",
  "node_modules/../escape.js","src/../other.js","other/hero.png"])(
  "does not replay a revision-transition response outside trusted static roots: %s",async(path)=>{
   vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(transition());
   await expect(readOwnedDevelopmentPreviewBrowserContent({...args,path})).rejects.toMatchObject({status:409});
   expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledOnce();
  });
 it("does not retry general 404s, application data requests, or revoked grants",async()=>{
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(new RunnerHttpError(404,"Missing","NOT_FOUND"));
  await expect(readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).rejects.toMatchObject({status:404});
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(1);
  for(const path of ["_serverFn/abc","api/health",""]){
   vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(transition());
   await expect(readOwnedDevelopmentPreviewBrowserContent({...args,path})).rejects.toMatchObject({status:409});
  }
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(4);
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValueOnce(transition());
  vi.mocked(checkDurablePreviewGrant).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("revoked"));
  await expect(readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).rejects.toThrow("revoked");
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(5);
 });
 it("discards bytes read before a DB revision change and obtains a fresh module",async()=>{
  vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:8} as never).mockResolvedValue({sourceVersion:9} as never);
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockResolvedValueOnce({sourceVersion:8,response:{status:200,headers:{"content-type":"text/javascript"},bodyBase64:Buffer.from("export default 8").toString("base64")}}).mockResolvedValue({sourceVersion:9,response:{status:200,headers:{"content-type":"text/javascript"},bodyBase64:Buffer.from("export default 9").toString("base64")}});
  expect(await (await readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).text()).toBe("export default 9");
 });
 it("stops after a bounded number of transitions",async()=>{
  vi.useFakeTimers();
  try {
   vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockRejectedValue(transition());
   const result=expect(readOwnedDevelopmentPreviewBrowserContent(moduleArgs)).rejects.toMatchObject({status:409});
   await vi.advanceTimersByTimeAsync(9000);await result;
   expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledTimes(10);
  } finally {vi.useRealTimers();}
 });
});


describe("H10W2D authoritative HTML document revision",()=>{
 it("stamps only the checked current revision into native iframe HTML",async()=>{
  vi.stubEnv("ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED","true");
  vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_TICKET_ENABLED","true");
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockResolvedValue({sourceVersion:8,response:{status:200,headers:{"content-type":"text/html"},bodyBase64:Buffer.from("<html><head></head><body>ok</body></html>").toString("base64")}});
  const html=await (await readOwnedDevelopmentPreviewBrowserContent(args)).text();
  expect(html).toContain("const documentSourceVersion = 8;");
  expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(2);
 });
 it("does not publish a document when ownership revision changes during SSR",async()=>{
  vi.stubEnv("ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED","true");
  vi.stubEnv("ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_TICKET_ENABLED","true");
  vi.mocked(requireOwnedReactPreviewHead).mockResolvedValueOnce({sourceVersion:8} as never).mockResolvedValueOnce({sourceVersion:9} as never);
  await expect(readOwnedDevelopmentPreviewBrowserContent(args)).rejects.toMatchObject({status:404});
 });
});

// The private media module is lazy-loaded only after all preview admission checks.
vi.mock("./zoeMediaPreviewDelivery",()=>({readZoeMediaPreviewVariant:vi.fn()}));
import {readZoeMediaPreviewVariant} from "./zoeMediaPreviewDelivery";
const mediaPath="__zoebuild_media/v1/asset_"+"a".repeat(32)+"/video-mobile-v1/"+"b".repeat(64)+".mp4";
const mediaArgs={...args,path:mediaPath,range:"bytes=0-1"};
const mediaProject={sourceVersion:8,workspace:{nodes:[{kind:"file",content:`const src = "${mediaPath}";`}]}};
describe("MEDIA4E2B preview-only optimized variant admission",()=>{
 beforeEach(()=>{
  vi.stubEnv("NODE_ENV","development");vi.stubEnv("ZOEBUILD_MEDIA_PREVIEW_REFERENCES_ENABLED","1");
  vi.stubEnv("ZOEBUILD_MEDIA_PILOT_OWNER_ID","owner_1");
  vi.mocked(requireOwnedReactPreviewProject).mockResolvedValue(mediaProject as never);
  vi.mocked(readZoeMediaPreviewVariant).mockResolvedValue(new Response(new Uint8Array([1,2]),{status:206}));
 });
 it("uses a fenced HEAD probe and forwards only the media range, then rechecks the grant",async()=>{
  expect((await readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).status).toBe(206);
  expect(requireOwnedReactPreviewProject).toHaveBeenCalledTimes(2);
  expect(requireOwnedReactPreviewHead).not.toHaveBeenCalled();
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).toHaveBeenCalledWith(expect.objectContaining({path:"",method:"HEAD",sourceVersion:8}));
  expect(readZoeMediaPreviewVariant).toHaveBeenCalledWith(expect.objectContaining({userId:"owner_1",buildProjectId:"project_1",range:"bytes=0-1",ref:expect.objectContaining({path:mediaPath})}));
  expect(checkDurablePreviewGrant).toHaveBeenCalledTimes(2);
 });
 it("does not access media for unsaved references, disabled pilot or malformed path",async()=>{
  vi.mocked(requireOwnedReactPreviewProject).mockResolvedValueOnce({sourceVersion:8,workspace:{nodes:[]}} as never);
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toMatchObject({status:404});
  await expect(readOwnedDevelopmentPreviewBrowserContent({...mediaArgs,path:mediaPath+"?x=1"})).rejects.toMatchObject({status:404});
  vi.stubEnv("ZOEBUILD_MEDIA_PREVIEW_REFERENCES_ENABLED","0");
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toMatchObject({status:404});
  expect(readZoeMediaPreviewVariant).not.toHaveBeenCalled();
  expect(proxyFetchTrustedReactDevelopmentPreviewAtRunner).not.toHaveBeenCalled();
 });
 it("does not access media for a stale or unavailable Runner",async()=>{
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockResolvedValueOnce({sourceVersion:7,response:{status:200,headers:{},bodyBase64:""}});
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toMatchObject({status:404});
  vi.mocked(proxyFetchTrustedReactDevelopmentPreviewAtRunner).mockResolvedValueOnce({sourceVersion:8,response:{status:404,headers:{},bodyBase64:""}});
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toMatchObject({status:404});
  expect(readZoeMediaPreviewVariant).not.toHaveBeenCalled();
 });
 it("discards in-flight media on revocation or saved revision change",async()=>{
  vi.mocked(checkDurablePreviewGrant).mockResolvedValueOnce(undefined).mockRejectedValueOnce(Error("revoked"));
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toThrow("revoked");
  vi.mocked(requireOwnedReactPreviewProject).mockResolvedValueOnce(mediaProject as never).mockResolvedValueOnce({...mediaProject,sourceVersion:9} as never);
  await expect(readOwnedDevelopmentPreviewBrowserContent(mediaArgs)).rejects.toMatchObject({status:404});
 });
});
