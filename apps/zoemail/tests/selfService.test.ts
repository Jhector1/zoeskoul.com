import {afterEach,expect,it,vi} from "vitest";
import {reviewedProvider,oauthHosts} from "../src/providerPolicy";
import {authorization,parseTokens,renew} from "../src/oauth";
import {displayError} from "../src/provider";

afterEach(()=>vi.unstubAllEnvs());
const profile={provider:"generic",imap:"imap.example.org",smtp:"smtp.example.org",port:587};
const env={...process.env,ZOEMAIL_SELF_SERVICE:"1",ZOEMAIL_DIRECTORY_PEER:"1",ZOEMAIL_BUSINESS:"one",ZOEMAIL_PROVIDER_CATALOG:JSON.stringify([profile])};
const box={...profile,tenantId:"one",email:"hello@example.org"};
it("accepts only a live tenant and exact reviewed pair without an address list",()=>{
  expect(reviewedProvider(box,env)).toBe(true);
  for(const patch of [{tenantId:"two"},{port:465},{imap:"other.example.org"},{smtp:"169.254.169.254"},{provider:"network-solutions"},{email:"hello@gmail.com"}])
    expect(reviewedProvider({...box,...patch},env)).toBe(false);
  expect(reviewedProvider(box,{...env,ZOEMAIL_APPROVED_ACCOUNTS:box.email})).toBe(false);
});
it.each(["google","microsoft"] as const)("requires provider OAuth and S256 for %s",p=>{
  const account={...box,...oauthHosts[p],provider:p};
  expect(reviewedProvider(account,env)).toBe(true);
  expect(reviewedProvider({...account,provider:"generic"},{...env,ZOEMAIL_PROVIDER_CATALOG:JSON.stringify([{...account,provider:"generic"}])})).toBe(false);
  expect(reviewedProvider({...account,smtp:"relay.example.org"},env)).toBe(false);
  vi.stubEnv("ZOEMAIL_SELF_SERVICE","1");vi.stubEnv("ZOEMAIL_DIRECTORY_PEER","1");
  expect(()=>authorization(p,box.email,"a".repeat(64),"b".repeat(64))).toThrow("OAUTH_UNAVAILABLE");
  vi.stubEnv("ZOEMAIL_"+p.toUpperCase()+"_CLIENT_ID","fixture");
  vi.stubEnv("ZOEMAIL_"+p.toUpperCase()+"_CLIENT_SECRET","private_value");
  const url=new URL(authorization(p,box.email,"a".repeat(64),"b".repeat(64)));
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.href).not.toContain("private_value");
  expect(url.href).not.toContain("b".repeat(64));
});
it("retains or rotates refresh credentials and redacts upstream failures",async()=>{
  const fresh={access_token:"temporary",expires_in:3600};
  expect(()=>parseTokens(fresh)).toThrow();
  const raw=JSON.stringify(parseTokens(fresh,"retained"));
  expect(await renew("google",raw)).toBe(raw);
  expect(parseTokens({...fresh,refresh_token:"rotated"},"old").refresh).toBe("rotated");
  expect(displayError(Error("temporary"))).toBe("PROVIDER_UNAVAILABLE");
});
