import {disposable,isolatedBillingClient} from "./isolatedBillingClient.fixture";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import type { PrismaClient } from "@zoeskoul/db";
import { describe, expect, it, vi } from "vitest";
import { reconcileAccountStorage, finishPlatformResourceInTransaction, reservePlatformResource, reservePlatformResourceInTransaction, METERED_MEDIA_ORIGINAL_MAX_BYTES, MANAGED_BINARY_RESOURCE, meteredMediaOriginalOperationKey, reserveMeteredMediaOriginalInTransaction, requireMeteredMediaOriginalHold, settleMeteredMediaOriginalInTransaction } from "./platformResourceLedger";

import {grantAiCreditLotInTransaction,reserveAiCreditsInTransaction,settleAiCreditsInTransaction} from "../ai-credits/aiCreditLedger";
import {LOCAL_IMAGE_RISK_BUDGET,ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET} from "../ai-credits/creditMath";

vi.mock("server-only", () => ({}));
const migration = "20261130190000_platform_resource_capacity";
const enabled=disposable ||  process.env.RESOURCE_PG_ACCEPTANCE === "LOCAL_55432_LEARNOIR";

async function localClient(): Promise<PrismaClient> {
 if(disposable)return isolatedBillingClient();
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["postgresql:", "postgres:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      url.port !== "55432" || url.pathname !== "/learnoir_db" ||
      (url.searchParams.get("schema") ?? "public") !== "public" || url.searchParams.has("options")) {
    throw Error("RESOURCE_ACCEPTANCE_REFUSED_URL");
  }
  const { getPrismaClient } = await import("@zoeskoul/db");
  const db = getPrismaClient();
  try {
    const [row] = await db.$queryRaw<Array<{ db: string; schema: string; addr: string; port: number; replica: boolean }>>`
      SELECT current_database() AS db, current_schema() AS schema,
      host(inet_server_addr()) AS addr, inet_server_port() AS port, pg_is_in_recovery() AS replica`;
    expect(row).toMatchObject({ db: "learnoir_db", schema: "public", port: 55432, replica: false });
    expect(["127.0.0.1", "::1"]).toContain(row.addr);
    return db;
  } catch (error) { await db.$disconnect(); throw error; }
}

