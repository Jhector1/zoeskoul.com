import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {NextRequest} from "next/server";
import {GET, POST} from "./route";
const m = vi.hoisted(() => ({token:vi.fn(), identity:vi.fn(), signOut:vi.fn(), begin:vi.fn()}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({signOut:m.signOut}));
vi.mock("next-auth/jwt", () => ({getToken:m.token}));
vi.mock("@/lib/auth/buildHandoffStore", () => ({revokeUserBuildSessions:vi.fn()}));
vi.mock("@zoeskoul/platform-server/auth/accountsSessionAuthority", () => ({readActiveAccountsIdentity:m.identity}));
vi.mock("@zoeskoul/platform-server/auth/globalLogout", () => ({
  beginLogout:m.begin, logoutBinding:()=>"binding", logoutHeaders:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"},
}));
const web = "https://zoeskoul.com", accounts = "https://accounts.zoeskoul.com";
function request(headers = {},method = "POST") {
  return new NextRequest(web+"/api/auth/logout?locale=fr&product=builder&postLogoutRedirect=https://evil.test&id_token_hint=evil",
    {method, headers:{origin:web,host:"zoeskoul.com","sec-fetch-site":"same-origin",...headers}});
}
beforeEach(() => {
  vi.resetAllMocks();
  for (const [name,value] of Object.entries({NODE_ENV:"production",VERCEL_ENV:"",AUTH_URL:web,NEXTAUTH_URL:"",
    AUTH_SECRET:"x".repeat(32),ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false",
    ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",
    ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_ACCOUNTS_ORIGIN:accounts,ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:web}))
    vi.stubEnv(name,value);
  m.identity.mockResolvedValue({userId:"owner",provider:"keycloak",authority:{epoch:"original"},keycloakIdToken:"hint"});
  m.begin.mockResolvedValue("x".repeat(43));
});
afterEach(() => vi.unstubAllEnvs());
it("uses the Web proof and only sends the one-time ticket to Accounts", async () => {
  const r = await POST(request());
  expect(r.status).toBe(303);
  expect(r.headers.get("location")).toBe(accounts+"/api/auth/central/logout?ticket="+"x".repeat(43));
  expect(m.token).toHaveBeenCalledWith(expect.objectContaining({secureCookie:true}));
  expect(m.begin).toHaveBeenCalledWith({website:web,accounts},{product:"website",locale:"fr"},"owner","original","binding",{epoch:"original"});
  expect(m.signOut).toHaveBeenCalledWith({redirect:false,redirectTo:web+"/fr"});
  expect(m.begin.mock.invocationCallOrder[0]!).toBeLessThan(m.signOut.mock.invocationCallOrder[0]!);
});
it("blocks GET even on the same site", async () => {
  expect((await GET(request({},"GET"))).status).toBe(403);
  expect(m.token).not.toHaveBeenCalled();
});
it.each([{origin:""}, {origin:accounts}, {"sec-fetch-site":"cross-site"}, {authorization:"Bearer bad"}])("rejects invalid POST %j", async headers => {
  expect((await POST(request(headers))).status).toBe(403);
  expect(m.begin).not.toHaveBeenCalled();
  expect(m.signOut).not.toHaveBeenCalled();
});
it("limits expired Web logout to local cleanup", async () => {
  m.identity.mockResolvedValue(null);
  expect((await POST(request())).headers.get("location")).toBe(web+"/fr");
  expect(m.signOut).toHaveBeenCalledOnce();
  expect(m.begin).not.toHaveBeenCalled();
});
it("does not report success on stale epoch, outage or mismatched environment", async () => {
  m.begin.mockResolvedValueOnce(null).mockRejectedValueOnce(Error("unavailable"));
  expect((await POST(request())).status).toBe(409);
  expect((await POST(request())).status).toBe(503);
  vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","https://accounts.zoeskoul.test");
  expect((await POST(request())).status).toBe(503);
  expect(m.signOut).not.toHaveBeenCalled();
});
