import { test, expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { once } from "node:events";
import { encode } from "next-auth/jwt";
import { issueAccountsSessionAuthority } from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import { endBrowserLogin } from "@zoeskoul/platform-server/auth/browserAuthority";
import { exchangeHash, exchangeOpaque } from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import { platformRoute, sendPayment } from "@zoeskoul/platform-server/payment";
import { issueBuildHandoff, exchangeBuildHandoff } from "../../web/src/lib/auth/buildHandoffStore";
import { POST as session } from "../../web/src/app/api/auth/build-handoff/session/route";
import { NextRequest } from "next/server";
import { GET as adminPlans } from "../../web/src/app/api/admin/builder-plans/route";
import { GET as adminCommercial } from "../../web/src/app/api/admin/builder-plans/commercial/route";
import { GET as adminActivation } from "../../web/src/app/api/admin/builder-plans/activation/route";
import { GET as adminCredits } from "../../web/src/app/api/admin/builder-credit-topups/route";
import { POST as creditService } from "../../web/src/app/api/billing/zoebuild-ai-credits/route";
import { GET as packs } from "../../zoebuild/src/app/api/billing/credit-packs/route";
import { GET as plans } from "../../zoebuild/src/app/api/billing/plans/route";

const scenario=process.env.V22D_CASE!;
test("compiled canonical billing and shared limiter / "+scenario, async()=>{
  expect(process.env.PAYMENT_TEST_DATABASE).toBe("isolated22");
  const db=new URL(process.env.DATABASE_URL!);
  expect([db.host,db.username,db.pathname,db.search]).toEqual(["127.0.0.2:5432","zoeskoul_app","/zoeskoul",""]);
  expect(process.env.ZOESKOUL_BUILD_HANDOFF_REDIS_URL).toBe("redis://127.0.0.1:16522/0");
  expect(process.env.PAYMENT_INTERNAL_ORIGIN).toBe("https://127.0.0.1:19722");
  expect(process.env.UPSTASH_REDIS_REST_TOKEN).toBeUndefined();
  vi.stubEnv("NODE_ENV","production");
  const read=(name:string)=>readFileSync("/private/tmp/zoe22c/lab/server."+name);
  const web=createServer({key:read("key"),cert:read("crt")},async(req,res)=>{
    const handler=req.url==="/api/auth/build-handoff/session"?session:
      req.url==="/api/billing/zoebuild-ai-credits"?creditService:null;
    if(req.method!=="POST" || !handler || req.headers.host!=="zoeskoul.com")
      return res.writeHead(403).end();
    const chunks=[];
    for await (const part of req)chunks.push(part);
    const result=await handler(new Request("https://zoeskoul.com"+req.url,{
      method:"POST",headers:new Headers(req.headers as Record<string,string>),body:Buffer.concat(chunks)
    }));
    res.writeHead(result.status,{"content-type":"application/json"}).end(await result.text());
  }).listen(19724,"127.0.0.1");
  await once(web,"listening");
  const {tenantId:uid,other}=JSON.parse(process.env.V22_FIXTURE!);
  const proof=(await issueAccountsSessionAuthority(uid))!;
  try {
    const salt="__Secure-authjs.session-token";
    const jwt=await encode({secret:process.env.AUTH_SECRET!,salt,token:{uid,sub:uid,provider:"google",
      accounts_audience:"website",accounts_authority:proof}});
    const origin="https://zoeskoul.com";
    const headers={cookie:salt+"="+jwt,origin,"content-type":"application/json"};
    const request=(path:string,body?:unknown)=>new Request(origin+"/api/"+path,{
      headers,method:body?"POST":"GET",body:body?JSON.stringify(body):undefined
    });
    const state=exchangeHash(exchangeOpaque()),raw=exchangeOpaque(),sessionHash=exchangeHash(raw);
    const ticket=await issueBuildHandoff({userId:uid,state,expectedGenerationEpoch:proof.epoch,proof});
    expect(await exchangeBuildHandoff({ticket,state,sessionHash})).toBe(true);
    const load=()=>plans(new Request("https://build.zoeskoul.com/api/billing/plans",{
      headers:{cookie:"__Host-zoebuild-session="+raw}
    }));
    const body=async(res:Response)=>{
      const payload=await res.json();
      expect(res.status,JSON.stringify(payload?.error??payload?.code)).toBe(200);
      return payload;
    };
    const prices=process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS!.split(",");
    const catalog=await body(await load());
    expect(catalog).toMatchObject({configured:true,checkoutMode:"live",packagePreviewStatus:"READY"});
    expect(catalog.freeOffer).toBeTruthy();
    expect(catalog.capabilityPolicy).toBeTruthy();
    expect(catalog.plans.map((p:{priceId:string})=>p.priceId)).toEqual(prices);
    expect(catalog.packagePreview.map((p:{state:string})=>p.state)).toEqual(Array(3).fill("published"));
    const admin=await body(await adminPlans(request("admin/builder-plans")));
    const commercial=await body(await adminCommercial(request("admin/builder-plans/commercial")));
    const active=await body(await adminActivation(request("admin/builder-plans/activation")));
    expect(commercial.active.configuration.paidOffers.basic.monthlyCredits).toBe("500");
    expect(active.publicationAllowed).toBe(true);
    expect(admin.priceIds).toEqual(prices);
    expect(admin.revisions.find((r:{id:string})=>r.id===active.activeCatalogRevisionId)
      .plans.map((p:{priceId:string})=>p.priceId)).toEqual(prices);
    const review=await body(await adminCredits(request("admin/builder-credit-topups")));
    expect(review).toMatchObject({providerConfigured:true,publicationAllowed:true,fundingEnabled:true,
      review:{ready:true},sales:{enabled:true}});
    const options=await body(await adminCredits(
      request("admin/builder-credit-topups?view=prices")));
    expect(options).toMatchObject({reviewRevisionId:review.review.revision.id,
      prices:[{priceId:process.env.V22_PACK,amountUsdMinor:500}]});
    const credits=new NextRequest("https://build.zoeskoul.com/api/billing/credit-packs",{
      headers:{cookie:"__Host-zoebuild-session="+raw}
    });
    expect(await body(await packs(credits))).toMatchObject({
      available:true,mode:"live",packs:[{priceId:process.env.V22_PACK,creditUnits:"500000"}]
    });
    const denied=await sendPayment("web","/internal/worker/limiter",new Request(origin,{method:"POST"}));
    expect(denied.status).toBe(403);
    const probe=await sendPayment("worker","/internal/worker/limiter",new Request(origin,{method:"POST"}));
    expect(probe.status).toBe(scenario==="connected"?200:503);
    if(scenario==="connected"){
      expect(await probe.json()).toEqual({limiter:"verified"});
      // Invalid payload stops after the shared check. Never dispatch a purchase.
      const checkout=()=>platformRoute("web","tutoring/credits/checkout",request("tutoring/credits/checkout",{}));
      for(let n=0;n<12;n++)expect((await checkout()).status).toBe(400);
      expect((await checkout()).status).toBe(429);
    } else {
      const inputs={
        "account/zoebuild-ai-access":{},
        "tutoring/payment-method":{confirmReuse:true},
        "tutoring/credits/checkout":{},
        "tutoring/credits/saved-card":{checkoutAttemptId:randomUUID(),minutes:60,confirmReuse:true},
        "tutoring/credits/refund":{refundAttemptId:randomUUID(),purchaseId:other,minutes:60},
      };
      for(const path of Object.keys(inputs) as (keyof typeof inputs)[]){
        const response=await platformRoute("web",path,request(path,inputs[path]));
        expect(response.status,path).toBe(503);
        expect((await response.json()).error,path).toMatch(/temporarily unavailable/i);
      }
    }
    expect((await body(await load())).plans).toEqual(catalog.plans);
  } finally {
    await endBrowserLogin(uid,proof);
    web.closeAllConnections();web.close();vi.unstubAllEnvs();
  }
});
