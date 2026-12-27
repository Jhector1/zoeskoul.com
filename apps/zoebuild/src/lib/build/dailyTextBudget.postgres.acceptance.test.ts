import {it,expect} from "vitest";
import {reserveAiCredits,dailyTextSpend} from "@zoeskoul/platform-server/ai-credits/ledger";
import {ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as target} from "@zoeskoul/platform-server/ai-credits/math";

// Only a NEW isolated cluster. Shared fixture rows must be visible to all
// connections. No application schema, user records or provider calls.
it.runIf(process.env.ZOEBUILD_WORKING_PG==="LOCAL_ONLY")("enforces wallet and optional daily limits across revisions",async()=>{
  const url=process.env.DATABASE_URL??"";
  if(!/^postgresql:\/\/[a-zA-Z0-9_-]+@localhost:57063\/zoe_working_test\?host=\/private\/tmp\/zoe-working-[a-zA-Z0-9]+$/.test(url))
    throw Error("LOCAL_DATABASE_REFUSED");
  const {getPrismaClient}=await import("@zoeskoul/db");
  const db=getPrismaClient();
  for (const sql of [
    `CREATE TYPE "AiCreditReservationStatus" AS ENUM ('reserved','settled','released')`,
    `CREATE TYPE "AiCreditLotKind" AS ENUM ('subscription','purchased','free_monthly')`,
    `CREATE TYPE "AiCreditLedgerKind" AS ENUM ('reserve','consume','release')`,
    `CREATE UNLOGGED TABLE "AiCreditWallet" ("userId" text primary key,"createdAt" timestamp default now(),"riskFrozenAt" timestamp)`,
    `CREATE UNLOGGED TABLE "AiCreditLot" (id text primary key,"userId" text,"sourceKey" text,kind "AiCreditLotKind",
      "grantedUnits" bigint,"availableUnits" bigint,"reservedUnits" bigint default 0,"consumedUnits" bigint default 0,
      "expiredUnits" bigint default 0,"reversedUnits" bigint default 0,"reversalTargetUnits" bigint default 0,
      "reversalShortfallUnits" bigint default 0,"expiresAt" timestamp,"createdAt" timestamp default now())`,
    `CREATE UNLOGGED TABLE "AiCreditReservation" (
      id text primary key,status "AiCreditReservationStatus","settledUnits" bigint,"userId" text,
      "idempotencyKey" text unique,"conversionVersionId" text,"pricingVersionId" text,"createdAt" timestamp(3) default now(),
      "maximumUnits" bigint,"creditValueUsdNano" bigint,"markupDenominator" bigint,"markupNumerator" bigint,"creditUnitsPerCredit" bigint,
      "actualCostUsdNano" text,"adminSupportByUserId" text,"settledAt" timestamp)`,
    `CREATE UNLOGGED TABLE "AiCreditReservationAllocation" ("reservationId" text,"lotId" text,"reservedUnits" bigint,
      "consumedUnits" bigint,"releasedUnits" bigint,primary key("reservationId","lotId"))`,
    `CREATE UNLOGGED TABLE "AiCreditLedgerEntry" (id text primary key,"userId" text,"lotId" text,"reservationId" text,
      "eventKey" text unique,kind "AiCreditLedgerKind","availableDelta" bigint,"reservedDelta" bigint,"consumedDelta" bigint,
      "expiredDelta" bigint,"reversedDelta" bigint,"costUsdNano" text,"pricingVersionId" text,"createdAt" timestamp default now())`,
  ])await db.$executeRawUnsafe(sql);
  for(let i=0;i<12;i++){
    const id="wallet-"+i;
    await db.aiCreditLot.create({data:{id,userId:id,sourceKey:id,kind:"purchased",grantedUnits:1n,availableUnits:1n}});
  }
  const attempt=(wallet:number,key:string,limit?:string)=>reserveAiCredits({
    client:db,userId:"wallet-"+wallet,idempotencyKey:key,maximumUnits:"1",
    pricingVersionId:"zb-v1-price-"+wallet,conversion:target.conversion,checkTextAuthorization:()=>limit,
  });
  const same=await Promise.allSettled(Array.from({length:6},(_,i)=>attempt(0,"same-"+i)));
  for(const r of same)if(r.status==="rejected")expect(r.reason.code).toBe("INSUFFICIENT_CREDITS");
  expect(same.filter(r=>r.status==="fulfilled")).toHaveLength(1);
  const replay=await Promise.all([attempt(1,"duplicate"),attempt(1,"duplicate")]);
  expect(replay[0]!.id).toBe(replay[1]!.id);
  expect(replay.filter(r=>r.created)).toHaveLength(1);
  const concurrent=await Promise.allSettled(Array.from({length:10},(_,i)=>attempt(i+2,"other-"+i,"20000")));
  for(const r of concurrent)if(r.status==="rejected")expect(r.reason.code).toBe("AI_BILLING_BUDGET_EXHAUSTED");
  expect(concurrent.filter(r=>r.status==="fulfilled")).toHaveLength(2);
  expect(await dailyTextSpend(db,new Date())).toBe(20000n);
  expect(await db.aiCreditLedgerEntry.count()).toBe(4);
  expect(await db.aiCreditLot.count({where:{availableUnits:1n}})).toBe(8);
},20000);
