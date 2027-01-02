import {createHash} from "node:crypto";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),verify:vi.fn(),fetch:vi.fn(),owned:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/prisma",()=>({prisma:{buildProject:{findFirst:m.owned}}}));
vi.mock("@/lib/auth/buildHandoffStore",()=>({builderLogoutAuthority:m.read}));
vi.mock("@zoeskoul/platform-server/auth/accountsSessionAuthority",()=>({verifyAccountsSessionAuthority:m.verify}));
import {POST} from "./route";
const rows=["a","b"].map(id=>({route:id.repeat(32),projects:[id],secret:id.repeat(64)}));
const service="c".repeat(64);
function request(projectId:string,extra:Record<string,unknown>={},headers:Record<string,string>={}){
  return new Request("https://zoeskoul.com/api/auth/build-handoff/mail",{method:"POST",
    headers:{"Content-Type":"application/json",Authorization:"Bearer "+service,...headers},
    body:JSON.stringify({sessionHash:"e".repeat(64),input:{action:"list",projectId},projectId,...extra})});
}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubGlobal("fetch",m.fetch);
  for(const [key,value] of Object.entries({
    NODE_ENV:"production",ZOEMAIL_PRODUCTION_ENABLED:"1",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",
    ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",
    ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com",ZOESKOUL_TRUSTED_BROWSER_ORIGINS:"https://mail.zoeskoul.com",
    ZOESKOUL_MAIL_ORIGIN:"https://mail.zoeskoul.com",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",
    ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_BUILD_HANDOFF_SECRET:service,
    ZOEMAIL_WORKSPACE_OWNER_ROUTING_ENABLED:"0",ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_WORKSPACE_ROUTES:JSON.stringify(rows)
  }))vi.stubEnv(key,value);
  m.read.mockResolvedValue({userId:"owner",proof:{browser:"live"}});
  m.verify.mockResolvedValue(true);
  m.owned.mockResolvedValue({id:"new-project"});
  m.fetch.mockImplementation(async()=>Response.json({result:"ok"},{headers:{"Set-Cookie":"must-not-propagate"}}));
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe("production Mail delegation",()=>{
  it.each(rows)("forwards only the current browser and project to its pinned peer",async row=>{
    const res=await POST(request(row.projects[0]));
    expect(res.status).toBe(200);
    expect(res.headers.has("set-cookie")).toBe(false);
    const [url,init]=m.fetch.mock.calls[0];
    expect(url).toBe("http://zoemail-"+row.route+":3006/api/internal/workspace");
    expect(init.headers["x-zoemail-workspace"]).toBe(row.secret);
    expect(init.redirect).toBe("error");
    expect(JSON.parse(init.body).identity).toEqual({userId:"owner",authority:{browser:"live"}});
    expect(init.body).not.toContain("sessionHash");
  });
  it("denies routing overrides, stale sessions, browsers and unconfigured projects",async()=>{
    for(const req of [request("unconfigured"),request("a",{tenantId:"b"}),request("a",{input:{projectId:"b"}}),
      request("b",{},{cookie:"x=y"}),request("b",{},{Authorization:"Bearer other"})]){
      expect((await POST(req)).ok).toBe(false);
    }
    m.verify.mockResolvedValue(false);
    expect((await POST(request("a"))).status).toBe(401);
    expect(m.fetch).not.toHaveBeenCalled();
  });
});

