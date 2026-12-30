import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { appCorsPreflight } from "../http/appCors";

export async function adminBrowser(cookie:string,revision:string,prices:string[],pack:string) {
 const origin="https://admin.zoeskoul.com",website="https://zoeskoul.com";
 const lab="/private/tmp/zoe22c/lab/";
 const routes=new Map([
  ["/api/admin/builder-plans",(await import("../../app/api/admin/builder-plans/route")).GET],
  ["/api/admin/builder-plans/commercial",(await import("../../app/api/admin/builder-plans/commercial/route")).GET],
  ["/api/admin/builder-plans/activation",(await import("../../app/api/admin/builder-plans/activation/route")).GET],
  ["/api/admin/builder-credit-topups",(await import("../../app/api/admin/builder-credit-topups/route")).GET],
 ]);
 const browser=await chromium.launch({channel:"chrome",headless:true,args:["--host-resolver-rules=MAP * ~NOTFOUND","--disable-background-networking"]});
 try{
  const ctx=await browser.newContext({serviceWorkers:"block"});
  await ctx.addCookies([{name:"__Secure-authjs.session-token",value:cookie.split("=")[1]!,url:website,httpOnly:true,secure:true,sameSite:"Lax"}]);
  const page=await ctx.newPage(),seen=new Set<string>(),errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.name));
  await page.route("**/*",async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.origin===origin){
    if(url.pathname==="/")return route.fulfill({contentType:"text/html",body:'<!doctype html><link href="/admin.css" rel="stylesheet"><div id="root"></div><script type="module" src="/admin.js"></script>'});
    if(["/admin.css","/admin.js"].includes(url.pathname))return route.fulfill({contentType:url.pathname.endsWith("js")?"application/javascript":"text/css",body:readFileSync(lab+url.pathname.slice(1))});
   }
   const handler=routes.get(url.pathname);
   if(url.origin!==website||!handler||!["GET","OPTIONS"].includes(req.method()))return route.abort();
   const request=new Request(req.url(),{method:req.method(),headers:await req.allHeaders()});
   const res=req.method()==="GET"?await handler(request):appCorsPreflight(request);
   if(req.method()==="GET"&&res.ok)seen.add(url.pathname);
   if(!res.ok)errors.push(url.pathname+" "+res.status);
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto(origin);
  await page.waitForFunction(({revision,pack})=>document.body.innerText.includes(revision)&&
    Array.from(document.querySelectorAll("select")).some(el=>el.value===pack),{revision,pack},{timeout:7000}).catch(()=>{});
  expect(errors).toEqual([]);
  expect([...seen].sort()).toEqual([...routes.keys()].sort());
  const text=await page.locator("body").innerText();
  for(const phrase of ["Commercial revision history","Credit packages","Valid until","Enabled",revision])expect(text).toContain(phrase);
  for(const [i,name] of ["basic","intermediate","advanced"].entries())expect(await page.getByLabel(name+" Stripe price").inputValue()).toEqual(prices[i]);
  expect(await page.locator("select").evaluateAll(nodes=>nodes.map(n=>(n as HTMLSelectElement).value))).toContain(pack);
  expect(text).not.toMatch(/sk_live_|whsec_|PAYMENT_VAULT|Unable to load/);
 }finally{await browser.close()}
}
