import {it,expect,vi,afterEach} from "vitest";
import {POST} from "./route";
const m=vi.hoisted(()=>({lookup:vi.fn(),grants:vi.fn(),send:vi.fn()}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{buildHostedHostname:{findUnique:m.lookup}}}));
vi.mock("@/lib/build/hostedProductionPolicy",()=>({productionHostedConfig:()=>({domain:"zoebuild.site"})}));
vi.mock("@/lib/build/hostedProductionRouteGrant",()=>({projectHostedProductionRouteGrants:m.grants}));
vi.mock("@/lib/build/applicationMail",()=>({previewMail:async(_:Request,id:string,owner:string,check:()=>Promise<void>)=>{
  await check();m.send(id,owner);return Response.json({received:true});
}}));
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
it("checks the current published release before inquiry intake",async()=>{
  const key="a".repeat(64);
  vi.stubEnv("ZOEMAIL_SITE_INGRESS_KEY",key);
  vi.stubEnv("ZOEMAIL_DIRECTORY_ENABLED","1");
  const req=(proof=key)=>new Request("https://build.zoeskoul.com/api/zoemail/site",{method:"POST",headers:{
    "x-zoemail-site":"demo.zoebuild.site","x-zoemail-site-proof":proof,"sec-fetch-site":"same-origin",origin:"https://demo.zoebuild.site"}});
  m.lookup.mockResolvedValue({buildProjectId:"proj"});
  const row={ownerId:"owner",projectId:"proj",hostname:"demo.sites.zoebuild.test",expiresAtMs:Date.now()+10000,deploymentId:"one",fence:"1"};
  m.grants.mockResolvedValueOnce([]).mockResolvedValueOnce([row]).mockResolvedValueOnce([{...row,fence:"2"}]).mockResolvedValue([row]);
  expect((await POST(req("bad"))).status).toBe(403);
  expect(m.lookup).not.toHaveBeenCalled();
  expect((await POST(req())).status).toBe(403);
  expect((await POST(req())).status).toBe(403);
  expect(m.send).not.toHaveBeenCalled();
  expect((await POST(req())).status).toBe(200);
  expect(m.send).toHaveBeenCalledWith("proj","owner");
});