describe.runIf(enabled)("resource ledger development PostgreSQL", () => {
  it("preflight: only resource migration may be pending", async () => {
    const db = await localClient();
    try {
      const rows = await db.$queryRaw<Array<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }>>`
        SELECT migration_name, finished_at, rolled_back_at FROM public._prisma_migrations`;
      expect(rows.filter(r => !r.finished_at && !r.rolled_back_at)).toHaveLength(0);
      const applied = new Set(rows.filter(r => r.finished_at && !r.rolled_back_at).map(r => r.migration_name));
      const dirs = (await readdir(resolve(process.cwd(), "packages/db/prisma/migrations"), { withFileTypes: true }))
        .filter(d => d.isDirectory()).map(d => d.name);
      expect(dirs).toContain(migration);
      expect([...applied].filter(n => !dirs.includes(n))).toEqual([]);
      const pending = dirs.filter(n => !applied.has(n));
      expect(pending.every(n => n === migration || n === "20261130193000_managed_binary_resource")).toBe(true);
      console.log("RESOURCE_PG_PREFLIGHT=PASS pending=" + pending.length);
    } finally { await db.$disconnect(); }
  }, 30000);

  it("settles measured preview usage, rejects growth on outage and rolls back overages and stale samples",async()=>{
    const db=await localClient(),userId="resource-preview-"+randomUUID();
    const key={userId,resource:MANAGED_BINARY_RESOURCE};
    const now=Date.now(),MiB=1024*1024;
    const preview=(offset:number,bytes:number,pendingBytes:number)=>({observedAt:now+offset,bytes,pendingBytes});
    vi.stubEnv("ZOEBUILD_RETAINED_STORAGE_ADMISSION","1");
    vi.stubEnv("ZOEBUILD_MANAGED_BINARY_INCLUDED_BYTES",String(1024*MiB));
    try{
      await db.user.create({data:{id:userId}});
      await reconcileAccountStorage(db,userId,{preview:preview(0,142*MiB,0),database:{bytes:0n,observedAt:new Date(now)}});
      await reconcileAccountStorage(db,userId,{preview:preview(1,142*MiB,120*MiB),admit:true});
      expect(await reconcileAccountStorage(db,userId,{preview:preview(2,262*MiB,0),admit:true,databaseUnavailable:true})).toBe(true);
      await expect(reconcileAccountStorage(db,userId,{preview:preview(3,262*MiB,1),admit:true,databaseUnavailable:true})).rejects.toThrow("RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE");
      await expect(reconcileAccountStorage(db,userId,{preview:preview(4,262*MiB,800*MiB),admit:true})).rejects.toThrow("RESOURCE_STORAGE_CAPACITY_REQUIRED");
      expect(await reconcileAccountStorage(db,userId,{preview:preview(1,0,0)})).toBe(false);
      await expect(reconcileAccountStorage(db,userId,{preview:preview(-16*60_000,0,0)})).rejects.toThrow("RESOURCE_STALE_MEASUREMENT");
      expect(await db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:key}})).toMatchObject({previewBytes:BigInt(262*MiB),previewPendingBytes:0n,previewObservedAt:new Date(now+2)});
    }finally{
      vi.unstubAllEnvs();
      try{await db.platformResourceAccount.deleteMany({where:key});await db.user.deleteMany({where:{id:userId}});}
      finally{await db.$disconnect();}
    }
  },30000);

  it("concurrency: reserves, settles, releases and replays without overspending", async () => {
    const db = await localClient();
    const userId = `resource-pg-acceptance-${randomUUID()}`;
    const resource = "build_media_bytes" as const;
    const scope = { userId, resource };
    let created = false;
    try {
      await db.user.create({ data: { id: userId } });
      created = true;
      await db.platformResourceAccount.create({ data: { ...scope, includedUnits: 100n, usedUnits: 20n, meteredAt: new Date() } });
      await db.platformResourceGrant.create({ data: { ...scope, sourceKey: `${userId}:grant`, units: 20n, startsAt: new Date(Date.now()-10000) } });
      const outcomes = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => reservePlatformResource(db, { ...scope, operationKey: `race-${i}`, maximumUnits: 25n })));
      const attempts = outcomes.map(r => { if (r.status === "rejected") throw r.reason; return r.value; });
      expect(attempts.filter(r => r.kind === "reserved")).toHaveLength(4);
      expect(attempts.filter(r => r.kind === "capacity_required")).toHaveLength(4);
      const reserved = await db.platformResourceReservation.findMany({ where: { ...scope, state: "reserved" } });
      expect(reserved).toHaveLength(4);
      expect(reserved.reduce((total, r) => total + r.maximumUnits, 0n)).toBe(100n);
      const operation = { ...scope, operationKey: reserved[0].operationKey };
      const replay = await reservePlatformResource(db, { ...operation, maximumUnits: 25n });
      expect(replay).toMatchObject({ kind: "existing", state: "reserved" });
      const settle = () => db.$transaction(tx => finishPlatformResourceInTransaction(tx, { ...operation, outcome: "settled", actualUnits: 10n }), { isolationLevel: "ReadCommitted" });
      const settlementOutcomes = await Promise.allSettled([settle(), settle()]);
      const results = settlementOutcomes.map(r => { if (r.status === "rejected") throw r.reason; return r.value; });
      expect(results.filter(r => r.changed)).toHaveLength(1);
      await db.$transaction(tx => finishPlatformResourceInTransaction(tx, { ...scope, operationKey: reserved[1].operationKey, outcome: "released" }), { isolationLevel: "ReadCommitted" });
      expect((await db.platformResourceAccount.findUniqueOrThrow({ where: { userId_resource: scope } })).usedUnits).toBe(30n);
      // 120 allowance - 30 used - 50 pending = 40 available.
      expect(await reservePlatformResource(db, { ...scope, operationKey: "too-large", maximumUnits: 41n })).toMatchObject({ kind: "capacity_required", shortfall: "1" });
      // Failure to persist the operation intent must roll back its reservation.
      const aborted = { ...scope, operationKey: "intent-aborted" };
      await expect(db.$transaction(async tx => {
        expect(await reservePlatformResourceInTransaction(tx, { ...aborted, maximumUnits: 40n })).toMatchObject({ kind: "reserved" });
        throw Error("SYNTHETIC_INTENT_WRITE_FAILURE");
      }, { isolationLevel: "ReadCommitted" })).rejects.toThrow("SYNTHETIC_INTENT_WRITE_FAILURE");
      expect(await db.platformResourceReservation.findUnique({ where: { userId_resource_operationKey: aborted } })).toBeNull();
      expect(await reservePlatformResource(db, { ...scope, operationKey: "exact-fit", maximumUnits: 40n })).toMatchObject({ kind: "reserved" });
    } finally {
      try {
        if (created) await db.$transaction(async tx => {
          await tx.platformResourceReservation.deleteMany({ where: { userId } });
          await tx.platformResourceGrant.deleteMany({ where: { userId } });
          await tx.platformResourceAccount.deleteMany({ where: { userId } });
          await tx.user.delete({ where: { id: userId } });
        }, { maxWait: 10000, timeout: 30000 });
      } finally { await db.$disconnect(); }
    }
    console.log("RESOURCE_PG_CONCURRENCY=PASS");
    console.log("RESOURCE_PG_CLEANUP=PASS");
  }, 90000);
  it("binds original media storage to durable job identity under concurrent admission",async()=>{
    const db=await localClient();
    const ownerId=`media-storage-pg-${randomUUID()}`;
    const scope={userId:ownerId,resource:MANAGED_BINARY_RESOURCE};
    const first={ownerId,jobId:randomUUID()},second={ownerId,jobId:randomUUID()};
    const key=(jobId:string)=>({...scope,operationKey:meteredMediaOriginalOperationKey(jobId)});
    const reserve=(operation:typeof first)=>db.$transaction(tx=>reserveMeteredMediaOriginalInTransaction(tx,operation),{isolationLevel:"Serializable",timeout:15000});
    let created=false;
    try {
      await db.user.create({data:{id:ownerId}});created=true;
      await db.platformResourceAccount.create({data:{...scope,includedUnits:METERED_MEDIA_ORIGINAL_MAX_BYTES,usedUnits:0n,meteredAt:new Date()}});
      const results=await Promise.allSettled([reserve(first),reserve(second)]);
      const winners=results.map((r,i)=>r.status==="fulfilled"&&r.value.kind==="reserved"?i:-1).filter(i=>i!==-1);
      expect(winners).toHaveLength(1);
      for(const r of results)if(r.status==="rejected"){
        // Prisma's pg adapter wraps a raw SELECT FOR UPDATE conflict in
        // P2010. Require the exact PostgreSQL serialization SQLSTATE.
        if(r.reason.code==="P2010")expect(r.reason.meta?.driverAdapterError?.cause?.originalCode??r.reason.meta?.code).toBe("40001");
        else expect(r.reason.code).toBe("P2034");
      }
      const winner=winners[0]===0?first:second,other=winners[0]===0?second:first;
      expect(await reserve(other)).toMatchObject({kind:"capacity_required"});
      expect(await reserve(winner)).toMatchObject({kind:"existing",state:"reserved"});
      await expect(db.$transaction(async tx=>{
        await settleMeteredMediaOriginalInTransaction(tx,{...winner,actualBytes:1024n});
        throw Error("SYNTHETIC_MEDIA_COMPLETION_WRITE_FAILED");
      })).rejects.toThrow("SYNTHETIC_MEDIA_COMPLETION_WRITE_FAILED");
      expect(await db.platformResourceReservation.findUniqueOrThrow({where:{userId_resource_operationKey:key(winner.jobId)}})).toMatchObject({state:"reserved",settledUnits:0n});
      expect((await db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:scope}})).usedUnits).toBe(0n);
      await db.$transaction(tx=>settleMeteredMediaOriginalInTransaction(tx,{...winner,actualBytes:1024n}));
      await db.$transaction(tx=>requireMeteredMediaOriginalHold(tx,{...winner,completed:true,actualBytes:1024n}));
      await expect(db.$transaction(tx=>settleMeteredMediaOriginalInTransaction(tx,{...winner,actualBytes:1024n}))).rejects.toThrow("MEDIA_STORAGE_HOLD_REQUIRED");
      expect((await db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:scope}})).usedUnits).toBe(1024n);
      expect(await reserve(other)).toMatchObject({kind:"capacity_required"});
      expect(await db.platformResourceReservation.count({where:scope})).toBe(1);
      console.log("METERED_MEDIA_ORIGINAL_PG=PASS CONCURRENT_ADMISSION=PASS ROLLBACK=PASS NO_DUPLICATE_SETTLEMENT=YES");
    }finally{
      try{
        if(created)await db.$transaction(async tx=>{
          await tx.platformResourceReservation.deleteMany({where:scope});
          await tx.platformResourceAccount.deleteMany({where:scope});
          await tx.user.delete({where:{id:ownerId}});
        },{maxWait:10000,timeout:30000});
      }finally{await db.$disconnect();}
    }
  },90000);

  it("caps local image risk budget with actual provider cost retained",async()=>{
    if(process.platform!=="darwin")throw Error("LOCAL_MAC_REQUIRED");
    const db=await localClient();
    const userId=`image-risk-pg-${randomUUID()}`;
    const policy=LOCAL_IMAGE_RISK_BUDGET;
    const conversion=ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
    const now=new Date();
    const rollback=Error("SYNTHETIC_IMAGE_RISK_ROLLBACK");
    try{
      await expect(db.$transaction(async tx=>{
        await tx.user.create({data:{id:userId}});
        await grantAiCreditLotInTransaction(tx,{userId,sourceKey:`${userId}:fixture`,kind:"purchased",origin:"verified-stripe-payment",units:"50000",expiresAt:null,now});
        const reserve=(suffix:string,pricingVersionId:string)=>reserveAiCreditsInTransaction(tx,{userId,idempotencyKey:`${userId}:${suffix}`,maximumUnits:policy.maximumUnits,pricingVersionId,conversion,now});
        const settle=(suffix:string,costUsdNano:string,pricingVersionId:string)=>settleAiCreditsInTransaction(tx,{userId,idempotencyKey:`${userId}:${suffix}`,now,pricedUsage:{pricingVersionId,costUsdNano},absorbLocalImageOverrun:true});
        const [square,landscape,portrait]=policy.priceVersions;
        await reserve("first",square);
        await expect(reserve("second",landscape)).rejects.toThrow("MEDIA_RISK_BUDGET_PENDING_REVIEW");
        expect(await settle("first","13305000",square)).toMatchObject({settledUnits:"2661",created:true});
        await reserve("second",landscape);
        expect(await settle("second","65000000",landscape)).toMatchObject({settledUnits:"10000",created:true});
        expect(await settle("second","65000000",landscape)).toMatchObject({settledUnits:"10000",created:false});
        expect(await tx.aiCreditReservation.findUniqueOrThrow({where:{idempotencyKey:`${userId}:second`}})).toMatchObject({actualCostUsdNano:"65000000",settledUnits:10000n,status:"settled"});
        expect(await tx.aiCreditLot.findUniqueOrThrow({where:{sourceKey:`${userId}:fixture`}})).toMatchObject({availableUnits:37339n,consumedUnits:12661n,reservedUnits:0n});
        await expect(reserve("third",portrait)).rejects.toThrow("MEDIA_RISK_BUDGET_OVERRUN_REVIEW_REQUIRED");
        expect(await tx.aiCreditReservation.count({where:{userId}})).toBe(2);
        // Immutable ledger audit entries are never deleted; rollback the entire fixture.
        throw rollback;
      },{isolationLevel:"Serializable",timeout:30000})).rejects.toThrow(rollback.message);
      expect(await db.user.findUnique({where:{id:userId}})).toBeNull();
      expect(await db.aiCreditReservation.count({where:{userId}})).toBe(0);
      console.log("LOCAL_IMAGE_RISK_PG=PASS ACTUAL_COST_RETAINED=YES CAP=10000 DURABLE_BREAKER=PASS FIXTURE_ROLLBACK=PASS");
    }finally{await db.$disconnect();}
  },90000);
});
