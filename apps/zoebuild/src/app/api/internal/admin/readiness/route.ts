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
  const scope=new URL(request.url).searchParams.get("scope");
  if(scope==="billing-detail"||scope==="billing"){
    const {billingReadinessDetail}=await import("@/lib/build/billingReadinessDetail");
    const detail=await billingReadinessDetail();
    return NextResponse.json(scope==="billing-detail"?detail:
      {schema:"zoebuild.billing-readiness.v1",...detail.summary},{headers});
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
