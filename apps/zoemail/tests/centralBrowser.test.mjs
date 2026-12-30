// Real browser, application screens, Next handlers, JWT decoding, audience and
// proof checks. Replace the OAuth provider, data stores and server actions.
// All hostnames are intercepted. DNS is disabled even for unexpected requests.
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import Layout from "../src/app/layout";
import {GET as accountsLogout} from "../../accounts/src/app/api/auth/central/logout/route";
import {POST as mailLogout} from "../src/app/api/auth/logout/route";
import {createServer} from "node:https";
import {execFileSync} from "node:child_process";
import {mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {createRequire} from "node:module";
import {pathToFileURL} from "node:url";
import {afterAll,afterEach,beforeAll,beforeEach,expect,it,vi} from "vitest";
import {chromium} from "@playwright/test";
import {NextRequest,NextResponse} from "next/server";
import {getProductionAppOrigin} from "@zoeskoul/app-config";
import {accountsApplication,mailApplication} from "@zoeskoul/app-config/accounts";
import {createAccountsExchangeStore,exchangeOpaque} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {rememberSignupCallback} from "@zoeskoul/platform-server/auth/signupContext";
import {readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {verifiedAccountsIdentity} from "../../web/src/lib/auth/accountsVerifiedIdentity";
import {GET as webStart} from "../../web/src/app/api/auth/synchronize/route";
import {POST as webEntry} from "../../web/src/app/api/auth/accounts-entry/route";
import {GET as webReturn} from "../../web/src/app/api/auth/accounts-session/exchange/route";
import {GET as builderIssue} from "../../web/src/app/api/auth/build-handoff/issue/route";
import {GET as builderStart} from "../../zoebuild/src/app/api/auth/handoff/start/route";
import {GET as builderReturn} from "../../zoebuild/src/app/api/auth/handoff/callback/route";
import {GET as start,POST as choose} from "../../accounts/src/app/api/auth/central/start/route";
import {GET as issue} from "../../accounts/src/app/api/auth/central/issue/route";
import {GET as callback} from "../../accounts/src/app/api/auth/[...nextauth]/route";
import Authenticate from "../../accounts/src/app/[locale]/authenticate/page";
import {POST as mailStart} from "../src/app/api/auth/start/route";
import {GET as mailReturn} from "../src/app/api/auth/accounts-session/exchange/route";
import {POST as mailCommand} from "../src/app/api/mail/route";
import {tenantSelector} from "../src/runtime";

const f=vi.hoisted(()=>({}));
vi.mock("server-only",()=>({}));
vi.mock("next/headers",()=>({cookies:async()=>new Map()}));
vi.mock("@zoeskoul/platform-server/auth/accountsExchangeStore",()=>({getAccountsExchangeStore:async()=>f.store}));
vi.mock("@zoeskoul/platform-server/auth/accountsStagingDatabase",()=>({assertAccountsStagingDatabase:async()=>{}}));
vi.mock("@zoeskoul/platform-server/auth/browserAuthority",()=>({
  endBrowserLogin:async(id,proof,revoke)=>{
    if(f.revoked || id!=="owner" || proof.browser!==f.authority.browser)return false;
    await revoke?.(id,proof.epoch,[]);
    f.revoked=true;
    return true;
  },
  browserActive:async(id,proof)=>!f.revoked && id==="owner" && proof.browser===f.authority.browser,
}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{
  zoeBuildGenerationAccountAuthority:{findUnique:async()=>({epoch:f.authority.epoch})},
}}));
vi.mock("@zoeskoul/db",()=>({getPrismaClient:()=>({$transaction:fn=>fn({}),$queryRaw:async()=>[{ok:true}]})}));
vi.mock("@zoeskoul/db/zoe-generation-authority",()=>({ensureGenerationAuthorityEpoch:vi.fn()}));
vi.mock("@zoeskoul/platform-server/mail/policy",()=>({businessContext:async(_,tenant,identity)=>{
  if(f.denied || tenant!=="fixture" || identity.userId!=="owner")throw Error("MAIL_DENIED");
}}));
vi.mock("../src/provider",()=>({need:(condition)=>{if(!condition)throw Error("INVALID_REQUEST");}}));
vi.mock("../src/workspaceCommand",()=>({
  workspaceCommand:async actor=>{
    f.mailIdentity=actor.identity;
    return Response.json({stamp:"fixture",result:{boxes:[],actions:[],letters:[]}});
  },
  workspaceError:error=>new Response(null,{status:error.message==="MAIL_SESSION_EXPIRED"?401:503}),
}));
vi.mock("../src/runtime",async original=>({...await original(),attestMailRuntime:async()=>{}}));
vi.mock("@zoeskoul/platform-auth",()=>({ACCOUNTS_EXCHANGE_PROVIDER:"zoe-accounts-exchange",readPlatformToken:opts=>getToken(opts),createPlatformAuth:options=>({
  signOut:async()=>{f.clear=true;},
  signIn:async(_,opts)=>establish(options.verifiedAccountsIdentity(),opts.redirectTo),
})}));
vi.mock("../../accounts/src/lib/centralAuth",()=>({centralAuth:async()=>({
  signOut:async()=>{f.clear=true;},
  signIn:async(provider,{redirectTo})=>{
    f.providers.push(provider);
    f.issue=new URL(redirectTo);
    return accounts+"/api/auth/callback/"+provider;
  },
  handlers:{GET:async request=>{
    const id=f.issue.searchParams.get("flow"), flow=await f.store.read(id);
    if(request.cookies.getAll().some(c=>c.name.startsWith(cookie)))throw Error("OAuth received an ambient account");
    rememberSignupCallback(flow.callbackUrl,id,flow.provider);
    if(f.conflict)return NextResponse.redirect(accounts+"/authenticate?error=OAuthAccountNotLinked");
    const response=NextResponse.redirect(f.issue);
    response.cookies.set(cookie,await token("accounts",flow.provider,id),cookieOptions);
    return response;
  }},
})}));
vi.mock("@/lib/auth",()=>({auth:async()=>null,signIn:async(_,opts)=>establish(verifiedAccountsIdentity(),opts.redirectTo)}));
vi.mock("@/lib/prisma",()=>({prisma:{user:{findUnique:async({where})=>where.id==="owner"?{id:"owner"}:null}}}));
vi.mock("@/lib/access/currentUserAccess",()=>({getCurrentUserAccess:async()=>({authenticated:true,user:{id:"owner"}})}));
vi.mock("@zoeskoul/platform-server/auth/handoffRedis",()=>({getBuildHandoffRedisReady:async()=>f.redis}));
vi.mock("@/lib/auth/buildHandoffStore",()=>({issueBuildHandoff:async grant=>{
  f.handoff={...grant,ticket:exchangeOpaque()};
  return f.handoff.ticket;
}}));
vi.mock("@/lib/auth/buildHandoff",async original=>({...await original(),
  exchangeHandoff:async(ticket,state,candidate)=>{
    if(ticket!==f.handoff.ticket || state!==f.handoff.state || f.handoff.userId!=="owner")return false;
    f.builder=candidate;
    return true;
  },
  readBuilderSession:async value=>({authenticated:value===f.builder,user:{id:f.handoff.userId}}),
}));
vi.mock("@/lib/billing/v1FreeChatPresentation",()=>({activateV1FreeAccountForVerifiedLogin:async()=>{}}));

const require=createRequire(import.meta.url);
const {build}=createRequire(require.resolve("tsx"))("esbuild");
const {encode,getToken}=await import(pathToFileURL(createRequire(new URL("../../accounts/package.json",import.meta.url)).resolve("next-auth/jwt")).href);
const accounts=accountsApplication.productionOrigin,mail=mailApplication.productionOrigin;
const website=getProductionAppOrigin("website"), builder=getProductionAppOrigin("zoebuild");
const cookie="__Secure-authjs.session-token",cookieOptions={httpOnly:true,secure:true,sameSite:"lax",path:"/"};
const key=tenantSelector("fixture"), login="zoe_mail_tenant_"+key;
const secret=origin=>(origin===mail?"a":origin===accounts?"b":"c").repeat(64);
const web=website+"/api/auth/synchronize?callbackUrl="+encodeURIComponent(website+"/en/profile");
const buildLogin=builder+"/api/auth/handoff/start?returnTo=/en/projects";
let browser,context,page,script,server;
function token(audience,provider,accounts_flow,authority=f.authority){
  return encode({secret:secret({accounts,website,zoemail:mail}[audience]),salt:cookie,
    token:{uid:"owner",provider,accounts_flow,accounts_audience:audience,accounts_authority:authority}});
}
async function establish(identity,callbackUrl){
  if(identity.id!=="owner" || identity.authority.browser!==f.authority.browser)throw Error("Wrong identity");
  f.pending=await token(process.env.AUTH_URL===mail?"zoemail":"website",identity.provider,undefined,identity.authority);
  return callbackUrl;
}
beforeAll(async()=>{
  const bundle=await build({stdin:{resolveDir:process.cwd(),loader:"tsx",contents:`
    import {createRoot} from "react-dom/client";
    import Mail from "./src/app/page";
    import Accounts from "../accounts/src/app/[locale]/authenticate/AccountsAuthenticateClient";
    createRoot(document.querySelector("main")).render(window.props ? <Accounts {...window.props}/> : <Mail/>);
  `},define:{"process.env.NODE_ENV":'"production"'},bundle:true,write:false,jsx:"automatic",loader:{".css":"empty"},outdir:"out"});
  script=bundle.outputFiles.find(x=>x.path.endsWith(".js")).text;
  const tmp=mkdtempSync(tmpdir()+"/mail-browser-");
  try {
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1","-subj","/CN=fixture.invalid",
      "-keyout",tmp+"/key","-out",tmp+"/cert"],{stdio:"ignore"});
    server=createServer({key:readFileSync(tmp+"/key"),cert:readFileSync(tmp+"/cert")},dispatch);
  } finally {rmSync(tmp,{recursive:true});}
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch({executablePath:process.env.ZOEMAIL_CHROMIUM,args:[
    "--host-resolver-rules=MAP * 127.0.0.1:"+server.address().port,"--disable-background-networking","--no-proxy-server",
  ]});
});
afterAll(async()=>{
  server?.close();
  server?.closeAllConnections();
  await browser?.close();
});
beforeEach(async()=>{
  const records=new Map();
  f.redis={
    async set(k,v){if(records.has(k))return null;records.set(k,v);return "OK";},
    async get(k){return records.get(k)??null;},
    async getdel(k){const value=records.get(k);records.delete(k);return value??null;},
  };
  Object.assign(f,{authority:{epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+600000,browser:"d".repeat(64)},
    revoked:false,conflict:false,denied:false,lost:false,providers:[],starts:0,errors:[],pending:null,builder:null,
    store:createAccountsExchangeStore(f.redis,{accounts,website}),clear:false});
  for(const [k,v] of Object.entries({
    NODE_ENV:"production",VERCEL_ENV:"",NEXTAUTH_URL:"",ZOEMAIL_LOCAL:"",ZOEMAIL_STAGING_ENABLED:"0",PAYMENT_RUNTIME:"",
    ZOEMAIL_PRODUCTION_ENABLED:"1",ZOESKOUL_ACCOUNTS_CENTRAL_PROD:"true",ZOESKOUL_ACCOUNTS_CENTRAL_DEV:"false",
    ZOESKOUL_ACCOUNTS_CENTRAL_STAGING:"false",ZOESKOUL_ACCOUNTS_ENTRY_ENABLED:"true",ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY:"reauthenticate",
    ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN:website,ZOESKOUL_ACCOUNTS_ORIGIN:accounts,ZOESKOUL_MAIL_ORIGIN:mail,
    ZOESKOUL_TRUSTED_BROWSER_ORIGINS:mail,ZOEMAIL_BUSINESS:"fixture",ZOEMAIL_DB_SYSTEM_ID:"7723978081845264423",
    DATABASE_URL:"postgresql://"+login+":fixture@zoeskoul-postgres17:5432/zoeskoul",
    ZOESKOUL_BUILD_HANDOFF_REDIS_URL:"redis://:fixture@zoebuild-handoff-redis:6379/0",
    ZOESKOUL_BUILD_HANDOFF_SECRET:"s".repeat(64),ZOESKOUL_BUILD_HANDOFF_ORIGIN:builder,
  }))vi.stubEnv(k,v);
  context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:"block"});
  page=await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror",e=>f.errors.push(e.message));
});
async function dispatch(request,response){
  try {
    const url=new URL(request.url,"https://"+request.headers.host);
    if(![accounts,mail,website,builder].includes(url.origin) || url.pathname==="/favicon.ico"){
      response.writeHead(404).end();return;
    }
    const headers={...request.headers,"x-forwarded-host":url.host,"x-forwarded-proto":"https","x-forwarded-port":"443"};
    if(url.origin===mail)headers["x-zoemail-route"]=key;
    const chunks=[];
    for await(const chunk of request)chunks.push(chunk);
    const req=new NextRequest(url,{headers,method:request.method,body:chunks.length?Buffer.concat(chunks):undefined});
    const res=await serve(req,url);
    if(f.clear){
      res.cookies.set(cookie,"",{...cookieOptions,maxAge:0});
      f.clear=false;
    }
    if(f.pending){
      if(!f.lost)res.cookies.set(cookie,f.pending,cookieOptions);
      f.pending=null;
    }
    const result=Object.fromEntries(res.headers);
    if(res.headers.has("set-cookie"))result["set-cookie"]=res.headers.getSetCookie();
    response.writeHead(res.status,result).end(await res.text());
  } catch(e){f.errors.push(e.message);response.writeHead(500).end();}
}
afterEach(async()=>{
  await context?.close();
  vi.unstubAllEnvs();
  expect(f.errors).toEqual([]);
});
async function serve(req,url){
  const {origin,pathname}=url;
  if(pathname==="/fixture.js")return new Response(script,{headers:{"content-type":"text/javascript"}});
  vi.stubEnv("AUTH_URL",origin);
  vi.stubEnv("AUTH_SECRET",secret(origin));
  vi.stubEnv("ZOEMAIL_RUNTIME_LOGIN",origin===mail?login:"");
  async function screen(props){
    const shell=props?"<html><body><main></main></body></html>":
      renderToStaticMarkup(await Layout({children:createElement("main")}));
    const client='<script>window.props='+JSON.stringify(props)+'</script><script src="/fixture.js"></script>';
    return new Response('<!doctype html>'+shell.replace("</body>",client+"</body>"),
      {headers:{"content-type":"text/html","referrer-policy":props?"strict-origin":"no-referrer"}});
  }
  if(origin===accounts){
    if(pathname==="/api/auth/central/start")return req.method==="POST"?choose(req):start(req);
    if(pathname==="/api/auth/central/logout")return accountsLogout(req);
    if(pathname==="/api/auth/central/issue")return issue(req);
    if(pathname.startsWith("/api/auth/callback/"))return callback(req);
    if(pathname==="/en/authenticate"){
      const component=await Authenticate({params:{locale:"en"},searchParams:Object.fromEntries(url.searchParams)});
      return screen(component.props);
    }
  }
  if(origin===mail){
    if(pathname==="/")return screen(null);
    if(pathname==="/api/auth/logout")return mailLogout(req);
    if(pathname==="/api/auth/start"){
      if(++f.starts>2)throw Error("Sign-in loop");
      return mailStart(req);
    }
    if(pathname==="/api/auth/accounts-session/exchange")return mailReturn(req);
    if(pathname==="/api/mail")return mailCommand(req);
  }
  if(origin===website){
    if(pathname==="/api/auth/synchronize")return webStart(req);
    if(pathname==="/api/auth/accounts-entry")return webEntry(req);
    if(pathname==="/api/auth/accounts-session/exchange")return webReturn(req);
    if(pathname==="/api/auth/build-handoff/issue")return builderIssue(req);
    if(pathname==="/en/profile"){
      const identity=await readActiveAccountsIdentity(await getToken({req,secret:secret(website),secureCookie:true}),"website");
      return new Response(identity?.userId??"anonymous");
    }
  }
  if(origin===builder){
    if(pathname==="/api/auth/handoff/start")return builderStart(req);
    if(pathname==="/api/auth/handoff/callback")return builderReturn(req);
    if(pathname==="/en/projects" && f.builder && req.cookies.get("__Host-zoebuild-session")?.value===f.builder)
      return new Response(f.handoff.userId);
  }
  throw Error("Unexpected path "+pathname);
}
async function open(url){
  await page.goto(url);
  await page.getByText("owner",{exact:true}).waitFor();
}
async function inbox(){
  await page.locator('form[action="/api/auth/logout"]').waitFor();
  expect(f.mailIdentity.userId).toBe("owner");
}
async function existing(provider,proof){
  await context.addCookies([{url:accounts,name:cookie,value:await token("accounts",provider,undefined,proof),secure:true,httpOnly:true}]);
}
it("fresh ZoeSkoul → ZoeBuild → ZoeMail reuses the Google lease across reload",async()=>{
  await page.goto(web);
  await page.getByText("ZoeSkoul",{exact:true}).waitFor();
  await page.getByRole("button",{name:/Google/}).click();
  await page.getByText("owner",{exact:true}).waitFor();
  await open(buildLogin);
  await page.goto(mail);
  await inbox();
  await page.reload();
  await inbox();
  expect(f.mailIdentity.provider).toBe("google");
  expect(f.providers).toEqual(["google"]);
  expect(f.starts).toBe(1);
});
it("fresh ZoeMail → ZoeBuild → ZoeSkoul preserves the Mail audience and Keycloak account",async()=>{
  await page.goto(mail);
  await page.getByText("ZoeMail",{exact:true}).waitFor();
  await page.getByRole("button",{name:/Continue with SSO/}).click();
  await inbox();
  await open(buildLogin);
  await open(web);
  expect(f.providers).toEqual(["keycloak"]);
});
it("an existing Accounts session goes directly to Mail",async()=>{
  await existing("google");
  await page.goto(mail);
  await inbox();
  expect(f.providers).toEqual([]);
});
it("lost local cookies stop after one exchange",async()=>{
  await existing("keycloak");
  f.lost=true;
  const returned=page.waitForResponse(r=>r.url().includes("/accounts-session/exchange"));
  await page.goto(mail);
  await returned;
  await page.getByText("Continue with Zoe Accounts").waitFor();
  expect(f.starts).toBe(1);
  expect(f.providers).toEqual([]);
});
it.each(["expired","revoked"])("%s lease requires interaction",async state=>{
  f.revoked=state==="revoked";
  await existing("google",state==="expired"?{...f.authority,expiresAt:Date.now()-1}:f.authority);
  await page.goto(mail);
  await page.getByText("ZoeMail",{exact:true}).waitFor();
  expect(f.providers).toEqual([]);
});
it("provider conflict retains Mail branding and permits only explicit retry",async()=>{
  await existing("keycloak",{...f.authority,expiresAt:Date.now()-1});
  await context.addCookies([{url:accounts,name:cookie+".0",value:"stale",secure:true,httpOnly:true}]);
  f.conflict=true;
  await page.goto(mail);
  await page.getByRole("button",{name:/Google/}).click();
  await page.getByText(/already linked/).waitFor();
  await page.getByText("ZoeMail",{exact:true}).waitFor();
  expect(f.providers).toEqual(["google"]);
  f.conflict=false;
  await page.getByRole("button",{name:/Continue with SSO/}).click();
  await inbox();
  expect(f.providers).toEqual(["google","keycloak"]);
  expect((await context.cookies()).some(c=>c.name===cookie+".0")).toBe(false);
});
it("authenticated nonmembers see an access request and can recheck without another login",async()=>{
  await existing("google");
  f.denied=true;
  await page.goto(mail);
  await page.getByText("Request access to ZoeMail").waitFor();
  expect(await page.getByText("Continue with Zoe Accounts").count()).toBe(0);
  f.denied=false;
  await page.getByRole("button",{name:"Check access again"}).click();
  await inbox();
  expect(f.starts).toBe(1);
  expect(f.providers).toEqual([]);
});

it("Mail global logout revokes the Google lease and blocks silent Web reuse",async()=>{
  await existing("google");
  await page.goto(mail);
  await inbox();
  await page.getByRole("button",{name:"Sign out of Zoe apps"}).click();
  await page.getByText("Continue with Zoe Accounts").waitFor();
  expect(f.revoked).toBe(true);
  expect((await context.cookies()).filter(c=>c.name===cookie)).toHaveLength(0);
  await page.goto(web);
  await page.getByText("ZoeSkoul",{exact:true}).waitFor();
  expect(f.providers).toEqual([]);
});