describe("owner-routed existing personal Mail workspaces",()=>{
  const personal={route:createHash("sha256").update("mail-owner").digest("hex").slice(0,32),projects:["existing"],secret:"d".repeat(64)};
  function enable(){vi.stubEnv("ZOEMAIL_WORKSPACE_OWNER_ROUTING_ENABLED","1");vi.stubEnv("ZOEMAIL_WORKSPACE_ROUTES",JSON.stringify([personal,...rows]));}
  it("is disabled by default, even for a configured personal peer",async()=>{
    vi.stubEnv("ZOEMAIL_WORKSPACE_ROUTES",JSON.stringify([personal,...rows]));
    expect((await POST(request("new-project"))).status).toBe(503);
    expect(m.owned).not.toHaveBeenCalled();expect(m.fetch).not.toHaveBeenCalled();
  });
  it("routes an unmapped owned project to the authenticated owner's existing peer",async()=>{
    enable();expect((await POST(request("new-project"))).status).toBe(200);
    expect(m.owned).toHaveBeenCalledWith({where:{id:"new-project",status:{not:"archived"},codeProject:{ownerId:"owner",archivedAt:null}},select:{id:true}});
    const [url,init]=m.fetch.mock.calls[0];
    expect(url).toBe("http://zoemail-"+personal.route+":3006/api/internal/workspace");
    expect(init.headers["x-zoemail-workspace"]).toBe(personal.secret);
    expect(JSON.parse(init.body).input.action).toBe("list");
  });
  it("does not forward foreign, missing or archived projects",async()=>{
    enable();m.owned.mockResolvedValue(null);
    expect((await POST(request("new-project"))).status).toBe(403);expect(m.fetch).not.toHaveBeenCalled();
  });
  it("requires the current session before any owner lookup or peer request",async()=>{
    enable();m.verify.mockResolvedValue(false);
    expect((await POST(request("new-project"))).status).toBe(401);
    expect(m.owned).not.toHaveBeenCalled();expect(m.fetch).not.toHaveBeenCalled();
  });
  it("never provisions a missing peer or accepts an injected owner route",async()=>{
    enable();m.read.mockResolvedValue({userId:"other",proof:{browser:"live"}});
    expect((await POST(request("new-project"))).status).toBe(503);
    expect((await POST(request("new-project",{route:personal.route}))).status).toBe(403);
    expect(m.owned).not.toHaveBeenCalled();expect(m.fetch).not.toHaveBeenCalled();
  });
  it("preserves static mapping and fails closed for malformed route maps",async()=>{
    enable();expect((await POST(request("a"))).status).toBe(200);
    expect(m.fetch.mock.calls[0][0]).toContain(rows[0].route);
    m.fetch.mockClear();vi.stubEnv("ZOEMAIL_WORKSPACE_ROUTES",JSON.stringify([personal,{...rows[0],secret:personal.secret}]));
    expect((await POST(request("new-project"))).status).toBe(503);expect(m.fetch).not.toHaveBeenCalled();
  });
});

describe("live directory",()=>{
  it("does not default to static routing on directory failure",async()=>{
    vi.stubEnv("ZOEMAIL_DIRECTORY_ENABLED","1");
    m.verify.mockResolvedValue(false);
    expect((await POST(request("a"))).status).toBe(401);
    expect(m.fetch).not.toHaveBeenCalled();
  });
});

it("derives separate private peer keys for every channel and business",async()=>{
  const {directoryPeer}=await import("@zoeskoul/platform-server/mail/directory");
  const env={...process.env,ZOEMAIL_DIRECTORY_ENABLED:"1",ZOEMAIL_DIRECTORY_WORKSPACE_KEY:"d".repeat(64),
    ZOEMAIL_DIRECTORY_AI_KEY:"e".repeat(64),ZOEMAIL_AI_ENABLED:"1"};
  const a=directoryPeer("WORKSPACE",rows[0].route,env);
  expect(a.origin).toBe("http://zoemail-"+rows[0].route+":3006");
  expect(a.secret).not.toBe(directoryPeer("WORKSPACE",rows[1].route,env).secret);
  expect(a.secret).not.toBe(directoryPeer("AI",rows[0].route,env).secret);
  expect(()=>directoryPeer("AI","https://example.org",env)).toThrow();
  expect(()=>directoryPeer("AI",rows[0].route,{...env,ZOEMAIL_DIRECTORY_WORKSPACE_KEY:env.ZOEMAIL_DIRECTORY_AI_KEY})).toThrow();
});
