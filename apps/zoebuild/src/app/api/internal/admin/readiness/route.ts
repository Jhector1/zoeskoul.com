import { readProductionAiBillingRegistry } from "@/lib/build/productionAiBillingRegistry";
import { assertZoeProductionBillingReady } from "@/lib/build/zoeProductionBillingGate";
import { PROJECT_TEXT_CANDIDATE } from "@/lib/build/projectTextPolicyBounds";
import { summarizeBillingApprovalHealth } from "@/lib/build/billingApprovalHealth";
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { readBuilderCapabilityRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import { readRunnerReadinessSnapshot } from "@zoeskoul/platform-server/server/runnerClient";
import { getPrismaClient } from "@zoeskoul/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"};

function authorized(value:string|null):boolean {
  const secret=process.env.ZOEBUILD_ADMIN_MONITOR_SECRET;
  return !!secret&&/^[a-f0-9]{64}$/.test(secret)&&!!value&&/^[a-f0-9]{64}$/.test(value)&&
    timingSafeEqual(Buffer.from(value),Buffer.from(secret));
}

export async function GET(request:Request) {
  if(!authorized(request.headers.get("x-zoebuild-admin-monitor-secret")))
    return NextResponse.json({ok:false},{status:403,headers});
  if(new URL(request.url).searchParams.get("scope")==="billing-detail"){
    const {billingReadinessDetail}=await import("@/lib/build/billingReadinessDetail");
    return NextResponse.json(billingReadinessDetail(),{headers});
  }
  // Separate, versioned observation; leave the existing runtime schema unchanged.
  if(new URL(request.url).searchParams.get("scope")==="billing"){
    const now=Date.now();
    let timestamps:string[]=[];
    let gateReady=false;
    try {
      const registry=readProductionAiBillingRegistry();
      if(registry.schemaVersion===2){
        const {billingReadinessDetail}=await import("@/lib/build/billingReadinessDetail");
        const detail=billingReadinessDetail(new Date(now),registry);
        return NextResponse.json({schema:"zoebuild.billing-readiness.v1",...detail.summary},{headers});
      }
      timestamps=[registry.profiles[0]!.evidence.verifiedAt,registry.priceReviews[0]!.observedAt,registry.operationalReviews[0]!.reviewedAt];
      assertZoeProductionBillingReady(PROJECT_TEXT_CANDIDATE,new Date(now),registry);
      gateReady=true;
    } catch { /* fail closed, never expose a private diagnostic */ }
    return NextResponse.json({schema:"zoebuild.billing-readiness.v1",...summarizeBillingApprovalHealth(timestamps,now,gateReady)},{headers});
  }
  const prisma=getPrismaClient();
  const [runner,policy]=await Promise.allSettled([
    readRunnerReadinessSnapshot(),
    readBuilderCapabilityRevision(prisma),
  ]);
  return NextResponse.json({
    ok:true,
    schema:"zoebuild.runtime-readiness.v1",
    observedAt:Date.now(),
    application:{databaseQuery:policy.status==="fulfilled",capabilityPolicy:policy.status==="fulfilled"},
    runner:runner.status==="fulfilled"?runner.value:null,
  },{headers});
}
