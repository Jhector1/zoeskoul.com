import {it,expect} from "vitest";
import {checkTextExposure,textExposureUsed} from "@zoeskoul/platform-server/ai-credits/ledger";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";

// Only a NEW isolated cluster. Shared fixture rows must be visible to all
// connections. No application schema, user records or provider calls.
it.runIf(process.env.ZOEBUILD_WORKING_PG==="LOCAL_ONLY")("serializes simultaneous degraded attempts across wallets",async()=>{
  const url=process.env.DATABASE_URL??"";
  if(!/^postgresql:\/\/[a-zA-Z0-9_-]+@localhost:57063\/zoe_working_test\?host=\/private\/tmp\/zoe-working-[a-zA-Z0-9]+$/.test(url))
    throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");
  const db=getPrismaClient();
  await db.$executeRawUnsafe(`CREATE TYPE "AiCreditReservationStatus" AS ENUM ('reserved')`);
  await db.$executeRawUnsafe(`CREATE UNLOGGED TABLE "AiCreditReservation" (
    id text primary key,status "AiCreditReservationStatus","settledUnits" bigint,"userId" text,
    "idempotencyKey" text unique,"conversionVersionId" text,"pricingVersionId" text,"createdAt" timestamp(3),
    "maximumUnits" bigint,"creditValueUsdNano" bigint,"markupDenominator" bigint,"markupNumerator" bigint,"creditUnitsPerCredit" bigint)`);
  const since=new Date(Date.now()-10000);
  const attempt=(price:string,id:string)=>db.$transaction(async tx=>{
    const {createdAt}=await checkTextExposure(tx,price,1n,target.conversion,()=>({since,limitUsdNano:"10000"}));
    expect(Math.abs(createdAt.getTime()-Date.now())).toBeLessThan(10000);
    await new Promise(resolve=>setTimeout(resolve,30));
    await tx.aiCreditReservation.create({data:{
      id,userId:id,idempotencyKey:id,maximumUnits:1n,pricingVersionId:price,createdAt,
      conversionVersionId:target.conversion.versionId,creditUnitsPerCredit:1000n,creditValueUsdNano:10000000n,
      markupNumerator:2n,markupDenominator:1n,
    },select:{id:true}});
  });
  const results=await Promise.allSettled(Array.from({length:10},(_,i)=>attempt("price-a","wallet-"+i)));
  for(const r of results)if(r.status==="rejected")expect(r.reason.code).toBe("AI_BILLING_EXPOSURE_EXHAUSTED");
  expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(2);
  expect(await textExposureUsed(db,"price-a",since)).toBe(10000n);
  await attempt("price-b","independent");
  expect(await textExposureUsed(db,"price-b",since)).toBe(5000n);
});
