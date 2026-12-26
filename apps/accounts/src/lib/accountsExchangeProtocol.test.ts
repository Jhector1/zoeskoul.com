import {describe,expect,it,vi} from "vitest";
import {accountsExchangeConfig,accountsExchangeRequested,accountsWebsiteRequestAllowed,accountsAuthHostConfigured,accountsExchangeEnvironment,accountsExchangeCookieOptions,accountsTokenSecureCookie,createAccountsExchangeStore,exchangeOpaque,flowUrl,parseFlowUrl,ACCOUNTS_START_PATH,ACCOUNTS_ISSUE_PATH,ACCOUNTS_FLOW_SECONDS,ACCOUNTS_TICKET_SECONDS,exchangeReturnUrl,type AccountsExchangeRedis} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
vi.mock("server-only",()=>({}));
const config={website:"http://localhost:3000",accounts:"http://127.0.0.1:3005"};
const env={NODE_ENV:"development",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"true",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:config.website,ZOESKOUL_ACCOUNTS_ORIGIN:config.accounts};
const input={provider:"google" as const,locale:"fr",callbackUrl:config.website+"/fr/profile?tab=account"};
const identity={userId:"account-id",provider:"google" as const,authority:{epoch:"12345678-1234-4234-8234-123456789012",expiresAt:Date.now()+600000}};
function fixture(transport=config){
  let time=0;
  const records=new Map<string,{value:string;expires:number}>();
  const get=(key:string)=>{const r=records.get(key);return r && r.expires>time?r.value:null;};
  const redis:AccountsExchangeRedis={async set(key,value,_mode,seconds){if(get(key))return null;records.set(key,{value,expires:time+seconds});return "OK";},async get(key){return get(key);},async getdel(key){const v=get(key);records.delete(key);return v;}};
  return {store:createAccountsExchangeStore(redis,transport),advance:(seconds:number)=>{time+=seconds;},records};
}
describe("Accounts central local exchange",()=>{
  it("is disabled in production, test, preview or without explicit opt-in",()=>{
    for(const change of [{NODE_ENV:"production"},{NODE_ENV:"test"},{VERCEL_ENV:"preview"},{ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false"}])expect(accountsExchangeConfig({...env,...change})).toBeNull();
    expect(accountsExchangeConfig(env)).toEqual(config);
  });
  it("admits only explicit production reauthentication with exact HTTPS origins",()=>{
    const prod={NODE_ENV:"production",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"https://zoeskoul.com",ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com"};
    expect(accountsExchangeRequested(prod)).toBe(true);
    expect(accountsExchangeConfig(prod)).toEqual({website:prod.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN,accounts:prod.ZOESKOUL_ACCOUNTS_ORIGIN});
    for(const change of [{ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"false"},{ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"true"},{ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"upgrade"},{ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"TRUE"},{VERCEL_ENV:"preview"},{ZOESKOUL_ACCOUNTS_ORIGIN:"https://evil.example"},{ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:"http://localhost:3000"}]){
      expect(accountsExchangeRequested({...prod,...change})).toBe(true);
      expect(accountsExchangeConfig({...prod,...change})).toBeNull();
    }
    expect(accountsExchangeRequested({...prod,ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"false"})).toBe(false);
  });
  it("admits only the actual canonical HTTPS Web request host",()=>{
    const prod={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
    const req=(url:string,host?:string)=>new Request(url,{headers:host?{Host:host}: {"X-Forwarded-Host":"zoeskoul.com"}});
    expect(accountsWebsiteRequestAllowed(req(prod.website,"zoeskoul.com"),prod)).toBe(true);
    expect(accountsWebsiteRequestAllowed(req(prod.website,"evil.example"),prod)).toBe(false);
    expect(accountsWebsiteRequestAllowed(req(prod.website),prod)).toBe(false);
    expect(accountsWebsiteRequestAllowed(req("http://zoeskoul.com","zoeskoul.com"),prod)).toBe(false);
  });
  it("requires separate cookie hosts and an exact per-service Auth.js URL",()=>{
    expect(accountsExchangeConfig({...env,ZOESKOUL_ACCOUNTS_ORIGIN:"http://localhost:3005"})).toBeNull();
    expect(accountsExchangeConfig({...env,ZOESKOUL_ACCOUNTS_ORIGIN:"https://evil.example"})).toBeNull();
    expect(accountsAuthHostConfigured(config,"accounts",{AUTH_URL:config.website,AUTH_SECRET:"x".repeat(32)})).toBe(false);
    expect(accountsAuthHostConfigured(config,"accounts",{AUTH_URL:config.accounts,AUTH_SECRET:"x".repeat(32)})).toBe(true);
  });
  it("preserves the exact validated callback and does not put user data in the browser URL",async()=>{
    const {store}=fixture();const flow=await store.begin(input);
    expect(await store.read(flow.flowId)).toMatchObject(input);
    const ticket=(await store.issue(flow.flowId,identity))!;
    expect(await store.read(flow.flowId)).toBeNull();
    const url=exchangeReturnUrl(config,flow.flowId,ticket);
    expect(url.origin).toBe(config.website);expect(url.href).not.toContain(identity.userId);expect(url.href).not.toContain(flow.browserState);
    expect(await store.redeem(flow.flowId,ticket,flow.browserState)).toMatchObject({...input,...identity});
  });
  it("rejects missing or expired session proofs and preserves the absolute deadline",async()=>{
    const {store}=fixture();const flow=await store.begin(input);
    expect(await store.issue(flow.flowId,{...identity,authority:{...identity.authority,expiresAt:Date.now()-1}})).toBeNull();
    const ticket=(await store.issue(flow.flowId,identity))!;
    expect((await store.redeem(flow.flowId,ticket,flow.browserState))?.authority).toEqual(identity.authority);
  });
  it("atomically allows only one issuer and one redeemer",async()=>{
    const {store}=fixture();const flow=await store.begin(input);
    const issued=await Promise.all([store.issue(flow.flowId,identity),store.issue(flow.flowId,identity)]);
    expect(issued.filter(Boolean)).toHaveLength(1);
    const ticket=issued.find(Boolean)!;
    const redeemed=await Promise.all([store.redeem(flow.flowId,ticket,flow.browserState),store.redeem(flow.flowId,ticket,flow.browserState)]);
    expect(redeemed.filter(Boolean)).toHaveLength(1);
  });
  it("rejects mismatched provider, flow, and browser proof",async()=>{
    const {store}=fixture();const flow=await store.begin(input);
    expect(await store.issue(flow.flowId,{...identity,provider:"keycloak"})).toBeNull();
    const ticket=(await store.issue(flow.flowId,identity))!;
    expect(await store.redeem(flow.flowId,ticket,exchangeOpaque())).toBeNull();
    expect(await store.redeem(flow.flowId,ticket,flow.browserState)).toBeNull();
    const flow2=await store.begin(input);const ticket2=(await store.issue(flow2.flowId,identity))!;
    expect(await store.redeem(flow.flowId,ticket2,flow2.browserState)).toBeNull();
  });
  it("fails closed for expired flows and tickets",async()=>{
    const {store,advance}=fixture();const flow=await store.begin(input);advance(ACCOUNTS_FLOW_SECONDS);
    expect(await store.issue(flow.flowId,identity)).toBeNull();
    const flow2=await store.begin(input);const ticket=(await store.issue(flow2.flowId,identity))!;advance(ACCOUNTS_TICKET_SECONDS);
    expect(await store.redeem(flow2.flowId,ticket,flow2.browserState)).toBeNull();
  });
  it("rejects foreign callbacks, auth loops and malformed flow URLs",async()=>{
    const {store}=fixture();for(const callbackUrl of ["https://evil.example/",config.accounts+"/authenticate",config.website+"/api/auth/logout"])await expect(store.begin({...input,callbackUrl})).rejects.toThrow();
    const id=exchangeOpaque();const url=flowUrl(config,ACCOUNTS_START_PATH,id);
    expect(parseFlowUrl(url.href,config,ACCOUNTS_START_PATH)).toBe(id);
    expect(parseFlowUrl(url.href,config,ACCOUNTS_ISSUE_PATH)).toBeNull();
    expect(parseFlowUrl(url.href+"&flow="+id,config,ACCOUNTS_START_PATH)).toBeNull();
    expect(parseFlowUrl(url.href.replace(config.accounts,"http://evil.example"),config,ACCOUNTS_START_PATH)).toBeNull();
  });
  it("preserves the established ZoeBuild handoff target without a second Builder session system",async()=>{
    const {store}=fixture();const callbackUrl=config.website+"/api/auth/build-handoff/issue?state="+"a".repeat(64)+"&returnTo=%2Ffr%2Fprojects";
    const flow=await store.begin({...input,callbackUrl});const ticket=(await store.issue(flow.flowId,identity))!;
    expect((await store.redeem(flow.flowId,ticket,flow.browserState))?.callbackUrl).toBe(callbackUrl);
  });
});

describe("HTTPS transport preparation (not production activation)",()=>{
  const production={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
  it("requires exact canonical HTTPS origins and leaves runtime production disabled",()=>{
    expect(accountsExchangeEnvironment(production)).toBe("production");
    expect(accountsExchangeEnvironment({...production,accounts:"https://accounts.zoeskoul.com.evil.example"})).toBeNull();
    expect(accountsExchangeEnvironment({...production,accounts:"http://accounts.zoeskoul.com"})).toBeNull();
    expect(accountsExchangeConfig({...env,NODE_ENV:"production",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:production.website,ZOESKOUL_ACCOUNTS_ORIGIN:production.accounts})).toBeNull();
  });
  it("uses host-only secure HTTPS state and the matching JWT cookie namespace",()=>{
    expect(accountsExchangeCookieOptions(production)).toEqual({httpOnly:true,sameSite:"lax",secure:true,path:"/api/auth/accounts-session/exchange"});
    expect(accountsTokenSecureCookie(production)).toBe(true);
    expect(accountsTokenSecureCookie(config)).toBe(false);
    expect(()=>accountsExchangeCookieOptions({...production,accounts:config.accounts})).toThrow();
  });
  it("never admits loopback callback destinations into HTTPS exchange records",async()=>{
    const {store}=fixture(production);
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS",config.website);
    try {await expect(store.begin(input)).rejects.toThrow();} finally {vi.unstubAllEnvs();}
    const callbackUrl=production.website+"/fr/profile?tab=account";
    const flow=await store.begin({...input,callbackUrl});
    const ticket=(await store.issue(flow.flowId,identity))!;
    expect((await store.redeem(flow.flowId,ticket,flow.browserState))?.callbackUrl).toBe(callbackUrl);
  });
});
