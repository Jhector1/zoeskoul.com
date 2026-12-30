import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({read:vi.fn(),single:vi.fn(),all:vi.fn(),authorize:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/auth/buildHandoffProtocol",()=>({isServiceAuthorized:m.authorize, handoffBuilderOrigin:()=>process.env.ZOESKOUL_BUILD_HANDOFF_ORIGIN}));
vi.mock("@/lib/auth/buildHandoffStore",()=>({builderLogoutAuthority:m.read,revokeBuildHandoffSession:m.single}));
vi.mock("@zoeskoul/platform-server/auth/globalLogout",()=>({beginLogout:m.all,logoutHeaders:{"Cache-Control":"no-store"}}));
import {POST} from "./route";
const hash="a".repeat(64);
function request(scope?:string){return new Request("http://localhost:3000/api/auth/build-handoff/revoke",{method:"POST",headers:{Authorization:"Bearer test","Content-Type":"application/json"},body:JSON.stringify({sessionHash:hash,...(scope?{scope}:{})})});}
beforeEach(()=>{
  vi.resetAllMocks();m.authorize.mockReturnValue(true);m.read.mockResolvedValue({userId:"owner",epoch:"original",binding:"digest",proof:{epoch:"original"}});
  m.all.mockResolvedValue("ticket");vi.stubEnv("ZOESKOUL_BUILD_HANDOFF_ORIGIN","https://zoebuild-editor.localhost");
  vi.stubEnv("NODE_ENV","development");vi.stubEnv("VERCEL_ENV","");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","true");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","http://localhost:3000");vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","http://127.0.0.1:3005");vi.stubEnv("AUTH_URL","http://localhost:3000");vi.stubEnv("NEXTAUTH_URL","");vi.stubEnv("AUTH_SECRET","x".repeat(32));
});
afterEach(()=>vi.unstubAllEnvs());
describe("Builder logout scope",()=>{
  it("retains session-only cleanup when no account scope is supplied",async()=>{
    expect((await POST(request())).status).toBe(204);expect(m.single).toHaveBeenCalledWith(hash);expect(m.all).not.toHaveBeenCalled();
  });
  it("uses only the authenticated Builder session to select the account for explicit logout",async()=>{
    expect(await (await POST(request("account"))).json()).toEqual({ticket:"ticket"});
    expect(m.read).toHaveBeenCalledWith(hash);
    expect(m.all).toHaveBeenCalledWith(expect.any(Object),{product:"builder",locale:"en"},"owner","original","digest",{epoch:"original"});expect(m.single).not.toHaveBeenCalled();
  });
  it("never revokes an account using an expired Builder session",async()=>{
    m.read.mockResolvedValue(null);expect(await (await POST(request("account"))).json()).toEqual({expired:true});expect(m.all).not.toHaveBeenCalled();
  });
  it("retains the existing production compatibility path",async()=>{
    vi.stubEnv("NODE_ENV","production");expect((await POST(request("account"))).status).toBe(204);expect(m.read).not.toHaveBeenCalled();expect(m.single).toHaveBeenCalledWith(hash);
  });
  it("uses browser-bound revocation in the explicitly admitted HTTPS mode, but not for cleanup",async()=>{
    vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_DEV","false");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","reauthenticate");
    vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","https://zoeskoul.com");vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","https://accounts.zoeskoul.com");vi.stubEnv("AUTH_URL","https://zoeskoul.com");
    expect((await POST(request("session"))).status).toBe(204);expect(m.all).not.toHaveBeenCalled();
    expect((await POST(request("account"))).status).toBe(503);
    vi.stubEnv("ZOESKOUL_BUILD_HANDOFF_ORIGIN","https://build.zoeskoul.com");
    expect((await POST(request("account"))).status).toBe(200);expect(m.all).toHaveBeenCalledOnce();
    vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","upgrade");expect((await POST(request("account"))).status).toBe(503);
  });
  it("requires service authentication",async()=>{
    m.authorize.mockReturnValue(false);expect((await POST(request("account"))).status).toBe(401);expect(m.all).not.toHaveBeenCalled();
  });
});
