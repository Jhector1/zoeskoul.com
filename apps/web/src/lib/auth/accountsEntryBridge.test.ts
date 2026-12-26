import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {parseAccountsEntry} from "./accountsEntryBridge";
const accounts = "https://accounts.zoeskoul.com";
const url = "https://zoeskoul.com/api/auth/accounts-entry";
const callbackUrl = "https://build.zoeskoul.com/fr/projects/a?tab=files#media";
function request(origin: string | null = accounts, overrides: Record<string,string> = {}, raw?: string) {
  return new Request(url, {method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded", ...(origin === null ? {} : {Origin:origin})}, body: raw ?? new URLSearchParams({provider:"google", locale:"fr", callbackUrl, ...overrides})});
}
beforeEach(()=>{
  vi.stubEnv("NODE_ENV","production");
  vi.stubEnv("VERCEL_ENV","");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","true");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_ORIGIN","");
  vi.stubEnv("ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN","");
  vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS","");
});
afterEach(()=>vi.unstubAllEnvs());
describe("Accounts navigation bridge admission",()=>{
  it.each(["google","keycloak"])("preserves the canonical destination for %s",async provider=>{
    const entry=await parseAccountsEntry(request(accounts,{provider}));
    expect(entry?.provider).toBe(provider);expect(entry?.callbackUrl).toBe(callbackUrl);
  });
  it.each([null,"null","https://evil.example","https://accounts.zoeskoul.com.evil.example","https://build.zoeskoul.com","http://accounts.zoeskoul.com","http://localhost:3005"])("rejects noncanonical Origin %s", async origin=>expect(await parseAccountsEntry(request(origin))).toBeNull());
  it.each(["https://evil.example","https://accounts.zoeskoul.com/fr/authenticate","https://zoeskoul.com/api/auth/logout","https://zoeskoul.com/fr/%61uthenticate","/\\evil.example"])("rejects a forged or looping callback %s",async raw=>expect(await parseAccountsEntry(request(accounts,{callbackUrl:raw}))).toBeNull());
  it("keeps the established builder ticket issuer",async()=>{
    const callbackUrl="https://zoeskoul.com/api/auth/build-handoff/issue?state="+"a".repeat(64)+"&returnTo=%2Ffr%2Fprojects";
    expect((await parseAccountsEntry(request(accounts,{callbackUrl})))?.callbackUrl).toBe(callbackUrl);
  });
  it("rejects duplicate form values, unsupported providers and oversized bodies",async()=>{
    expect(await parseAccountsEntry(request(accounts,{provider:"credentials"}))).toBeNull();
    expect(await parseAccountsEntry(request(accounts,{},"provider=google&provider=keycloak&locale=fr&callbackUrl="+encodeURIComponent(callbackUrl)))).toBeNull();
    expect(await parseAccountsEntry(request(accounts,{},"x="+"a".repeat(17000)))).toBeNull();
  });
  it("rejects fetch-mode requests and admits a top-level document navigation",async()=>{
    const fetchRequest=request();fetchRequest.headers.set("Sec-Fetch-Mode","cors");
    expect(await parseAccountsEntry(fetchRequest)).toBeNull();
    const navigation=request();navigation.headers.set("Sec-Fetch-Mode","navigate");navigation.headers.set("Sec-Fetch-Dest","document");
    expect((await parseAccountsEntry(navigation))?.callbackUrl).toBe(callbackUrl);
  });
  it("remains disabled without explicit production activation",async()=>{
    vi.stubEnv("ZOESKOUL_ACCOUNTS_ENTRY_ENABLED","");expect(await parseAccountsEntry(request())).toBeNull();
  });
});
