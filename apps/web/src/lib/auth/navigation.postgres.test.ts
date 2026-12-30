import {expect,test,vi} from "vitest";
import {chromium} from "@playwright/test";
import {createServer} from "node:https";
import {request} from "node:http";
import {readFileSync,writeFileSync} from "node:fs";
import {encode,getToken} from "next-auth/jwt";
import {issueAccountsSessionAuthority,readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {endBrowserLogin} from "@zoeskoul/platform-server/auth/browserAuthority";
import {exchangeHash} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {readBuildHandoffSession,renewBuildHandoffSession} from "./buildHandoffStore";

test.runIf(process.env.V22_NAVIGATION==="1" && process.env.PAYMENT_TEST_DATABASE==="isolated22")(
 "compiled products reconcile automatically on top-level navigation",async()=>{
 vi.stubEnv("NODE_ENV","production");
 const db=new URL(process.env.DATABASE_URL!);
 expect([db.host,db.username,db.pathname,db.search]).toEqual(["127.0.0.2:5432","zoeskoul_app","/zoeskoul",""]);
 const {tenantId,other}=JSON.parse(process.env.V22_FIXTURE!);
 const ports=new Map([["zoeskoul.com",3000],["accounts.zoeskoul.com",3005],["build.zoeskoul.com",3004]]);
 const trace:string[]=[];
 const cert=(ext:string)=>readFileSync("/private/tmp/zoe22c/lab/nav."+ext);
 const edge=createServer({key:cert("key"),cert:cert("crt")},(req,res)=>{
   const host=req.headers.host??"", port=ports.get(host);
   if(!port || (req.method!=="GET" && !(host==="zoeskoul.com" && req.method==="POST" && req.url==="/api/auth/logout")))return res.writeHead(403).end();
   if(host==="zoeskoul.com" && req.url==="/fixture-logout"){
     res.setHeader("Content-Type","text/html");
     return res.end('<form action="/api/auth/logout" method="post"><button>Sign out</button></form>');
   }
   const path=req.url!.split("?")[0];
   if(!path.startsWith("/api/auth/") && !["/en/projects","/en/profile"].includes(path))return res.writeHead(404).end();
   const proxy=request({host:"127.0.0.1",port,path:req.url,method:req.method,headers:{...req.headers,
    "x-forwarded-proto":"https","x-forwarded-port":"443","x-forwarded-host":host}},up=>{
      trace.push(host+path+" "+up.statusCode);
      res.writeHead(up.statusCode!,up.headers);up.pipe(res);
   });
   proxy.on("error",()=>res.writeHead(503).end());req.pipe(proxy);
 });
 await new Promise<void>((ok,reject)=>edge.once("error",reject).listen(19750,"127.0.0.1",ok));
 const rules=[...ports.keys()].map(host=>"MAP "+host+":443 127.0.0.1:19750").join(", ");
 const browser=await chromium.launch({channel:"chrome",args:["--disable-background-networking","--no-proxy-server","--host-resolver-rules="+rules+", MAP * ~NOTFOUND"]});
 try{
   const ctx=await browser.newContext({ignoreHTTPSErrors:true,javaScriptEnabled:false,serviceWorkers:"block"});
   const page=await ctx.newPage(),tab=await ctx.newPage();
   const secret=process.env.AUTH_SECRET!,salt="__Secure-authjs.session-token";
   const accounts=async(userId:string,profile=ctx)=>{
     const proof=(await issueAccountsSessionAuthority(userId))!;
     const value=await encode({secret:process.env.V22_ACCOUNTS_SECRET!,salt,token:{uid:userId,sub:userId,provider:"google",accounts_audience:"accounts",accounts_authority:proof}});
     await profile.addCookies([{url:"https://accounts.zoeskoul.com/",name:salt,value,httpOnly:true,secure:true,sameSite:"Lax"}]);
     return proof;
   };
   const web=async(profile=ctx)=>{
     const cookies=await profile.cookies("https://zoeskoul.com");
     const cookie=cookies.map(c=>c.name+"="+c.value).join("; ");
     return readActiveAccountsIdentity(await getToken({req:{headers:new Headers({cookie})},secret,secureCookie:true}),"website");
   };
   const builder=async()=>{
     const c=(await ctx.cookies("https://build.zoeskoul.com")).find(c=>c.name==="__Host-zoebuild-session");
     expect(c?.httpOnly).toBe(true);
     const hash=exchangeHash(c!.value);
     return {hash,uid:(await readBuildHandoffSession(hash)).user?.id};
   };
   const first=await accounts(tenantId);
   const visit=async(target:typeof page,url:string)=>{
     const response=await target.goto(url,{waitUntil:"domcontentloaded"});
     expect(target.url().split("?")[0]).toBe(url);
     expect(response?.status()).toBe(200);
     if(url.endsWith("/projects"))expect(await target.locator("h1").allTextContents()).toContain("Your projects");
     expect((await ctx.cookies()).every(c=>!c.domain.startsWith("."))).toBe(true);
   };
   await visit(page,"https://build.zoeskoul.com/en/projects");
   const previous=await builder();
   expect(previous.uid).toBe(tenantId);
   expect((await web())?.userId).toBe(tenantId);
   const next=await accounts(other);
   await visit(tab,"https://zoeskoul.com/en/profile");
   expect((await web())?.userId).toBe(other);
   await visit(tab,"https://build.zoeskoul.com/en/projects");
   expect((await builder()).uid).toBe(other);
   expect((await renewBuildHandoffSession(previous.hash)).authenticated).toBe(false);
   const second=await browser.newContext({ignoreHTTPSErrors:true,javaScriptEnabled:false,serviceWorkers:"block"});
   const independent=await accounts(other,second);
   await visit(await second.newPage(),"https://zoeskoul.com/en/profile");
   expect((await web(second))?.userId).toBe(other);
   const current=await builder();
   await page.goto("https://zoeskoul.com/fixture-logout");
   const renewal=renewBuildHandoffSession(current.hash);
   await page.getByRole("button").click();
   await renewal;
   expect(trace).toContain("zoeskoul.com/api/auth/logout 303");
   expect(trace).toContain("accounts.zoeskoul.com/api/auth/central/logout 303");
   expect((await renewBuildHandoffSession(current.hash)).authenticated).toBe(false);
   expect(await endBrowserLogin(other,next)).toBe(false);
   expect((await web(second))?.userId).toBe(other);
   expect(await endBrowserLogin(other,independent)).toBe(true);
   await second.close();
   expect(await web()).toBeNull();
   expect((await builder()).uid).toBeUndefined();
   expect(await endBrowserLogin(tenantId,first)).toBe(false);
   expect(trace.filter(path=>path.includes("/api/auth/central/start 303")).length).toBeGreaterThanOrEqual(3);
 }finally{
   writeFileSync("/private/tmp/zoe22c/lab/redirects.log",trace.join("\n")+"\n",{mode:0o600});
   vi.unstubAllEnvs();await browser.close();edge.closeAllConnections();edge.close();
 }
},90000);
