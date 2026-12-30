import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {accountsExchangeRequested,accountsStagingConfigured,accountsStagingOrigins,mailStagingRuntimeConfigured,expectedDatabaseLogin,logoutHome} from "@zoeskoul/app-config/accounts";
import {resolveAccountsEntry} from "@zoeskoul/app-config/accounts-entry";
import {resolveRequestedAuthCallback} from "@zoeskoul/app-config/auth-redirect";
const m=vi.hoisted(()=>({query:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("../prisma",()=>({prisma:{$queryRaw:m.query}}));
import {accountsExchangeConfig,accountsCanonicalRequestUrl,accountsExchangeCookieOptions,accountsMailExchangeOrigin,exchangeReturnUrl,accountsWebsiteRequestAllowed,createAccountsExchangeStore} from "./accountsExchangeProtocol";
import {assertAccountsStagingDatabase} from "./accountsStagingDatabase";
const config={website:accountsStagingOrigins.website,accounts:accountsStagingOrigins.accounts};
const env={ZOEMAIL_RUNTIME_LOGIN:"",ZOEMAIL_LOCAL:"",PAYMENT_RUNTIME:"",ZOEMAIL_STAGING_ENABLED:"0",ZOESKOUL_MAIL_ORIGIN:"",ZOESKOUL_COMMERCE_ORIGIN:"",NODE_ENV:"production",VERCEL_ENV:"",ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"true",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"false",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:config.website,ZOESKOUL_ACCOUNTS_ORIGIN:config.accounts,KEYCLOAK_ISSUER:accountsStagingOrigins.issuer,ZOESKOUL_GOOGLE_CLIENT_ID:"",ZOESKOUL_GOOGLE_CLIENT_SECRET:"",ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID:"7723978081845264423",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@zoebuild-handoff-redis:6379/0",ZOESKOUL_TRUSTED_BROWSER_ORIGINS:`${config.website},${accountsStagingOrigins.builder}`};
const identity={systemId:env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID,database:"zoeskoul",schema:"public",role:"zoeskoul_app",port:5432,replica:false};
beforeEach(()=>{for(const [k,v] of Object.entries(env))vi.stubEnv(k,v);m.query.mockReset();m.query.mockResolvedValue([identity]);});
afterEach(()=>vi.unstubAllEnvs());
describe("isolated HTTPS Accounts staging authority",()=>{
  it("uses exact HTTPS transport and secure cookies",()=>{expect(accountsExchangeConfig(env)).toEqual(config);expect(accountsExchangeCookieOptions(config).secure).toBe(true);expect(accountsWebsiteRequestAllowed(new Request(config.website+"/api/auth/accounts-entry",{headers:{host:"zoeskoul.test"}}),config)).toBe(true);expect(accountsWebsiteRequestAllowed(new Request(config.website+"/api/auth/accounts-entry",{headers:{host:"evil.example"}}),config)).toBe(false);});
  it.each([{ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"TRUE"},{ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"},{VERCEL_ENV:"preview"},{ZOESKOUL_ACCOUNTS_ORIGIN:"https://accounts.zoeskoul.com"},{KEYCLOAK_ISSUER:"https://id.zoeskoul.com/realms/live"},{ZOESKOUL_GOOGLE_CLIENT_ID:"live"},{DATABASE_URL:"postgresql://zoeskoul_app:fixture@remote:5432/zoeskoul"},{DATABASE_URL:env.DATABASE_URL+"&host=remote"},{ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@remote:6379/0"}])("rejects unsafe staging config %j",overrides=>{const bad={...env,...overrides};expect(accountsExchangeRequested(bad)).toBe(true);expect(accountsStagingConfigured(bad)).toBe(false);expect(accountsExchangeConfig(bad)).toBeNull();});
  it("does not accept the staging hosts under live or local authority flags",()=>{expect(accountsExchangeConfig({...env,ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"})).toBeNull();expect(accountsExchangeConfig({...env,NODE_ENV:"development",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"true"})).toBeNull();});
  it("keeps stage callbacks in the two approved product origins",()=>{for(const raw of ["https://zoeskoul.com/en", "https://accounts.zoeskoul.test/en", "https://evil.example/"]){const e=resolveAccountsEntry({locale:"en",query:{callbackUrl:raw},environment:"staging",websiteOrigin:config.website,accountsOrigin:config.accounts});expect(new URL(e.href!).searchParams.get("callbackUrl")).toBe(config.website+"/en");expect(resolveRequestedAuthCallback({rawCallbackUrl:raw,locale:"en",includeLocalApps:false})).toBe(config.website+"/en");}const e=resolveAccountsEntry({locale:"en",query:{callbackUrl:config.website+"/api/auth/build-handoff/issue?state=test"},environment:"staging",websiteOrigin:config.website,accountsOrigin:config.accounts});expect(new URL(e.href!).searchParams.get("callbackUrl")).toContain("/api/auth/build-handoff/issue");});
  it("permits only Keycloak flows and exact staging callbacks",async()=>{const redis={set:vi.fn().mockResolvedValue("OK"),get:vi.fn(),getdel:vi.fn()};const store=createAccountsExchangeStore(redis,config);await expect(store.begin({provider:"google",locale:"en",callbackUrl:config.website+"/en"})).rejects.toThrow("ACCOUNTS_FLOW_INVALID");await expect(store.begin({provider:"keycloak",locale:"en",callbackUrl:"https://zoeskoul.com/en"})).rejects.toThrow("ACCOUNTS_FLOW_INVALID");await expect(store.begin({provider:"keycloak",locale:"en",callbackUrl:config.website+"/en"})).resolves.toHaveProperty("flowId");expect(redis.set).toHaveBeenCalledTimes(1);});
  it("attests the actual staging database",async()=>{await expect(assertAccountsStagingDatabase()).resolves.toBeUndefined();m.query.mockResolvedValue([{...identity,systemId:"999999999999"}]);await expect(assertAccountsStagingDatabase()).rejects.toThrow("ACCOUNTS_STAGING_DATABASE_INVALID");m.query.mockResolvedValue([{...identity,replica:true}]);await expect(assertAccountsStagingDatabase()).rejects.toThrow("ACCOUNTS_STAGING_DATABASE_INVALID");});
});

// Mail shares the staging issuer, but its tickets cannot become Web tickets.
describe("native ZoeMail staging exchange admission",()=>{
  const origin="https://mail.zoeskoul.test";
  const input={provider:"keycloak",locale:"en",audience:"zoemail",callbackUrl:origin+"/"} as const;
  const live={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
  function enable(){
    vi.stubEnv("ZOEMAIL_STAGING_ENABLED","1");
    vi.stubEnv("ZOESKOUL_MAIL_ORIGIN",origin);
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS",env.ZOESKOUL_TRUSTED_BROWSER_ORIGINS+","+origin);
  }
  function exchange(){
    const records=new Map<string,string>();
    return createAccountsExchangeStore({
      async get(k){return records.get(k)??null;},
      async getdel(k){const v=records.get(k);records.delete(k);return v??null;},
      async set(k,v){if(records.has(k))return null;records.set(k,v);return "OK";}
    },config);
  }
  it("defaults closed, even for the configured browser origin",async()=>{
    enable();vi.stubEnv("ZOEMAIL_STAGING_ENABLED","0");
    expect(accountsMailExchangeOrigin(config)).toBeNull();
    await expect(exchange().begin(input)).rejects.toThrow("ACCOUNTS_FLOW_INVALID");
  });
  it.each([
    {ZOESKOUL_MAIL_ORIGIN:"https://mail.zoeskoul.com"},
    {ZOESKOUL_TRUSTED_BROWSER_ORIGINS:env.ZOESKOUL_TRUSTED_BROWSER_ORIGINS},
    {ZOESKOUL_COMMERCE_ORIGIN:origin},
    {ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"},
    {ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID:""},
    {DATABASE_URL:"postgresql://zoeskoul_app:fixture@remote:5432/zoeskoul"},
    {ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@remote:6379/0"},
    {KEYCLOAK_ISSUER:"https://id.zoeskoul.com/realms/live"},
  ])("rejects invalid staging configuration %j",async overrides=>{
    enable();for(const [k,v] of Object.entries(overrides))vi.stubEnv(k,v);
    expect(accountsMailExchangeOrigin(config)).toBeNull();
    await expect(exchange().begin(input)).rejects.toThrow("ACCOUNTS_FLOW_INVALID");
  });
  it("requires the exact root, explicit audience and staging Keycloak",async()=>{
    enable();const store=exchange();
    expect(accountsMailExchangeOrigin(config)).toBe(origin);
    expect(accountsMailExchangeOrigin(live)).toBeNull();
    expect(()=>exchangeReturnUrl(live,"flow","ticket","zoemail")).toThrow("ACCOUNTS_PRODUCT_DISABLED");
    for(const callbackUrl of [origin+"/other",origin+"/?next=1",origin+"/#fragment","https://mail.zoeskoul.com/","http://mail.localhost:3006/",config.website+"/"]){
      await expect(store.begin({...input,callbackUrl})).rejects.toThrow("ACCOUNTS_FLOW_INVALID");
    }
    await expect(store.begin({...input,provider:"google"})).rejects.toThrow("ACCOUNTS_FLOW_INVALID");
    await expect(store.begin({...input,audience:undefined})).rejects.toThrow("ACCOUNTS_FLOW_INVALID");
    await expect(store.begin({provider:"keycloak",locale:"en",callbackUrl:config.website+"/en"})).resolves.toHaveProperty("flowId");
    expect(accountsExchangeCookieOptions(config).secure).toBe(true);
  });
  it("does not let silent exchange bypass the staging provider or Mail audience",async()=>{
    enable();const store=exchange();
    const proof={epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000};
    const web=await store.begin({provider:"keycloak",locale:"en",callbackUrl:config.website+"/en",silent:true});
    expect((await store.read(web.flowId))?.silent).toBe(true);
    expect(await store.issue(web.flowId,{userId:"owner",provider:"google",authority:proof})).toBeNull();
    const mail=await store.begin({...input,silent:true});
    expect((await store.read(mail.flowId))?.silent).toBeUndefined();
    const ticket=await store.issue(mail.flowId,{userId:"owner",provider:"keycloak",authority:proof});
    expect(ticket).toBeTruthy();
    expect(await store.redeem(mail.flowId,ticket!,mail.browserState)).toBeNull();
  });
  it("keeps a Mail ticket bound to its audience, browser and one redemption",async()=>{
    enable();const store=exchange();
    const issue=async()=>{
      const {flowId,browserState}=await store.begin(input);
      const ticket=await store.issue(flowId,{userId:"owner",provider:"keycloak",authority:{epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000}});
      expect(ticket).toBeTruthy();
      expect(exchangeReturnUrl(config,flowId,ticket!,"zoemail").origin).toBe(origin);
      return [flowId,ticket!,browserState] as const;
    };
    const first=await issue();
    expect((await store.redeem(...first,"zoemail"))?.userId).toBe("owner");
    expect(await store.redeem(...first,"zoemail")).toBeNull();
    expect(await store.redeem(...await issue())).toBeNull();
    const [flow,ticket]=await issue();
    expect(await store.redeem(flow,ticket,first[2],"zoemail")).toBeNull();
    const pending=await issue();vi.stubEnv("ZOEMAIL_STAGING_ENABLED","0");
    expect(await store.redeem(...pending,"zoemail")).toBeNull();
  });
});


describe("restricted native Mail runtime",()=>{
  const origin="https://mail.zoeskoul.test", login="zoe_mail_tenant_stage";
  const mailEnv={...env,ZOEMAIL_RUNTIME_LOGIN:login,ZOEMAIL_BUSINESS:"test-business",
    ZOEMAIL_STAGING_ENABLED:"1",ZOESKOUL_MAIL_ORIGIN:origin,AUTH_URL:origin,AUTH_SECRET:"s".repeat(40),NEXTAUTH_URL:"",
    DATABASE_URL:env.DATABASE_URL.replace("zoeskoul_app",login),
    ZOESKOUL_TRUSTED_BROWSER_ORIGINS:env.ZOESKOUL_TRUSTED_BROWSER_ORIGINS+","+origin};
  function enable(){for(const [k,v] of Object.entries(mailEnv))vi.stubEnv(k,v);}
  it("admits only the explicitly pinned tenant login without changing the normal role",()=>{
    enable();expect(mailStagingRuntimeConfigured()).toBe(true);expect(expectedDatabaseLogin()).toBe("zoeskoul_app");
    expect(accountsExchangeConfig()).toEqual(config);expect(accountsMailExchangeOrigin(config)).toBe(origin);
  });
  it.each([
    {ZOEMAIL_RUNTIME_LOGIN:""},{ZOEMAIL_RUNTIME_LOGIN:"zoeskoul_app"},{ZOEMAIL_RUNTIME_LOGIN:"postgres"},
    {DATABASE_URL:env.DATABASE_URL},{ZOEMAIL_BUSINESS:""},{ZOEMAIL_LOCAL:"1"},{PAYMENT_RUNTIME:"canonical"},
    {AUTH_URL:config.accounts},{AUTH_SECRET:"short"},{NEXTAUTH_URL:config.website},
    {ZOEMAIL_STAGING_ENABLED:"0"},{ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true"},{NODE_ENV:"development"},
  ])("fails closed for invalid runtime %j",overrides=>{
    enable();for(const [k,v] of Object.entries(overrides))vi.stubEnv(k,v);
    expect(mailStagingRuntimeConfigured()).toBe(false);
  });
  it("requires the exact ingress Host, forwarded HTTPS and port for Mail",()=>{
    enable();const headers={host:"mail.zoeskoul.test","x-forwarded-host":"mail.zoeskoul.test","x-forwarded-proto":"https","x-forwarded-port":"443"};
    const request=(url:string,change:Record<string,string>={})=>new Request(url,{headers:{...headers,...change}});
    expect(accountsCanonicalRequestUrl(request(origin+"/api/health"),config,"zoemail")?.href).toBe(origin+"/api/health");
    expect(accountsCanonicalRequestUrl(request("https://127.0.0.1:3006/api/health"),config,"zoemail")?.href).toBe(origin+"/api/health");
    const changes: Record<string,string>[] = [
      {host:"evil.example"},
      {"x-forwarded-host":"evil.example"},
      {"x-forwarded-proto":"http"},
      {"x-forwarded-port":"3006"},
      {forwarded:"for=127.0.0.1"},
    ];
    for(const change of changes)
      expect(accountsCanonicalRequestUrl(request(origin+"/api/health",change),config,"zoemail")).toBeNull();
    expect(accountsCanonicalRequestUrl(request("https://evil.example:3006/api/health"),config,"zoemail")).toBeNull();
  });
  it("requires both actual staging cluster and restricted enabled tenant",async()=>{
    enable();m.query.mockResolvedValueOnce([{...identity,role:login}]).mockResolvedValueOnce([{ok:true}]);
    await expect(assertAccountsStagingDatabase()).resolves.toBeUndefined();
    m.query.mockResolvedValueOnce([{...identity,role:login}]).mockResolvedValueOnce([{ok:false}]);
    await expect(assertAccountsStagingDatabase()).rejects.toThrow("ACCOUNTS_STAGING_DATABASE_INVALID");
    m.query.mockResolvedValueOnce([{...identity,role:"zoeskoul_app"}]);
    await expect(assertAccountsStagingDatabase()).rejects.toThrow("ACCOUNTS_STAGING_DATABASE_INVALID");
  });
  it("allows a Mail logout return only in explicitly enabled staging",()=>{
    enable();expect(logoutHome(config.website,"zoemail","en").href).toBe(origin+"/");
    expect(()=>logoutHome("https://zoeskoul.com","zoemail","en")).toThrow();
    vi.stubEnv("ZOEMAIL_STAGING_ENABLED","0");expect(()=>logoutHome(config.website,"zoemail","en")).toThrow();
  });
});

describe("Mail production exchange",()=>{
  it("requires independent exact-origin admission and single-use provider-bound audience",async()=>{
    const prod={website:"https://zoeskoul.com",accounts:"https://accounts.zoeskoul.com"};
    const origin="https://mail.zoeskoul.com";
    for(const [key,value] of Object.entries({ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",
      ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:prod.website,ZOESKOUL_ACCOUNTS_ORIGIN:prod.accounts,
      ZOESKOUL_MAIL_ORIGIN:origin,ZOESKOUL_TRUSTED_BROWSER_ORIGINS:origin})) vi.stubEnv(key,value);
    expect(accountsMailExchangeOrigin(prod)).toBeNull();
    vi.stubEnv("ZOEMAIL_PRODUCTION_ENABLED","1");
    expect(accountsMailExchangeOrigin(prod)).toBe(origin);
    const records=new Map<string,string>();
    const store=createAccountsExchangeStore({
      async get(k){return records.get(k)??null;},
      async getdel(k){const v=records.get(k);records.delete(k);return v??null;},
      async set(k,v){if(records.has(k))return null;records.set(k,v);return "OK";}
    },prod);
    const input={provider:"keycloak",locale:"en",audience:"zoemail",callbackUrl:origin+"/",silent:true} as const;
    for(const override of [{callbackUrl:origin+"/other"},{audience:undefined}])
      await expect(store.begin({...input,...override})).rejects.toThrow();
    const {flowId,browserState}=await store.begin(input);
    expect((await store.read(flowId))?.silent).toBe(true);
    const authority={epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000,browser:"d".repeat(64)};
    const google={userId:"owner",provider:"google" as const,authority};
    const ticket=await store.issue(flowId,google);
    const pending=await store.begin(input);
    const selected=await store.selectMailProvider(pending.flowId,"google",true);
    expect(selected).toBeTruthy();
    expect(await store.selectMailProvider(pending.flowId,"keycloak",false)).toBeNull();
    expect(await store.read(selected!)).toMatchObject({switchAccount:true,provider:"google"});
    expect((await store.read(selected!))?.silent).toBeUndefined();
    expect(await store.issue(selected!,{...google,provider:"keycloak"})).toBeNull();
    const chosen=await store.issue(selected!,google);
    expect(await store.redeem(selected!,chosen!,pending.browserState,"zoemail")).toMatchObject(google);
    expect((await store.redeem(flowId,ticket!,browserState,"zoemail"))?.userId).toBe("owner");
    expect(await store.redeem(flowId,ticket!,browserState,"zoemail")).toBeNull();
  });
});
