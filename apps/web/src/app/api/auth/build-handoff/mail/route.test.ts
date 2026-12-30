import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),verify:vi.fn(),fetch:vi.fn()}));
vi.mock("server-only",()=>({}));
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
    ZOEMAIL_WORKSPACE_ENABLED:"1",ZOEMAIL_WORKSPACE_ROUTES:JSON.stringify(rows)
  }))vi.stubEnv(key,value);
  m.read.mockResolvedValue({userId:"owner",proof:{browser:"live"}});
  m.verify.mockResolvedValue(true);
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
