import {afterEach,describe,expect,it,vi} from "vitest";
vi.mock("server-only",()=>({}));
import {GET} from "../app/api/health/route";
afterEach(()=>vi.unstubAllEnvs());
describe("Accounts authority configuration health (not provider or database readiness)",()=>{
  it("preserves the credential-free candidate health and fails closed on invalid opt-in",async()=>{
    vi.stubEnv("NODE_ENV","production");vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","false");
    expect(await GET().json()).toEqual({ok:true,service:"accounts",mode:"web-authority-compatibility",oauthAuthority:false});
    vi.stubEnv("ZOESKOUL_ACCOUNTS_CENTRAL_PROD","true");vi.stubEnv("ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY","upgrade");
    const invalid=GET();expect(invalid.status).toBe(503);expect((await invalid.json()).oauthAuthority).toBe(false);
  });
  it("reports configured HTTPS authority without claiming external dependency readiness",async()=>{
    for(const [key,value] of Object.entries({NODE_ENV:"production",VERCEL_ENV:"",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com",AUTH_URL:"https://accounts.zoeskoul.com",NEXTAUTH_URL:"",AUTH_SECRET:"x".repeat(32)}))vi.stubEnv(key,value);
    const r=GET();expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,service:"accounts",mode:"central-authority-configured",oauthAuthority:true});
    vi.stubEnv("AUTH_URL","https://zoeskoul.com");expect(GET().status).toBe(503);
  });
});
