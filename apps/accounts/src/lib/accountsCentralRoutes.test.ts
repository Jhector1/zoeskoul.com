import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {NextRequest} from "next/server";
import {exchangeOpaque,ACCOUNTS_START_PATH,ACCOUNTS_ISSUE_PATH} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
const m=vi.hoisted(()=>({
  config:{website:"http://localhost:3000",accounts:"http://127.0.0.1:3005"},
  token:vi.fn(),identity:vi.fn(),read:vi.fn(),issue:vi.fn(),signIn:vi.fn(),signOut:vi.fn(),revoke:vi.fn(),
}));
vi.mock("server-only",()=>({}));
vi.mock("./centralAuth",()=>({centralAuth:async()=>({signIn:m.signIn,signOut:m.signOut})}));
vi.mock("next-auth/jwt",()=>({getToken:m.token}));
vi.mock("@zoeskoul/platform-server/auth/accountsSessionAuthority",()=>({readActiveAccountsIdentity:m.identity}));
vi.mock("@zoeskoul/platform-server/auth/accountsExchangeStore",()=>({getAccountsExchangeStore:async()=>({read:m.read,issue:m.issue})}));
vi.mock("@zoeskoul/platform-server/auth/handoffRedis",()=>({getBuildHandoffRedisReady:vi.fn()}));
vi.mock("@zoeskoul/platform-server/auth/browserAuthority",()=>({endBrowserLogin:m.revoke}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{}}));
import {accountsRequestUrl} from "./accountsRequest";
import {GET as start,POST as selectProvider} from "../app/api/auth/central/start/route";
import {GET as issue} from "../app/api/auth/central/issue/route";
import {POST as logout} from "../app/api/auth/central/logout/route";
const flowId=exchangeOpaque(),ticket=exchangeOpaque();
const proof={epoch:"12345678-1234-4234-8234-123456789012",expiresAt:Date.now()+600000};
const identity={userId:"owner",provider:"google",authority:proof};
function flowRequest(path:string){return new NextRequest(`${m.config.accounts}${path}?flow=${flowId}`,{headers:{Host:new URL(m.config.accounts).host}});}
function logoutRequest(origin=m.config.accounts){return new NextRequest(`${m.config.accounts}/api/auth/central/logout?locale=en`,{method:"POST",headers:{Host:new URL(m.config.accounts).host,Origin:origin}});}
beforeEach(()=>{
  vi.resetAllMocks();
  vi.stubEnv("NODE_ENV","development");vi.stubEnv("VERCEL_ENV","");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","true");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN",m.config.website);
  vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN",m.config.accounts);
  vi.stubEnv("AUTH_URL",m.config.accounts);vi.stubEnv("NEXTAUTH_URL","");vi.stubEnv("AUTH_SECRET","x".repeat(32));
  m.token.mockResolvedValue({accounts_flow:flowId});m.identity.mockResolvedValue(identity);
  m.read.mockResolvedValue({provider:"google",locale:"en",callbackUrl:m.config.website+"/en/profile"});
  m.issue.mockResolvedValue(ticket);m.signIn.mockResolvedValue("https://accounts.google.com/o/oauth2/v2/auth");
  m.signOut.mockResolvedValue(undefined);m.revoke.mockResolvedValue(true);
});
afterEach(()=>vi.unstubAllEnvs());
describe("persistent central session routes",()=>{
  it("preserves the exact configured host despite NextRequest loopback normalization",()=>{
    const r=flowRequest(ACCOUNTS_START_PATH);
    expect(accountsRequestUrl(r,m.config)?.href).toBe(`${m.config.accounts}${ACCOUNTS_START_PATH}?flow=${flowId}`);
  });
  it("rejects production loopback without exact trusted ingress headers",()=>{
    const config={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
    const path=ACCOUNTS_START_PATH+"?flow="+flowId;
    const req=(origin:string,host:string)=>new NextRequest(origin+path,{headers:{Host:host}});
    expect(accountsRequestUrl(req(config.accounts,"accounts.zoeskoul.com"),config)?.href).toBe(config.accounts+path);
    expect(accountsRequestUrl(req("https://localhost","accounts.zoeskoul.com"),config)).toBeNull();
    expect(accountsRequestUrl(req("http://accounts.zoeskoul.com","accounts.zoeskoul.com"),config)).toBeNull();
    expect(accountsRequestUrl(req(config.accounts,"evil.example"),config)).toBeNull();
  });
  it("rejects missing, wrong and forwarded-only hosts before issuing a ticket",async()=>{
    for(const headers of [new Headers(),new Headers({Host:"localhost:3005"}),new Headers({Host:"evil.example","X-Forwarded-Host":"127.0.0.1:3005"})]){
      expect((await start(new NextRequest(`${m.config.accounts}${ACCOUNTS_START_PATH}?flow=${flowId}`,{headers}))).status).toBe(404);
    }
    expect(m.issue).not.toHaveBeenCalled();
  });
  it("rejects external or wrong-port request URLs even with the configured Host",async()=>{
    for(const origin of ["https://evil.example","http://localhost:3000","http://127.0.0.1:3006"]){
      expect((await start(new NextRequest(`${origin}${ACCOUNTS_START_PATH}?flow=${flowId}`,{headers:{Host:"127.0.0.1:3005"}}))).status).toBe(404);
    }
    expect(m.issue).not.toHaveBeenCalled();
  });
  it("keeps production and disabled pilot requests closed",async()=>{
    vi.stubEnv("NODE_ENV","production");expect((await start(flowRequest(ACCOUNTS_START_PATH))).status).toBe(404);
    vi.stubEnv("NODE_ENV","development");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","false");
    expect((await start(flowRequest(ACCOUNTS_START_PATH))).status).toBe(404);
    expect(m.issue).not.toHaveBeenCalled();
  });
  it("uses the secure production cookie namespace only after explicit HTTPS admission",async()=>{
    vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","false");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","reauthenticate");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","https://zoeskoul.com");vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","https://accounts.zoeskoul.com");vi.stubEnv("AUTH_URL","https://accounts.zoeskoul.com");
    const request=new NextRequest(`https://accounts.zoeskoul.com${ACCOUNTS_START_PATH}?flow=${flowId}`,{headers:{Host:"accounts.zoeskoul.com"}});
    const r=await start(request);expect(r.status).toBe(303);
    expect(new URL(r.headers.get("location")!).origin).toBe("https://zoeskoul.com");
    expect(m.token).toHaveBeenCalledWith(expect.objectContaining({secureCookie:true}));
    expect(m.signIn).not.toHaveBeenCalled();
    vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","upgrade");
    expect((await start(request)).status).toBe(404);
  });
  it("admits the production Next.js bind URL before rejecting bearer credentials",async()=>{
    vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","false");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_STAGING","false");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","reauthenticate");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","https://zoeskoul.com");vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","https://accounts.zoeskoul.com");vi.stubEnv("AUTH_URL","https://accounts.zoeskoul.com");
    const headers={host:"accounts.zoeskoul.com","x-forwarded-host":"accounts.zoeskoul.com","x-forwarded-proto":"https","x-forwarded-port":"443",authorization:"Bearer synthetic-probe"};
    const url=`https://0.0.0.0:3005${ACCOUNTS_START_PATH}`;
    expect((await start(new NextRequest(url,{headers}))).status).toBe(403);
    expect((await start(new NextRequest(url,{headers:{...headers,host:"evil.example"}}))).status).toBe(404);
    expect(m.read).not.toHaveBeenCalled();expect(m.signIn).not.toHaveBeenCalled();
  });
  it("reuses a valid same-provider SSO session without another OAuth request",async()=>{
    const r=await start(flowRequest(ACCOUNTS_START_PATH));expect(r.status).toBe(303);
    expect(new URL(r.headers.get("location")!).searchParams.get("ticket")).toBe(ticket);
    expect(m.issue).toHaveBeenCalledWith(flowId,identity);expect(m.signIn).not.toHaveBeenCalled();
  });
  it("requires fresh OAuth for a different provider or revoked SSO",async()=>{
    m.identity.mockResolvedValueOnce({...identity,provider:"keycloak"}).mockResolvedValueOnce(null);
    for(let i=0;i<2;i++)expect((await start(flowRequest(ACCOUNTS_START_PATH))).headers.get("location")).toContain("https://accounts.google.com/");
    expect(m.signIn).toHaveBeenCalledTimes(2);expect(m.issue).not.toHaveBeenCalled();
  });
  it("keeps the central cookie after the verified OAuth callback issues its ticket",async()=>{
    expect((await issue(flowRequest(ACCOUNTS_ISSUE_PATH))).status).toBe(303);
    expect(m.issue).toHaveBeenCalledWith(flowId,identity);expect(m.signOut).not.toHaveBeenCalled();
  });
  it("rejects an unrelated callback flow even with a valid central cookie",async()=>{
    m.token.mockResolvedValue({accounts_flow:exchangeOpaque()});
    expect((await issue(flowRequest(ACCOUNTS_ISSUE_PATH))).headers.get("location")).toContain("error=OAuthSignin");
    expect(m.issue).not.toHaveBeenCalled();
  });
  it("revokes the authenticated browser before clearing the local cookie",async()=>{
    const r=await logout(logoutRequest());expect(r.status).toBe(303);
    expect(m.revoke).toHaveBeenCalledWith("owner",proof);
    expect(m.revoke.mock.invocationCallOrder[0]!).toBeLessThan(m.signOut.mock.invocationCallOrder[0]!);
    expect(r.headers.get("location")).toBe(m.config.website+"/en");
  });
  it("rejects a cross-origin logout and reports revocation failure without claiming success",async()=>{
    expect((await logout(logoutRequest("https://evil.example"))).status).toBe(403);
    expect(m.revoke).not.toHaveBeenCalled();
    m.revoke.mockRejectedValueOnce(Error("DB_DOWN"));
    expect((await logout(logoutRequest())).status).toBe(503);expect(m.signOut).not.toHaveBeenCalled();
  });
  it("clears a stale cookie without revoking a newer account epoch",async()=>{
    m.identity.mockResolvedValue(null);expect((await logout(logoutRequest())).status).toBe(303);
    expect(m.revoke).not.toHaveBeenCalled();expect(m.signOut).toHaveBeenCalledOnce();
  });
});

it("rejects forged, duplicate and redirect-bearing provider selections",async()=>{
  const post=(suffix:string,origin=m.config.accounts)=>selectProvider(new NextRequest(
    m.config.accounts+ACCOUNTS_START_PATH+"?flow="+flowId+"&provider=google"+suffix,
    {method:"POST",headers:{Host:new URL(m.config.accounts).host,Origin:origin}}));
  expect((await post("","https://evil.example")).status).toBe(403);
  for(const suffix of ["&provider=keycloak","&switchAccount=false","&callbackUrl=https://evil.example"])
    expect((await post(suffix)).status).toBe(400);
  expect(m.issue).not.toHaveBeenCalled();
  expect(m.signIn).not.toHaveBeenCalled();
});
