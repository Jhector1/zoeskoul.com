import {readFileSync} from "node:fs";
import {request} from "node:http";
import {createServer} from "node:https";
import {chromium} from "@playwright/test";
import {it,expect,vi,afterAll,beforeEach,describe} from "vitest";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {accountsExchangeConfig,exchangeReturnUrl,exchangeOpaque,WEB_EXCHANGE_COOKIE} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {browserActive,endBrowserLogin,newBrowserLogin} from "@zoeskoul/platform-server/auth/browserAuthority";
import {getBuildHandoffRedisReady} from "@zoeskoul/platform-server/auth/handoffRedis";
import {getPrismaClient} from "@zoeskoul/db";
import {publicSelector} from "../src/runtime";
vi.mock("server-only",()=>({}));

const origin="https://mail.zoeskoul.com";
const config={accounts:"https://accounts.zoeskoul.com",website:"https://zoeskoul.com"};
const fixture=process.env.ZOEMAIL_EXCHANGE_FIXTURE;
// The only synthetic identity input is an existing fixture account. The server
// is the production Next build with a real, restricted SCRAM login.
const jar=new Map<string,string>();
const stateKeys=()=>[...jar.keys()].filter(key=>key.startsWith(WEB_EXCHANGE_COOKIE+"-"));
const hasSession=()=>[...jar.keys()].some(key=>key.startsWith("__Secure-authjs.session-token"));
async function send(path:string,body?:string) {
  const host=new URL(origin).host;
  const method=body===undefined?"GET":"POST";
  const headers={host,origin,"x-forwarded-host":host,"x-forwarded-port":"443","x-forwarded-proto":"https",
    "x-zoemail-route":publicSelector(),"content-type":"application/json","sec-fetch-site":"same-origin",
    cookie:[...jar].map(([k,v])=>k+"="+v).join("; ")};
  return new Promise<{status:number,location:string,cookies:string[]}>((resolve,reject)=>{
    const req=request({hostname:"127.0.0.1",port:3006,method,path,headers,timeout:10000},res=>{
      const cookies=res.headers["set-cookie"]??[];
      for(const c of cookies){
        const [name,value]=c.split(";")[0].split("=");
        if(value)jar.set(name,value);else jar.delete(name);
      }
      res.resume();
      res.once("end",()=>resolve({status:res.statusCode!,location:res.headers.location??"",cookies}));
    });
    req.on("timeout",()=>req.destroy()).on("error",()=>reject(Error("Local request failed")));
    req.end(body);
  });
}
async function begin() {
  const start=await send("/api/auth/start?silent=1","");
  expect(start.status).toBe(303);
  return new URL(start.location).searchParams.get("flow")!;
}
async function issue(flow:string,owner="a",provider:"google"|"keycloak"="google",staleEpoch=false) {
  const store=await getAccountsExchangeStore(config);
  const userId="owner-"+owner;
  const epoch=owner==="a"&&!staleEpoch?"11111111-1111-4111-8111-111111111111":"22222222-2222-4222-8222-222222222222";
  const authority=await newBrowserLogin(userId,epoch,Date.now()+180000);
  const ticket=await store.issue(flow,{userId,provider,authority,...(provider==="keycloak"?{keycloakIdToken:"k".repeat(3200)}:{})});
  expect(!!ticket).toBe(true);
  const url=exchangeReturnUrl(config,flow,ticket!,"zoemail");
  return {path:url.pathname+url.search,authority,userId};
}
const list=()=>send("/api/mail",JSON.stringify({action:"list",stamp:"",folder:"INBOX",page:0,q:"",boxId:""}));
describe.skipIf(!fixture)("real Mail exchange",()=>{
beforeEach(async()=>{
  jar.clear();
  expect(fixture).toBe(process.env.ZOEMAIL_TEST_SOCKET);
  expect(fixture).toMatch(/^\/tmp\/zoemail\.[A-Za-z0-9]{8}$/);
  vi.stubEnv("NODE_ENV","production");
  expect(accountsExchangeConfig()).toEqual(config);
  expect((await send("/api/health")).status).toBe(200);
});
it("issues a real host-only Auth.js session for a restricted tenant",async()=>{
  const {path}=await issue(await begin());
  const response=await send(path);
  expect(response.status).toBe(303);
  expect(response.location===origin+"/").toBe(true);
  expect(response.cookies.some(c=>c.startsWith("__Secure-authjs.session-token=")&&c.includes("HttpOnly")&&c.includes("Secure")&&!/domain=/i.test(c))).toBe(true);
  expect((await list()).status).toBe(200);
  expect((await send(path)).status).toBe(403);
});
it("accepts a matching single-cookie flow already in progress during an upgrade",async()=>{
  const {path}=await issue(await begin());
  const [name]=stateKeys();
  jar.set(WEB_EXCHANGE_COOKIE,jar.get(name)!);
  jar.delete(name);
  expect((await send(path)).status).toBe(303);
  expect(jar.has(WEB_EXCHANGE_COOKIE)).toBe(false);
  expect((await list()).status).toBe(200);
});
it("denies workspace access when the database epoch supersedes a live browser lease",async()=>{
  const {path}=await issue(await begin(),"a","google",true);
  expect((await send(path)).status).toBe(303);
  expect((await list()).status).toBe(401);
});
it("retains state through explicit provider choice and a chunked JWT",async()=>{
  const store=await getAccountsExchangeStore(config);
  const chosen=await store.selectMailProvider(await begin(),"keycloak",false);
  const {path}=await issue(chosen!,"a","keycloak");
  expect((await send(path)).status).toBe(303);
  expect(jar.has("__Secure-authjs.session-token.1")).toBe(true);
  expect((await list()).status).toBe(200);
});
it.each([false,true])("keeps simultaneous flows isolated, reversed=%s",async reverse=>{
  const first=await begin(),second=await begin();
  const a=await issue(first),b=await issue(second);
  expect(stateKeys().length).toBe(2);
  expect((await send(reverse?b.path:a.path)).status).toBe(303);
  expect(stateKeys().length).toBe(1);
  expect((await send(reverse?a.path:b.path)).status).toBe(303);
  expect(stateKeys().length).toBe(0);
  expect((await list()).status).toBe(200);
});
it("authenticates another business owner without granting this workspace",async()=>{
  const {path}=await issue(await begin(),"b");
  expect((await send(path)).status).toBe(303);
  expect(hasSession()).toBe(true);
  expect((await list()).status).toBe(403);
  expect((await send("/api/auth/logout","")).status).toBe(303);
  expect(hasSession()).toBe(false);
});
it("fences a nonmember lease without claiming unauthorized durable Builder revocation",async()=>{
  const {path,userId,authority}=await issue(await begin(),"b");
  expect(await browserActive(userId,authority,"d".repeat(64))).toBe(true);
  expect((await send(path)).status).toBe(303);
  const response=await send("/api/auth/logout","");
  expect(response.status).toBe(503);
  expect(response.location).toBe("");
  expect(await browserActive(userId,authority)).toBe(false);
  expect((await list()).status).toBe(401);
});
it("enforces actual role isolation from identity, grant and foreign tenant rows",async()=>{
  const [row]=await getPrismaClient().$queryRaw<{ok:boolean}[]>`
    SELECT session_user=current_user AND current_user::text=${process.env.ZOEMAIL_RUNTIME_LOGIN!}
    AND NOT has_any_column_privilege('"User"','SELECT,UPDATE')
    AND NOT has_any_column_privilege('"PlatformResourceGrant"','INSERT,UPDATE,SELECT')
    AND NOT EXISTS (SELECT FROM public."MailTenant" WHERE id='tenant-b')
    AND NOT EXISTS (SELECT FROM public.mail_context('tenant-b','owner-b')) AS ok`;
  expect(row.ok).toBe(true);
});
it.each(["missing","mismatch"])("consumes a ticket once on %s state",async mode=>{
  const {path}=await issue(await begin());
  const [name]=stateKeys(),original=jar.get(name)!;
  if(mode==="missing")jar.delete(name);
  else jar.set(name,exchangeOpaque());
  expect((await send(path)).status).toBe(403);
  jar.set(name,original);
  expect((await send(path)).status).toBe(403);
  expect(hasSession()).toBe(false);
});
it("rejects an inactive lease before issuance",async()=>{
  const {path,userId,authority}=await issue(await begin());
  await endBrowserLogin(userId,authority);
  expect((await send(path)).status).toBe(403);
  expect(hasSession()).toBe(false);
});
it("rejects a revoked lease after issuance",async()=>{
  const {path,userId,authority}=await issue(await begin());
  expect((await send(path)).status).toBe(303);
  await endBrowserLogin(userId,authority);
  expect((await list()).status).toBe(401);
});
it("revokes only this login and its registered Builder session on logout",async()=>{
  const {path,userId,authority}=await issue(await begin());
  const other=await newBrowserLogin(userId,authority.epoch,authority.expiresAt);
  expect(await browserActive(userId,authority,"c".repeat(64))).toBe(true);
  expect((await send(path)).status).toBe(303);
  const response=await send("/api/auth/logout","");
  expect(response.status).toBe(303);
  expect(new URL(response.location).origin).toBe(config.accounts);
  expect(hasSession()).toBe(false);
  expect(await browserActive(userId,authority)).toBe(false);
  expect(await browserActive(userId,other)).toBe(true);
});
it("refuses a Web ticket and an extra callback field",async()=>{
  const store=await getAccountsExchangeStore(config);
  const {flowId,browserState}=await store.begin({locale:"en",provider:"google",callbackUrl:config.website+"/en/profile"});
  const authority=await newBrowserLogin("owner-a","11111111-1111-4111-8111-111111111111",Date.now()+180000);
  const ticket=await store.issue(flowId,{userId:"owner-a",provider:"google",authority});
  jar.set(WEB_EXCHANGE_COOKIE,browserState);
  const url=exchangeReturnUrl(config,flowId,ticket!,"zoemail");
  expect((await send(url.pathname+url.search)).status).toBe(403);
  const {path}=await issue(await begin());
  expect((await send(path+"&callbackUrl=https://example.invalid")).status).toBe(403);
  expect(hasSession()).toBe(false);
});
it("uses the production screens, host-only cookies and real Next handler across HTTPS redirects",async()=>{
  let actor="a", starts=0;
  const statuses:number[]=[];
  const server=createServer({key:readFileSync(fixture+"/loopback.key"),cert:readFileSync(fixture+"/loopback.crt")},async(req,res)=>{
    try {
      const host=req.headers.host;
      if(host===new URL(config.accounts).host){
        const url=new URL(req.url!,config.accounts);
        if(url.pathname!=="/api/auth/central/start" || ++starts>2)throw Error();
        const {path}=await issue(url.searchParams.get("flow")!,actor);
        res.writeHead(303,{location:origin+path}).end();
        return;
      }
      if(host!==new URL(origin).host)throw Error();
      const upstream=request({hostname:"127.0.0.1",port:3006,path:req.url,method:req.method,
        headers:{...req.headers,host,"x-forwarded-host":host,"x-forwarded-proto":"https",
          "x-forwarded-port":"443","x-zoemail-route":publicSelector()}},response=>{
        if(req.url?.startsWith("/api/auth/accounts-session/exchange"))statuses.push(response.statusCode!);
        res.writeHead(response.statusCode!,response.headers);
        response.pipe(res);
      });
      upstream.on("error",()=>res.writeHead(502).end());
      req.pipe(upstream);
    } catch {res.writeHead(403).end();}
  });
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();
  if(!address || typeof address==="string")throw Error("Loopback bind failed");
  const browser=await chromium.launch({executablePath:process.env.ZOEMAIL_CHROMIUM,args:[
    "--host-resolver-rules=MAP * 127.0.0.1:"+address.port,"--disable-background-networking","--no-proxy-server",
  ]});
  try {
    for(actor of ["a","b"]){
      const context=await browser.newContext({ignoreHTTPSErrors:true,serviceWorkers:"block"});
      const page=await context.newPage();
      page.setDefaultTimeout(10000);
      await page.goto(origin);
      const heading=page.getByRole("heading",{name:actor==="a"?"Bring your inbox to ZoeMail":"Request access to ZoeMail"});
      await heading.waitFor();
      await page.reload();
      await heading.waitFor();
      const cookies=await context.cookies();
      expect(cookies.some(c=>c.name==="__Secure-authjs.session-token" && c.secure && c.httpOnly &&
        c.domain===new URL(origin).host && c.path==="/")).toBe(true);
      expect(cookies.some(c=>c.name.startsWith(WEB_EXCHANGE_COOKIE))).toBe(false);
      expect((await context.cookies(config.accounts)).length).toBe(0);
      await context.close();
    }
    expect(statuses).toEqual([303,303]);
    expect(starts).toBe(2);
  } finally {
    server.close();
    server.closeAllConnections();
    await browser.close();
  }
},90000);
it("logs only fixed categories",()=>{
  const log=readFileSync(fixture+"/session-next","utf8");
  const lines=log.split("\n").filter(line=>line.includes("Accounts session exchange"));
  const categories=new Set(["ticket_missing","state_missing","state_binding","authority","audience","request"]);
  expect(lines.every(line=>[...categories].some(c=>line==="Accounts session exchange zoemail "+c))).toBe(true);
  expect(new Set(lines).size).toBe(categories.size);
  expect(/ticket=|flow=|authjs\.|zoe-accounts-exchange-state|owner-[ab]|postgresql:|redis:|[A-Za-z0-9_-]{43}/.test(log)).toBe(false);
});
afterAll(async()=>{
  if(!fixture)return;
  (await getBuildHandoffRedisReady()).disconnect();
  await getPrismaClient().$disconnect();
  vi.unstubAllEnvs();
});
});
