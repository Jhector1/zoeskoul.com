import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {POST} from "./route";
const m=vi.hoisted(()=>({verify:vi.fn(),model:vi.fn(),owned:vi.fn(),reserve:vi.fn(),provider:vi.fn()}));
vi.mock("@zoeskoul/platform-server/auth/accountsSessionAuthority",()=>({verifyAccountsSessionAuthority:m.verify}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
vi.mock("@zoeskoul/build-application",()=>({getBuildProjectCommand:m.owned,resolveBuildAccess:()=>({canEditWithAi:true})}));
vi.mock("@/lib/build/buildAccessSnapshot",()=>({loadBuildAccessSnapshot:async()=>({})}));
vi.mock("@/lib/build/readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({})}));
vi.mock("@/lib/build/v1LocalProjectTextBilling",()=>({resolveProjectAssistantTextModel:m.model}));
vi.mock("@/lib/build/createZoeBuildAiPlanner",()=>({createZoeBuildAiJsonTransport:()=>({})}));
vi.mock("@/lib/build/serverOwnedZoeBuildMetering",()=>({
  createRequiredZoeBuildAssistantTransport:(input:{beforeReserve:()=>Promise<void>})=>({
    async generateJsonText(){
      await input.beforeReserve();
      m.reserve(input);
      return m.provider();
    },
  }),
}));
vi.mock("@zoeskoul/ai-client/workflow",async(importOriginal)=>{
  const {draftMail}=await import("@zoeskoul/ai-core/mail");
  return {...await importOriginal<typeof import("@zoeskoul/ai-client/workflow")>(),
    runWorkflow:async(auth:{scope:{workspaceId:string}},flow:string,payload:{
      input:Parameters<typeof draftMail>[0],title:string,generate:Parameters<typeof draftMail>[2]["generateJsonText"]})=>{
      expect(auth.scope.workspaceId).toBe("workspace");
      expect(flow).toBe("mail");
      expect(payload.input).not.toHaveProperty("identity");
      return {kind:"done",value:await draftMail(payload.input,payload.title,{generateJsonText:payload.generate} as Parameters<typeof draftMail>[2])};
    }};
});
const secret="f".repeat(64),route="a".repeat(32),id="11111111-1111-4111-8111-111111111111";
function request(overrides:Record<string,unknown>={},project="one"){
  return new Request("http://zoebuild:3004/api/zoemail",{method:"POST",
    headers:{"x-zoemail-workspace":"workspace",host:"zoebuild:3004","content-type":"application/json","x-zoemail-ai":secret,"x-zoemail-project":project},
    body:JSON.stringify({projectId:"one",requestId:id,prompt:"Draft an update",plan:true,
      identity:{userId:"owner",authority:{browser:"b".repeat(64),epoch:id,expiresAt:Date.now()+60000}},...overrides})});
}
beforeEach(()=>{
  vi.resetAllMocks();
  for(const [k,v] of Object.entries({NODE_ENV:"production",ZOEMAIL_PRODUCTION_ENABLED:"1",
    ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",
    ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",
    ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com",
    ZOESKOUL_MAIL_ORIGIN:"https://mail.zoeskoul.com",ZOESKOUL_TRUSTED_BROWSER_ORIGINS:"https://mail.zoeskoul.com",
    ZOEMAIL_AI_ENABLED:"1",ZOEMAIL_AI_ROUTES:JSON.stringify([{projects:["one","two"],route,secret}])}))vi.stubEnv(k,v);
  m.verify.mockResolvedValue(true);
  m.owned.mockResolvedValue({title:"Synthetic"});
  m.model.mockResolvedValue("fixture");
  m.provider.mockResolvedValue({text:JSON.stringify({action:"design.preview",fields:'{"subject":"Review"}'})});
});
afterEach(()=>vi.unstubAllEnvs());
it("returns a review proposal through the metered transport with a stable operation id",async()=>{
  for(let i=0;i<2;i++)expect(await (await POST(request())).json()).toEqual({action:"design.preview",fields:{subject:"Review"}});
  expect(m.model).toHaveBeenCalledWith(expect.objectContaining({userId:"owner",workspaceId:"workspace",projectId:"one"}));
  expect(m.reserve.mock.calls[0][0].operationId).toMatch(/^zm:[a-f0-9]{64}$/);
  expect(m.reserve.mock.calls[1][0].operationId).toBe(m.reserve.mock.calls[0][0].operationId);
});
it("refuses project overrides, malformed media and expired ownership before reservation",async()=>{
  expect((await POST(request({},"two"))).status).toBe(403);
  expect((await POST(request({plan:false,subject:"Title",preheader:"hello",source:"<mjml/>",
    media:[{id,name:"public",url:"https://mail.zoeskoul.com/images/"+route+"-../other.png"}]}))).status).toBe(403);
  expect(m.model).not.toHaveBeenCalled();
  m.owned.mockResolvedValueOnce({title:"before"}).mockResolvedValueOnce(null);
  expect((await POST(request())).status).toBe(403);
  expect(m.reserve).not.toHaveBeenCalled();
  expect(m.provider).not.toHaveBeenCalled();
});
it("stops on central pricing rejection and refuses an executable proposal",async()=>{
  m.model.mockRejectedValueOnce(Error("policy unavailable"));
  expect((await POST(request())).status).toBe(403);
  expect(m.provider).not.toHaveBeenCalled();
  m.provider.mockResolvedValue({text:JSON.stringify({action:"send",fields:"{}"})});
  expect((await POST(request())).status).toBe(403);
});

it("rejects dynamic workspace substitution and a route that changes before metering",async()=>{
  const {createHash}=await import("node:crypto");
  const match=createHash("sha256").update("workspace").digest("hex").slice(0,32);
  const current={route:match,origin:"http://zoebuild:3004",secret,staging:false};
  const lookup=vi.fn().mockResolvedValueOnce({...current,route}).mockResolvedValueOnce(current).mockResolvedValue(null);
  vi.doMock("@zoeskoul/platform-server/mail/directory",()=>({projectPeer:lookup}));
  vi.stubEnv("ZOEMAIL_DIRECTORY_ENABLED","1");
  try{
    expect((await POST(request())).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(m.reserve).not.toHaveBeenCalled();
    expect(m.provider).not.toHaveBeenCalled();
  }finally{vi.doUnmock("@zoeskoul/platform-server/mail/directory");}
});
