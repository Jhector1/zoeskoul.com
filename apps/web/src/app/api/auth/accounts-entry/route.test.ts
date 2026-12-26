import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
const mocks = vi.hoisted(()=>({auth:vi.fn(),signIn:vi.fn()}));
vi.mock("@/lib/auth",()=>mocks);
vi.mock("server-only",()=>({}));
import {POST} from "./route";
const accounts="https://accounts.zoeskoul.com";
const callbackUrl="https://build.zoeskoul.com/fr/projects/example?tab=files";
function request(origin=accounts){return new Request("https://zoeskoul.com/api/auth/accounts-entry",{method:"POST",headers:{Origin:origin,"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({provider:"google",locale:"fr",callbackUrl})});}
beforeEach(()=>{
  vi.clearAllMocks();
  vi.stubEnv("NODE_ENV","production");vi.stubEnv("VERCEL_ENV","");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","");vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","");
  mocks.auth.mockResolvedValue(null);mocks.signIn.mockResolvedValue("https://accounts.google.com/o/oauth2/v2/auth?state=opaque");
});
afterEach(()=>vi.unstubAllEnvs());
describe("Accounts to Web Auth.js compatibility bridge",()=>{
  it("uses the existing provider authority and a 303 navigation",async()=>{
    const response=await POST(request());
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://accounts.google.com/o/oauth2/v2/auth?state=opaque");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(mocks.signIn).toHaveBeenCalledWith("google",{redirect:false,redirectTo:callbackUrl});
  });
  it("reuses the existing Web session rather than starting another OAuth flow",async()=>{
    mocks.auth.mockResolvedValue({user:{id:"existing"}});
    const response=await POST(request());
    expect(response.status).toBe(303);expect(response.headers.get("location")).toBe(callbackUrl);expect(mocks.signIn).not.toHaveBeenCalled();
  });
  it("rejects a foreign origin before consulting authentication",async()=>{
    expect((await POST(request("https://evil.example"))).status).toBe(403);
    expect(mocks.auth).not.toHaveBeenCalled();expect(mocks.signIn).not.toHaveBeenCalled();
  });
  it("fails closed before consulting a legacy session when production cutover is misconfigured",async()=>{
    vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","upgrade");
    mocks.auth.mockResolvedValue({user:{id:"existing"}});
    expect((await POST(request())).status).toBe(503);
    expect(mocks.auth).not.toHaveBeenCalled();expect(mocks.signIn).not.toHaveBeenCalled();
  });
  it("returns to the original safe UI on provider initiation failure",async()=>{
    mocks.signIn.mockRejectedValueOnce(Error("provider unavailable"));
    const response=await POST(request());const destination=new URL(response.headers.get("location")!);
    expect(response.status).toBe(303);expect(destination.origin).toBe("https://zoeskoul.com");expect(destination.pathname).toBe("/fr/authenticate");expect(destination.searchParams.get("callbackUrl")).toBe(callbackUrl);expect(destination.searchParams.get("error")).toBe("OAuthSignin");
  });
});
