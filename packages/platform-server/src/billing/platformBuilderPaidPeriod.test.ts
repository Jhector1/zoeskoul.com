import {createProductCheckoutAdapter} from "./platformProductCheckout";
import {readBuilderLiveCatalogSelection,resolveBuilderLiveCatalogRevision,publishBuilderLiveCatalog} from "./platformBuilderLiveCatalog";
import {readBuilderCommercialRevision,publishBuilderCommercialRevision,reviewBuilderCommercialOffers} from "./platformBuilderCommercialPolicy";
import {readBuilderCapabilityRevision,publishBuilderCapabilityRevision,resolveBuilderCapability} from "./platformCapabilityPolicy";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { freezeAiCreditWalletForVerifiedStripeRisk, reserveAiCredits, reserveAiCreditsInTransaction, settleAiCredits, settleAiCreditsInTransaction, releaseUnusedAiReservation, fundBuilderFreeMonth, readBuilderFreeMonth, grantAiCreditLot, assertBuilderFreeCheckoutRecovery, reconcileEndedBuilderFunding, getAiCreditBalance } from "../ai-credits/aiCreditLedger";
import { readPlatformResourceCapacity, reservePlatformResource, readNativeRetainedStorageInventory, reservePlatformResourceInTransaction, finishPlatformResourceInTransaction, MANAGED_BINARY_RESOURCE } from "./platformResourceLedger";
import { recordVerifiedBuilderPaymentRisk } from "./platformBuilderPaymentRiskBarrier";
import { readBuilderPaidAccess, builderPaidFeatureAllowed } from "./platformBuilderPaidAccess";
import { reserveBuilderUpgradeCommand,readBuilderUpgradeCommand,reserveBuilderDowngradeCommand } from "./platformBuilderUpgradeCommand";
import { fulfillVerifiedBuilderUpgrade } from "./platformBuilderUpgradeSettlement";
import { reviewBuilderPackageDrafts, BUILDER_PACKAGE_KEYS } from "./platformBuilderPlans";
import { bindReviewedBuilderPrices, fulfillVerifiedBuilderMonthlyCredits, projectBuilderMonthlyCreditGrant, readReviewedBuilderCatalog, type VerifiedBuilderPaidPeriod } from "./platformBuilderPaidPeriod";
vi.mock("server-only",()=>({}));
function fixture(nonce="fixture",increment=0){
 const drafts=BUILDER_PACKAGE_KEYS.map((key,i)=>({key,priceId:`price_${key}_${nonce}`,monthlyCredits:String(500*(i+1)+increment),nativeStorageBytes:String(1073741824n*[10n,25n,100n][i])}));
 const plans=reviewBuilderPackageDrafts({drafts,catalog:drafts.map(d=>({product:"builder_ai",tier:"subscription",priceId:d.priceId})),verifiedPrices:drafts.map((d,i)=>({id:d.priceId,active:true,currency:"usd",unit_amount:1000*(i+1),recurring:{interval:"month",interval_count:1},nickname:null}))});
 return {plans,id:createHash("sha256").update(JSON.stringify(plans)).digest("hex")};
}
const now=new Date("2026-11-30T18:00:00Z"), start=new Date("2026-11-15T00:00:00Z"), end=new Date("2026-12-15T00:00:00Z");
function evidence(nonce="fixture"):VerifiedBuilderPaidPeriod{return {invoiceId:`in_${nonce}`,subscriptionId:`sub_${nonce}`,customerId:`cus_${nonce}`,priceId:`price_basic_${nonce}`,invoiceStatus:"paid",billingReason:"subscription_cycle",currency:"usd",amountDueMinor:1000,amountPaidMinor:1000,periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end,quantity:1,proration:false,recurringLineCount:1};}
describe("reviewed Builder billing period",()=>{
 it("validates a JSONB reordered snapshot and refuses changed allowances or digest",()=>{
  const f=fixture();const reordered=f.plans.map(p=>Object.fromEntries(Object.entries(p).reverse()));
  expect(readReviewedBuilderCatalog({id:f.id,plans:reordered})).toEqual(f.plans);
  expect(()=>readReviewedBuilderCatalog({id:f.id,plans:[{...f.plans[0],monthlyCreditUnits:"900000"},...f.plans.slice(1)]})).toThrow();
  expect(()=>readReviewedBuilderCatalog({...f,id:"0".repeat(64)})).toThrow();
 });
 it("uses the existing reviewed credit units and one key for the same period",()=>{
  const plan=fixture().plans[0], e=evidence();const a=projectBuilderMonthlyCreditGrant({plan,evidence:e,now});
  expect(a).toMatchObject({kind:"grant",units:plan.monthlyCreditUnits,expiresAt:end});
  expect(projectBuilderMonthlyCreditGrant({plan,evidence:{...e,invoiceId:"in_replacement"},now})).toEqual(a);
  expect(projectBuilderMonthlyCreditGrant({plan,evidence:e,now:end})).toEqual({kind:"expired"});
 });
 it("rejects unpaid, zero-cost, partial, prorated, multi-line and mismatched periods",()=>{
  const plan=fixture().plans[0],e=evidence();
  for(const change of [{invoiceStatus:"open"},{amountPaidMinor:0},{amountDueMinor:0},{amountPaidMinor:999}, {amountDueMinor:999,amountPaidMinor:999},{billingReason:"subscription_update"},{proration:true},{recurringLineCount:2},{quantity:2},{currency:"eur"},{priceId:"price_other"},{subscriptionPeriodEnd:start},{periodStart:now},{periodEnd:new Date("2027-01-15T00:00:00Z")}])
   expect(()=>projectBuilderMonthlyCreditGrant({plan,evidence:{...e,...change},now})).toThrow("BUILDER_PAID_PERIOD_INVALID");
 });
});
describe("paid Builder feature policy",()=>{
 it("projects each reviewed tier without granting planned features",async()=>{
  const f=fixture();
  for(const plan of f.plans){
   const row={revisionId:f.id,plans:f.plans,packageKey:plan.key,priceId:plan.priceId,periodEnd:end,
     amountMinor:BigInt(plan.unitAmountMinor),grantedUnits:BigInt(plan.monthlyCreditUnits),storageUnits:BigInt(plan.nativeStorageBytes)};
   const query=vi.fn().mockResolvedValue([row]);
   const client={$queryRaw:query} as unknown as Parameters<typeof readBuilderPaidAccess>[0]["client"];
   const result=await readBuilderPaidAccess({client,userId:"owner",now});
   expect(result?.packageKey).toBe(plan.key);
   expect(builderPaidFeatureAllowed(result,"website")).toBe(true);
   expect(builderPaidFeatureAllowed(result,"video")).toBe(plan.key!=="basic");
   expect(builderPaidFeatureAllowed(result,"database")).toBe(plan.key!=="basic");
   expect(result?.features).not.toContain("team");
   expect(result?.features).not.toContain("advanced_deploy");
   for(const rows of [[],[row,row],[{...row,amountMinor:0n}],[{...row,storageUnits:0n}],[{...row,grantedUnits:0n}],[{...row,packageKey:"wrong"}]]){
    query.mockResolvedValue(rows);
    expect(await readBuilderPaidAccess({client,userId:"owner",now})).toBeNull();
   }
   query.mockResolvedValue([{...row,revisionId:"0".repeat(64)}]);
   await expect(readBuilderPaidAccess({client,userId:"owner",now})).rejects.toThrow("BUILDER_CATALOG_INTEGRITY_INVALID");
  }
 });
});
const migration="20261130230000_builder_period_payment";
const enabled=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE" || process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_LOCAL_55432";
async function localClient(){
 const url=new URL(process.env.DATABASE_URL??"");
 const database=process.env.RESOURCE_PG_DATABASE??"";
 const isolated=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE";
 const port=isolated?(process.env.RESOURCE_PG_TEST_PORT??""):"55432";
 const nonce=process.env.RESOURCE_PG_TEST_NONCE??"";
 if(isolated&&(!/^5543[3-9]$/.test(port)||!/^[a-f0-9]{32}$/.test(nonce)))throw Error("BUILDER_ACCEPTANCE_REFUSED_GUARD");
 if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!==port||!/^zoe_billing_accept_[a-f0-9]{24}$/.test(database)||url.pathname!==`/${database}`||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options"))throw Error("BUILDER_ACCEPTANCE_REFUSED_URL");
 const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
 try{const [row]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
 expect(row).toMatchObject({db:database,schema:"public",port:Number(port),replica:false});expect(["127.0.0.1","::1"]).toContain(row.addr);
 if(isolated){const guard=await db.$queryRaw<Array<{nonce:string}>>`SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`;if(guard.length!==1||guard[0]?.nonce!==nonce)throw Error("BUILDER_ACCEPTANCE_REFUSED_MARKER");}
 return db;}catch(e){await db.$disconnect();throw e;}
}
describe.runIf(enabled)("Builder paid period isolated PostgreSQL",()=>{

 it("isolates product billing identities and checkouts without changing legacy subscriptions",async()=>{
  const db=await localClient();
  const nonce=randomBytes(12).toString("hex");
  const userId=`billing-isolation-${nonce}`;
  const customerId=`cus_${nonce}`;
  const accountId=`acct_${nonce}`;
  const otherAccountId=`acct_other_${nonce}`;
  const rollback=new Error("BILLING_ISOLATION_FIXTURE_ROLLBACK");

  try {
   await expect(db.$transaction(async tx=>{
    await tx.user.create({
     data:{id:userId,stripeCustomerId:customerId}
    });

    for(const product of ["learning","builder_ai"]){
     await tx.subscription.create({
      data:{
       userId,
       stripeCustomerId:customerId,
       stripeSubscriptionId:`sub_${product}_${nonce}`,
       billingProduct:product,
       status:"active",
       currentPeriodEnd:new Date(Date.now()+86400000)
      }
     });
    }

    const before=await tx.subscription.findMany({
     where:{userId},orderBy:{id:"asc"}
    });

    const originalUser=await tx.user.findUnique({
     where:{id:userId}
    });

    for(const product of ["learning","builder_ai"]){
     await tx.$executeRaw`
      INSERT INTO "PlatformBillingIdentity" (
       "userId","product","provider","providerAccountId",
       "providerCustomerId","livemode","updatedAt"
      )
      VALUES (
       ${userId},${product},'stripe',${accountId},
       ${customerId},true,now()
      )`;

     await tx.$executeRaw`
      INSERT INTO "PlatformProductCheckoutReservation" (
       "userId","product","provider","providerAccountId",
       "livemode","attemptId","reservedAt"
      )
      VALUES (
       ${userId},${product},'stripe',${accountId},
       true,${randomUUID()},now()
      )`;
    }

    // A different merchant account may have a different customer identity.
    await tx.$executeRaw`
     INSERT INTO "PlatformBillingIdentity" (
      "userId","product","provider","providerAccountId",
      "providerCustomerId","livemode","updatedAt"
     )
     VALUES (
      ${userId},'builder_ai','stripe',${otherAccountId},
      ${`cus_other_${nonce}`},true,now()
     )`;

    // Changing merchant account cannot bypass an existing Builder reservation.
    const duplicate=await tx.$executeRaw`
     INSERT INTO "PlatformProductCheckoutReservation" (
      "userId","product","provider","providerAccountId",
      "livemode","attemptId","reservedAt"
     )
     VALUES (
      ${userId},'builder_ai','stripe',${otherAccountId},
      true,${randomUUID()},now()
     )
     ON CONFLICT DO NOTHING`;

    expect(duplicate).toBe(0);

    const identities=await tx.$queryRaw<Array<{total:number}>>`
     SELECT count(*)::int AS total
     FROM "PlatformBillingIdentity"
     WHERE "userId"=${userId}`;

    const reservations=await tx.$queryRaw<Array<{total:number}>>`
     SELECT count(*)::int AS total
     FROM "PlatformProductCheckoutReservation"
     WHERE "userId"=${userId}`;

    expect(identities[0]?.total).toBe(3);
    expect(reservations[0]?.total).toBe(2);

    expect(await tx.subscription.findMany({
     where:{userId},orderBy:{id:"asc"}
    })).toEqual(before);

    expect(await tx.user.findUnique({
     where:{id:userId}
    })).toEqual(originalUser);

    throw rollback;
   })).rejects.toThrow("BILLING_ISOLATION_FIXTURE_ROLLBACK");
  }finally{
   await db.$disconnect();
  }
 },30000);


 it.runIf(process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE")("enforces recorded retained storage on new media reservations without rewriting usage or denying settlement",async()=>{
  const db=await localClient(),id=randomUUID(),owner=`retained-${id}`,code=`code-${id}`,build=`build-${id}`;
  const rollback=new Error("RETAINED_ADMISSION_FIXTURE_ROLLBACK");
  const prior=process.env.ZOEBUILD_RETAINED_STORAGE_ADMISSION;
  try{
   process.env.ZOEBUILD_RETAINED_STORAGE_ADMISSION="1";
   await expect(db.$transaction(async tx=>{
    await tx.user.create({data:{id:owner}});
    await tx.codeProject.create({data:{id:code,ownerId:owner,title:"Retained admission fixture",language:"web",workspace:{note:"é"}}});
    await tx.buildProject.create({data:{id:build,codeProjectId:code}});
    await tx.codeProjectRevision.create({data:{projectId:code,version:1,snapshot:{note:"old"}}});
    const scope={userId:owner,resource:MANAGED_BINARY_RESOURCE};
    await tx.platformResourceAccount.create({data:{...scope,includedUnits:1000n,usedUnits:100n,meteredAt:new Date()}});
    const sha256="c".repeat(64),key=(asset:string)=>`project-media/${owner}/${build}/${asset}/${sha256}`;
    for(const [asset,state,byteLength] of [[`retained-${id}`,"committed",100],[`pending-${id}`,"pending",50]] as const){
     await tx.buildManagedBinaryUploadIntent.create({data:{assetId:asset,buildProjectId:build,ownerId:owner,plannedBaseVersion:1,objectKey:key(asset),sha256,mimeType:"image/png",byteLength,state}});
     await tx.platformResourceReservation.create({data:{...scope,operationKey:asset,maximumUnits:BigInt(byteLength),settledUnits:state==="committed"?BigInt(byteLength):0n,state:state==="committed"?"settled":"reserved",...(state==="committed"?{finishedAt:new Date()}: {})}});
    }
    for(const [asset,byteLength] of [[`retained-${id}`,100n],[`legacy-${id}`,25n]] as const){
     await tx.buildMediaAsset.create({data:{id:`gallery-${asset}`,buildProjectId:build,ownerId:owner,objectKey:key(asset),sha256,kind:"image",origin:"uploaded",visibility:"private",state:"ready",mimeType:"image/png",byteLength}});
    }
    const scoped={$transaction:(fn:(t:typeof tx)=>Promise<unknown>)=>fn(tx)} as unknown as typeof db;
    const snapshot=await readNativeRetainedStorageInventory(scoped,owner),dbBytes=BigInt(snapshot.inventory.retainedDatabaseBytes);
    expect(dbBytes).toBeGreaterThan(0n);
    expect(snapshot.capacity).toMatchObject({unverified:["previews"]});
    await expect(reservePlatformResourceInTransaction(tx,{...scope,operationKey:"unknown",maximumUnits:1n}))
      .rejects.toThrow("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
    const {reconcileAccountStorage}=await import("./platformResourceLedger");
    await reconcileAccountStorage(scoped,owner,{preview:{observedAt:Date.now(),bytes:0,pendingBytes:0}});
    const used=dbBytes+125n,remaining=1000n-used-50n;
    expect(snapshot.capacity).toMatchObject({used:used.toString(),reserved:"50",remaining:remaining.toString()});
    expect((await readPlatformResourceCapacity(scoped,scope,async()=>{throw Error("UNEXPECTED_INITIALIZATION");})).capacity)
      .toEqual((await readNativeRetainedStorageInventory(scoped,owner)).capacity);
    expect(await reservePlatformResourceInTransaction(tx,{...scope,operationKey:"over",maximumUnits:remaining+1n})).toMatchObject({kind:"capacity_required",shortfall:"1"});
    expect(await reservePlatformResourceInTransaction(tx,{...scope,operationKey:"exact",maximumUnits:remaining})).toMatchObject({kind:"reserved"});
    expect(await reservePlatformResourceInTransaction(tx,{...scope,operationKey:"exact",maximumUnits:remaining})).toMatchObject({kind:"existing"});
    expect(await reservePlatformResourceInTransaction(tx,{...scope,operationKey:"new",maximumUnits:1n})).toMatchObject({kind:"capacity_required"});
    expect(await finishPlatformResourceInTransaction(tx,{...scope,operationKey:"exact",outcome:"released"})).toEqual({changed:true});
    expect((await tx.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:scope}})).usedUnits).toBe(100n);
    expect(await tx.buildManagedBinaryUploadIntent.count({where:{ownerId:owner}})).toBe(2);
    throw rollback;
   },{isolationLevel:"ReadCommitted",timeout:30000})).rejects.toBe(rollback);
   expect(await db.user.count({where:{id:owner}})).toBe(0);
  }finally{if(prior===undefined)delete process.env.ZOEBUILD_RETAINED_STORAGE_ADMISSION;else process.env.ZOEBUILD_RETAINED_STORAGE_ADMISSION=prior;await db.$disconnect();}
 },45000);

 it("activates immutable reviewed catalogs atomically with proposal and head CAS",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),bootstrap="a".repeat(64);
  try{
   const commercial=await readBuilderCommercialRevision(db);
   const prepare=async(suffix:string)=>{
    const priceIds=Object.fromEntries(BUILDER_PACKAGE_KEYS.map(key=>[key,`price_${key}_${nonce}_${suffix}`])) as Record<typeof BUILDER_PACKAGE_KEYS[number],string>;
    const catalog=BUILDER_PACKAGE_KEYS.map(key=>({product:"builder_ai" as const,tier:"subscription" as const,priceId:priceIds[key]}));
    const prices=BUILDER_PACKAGE_KEYS.map(key=>({id:priceIds[key],active:true,livemode:true,currency:"usd",type:"recurring",billing_scheme:"per_unit",unit_amount:commercial.configuration.paidOffers[key].unitAmountMinor,recurring:{interval:"month",interval_count:1,usage_type:"licensed"},nickname:null}));
    const plans=reviewBuilderCommercialOffers({revision:commercial,priceIds,catalog,verifiedPrices:prices});
    const id=createHash("sha256").update(JSON.stringify(plans)).digest("hex");
    await db.platformBuilderCatalogRevision.create({data:{id,plans:plans.map(p=>({...p,features:[...p.features]}))}});
    return {id,prices};
   };
   expect(await readBuilderLiveCatalogSelection(db)).toBeNull();
   expect(await resolveBuilderLiveCatalogRevision(db,bootstrap)).toBe(bootstrap);
   const a=await prepare("first"),b=await prepare("second");
   const command={client:db,actorId:"isolated-catalog-admin",expectedRevisionId:null,commercialRevisionId:commercial.id,catalogRevisionId:a.id,prices:a.prices};
   await expect(publishBuilderLiveCatalog({...command,commercialRevisionId:"stale-proposal"})).rejects.toThrow("BUILDER_CAPABILITY_REVISION_CONFLICT");
   await expect(publishBuilderLiveCatalog({...command,prices:a.prices.map((p,i)=>i===0?{...p,livemode:false}:p)})).rejects.toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
   expect(await db.platformBuilderCatalogPriceBinding.count({where:{revisionId:a.id}})).toBe(0);
   const attempts=await Promise.allSettled([publishBuilderLiveCatalog(command),publishBuilderLiveCatalog(command)]);
   expect(attempts.filter(r=>r.status==="fulfilled")).toHaveLength(1);
   const selected=await readBuilderLiveCatalogSelection(db);if(!selected)throw Error("EXPECTED_SELECTION");
   expect(selected.configuration.catalogRevisionId).toBe(a.id);
   expect(await resolveBuilderLiveCatalogRevision(db,bootstrap)).toBe(a.id);
   const oldBindings=await db.platformBuilderCatalogPriceBinding.findMany({where:{revisionId:a.id},orderBy:{priceId:"asc"}});
   expect(oldBindings).toHaveLength(3);
   const next={...command,catalogRevisionId:b.id,prices:b.prices};
   await expect(publishBuilderLiveCatalog(next)).rejects.toThrow("BUILDER_CAPABILITY_REVISION_CONFLICT");
   expect(await db.platformBuilderCatalogPriceBinding.count({where:{revisionId:b.id}})).toBe(0);
   const activated=await publishBuilderLiveCatalog({...next,expectedRevisionId:selected.id});
   expect(await resolveBuilderLiveCatalogRevision(db,bootstrap)).toBe(b.id);
   expect(await readBuilderLiveCatalogSelection(db)).toEqual(activated);
   expect(await db.platformBuilderCatalogPriceBinding.findMany({where:{revisionId:a.id},orderBy:{priceId:"asc"}})).toEqual(oldBindings);
   expect(await db.platformBuilderCatalogPriceBinding.count({where:{revisionId:b.id}})).toBe(3);
   await expect(db.$executeRaw`UPDATE "PlatformCapabilityPolicyRevision" SET "publishedBy"='forged' WHERE id=${selected.id}`).rejects.toThrow("Capability policy revisions are immutable");
  }finally{await db.$disconnect();}
 },90000);
 it("keeps legacy Learning subscriptions and simultaneous product reservations isolated",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId="product-checkout-"+nonce,now=new Date();
  const data={userId,provider:"stripe",providerAccountId:"acct_"+nonce,livemode:true,reservedAt:now};
  try{
   const customerId="cus_"+nonce;
   await db.user.create({data:{id:userId,stripeCustomerId:customerId}});
   const learning=await db.subscription.create({data:{userId,stripeCustomerId:customerId,stripeSubscriptionId:"sub_learning_"+nonce,status:"active",billingProduct:"learning"}});
   const stripe={account:async()=>({id:data.providerAccountId}),sessions:async()=>[]};
   const env={LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"};
   const learningCheckout=createProductCheckoutAdapter({client:db,product:"learning",stripe,env});
   const builderCheckout=createProductCheckoutAdapter({client:db,product:"builder_ai",stripe,env});
   const learningAttempt=randomUUID();
   expect(await learningCheckout.reserve(userId,learningAttempt)).toMatchObject({kind:"reserved"});
   const first=await db.platformProductCheckoutReservation.findUniqueOrThrow({where:{userId_product_livemode:{userId,product:"learning",livemode:true}}});
   expect(await fundBuilderFreeMonth({client:db,userId,now})).toMatchObject({created:true});
   const attemptId=randomUUID();
   expect(await builderCheckout.reserve(userId,attemptId)).toMatchObject({kind:"reserved"});
   expect(await builderCheckout.release(userId,learningAttempt)).toBe(false);
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(assertBuilderFreeCheckoutRecovery({client:db,userId,now,attemptId})).resolves.toBeUndefined();
   await expect(assertBuilderFreeCheckoutRecovery({client:db,userId,now,attemptId:first.attemptId})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   expect(await builderCheckout.release(userId,attemptId)).toBe(true);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active"});
   expect(await db.platformProductCheckoutReservation.findMany({where:{userId}})).toEqual([first]);
   expect(await db.subscription.findUnique({where:{id:learning.id}})).toEqual(learning);
  }finally{await db.$disconnect();}
 },30000);

 it("changes future Free grants through a commercial revision while preserving issued monthly lots",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId=`builder-free-policy-${nonce}`;
  const grantTime=new Date();
  let original:Awaited<ReturnType<typeof readBuilderCommercialRevision>>|undefined;
  let changed:Awaited<ReturnType<typeof readBuilderCommercialRevision>>|undefined;
  try{
   original=await readBuilderCommercialRevision(db);
   await db.user.create({data:{id:userId,email:`${nonce}@example.invalid`,emailVerified:null}});
   const first=await fundBuilderFreeMonth({client:db,userId,now:grantTime});
   const before=await readBuilderFreeMonth({client:db,userId,now:grantTime});
   changed=await publishBuilderCommercialRevision({client:db,expectedRevisionId:original.id,actorId:"isolated-test",configuration:{...original.configuration,freeMonthlyCredits:"37",freeNativeStorageBytes:"2147483648"}});
   await expect(publishBuilderCommercialRevision({client:db,expectedRevisionId:original.id,actorId:"isolated-test",configuration:original.configuration})).rejects.toThrow("BUILDER_CAPABILITY_REVISION_CONFLICT");
   const replay=await fundBuilderFreeMonth({client:db,userId,now:grantTime});
   expect(replay.id).toBe(first.id);expect(replay.storageBytes).toBe(first.storageBytes);
   expect((await readBuilderFreeMonth({client:db,userId,now:grantTime})).storageBytes).toBe(before.storageBytes);
   expect((await readBuilderFreeMonth({client:db,userId,now:grantTime})).monthlyUnits).toBe(before.monthlyUnits);
   const next=await fundBuilderFreeMonth({client:db,userId,now:first.expiresAt});
   expect(next.availableUnits).toBe("37000");expect(next.storageBytes).toBe("2147483648");
   expect((await readBuilderFreeMonth({client:db,userId,now:first.expiresAt})).storageBytes).toBe("2147483648");
   await expect(fundBuilderFreeMonth({client:db,userId,now:grantTime})).rejects.toThrow("V1_FREE_STORAGE_CONFLICT");
   expect((await readBuilderFreeMonth({client:db,userId,now:first.expiresAt})).monthlyUnits).toBe("37000");
  }finally{
   try{if(original&&changed)await publishBuilderCommercialRevision({client:db,expectedRevisionId:changed.id,actorId:"isolated-test-restore",configuration:original.configuration});}
   finally{await db.$disconnect();}
  }
 });
 it("automatically funds a new account with no email or Stripe identity",async()=>{
  const db=await localClient(),userId=`builder-free-no-email-${randomBytes(12).toString("hex")}`,now=new Date();
  try{
   await db.user.create({data:{id:userId,email:null,emailVerified:null,stripeCustomerId:null}});
   const before=await readBuilderFreeMonth({client:db,userId,now});
   expect(before.kind).toBe("eligible");
   const grants=await Promise.all([fundBuilderFreeMonth({client:db,userId,now}),fundBuilderFreeMonth({client:db,userId,now})]);
   expect(grants.filter(g=>g.created)).toHaveLength(1);
   expect(grants[0].id).toBe(grants[1].id);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",monthlyUnits:before.monthlyUnits,availableUnits:before.monthlyUnits,storageBytes:before.storageBytes});
   expect(await db.aiCreditLot.count({where:{userId,kind:"free_monthly"}})).toBe(1);
   await expect(fundBuilderFreeMonth({client:db,userId:`${userId}-missing`,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
  }finally{await db.$disconnect();}
 },30000);
 it("funds an email-unverified Free account once per UTC month, enforces 1 GiB, and excludes Free funding from paid reservations",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId=`builder-free-${nonce}`;
  const scope={userId,resource:"build_managed_binary_bytes" as const};
  const now=new Date();
  try{
   await db.user.create({data:{id:userId,email:`${nonce}@example.invalid`,emailVerified:null}});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"eligible",monthlyUnits:"30000",availableUnits:null,storageBytes:"1073741824"});
   expect(await db.aiCreditWallet.count({where:{userId}})).toBe(0);
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(0);
   expect(await db.platformResourceAccount.count({where:scope})).toBe(0);
   const results=await Promise.all([fundBuilderFreeMonth({client:db,userId,now}),fundBuilderFreeMonth({client:db,userId,now})]);
   expect(results.filter(r=>r.created)).toHaveLength(1);
   expect(results[0].id).toBe(results[1].id);
   expect(results[0]).toMatchObject({availableUnits:"30000",storageBytes:"1073741824"});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",availableUnits:"30000",storageBytes:"1073741824"});
   expect(await db.aiCreditLot.count({where:{userId,kind:"free_monthly"}})).toBe(1);
   expect(await db.aiCreditLedgerEntry.count({where:{userId,kind:"grant"}})).toBe(1);
   const cap=await readPlatformResourceCapacity(db,scope,async()=>{throw Error("EXPECTED_INITIALIZED_STORAGE_ACCOUNT");});
   expect(cap.capacity.limit).toBe("1073741824");
   await db.platformResourceAccount.update({where:{userId_resource:scope},data:{usedUnits:2147483648n}});
   expect((await fundBuilderFreeMonth({client:db,userId,now})).created).toBe(false);
   const over=await readPlatformResourceCapacity(db,scope,async()=>{throw Error("EXPECTED_INITIALIZED_STORAGE_ACCOUNT");});
   expect(over.capacity).toMatchObject({limit:"1073741824",used:"2147483648",remaining:"0",state:"over_limit"});
   expect(await reservePlatformResource(db,{...scope,operationKey:`free-over-${nonce}`,maximumUnits:1n})).toMatchObject({kind:"capacity_required",shortfall:"1"});

   await expect(reserveAiCredits({client:db,userId,idempotencyKey:`free-paid-${nonce}`,maximumUnits:"1",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},now})).rejects.toThrow("INSUFFICIENT_CREDITS");
   const freeKey=`zb:free-chat:${nonce}`;
   const freeReserve={client:db,userId,idempotencyKey:freeKey,maximumUnits:"10",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},now};
   await expect(reserveAiCredits(freeReserve)).rejects.toThrow("RESERVATION_FUNDING_SCOPE_MISMATCH");
   const held=await reserveAiCredits({...freeReserve,fundingScope:"free_chat"});
   expect(held.created).toBe(true);
   expect((await reserveAiCredits({...freeReserve,fundingScope:"free_chat"})).created).toBe(false);
   expect(await db.aiCreditLot.findUnique({where:{id:results[0].id}})).toMatchObject({availableUnits:29990n,reservedUnits:10n});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",availableUnits:"29990"});
   await releaseUnusedAiReservation({client:db,userId,idempotencyKey:freeKey,pricingVersionId:"test",providerNotBilledConfirmed:true,now});
   expect(await db.aiCreditLot.findUnique({where:{id:results[0].id}})).toMatchObject({availableUnits:30000n,reservedUnits:0n});
   // Future shared generation callers use the same monthly lot and ledger,
   // without claiming the historical chat namespace or the paid lot scope.
   const generationKey=`zb:free-generation:${nonce}`;
   const generation={...freeReserve,idempotencyKey:generationKey,maximumUnits:"20000"};
   await expect(reserveAiCredits(generation)).rejects.toThrow("RESERVATION_FUNDING_SCOPE_MISMATCH");
   await expect(reserveAiCredits({...generation,fundingScope:"free_chat"})).rejects.toThrow("RESERVATION_FUNDING_SCOPE_MISMATCH");
   await expect(reserveAiCredits({...freeReserve,fundingScope:"free_generation"})).rejects.toThrow("RESERVATION_FUNDING_SCOPE_MISMATCH");
   // A failed enclosing media job transaction must not leave a held balance.
   const rollbackKey=`zb:free-generation:media-rollback-${nonce}`;
   await expect(db.$transaction(async tx=>{
    expect(await reserveAiCreditsInTransaction(tx,{...generation,idempotencyKey:rollbackKey,fundingScope:"free_generation"})).toMatchObject({created:true,status:"reserved"});
    throw Error("MEDIA_JOB_TRANSACTION_ABORTED");
   })).rejects.toThrow("MEDIA_JOB_TRANSACTION_ABORTED");
   expect(await db.aiCreditReservation.count({where:{idempotencyKey:rollbackKey}})).toBe(0);
   expect(await db.aiCreditLot.findUnique({where:{id:results[0].id}})).toMatchObject({availableUnits:30000n,reservedUnits:0n});
   const holds=await Promise.all([reserveAiCredits({...generation,fundingScope:"free_generation"}),reserveAiCredits({...generation,fundingScope:"free_generation"})]);
   expect(holds.filter(r=>r.created)).toHaveLength(1);
   expect(holds[0].id).toBe(holds[1].id);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",availableUnits:"10000"});
   await expect(reserveAiCredits({...generation,idempotencyKey:`zb:free-generation:over-${nonce}`,maximumUnits:"10001",fundingScope:"free_generation"})).rejects.toThrow("INSUFFICIENT_CREDITS");
   await releaseUnusedAiReservation({client:db,userId,idempotencyKey:generationKey,pricingVersionId:"test",providerNotBilledConfirmed:true,now});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",availableUnits:"30000"});
   expect(await readBuilderFreeMonth({client:db,userId,now:results[0].expiresAt})).toMatchObject({kind:"eligible",availableUnits:null});
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(1);
   const next=await fundBuilderFreeMonth({client:db,userId,now:results[0].expiresAt});
   expect(next.created).toBe(true);expect(next.availableUnits).toBe("30000");
   expect(await db.aiCreditLot.findUnique({where:{id:results[0].id}})).toMatchObject({availableUnits:0n,expiredUnits:30000n});
   await db.user.update({where:{id:userId},data:{stripeCustomerId:`cus_${nonce}`}});
   const learning=await db.subscription.create({data:{userId,stripeCustomerId:`cus_${nonce}`,stripeSubscriptionId:`sub_learning_${nonce}`,status:"canceled",billingProduct:"learning",currentPeriodEnd:now}});
   const third=await fundBuilderFreeMonth({client:db,userId,now:next.expiresAt});
   expect(third).toMatchObject({created:true,availableUnits:"30000",storageBytes:"1073741824"});
   await db.subscription.update({where:{id:learning.id},data:{status:"active"}});
   expect((await fundBuilderFreeMonth({client:db,userId,now:next.expiresAt})).created).toBe(false);
   // Unknown products must be rejected by PostgreSQL itself.
   await expect(db.subscription.update({
    where:{id:learning.id},
    data:{billingProduct:"unknown_product"}
   })).rejects.toThrow("Subscription_billingProduct_allowed");

   expect(await db.subscription.findUnique({
    where:{id:learning.id}
   })).toMatchObject({billingProduct:"learning"});

   // Valid but unclassified or Builder subscriptions must block Free.
   for(const billingProduct of [null,"builder_ai"]){
    await db.subscription.update({where:{id:learning.id},data:{billingProduct,status:"canceled"}});
    await expect(readBuilderFreeMonth({client:db,userId,now:next.expiresAt})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
    await expect(fundBuilderFreeMonth({client:db,userId,now:third.expiresAt})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
    await expect(reserveAiCredits({...freeReserve,idempotencyKey:`zb:free-chat:blocked-${billingProduct}-${nonce}`,now:next.expiresAt,fundingScope:"free_chat"})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   }
   await db.subscription.update({where:{id:learning.id},data:{billingProduct:"learning"}});
   await db.user.update({where:{id:userId},data:{email:null}});
   expect((await fundBuilderFreeMonth({client:db,userId,now:next.expiresAt})).created).toBe(false);
   expect(await readBuilderFreeMonth({client:db,userId,now:next.expiresAt})).toMatchObject({kind:"active",availableUnits:"30000"});
   await db.user.update({where:{id:userId},data:{email:`${nonce}@example.invalid`,billingCheckoutAttemptId:`pending-${nonce}`,billingCheckoutReservedAt:now}});
   await expect(fundBuilderFreeMonth({client:db,userId,now:third.expiresAt})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.user.update({where:{id:userId},data:{billingCheckoutAttemptId:null,billingCheckoutReservedAt:null}});
   await db.zoeBuildAiCreditCheckoutAttempt.create({data:{attemptId:`credit-${nonce}`,userId,priceId:`price_${nonce}`,customerId:`cus_${nonce}`}});
   expect((await fundBuilderFreeMonth({client:db,userId,now:next.expiresAt})).created).toBe(false);
   expect(await readBuilderFreeMonth({client:db,userId,now:next.expiresAt})).toMatchObject({kind:"active",availableUnits:"30000"});
   const purchased=await grantAiCreditLot({client:db,userId,sourceKey:`verified-topup-${nonce}`,kind:"purchased",origin:"verified-stripe-payment",units:"30000",expiresAt:null,now:next.expiresAt});
   expect(await readBuilderFreeMonth({client:db,userId,now:next.expiresAt})).toMatchObject({kind:"active",availableUnits:"60000"});
   const topupKey=`zb:free-generation:topup-${nonce}`;
   await reserveAiCredits({...freeReserve,idempotencyKey:topupKey,maximumUnits:"40000",now:next.expiresAt,fundingScope:"free_generation"});
   expect(await db.aiCreditLot.findUnique({where:{id:third.id}})).toMatchObject({availableUnits:0n,reservedUnits:30000n});
   expect(await db.aiCreditLot.findUnique({where:{id:purchased.id}})).toMatchObject({availableUnits:20000n,reservedUnits:10000n});
   await releaseUnusedAiReservation({client:db,userId,idempotencyKey:topupKey,pricingVersionId:"test",providerNotBilledConfirmed:true,now:next.expiresAt});
   expect(await readBuilderFreeMonth({client:db,userId,now:next.expiresAt})).toMatchObject({kind:"active",availableUnits:"60000"});
   expect(await db.aiCreditLot.count({where:{userId,kind:"free_monthly"}})).toBe(3);
  }finally{await db.$disconnect();}
 },30000);

 it("requires a reviewed orphan receipt and invalidates it on drift or new Stripe evidence",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId=`legacy-review-${nonce}`;
  const current=`cus_current_${nonce}`,prior=`cus_prior_${nonce}`,now=new Date();
  const rollback=new Error("LEGACY_REVIEW_FIXTURE_ROLLBACK");
  try{
   await expect(db.$transaction(async tx=>{
    await tx.user.create({data:{id:userId,email:`${nonce}@example.invalid`,stripeCustomerId:current}});
    const sub=await tx.subscription.create({data:{userId,stripeCustomerId:prior,stripeSubscriptionId:`sub_legacy_${nonce}`,status:"canceled"}});
    const applies=async()=>Boolean((await tx.$queryRaw<Array<{applies:boolean}>>`SELECT public.zoebuild_reviewed_legacy_subscription(${sub.id}) AS applies`)[0]?.applies);
    expect(await applies()).toBe(false);
    await tx.$executeRaw`INSERT INTO "PlatformSubscriptionHistoryReview" ("subscriptionId","ownerId","historicalCustomerId","reviewedCurrentCustomerId","subscriptionUpdatedAt","reviewedBy","evidenceReference") VALUES (${sub.id},${userId},${prior},${current},${sub.updatedAt},'fixture','fixture-reviewed-no-live-object')`;
    expect(await applies()).toBe(true);
    await tx.stripeEvent.create({data:{id:`evt_legacy_${nonce}`,type:"customer.subscription.updated",livemode:true,created:1,customerId:prior,subscriptionId:sub.stripeSubscriptionId,status:"processed"}});
    expect(await applies()).toBe(false);
    await tx.stripeEvent.delete({where:{id:`evt_legacy_${nonce}`}});
    expect(await applies()).toBe(true);
    await tx.subscription.update({where:{id:sub.id},data:{status:"active"}});
    expect(await applies()).toBe(false);
    throw rollback;
   })).rejects.toThrow(rollback);
  }finally{await db.$disconnect();}
 },30000);

 it("uses the reviewed-history rule in Free presentation and funding",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId="legacy-free-"+nonce;
  const current="cus_current_"+nonce,prior="cus_prior_"+nonce,now=new Date();
  try{
   await db.user.create({data:{id:userId,email:nonce+"@example.invalid",stripeCustomerId:current}});
   const sub=await db.subscription.create({data:{userId,stripeCustomerId:prior,stripeSubscriptionId:"sub_legacy_"+nonce,status:"canceled"}});
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.$executeRaw`INSERT INTO "PlatformSubscriptionHistoryReview" ("subscriptionId","ownerId","historicalCustomerId","reviewedCurrentCustomerId","subscriptionUpdatedAt","reviewedBy","evidenceReference") VALUES (${sub.id},${userId},${prior},${current},${sub.updatedAt},'fixture','fixture-reviewed-no-live-object')`;
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"eligible"});
   expect(await fundBuilderFreeMonth({client:db,userId,now})).toMatchObject({created:true});
   await db.stripeEvent.create({data:{id:"evt_legacy_"+nonce,type:"customer.subscription.updated",livemode:true,created:1,customerId:prior,subscriptionId:sub.stripeSubscriptionId,status:"processed"}});
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
  }finally{await db.$disconnect();}
 },30000);

 it("transitions Free to paid only after verified payment, preserves usage and isolates funding",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),f=fixture(nonce),userId=`builder-free-paid-${nonce}`;
  const now=new Date(),start=new Date(now.getTime()-1000),end=new Date(start.getTime()+30*86400000);
  const e={...evidence(nonce),billingReason:"subscription_create",periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const scope={userId,resource:"build_managed_binary_bytes" as const};
  const gib=1073741824n;
  const capacity=()=>readPlatformResourceCapacity(db,scope,async()=>{throw Error("EXPECTED_INITIALIZED_STORAGE_ACCOUNT");});
  const reservation={client:db,userId,maximumUnits:"10",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},now};
  try{
   await db.user.create({data:{id:userId,email:`${nonce}@example.invalid`,emailVerified:now}});
   const free=await fundBuilderFreeMonth({client:db,userId,now});
   expect(free).toMatchObject({created:true,availableUnits:"30000",storageBytes:String(gib)});
   await db.platformResourceAccount.update({where:{userId_resource:scope},data:{usedUnits:2n*gib}});
   expect((await capacity()).capacity).toMatchObject({limit:String(gib),used:String(2n*gib),state:"over_limit"});
   await db.platformBuilderCatalogRevision.create({data:{id:f.id,plans:f.plans.map(p=>({...p,features:[...p.features]}))}});
   await bindReviewedBuilderPrices(db,f.id);
   await db.user.update({where:{id:userId},data:{stripeCustomerId:e.customerId,billingCheckoutAttemptId:`checkout-${nonce}`,billingCheckoutReservedAt:now}});
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:e.priceId,currentPeriodEnd:end}});
   await db.user.update({where:{id:userId},data:{billingCheckoutAttemptId:null,billingCheckoutReservedAt:null}});
   // A local active subscription alone is not payment evidence.
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   expect((await capacity()).capacity.limit).toBe(String(gib));
   await expect(reserveAiCredits({...reservation,idempotencyKey:`paid-before-${nonce}`})).rejects.toThrow("INSUFFICIENT_CREDITS");
   const proof={evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`};
   const grants=await Promise.all([fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now}),fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now})]);
   expect(grants.filter(g=>g.kind==="fulfilled"&&g.created)).toHaveLength(1);
   expect(await db.platformBuilderPeriodPayment.count({where:{invoiceId:e.invoiceId}})).toBe(1);
   const paid=await db.aiCreditLot.findFirstOrThrow({where:{userId,kind:"subscription"}});
   expect(paid).toMatchObject({grantedUnits:500000n,availableUnits:500000n,expiresAt:end});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toMatchObject({packageKey:"basic",revisionId:f.id,periodEnd:end});
   expect((await capacity()).capacity).toMatchObject({limit:String(10n*gib),used:String(2n*gib),remaining:String(8n*gib)});
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(reserveAiCredits({...reservation,idempotencyKey:`zb:free-chat:after-paid-${nonce}`,fundingScope:"free_chat"})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(reserveAiCredits({...reservation,idempotencyKey:`zb:free-generation:after-paid-${nonce}`,fundingScope:"free_generation"})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   const held=await reserveAiCredits({...reservation,idempotencyKey:`paid-after-${nonce}`});
   expect(held.created).toBe(true);
   const allocations=await db.aiCreditReservationAllocation.findMany({where:{reservationId:held.id}});
   expect(allocations).toHaveLength(1);
   expect(allocations[0]).toMatchObject({lotId:paid.id,reservedUnits:10n});
   expect(await db.aiCreditLot.findUnique({where:{id:free.id}})).toMatchObject({availableUnits:30000n,reservedUnits:0n});
   await releaseUnusedAiReservation({client:db,userId,idempotencyKey:`paid-after-${nonce}`,pricingVersionId:"test",providerNotBilledConfirmed:true,now});
   expect(await db.aiCreditLot.findUnique({where:{id:paid.id}})).toMatchObject({availableUnits:500000n,reservedUnits:0n});
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(2);
  }finally{await db.$disconnect();}
 },90000);

 it("retires a verified immediate cancellation, preserves provider holds and reuses the existing Free month before resubscription",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),f=fixture(nonce),userId=`builder-early-free-${nonce}`;
  const now=new Date(),start=new Date(now.getTime()-60000),end=new Date(now.getTime()+29*86400000);
  const e={...evidence(nonce),billingReason:"subscription_create",periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const input={client:db,userId,now};
  const quote={...input,maximumUnits:"10",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"}};
  try{
   await db.user.create({data:{id:userId,email:`${nonce}@example.invalid`,stripeCustomerId:e.customerId}});
   const free=await fundBuilderFreeMonth(input);
   await db.platformBuilderCatalogRevision.create({data:{id:f.id,plans:f.plans.map(p=>({...p,features:[...p.features]}))}});
   await bindReviewedBuilderPrices(db,f.id);
   const sub=await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:e.priceId,currentPeriodEnd:end,cancelAtPeriodEnd:true}});
   await fulfillVerifiedBuilderMonthlyCredits({client:db,proof:{evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`},now});
   const paid=await db.aiCreditLot.findFirstOrThrow({where:{userId,kind:"subscription"}});
   const payment=await db.platformBuilderPeriodPayment.findUniqueOrThrow({where:{lotId:paid.id}});
   const storageKey=`builder-storage-period:${paid.id}`;
   await reconcileEndedBuilderFunding(input);
   expect(await readBuilderPaidAccess(input)).not.toBeNull();
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey:storageKey}})).toMatchObject({revokedAt:null});
   await expect(fundBuilderFreeMonth(input)).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.subscription.update({where:{id:sub.id},data:{cancelAtPeriodEnd:false}});
   expect(await readBuilderPaidAccess(input)).not.toBeNull();
   const heldKey=`early-held-${nonce}`;
   await reserveAiCredits({...quote,idempotencyKey:heldKey});
   await db.subscription.update({where:{id:sub.id},data:{status:"canceled",currentPeriodEnd:end}});
   expect(await readBuilderPaidAccess(input)).toBeNull();
   expect(await getAiCreditBalance(input)).toMatchObject({subscriptionAvailableUnits:"0",reservedUnits:"10"});
   await expect(reserveAiCredits({...quote,idempotencyKey:`ended-denied-${nonce}`})).rejects.toThrow();
   await reconcileEndedBuilderFunding(input);
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey:storageKey}})).toMatchObject({revokedAt:now});
   await expect(fundBuilderFreeMonth(input)).rejects.toThrow("V1_FREE_FUNDING_CONFLICT");
   await releaseUnusedAiReservation({...input,idempotencyKey:heldKey,pricingVersionId:"test",providerNotBilledConfirmed:true});
   await reconcileEndedBuilderFunding(input);
   const results=await Promise.all([fundBuilderFreeMonth(input),fundBuilderFreeMonth(input)]);
   expect(results.every(x=>x.id===free.id&&!x.created)).toBe(true);
   expect(await readBuilderFreeMonth(input)).toMatchObject({kind:"active",availableUnits:free.availableUnits});
   expect(await db.aiCreditLot.findUnique({where:{id:paid.id}})).toMatchObject({expiresAt:end,availableUnits:0n,reservedUnits:0n,expiredUnits:paid.grantedUnits});
   expect(await db.platformBuilderPeriodPayment.findUnique({where:{lotId:paid.id}})).toEqual(payment);
   expect(await db.aiCreditLedgerEntry.count({where:{lotId:paid.id,kind:"expire"}})).toBe(1);
   expect(await db.aiCreditLot.count({where:{userId,kind:"free_monthly"}})).toBe(1);
   // Checkout eligibility remains based on the same canonical Free month.
   const attemptId=randomUUID();await db.platformProductCheckoutReservation.create({data:{userId,product:"builder_ai",provider:"stripe",providerAccountId:"acct_"+nonce,livemode:true,attemptId,reservedAt:now}});
   await expect(assertBuilderFreeCheckoutRecovery({...input,attemptId})).resolves.toBeUndefined();
   await db.platformProductCheckoutReservation.deleteMany({where:{userId,product:"builder_ai"}});
   const next={...e,invoiceId:`in_next_${nonce}`,subscriptionId:`sub_next_${nonce}`};
   await db.subscription.create({data:{userId,stripeCustomerId:next.customerId,stripeSubscriptionId:next.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:next.priceId,currentPeriodEnd:end}});
   await fulfillVerifiedBuilderMonthlyCredits({client:db,proof:{evidence:next,invoicePaymentId:`inpay_next_${nonce}`,paymentIntentId:`pi_next_${nonce}`,chargeId:`ch_next_${nonce}`},now});
   expect(await readBuilderPaidAccess(input)).not.toBeNull();
   expect(await getAiCreditBalance(input)).toMatchObject({subscriptionAvailableUnits:paid.grantedUnits.toString()});
   expect(await db.aiCreditLot.findUnique({where:{id:paid.id}})).toMatchObject({availableUnits:0n});
  }finally{await db.$disconnect();}
 },90000);

 it("returns a verified former paid customer to Free without deleting retained usage or payment history",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),f=fixture(nonce),userId=`builder-paid-free-${nonce}`;
  const now=new Date(),end=new Date(now.getTime()-60000),start=new Date(end.getTime()-30*86400000),paidNow=new Date(start.getTime()+1000);
  const e={...evidence(nonce),billingReason:"subscription_create",periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const scope={userId,resource:"build_managed_binary_bytes" as const},gib=1073741824n;
  const reservation={client:db,userId,maximumUnits:"10",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},now:paidNow};
  try{
   await db.user.create({data:{id:userId,email:`${nonce}@example.invalid`,stripeCustomerId:e.customerId}});
   await db.platformBuilderCatalogRevision.create({data:{id:f.id,plans:f.plans.map(p=>({...p,features:[...p.features]}))}});
   await bindReviewedBuilderPrices(db,f.id);
   const sub=await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:e.priceId,currentPeriodEnd:end,cancelAtPeriodEnd:true}});
   const proof={evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`};
   await fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now:paidNow});
   const paid=await db.aiCreditLot.findFirstOrThrow({where:{userId,kind:"subscription"}});
   const payment=await db.platformBuilderPeriodPayment.findUniqueOrThrow({where:{lotId:paid.id}});
   const grant=await db.platformResourceGrant.findUniqueOrThrow({where:{sourceKey:`builder-storage-period:${paid.id}`}});
   await db.platformResourceAccount.update({where:{userId_resource:scope},data:{usedUnits:2n*gib}});
   const holdKey=`paid-held-${nonce}`;
   await reserveAiCredits({...reservation,idempotencyKey:holdKey});
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.subscription.update({where:{id:sub.id},data:{status:"canceled",cancelAtPeriodEnd:false,currentPeriodEnd:null}});
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.subscription.update({where:{id:sub.id},data:{currentPeriodEnd:end,stripeCustomerId:`cus_other_${nonce}`}});
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await db.subscription.update({where:{id:sub.id},data:{stripeCustomerId:e.customerId}});
   await expect(fundBuilderFreeMonth({client:db,userId,now:paidNow})).rejects.toThrow("V1_FREE_FUNDING_CONFLICT");
   await expect(fundBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_FUNDING_CONFLICT");
   await releaseUnusedAiReservation({client:db,userId,idempotencyKey:holdKey,pricingVersionId:"test",providerNotBilledConfirmed:true,now});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"eligible",storageBytes:String(gib)});
   const results=await Promise.all([fundBuilderFreeMonth({client:db,userId,now}),fundBuilderFreeMonth({client:db,userId,now})]);
   expect(results.filter(r=>r.created)).toHaveLength(1);
   expect(results[0].id).toBe(results[1].id);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({kind:"active",storageBytes:String(gib),availableUnits:"30000"});
   expect(await db.platformBuilderPeriodPayment.findUnique({where:{lotId:paid.id}})).toEqual(payment);
   expect(await db.platformResourceGrant.findUnique({where:{id:grant.id}})).toEqual(grant);
   expect(await db.aiCreditLot.findUnique({where:{id:paid.id}})).toMatchObject({grantedUnits:500000n,availableUnits:0n,reservedUnits:0n,expiredUnits:500000n});
   expect((await readPlatformResourceCapacity(db,scope,async()=>{throw Error("EXPECTED_ACCOUNT");})).capacity).toMatchObject({limit:String(gib),used:String(2n*gib),state:"over_limit"});
   const attemptId=randomUUID();await db.platformProductCheckoutReservation.create({data:{userId,product:"builder_ai",provider:"stripe",providerAccountId:"acct_"+nonce,livemode:true,attemptId,reservedAt:now}});
   await expect(readBuilderFreeMonth({client:db,userId,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(assertBuilderFreeCheckoutRecovery({client:db,userId,now,attemptId:randomUUID()})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
   await expect(assertBuilderFreeCheckoutRecovery({client:db,userId,now,attemptId})).resolves.toBeUndefined();
   expect(await db.aiCreditLot.count({where:{userId,kind:"free_monthly"}})).toBe(1);
  }finally{await db.$disconnect();}
 },90000);

 it("binds media jobs to exactly one owner reservation, preserves lifecycle checks and rolls back failed claims",async()=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),userId=`media-${nonce}`,otherId=`media-other-${nonce}`,now=new Date();
  try{
   await db.user.createMany({data:[{id:userId,email:`${nonce}@example.invalid`},{id:otherId,email:`other-${nonce}@example.invalid`}]});
   await fundBuilderFreeMonth({client:db,userId,now});
   const cp=await db.codeProject.create({data:{ownerId:userId,title:"media fixture",language:"typescript",workspace:{}}});
   const project=await db.buildProject.create({data:{codeProjectId:cp.id}});
   const quote={userId,maximumUnits:"1000",pricingVersionId:"fixture-media",conversion:{versionId:"fixture",creditUnitsPerCredit:"1000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},fundingScope:"free_generation" as const,now};
   const data=(slot:number)=>{const id=randomUUID();return {id,ownerId:userId,buildProjectId:project.id,kind:"image",providerId:"openai",modelId:"fixture",requestSha256:"a".repeat(64),assetId:`asset_${id.replaceAll("-","")}`,state:"dispatching",utcDay:now.toISOString().slice(0,10),dailySlot:slot};};
   const key=`zb:free-generation:media-${nonce}`;
   const job=await db.$transaction(async tx=>{
    const hold=await reserveAiCreditsInTransaction(tx,{...quote,idempotencyKey:key});
    return tx.buildMediaGenerationJob.create({data:{...data(21),funding:"credit-metered",creditReservationId:hold.id}});
   });
   expect(job.creditReservationId).toBeTruthy();
   expect(job.dailySlot).toBe(21);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({availableUnits:"29000"});
   await expect(db.buildMediaGenerationJob.create({data:{...data(2),funding:"credit-metered"}})).rejects.toThrow();
   await expect(db.buildMediaGenerationJob.create({data:{...data(2),ownerId:otherId,funding:"credit-metered",creditReservationId:job.creditReservationId}})).rejects.toThrow("MEDIA_CREDIT_OWNER_MISMATCH");
   await expect(db.buildMediaGenerationJob.create({data:{...data(2),funding:"credit-metered",creditReservationId:job.creditReservationId}})).rejects.toThrow();
   await expect(db.buildMediaGenerationJob.update({where:{id:job.id},data:{creditReservationId:null,funding:"operator-pilot"}})).rejects.toThrow("MEDIA_CREDIT_BINDING_IMMUTABLE");
   await expect(db.buildMediaGenerationJob.update({where:{id:job.id},data:{state:"completed"}})).rejects.toThrow("MEDIA_CREDIT_SETTLEMENT_REQUIRED");
   const rollbackKey=`zb:free-generation:media-rollback-${nonce}`;
   await expect(db.$transaction(async tx=>{
    const hold=await reserveAiCreditsInTransaction(tx,{...quote,idempotencyKey:rollbackKey});
    // Same owner/day/slot must fail and roll the hold back with it.
    await tx.buildMediaGenerationJob.create({data:{...data(21),funding:"credit-metered",creditReservationId:hold.id}});
   })).rejects.toThrow();
   expect(await db.aiCreditReservation.count({where:{idempotencyKey:rollbackKey}})).toBe(0);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({availableUnits:"29000"});
   // Positive journal ordinals are not a quota; zero remains invalid.
   await expect(db.$transaction(async tx=>{
    const hold=await reserveAiCreditsInTransaction(tx,{...quote,idempotencyKey:rollbackKey});
    await tx.buildMediaGenerationJob.create({data:{...data(0),funding:"credit-metered",creditReservationId:hold.id}});
   })).rejects.toThrow();
   expect(await db.aiCreditReservation.count({where:{idempotencyKey:rollbackKey}})).toBe(0);
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({availableUnits:"29000"});
   // Operator funding is retired for new jobs, regardless of ordinal.
   for(const slot of [2,22]){
    await expect(db.buildMediaGenerationJob.create({data:{...data(slot),funding:"operator-pilot"}})).rejects.toThrow("MEDIA_OPERATOR_FUNDING_RETIRED");
   }
   // A funded image cannot enter the video-only pending lifecycle.
   await expect(db.buildMediaGenerationJob.update({where:{id:job.id},data:{state:"pending",nextPollAt:new Date(now.getTime()+15000)}})).rejects.toThrow();
   expect(await db.buildMediaGenerationJob.findUnique({where:{id:job.id}})).toMatchObject({state:"dispatching",dailySlot:21});
   // Fixture receipt only: no real provider invocation or pricing approval.
   const settlement={userId,idempotencyKey:key,pricedUsage:{pricingVersionId:quote.pricingVersionId,costUsdNano:"5000000"},now};
   await expect(db.$transaction(async tx=>{
    await settleAiCreditsInTransaction(tx,settlement);
    await tx.buildMediaGenerationJob.update({where:{id:job.id},data:{state:"completed"}});
    throw Error("fixture-final-ack-rollback");
   })).rejects.toThrow("fixture-final-ack-rollback");
   expect(await db.aiCreditReservation.findUnique({where:{idempotencyKey:key}})).toMatchObject({status:"reserved"});
   expect(await db.buildMediaGenerationJob.findUnique({where:{id:job.id}})).toMatchObject({state:"dispatching"});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({availableUnits:"29000"});
   await db.$transaction(async tx=>{
    expect(await settleAiCreditsInTransaction(tx,settlement)).toMatchObject({created:true,settledUnits:"500"});
    expect(await tx.buildMediaGenerationJob.update({where:{id:job.id},data:{state:"completed"}})).toMatchObject({state:"completed"});
   });
   expect(await settleAiCredits({...settlement,client:db})).toMatchObject({created:false,settledUnits:"500"});
   expect(await readBuilderFreeMonth({client:db,userId,now})).toMatchObject({availableUnits:"29500"});
   const videoKey=`zb:free-generation:video-${nonce}`;
   const video=await db.$transaction(async tx=>{
    const hold=await reserveAiCreditsInTransaction(tx,{...quote,idempotencyKey:videoKey});
    return tx.buildMediaGenerationJob.create({data:{...data(3),kind:"video",providerId:"gemini",videoAspectRatio:"16:9",videoDurationSeconds:5,videoResolution:"360p",funding:"credit-metered",creditReservationId:hold.id}});
   });
   expect(video.videoResolution).toBe("360p");
   const sha256="b".repeat(64);
   expect(await db.buildMediaAsset.create({data:{id:video.assetId,ownerId:userId,buildProjectId:project.id,
    objectKey:`project-media/${userId}/${project.id}/${video.assetId}/${sha256}`,sha256,kind:"video",origin:"generated",
    visibility:"private",state:"ready",mimeType:"video/mp4",byteLength:12,width:640,height:360,durationMs:5000,
    providerId:video.providerId,modelId:video.modelId}})).toMatchObject({width:640,height:360});
   await expect(db.buildMediaGenerationJob.update({where:{id:video.id},data:{videoResolution:"720p"}})).rejects.toThrow("MEDIA_VIDEO_RESOLUTION_IMMUTABLE");
   await expect(db.buildMediaGenerationJob.update({where:{id:job.id},data:{videoResolution:"360p"}})).rejects.toThrow();
   const pending=await db.buildMediaGenerationJob.update({where:{id:video.id},data:{state:"pending",providerJobId:"v1_fixture",nextPollAt:new Date(now.getTime()+15000)}});
   expect(pending.state).toBe("pending");
   await db.buildMediaGenerationJob.update({where:{id:video.id},data:{state:"uncertain",nextPollAt:null}});
   expect(await db.aiCreditReservation.findUnique({where:{idempotencyKey:videoKey}})).toMatchObject({status:"reserved"});
   await expect(db.buildMediaGenerationJob.delete({where:{id:video.id}})).rejects.toThrow("MEDIA_CREDIT_BINDING_IMMUTABLE");
  }finally{await db.$disconnect();}
 },20000);
 it("publishes capability switches atomically without rewriting payment evidence",async()=>{
  const db=await localClient();try{
   const countRevisions=async()=>{
    const rows=await db.$queryRaw<Array<{count:bigint}>>`SELECT count(*) AS count FROM "PlatformCapabilityPolicyRevision" WHERE product='builder_ai'`;
    if(rows.length!==1 || typeof rows[0]?.count!=="bigint") throw Error("BUILDER_CAPABILITY_HISTORY_COUNT_INVALID");
    return rows[0].count;
   };
   const before=await readBuilderCapabilityRevision(db);
   const beforeCount=await countRevisions();
   expect(beforeCount).toBeGreaterThanOrEqual(1n);
   const config=before.configuration;
   const disabled={...config,plans:{...config.plans,free:{...config.plans.free,website:false}}};
   const results=await Promise.allSettled([publishBuilderCapabilityRevision({client:db,expectedRevisionId:before.id,actorId:"isolated-test",configuration:disabled}),publishBuilderCapabilityRevision({client:db,expectedRevisionId:before.id,actorId:"isolated-test",configuration:disabled})]);
   expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1);
   expect(results.filter(r=>r.status==="rejected")).toHaveLength(1);
   const active=await readBuilderCapabilityRevision(db);
   expect(active.id).not.toBe(before.id);
   expect(resolveBuilderCapability({configuration:active.configuration,plan:"free",feature:"website",eligible:true,operationReady:true})).toBe(false);
   expect(resolveBuilderCapability({configuration:active.configuration,plan:"basic",feature:"website",eligible:true,operationReady:true})).toBe(true);
   expect(await countRevisions()).toBe(beforeCount+1n);
   await expect(db.$executeRaw`UPDATE "PlatformCapabilityPolicyRevision" SET "publishedBy"='tampered' WHERE id=${before.id}`).rejects.toThrow();
   const restored=await publishBuilderCapabilityRevision({client:db,expectedRevisionId:active.id,actorId:"isolated-test",configuration:config});
   expect(restored.id).not.toBe(before.id);expect(restored.id).not.toBe(active.id);expect(restored.configuration).toEqual(config);
   expect(await countRevisions()).toBe(beforeCount+2n);
   expect(await readBuilderCapabilityRevision(db)).toEqual(restored);
  }finally{await db.$disconnect();}
 },30000);
 it("preflight: isolated database has all migrations",async()=>{
  const db=await localClient();try{
   const rows=await db.$queryRaw<Array<{migration_name:string;finished_at:Date|null;rolled_back_at:Date|null}>>`SELECT migration_name,finished_at,rolled_back_at FROM public._prisma_migrations`;
   expect(rows.filter(r=>!r.finished_at&&!r.rolled_back_at)).toHaveLength(0);
   const applied=new Set(rows.filter(r=>r.finished_at&&!r.rolled_back_at).map(r=>r.migration_name));
   const dirs=(await readdir(resolve(process.cwd(),"packages/db/prisma/migrations"),{withFileTypes:true})).filter(d=>d.isDirectory()).map(d=>d.name);
   expect(dirs).toContain(migration);expect([...applied].filter(n=>!dirs.includes(n))).toEqual([]);expect(dirs.filter(n=>!applied.has(n))).toEqual([]);
  }finally{await db.$disconnect();}
 },30000);
 it("binding and fulfillment: immutable price mapping, concurrent credit replay and owner protection",async()=>{
  const db=await localClient(), nonce=randomBytes(12).toString("hex"), f=fixture(nonce), changed=fixture(nonce,1), userId=`builder-period-${nonce}`;
  const now=new Date(), start=new Date(now.getTime()-86400000), end=new Date(start.getTime()+30*86400000);
  const e={...evidence(nonce),priceId:f.plans[1].priceId,amountDueMinor:2000,amountPaidMinor:2000,periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const storage={userId,resource:"build_managed_binary_bytes" as const};
  const gib=1073741824n;
  const capacity=()=>readPlatformResourceCapacity(db,storage,async()=>{throw Error("EXPECTED_INITIALIZED_STORAGE_ACCOUNT");});
  try{
   await db.platformBuilderCatalogRevision.createMany({data:[f,changed].map(r=>({id:r.id,plans:r.plans.map(p=>({...p,features:[...p.features]}))}))});
   await Promise.all([bindReviewedBuilderPrices(db,f.id),bindReviewedBuilderPrices(db,f.id)]);
   expect(await db.platformBuilderCatalogPriceBinding.count({where:{revisionId:f.id}})).toBe(3);
   await expect(bindReviewedBuilderPrices(db,changed.id)).rejects.toThrow("BUILDER_PRICE_BINDING_CONFLICT");
   expect(await db.platformBuilderCatalogPriceBinding.count({where:{revisionId:changed.id}})).toBe(0);
   await db.user.create({data:{id:userId,stripeCustomerId:e.customerId}});
   await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:e.priceId,currentPeriodEnd:end}});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   const proof={evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`};
   // Provider risk can precede a paid-period grant; the marker has no lot FK.
   const blockedProof={...proof,paymentIntentId:`pi_blocked_${nonce}`,chargeId:`ch_blocked_${nonce}`};
   const barrier={client:db,paymentIntentId:blockedProof.paymentIntentId,chargeId:blockedProof.chargeId,stripeEventId:`evt_blocked_${nonce}`,kind:"refund" as const};
   expect(await recordVerifiedBuilderPaymentRisk(barrier)).toEqual({created:true});
   expect(await recordVerifiedBuilderPaymentRisk({...barrier,stripeEventId:`evt_replay_${nonce}`})).toEqual({created:false});
   const rejected=await Promise.allSettled(Array.from({length:3},()=>fulfillVerifiedBuilderMonthlyCredits({client:db,proof:blockedProof,now})));
   expect(rejected.every(r=>r.status==="rejected" && r.reason instanceof Error && r.reason.message==="BUILDER_PAYMENT_RISK_RECORDED")).toBe(true);
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(0);
   expect(await db.platformBuilderPeriodPayment.count({where:{invoiceId:e.invoiceId}})).toBe(0);
   expect(await db.platformResourceGrant.count({where:{userId}})).toBe(0);
   expect(await db.platformBuilderPaymentRiskBarrier.findUnique({where:{paymentIntentId:blockedProof.paymentIntentId}})).toMatchObject({stripeEventId:barrier.stripeEventId,kind:"refund"});
   await expect(db.platformBuilderPaymentRiskBarrier.delete({where:{paymentIntentId:blockedProof.paymentIntentId}})).rejects.toThrow("Builder payment risk barrier cannot be modified or deleted");
   await expect(fulfillVerifiedBuilderMonthlyCredits({client:db,proof:{...proof,evidence:{...e,customerId:"cus_wrong"}},now})).rejects.toThrow("BUILDER_PAID_PERIOD_OWNERSHIP_INVALID");
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(0);
   // A quota failure must roll back both credits and immutable payment evidence.
   await db.platformResourceAccount.create({data:{...storage,includedUnits:100n*gib,usedUnits:2n*gib,meteredAt:now}});
   await expect(fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now})).rejects.toThrow("BUILDER_STORAGE_BASELINE_EXCEEDS_PLAN");
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(0);
   expect(await db.platformBuilderPeriodPayment.count({where:{invoiceId:e.invoiceId}})).toBe(0);
   await db.platformResourceAccount.update({where:{userId_resource:storage},data:{includedUnits:10n*gib}});
   await db.platformResourceGrant.create({data:{...storage,sourceKey:`purchased-storage-${nonce}`,units:3n*gib,startsAt:start}});
   const grants=await Promise.all(Array.from({length:4},()=>fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now})));
   expect(grants.filter(g=>g.kind==="fulfilled"&&g.created)).toHaveLength(1);
   const lots=await db.aiCreditLot.findMany({where:{userId}});
   expect(lots).toHaveLength(1);expect(lots[0]).toMatchObject({kind:"subscription",grantedUnits:BigInt(f.plans[1].monthlyCreditUnits),expiresAt:end});
   expect(await db.aiCreditLedgerEntry.count({where:{userId,kind:"grant"}})).toBe(1);
   expect(await db.platformBuilderPeriodPayment.findUnique({where:{lotId:lots[0].id}})).toMatchObject({paymentIntentId:proof.paymentIntentId,chargeId:proof.chargeId,amountMinor:2000n});
   const access=await readBuilderPaidAccess({client:db,userId,now});
   expect(access).toEqual({packageKey:"intermediate",revisionId:f.id,periodEnd:end,
     features:["website","image","publish","custom_domain","video","full_stack","database"]});
   expect(builderPaidFeatureAllowed(access,"video")).toBe(true);
   expect(await readBuilderPaidAccess({client:db,userId:userId+"-other",now})).toBeNull();
   expect(await readBuilderPaidAccess({client:db,userId,now:end})).toBeNull();
   await db.subscription.update({where:{stripeSubscriptionId:e.subscriptionId},data:{cancelAtPeriodEnd:true}});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toEqual(access);
   await db.subscription.update({where:{stripeSubscriptionId:e.subscriptionId},data:{status:"canceled"}});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   await db.subscription.update({where:{stripeSubscriptionId:e.subscriptionId},data:{status:"active",cancelAtPeriodEnd:false}});
   const sourceKey=`builder-storage-period:${lots[0].id}`;
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey}})).toMatchObject({...storage,units:25n*gib,startsAt:start,endsAt:end,revokedAt:null});
   expect(await db.platformResourceGrant.count({where:{...storage,sourceKey:{startsWith:"builder-storage-period:"}}})).toBe(1);
   expect((await capacity()).capacity).toMatchObject({included:String(25n*gib),purchased:String(3n*gib),limit:String(28n*gib),used:String(2n*gib)});
   await expect(fulfillVerifiedBuilderMonthlyCredits({client:db,proof:{...proof,chargeId:"ch_other"},now})).rejects.toThrow("BUILDER_PERIOD_PAYMENT_CONFLICT");
   await expect(db.platformBuilderPeriodPayment.delete({where:{lotId:lots[0].id}})).rejects.toThrow("Builder period payment evidence cannot be modified or deleted");
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(1);
   const risk={client:db,sourceKey:`stripe:zoebuild:pi:${proof.paymentIntentId}`,stripeEventId:`evt_${nonce}`,kind:"refund" as const,providerObjectId:`re_${nonce}`,paymentIntentId:proof.paymentIntentId,chargeId:proof.chargeId,chargedAmountUsdMinor:2000,refundedAmountUsdMinor:500,now};
   await expect(freezeAiCreditWalletForVerifiedStripeRisk({...risk,chargeId:"ch_wrong"})).rejects.toThrow("STRIPE_RISK_FUNDING_CONFLICT");
   await expect(freezeAiCreditWalletForVerifiedStripeRisk({...risk,chargedAmountUsdMinor:3000})).rejects.toThrow("STRIPE_RISK_FUNDING_CONFLICT");
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(risk)).toEqual({kind:"frozen",created:true});
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(risk)).toEqual({kind:"frozen",created:false});
   expect(await db.aiCreditWallet.findUnique({where:{userId}})).toMatchObject({riskFrozenAt:now});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey}})).toMatchObject({revokedAt:now});
   // Verified replay must never recreate a previously revoked storage period.
   expect(await fulfillVerifiedBuilderMonthlyCredits({client:db,proof,now})).toMatchObject({kind:"fulfilled",created:false});
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey}})).toMatchObject({revokedAt:now});
   expect((await capacity()).capacity).toMatchObject({included:String(10n*gib),purchased:String(3n*gib),limit:String(13n*gib),used:String(2n*gib)});
   expect(await db.aiCreditPaymentRiskEvent.count({where:{userId}})).toBe(1);
   expect(await db.aiCreditLot.findUnique({where:{id:lots[0].id}})).toMatchObject({reversedUnits:0n,availableUnits:lots[0].availableUnits});
   await expect(reserveAiCredits({client:db,userId,idempotencyKey:`reserve-${nonce}`,maximumUnits:"1",pricingVersionId:"test",conversion:{versionId:"test",creditUnitsPerCredit:"1000000",creditValueUsdNano:"10000000",markupNumerator:"1",markupDenominator:"1"},now})).rejects.toThrow("AI_CREDIT_WALLET_RISK_FROZEN");
   // V16d4b: a confirmed full refund of this isolated original payment
   // reconciles the old quarantine without reviving its paid entitlement.
   await recordVerifiedBuilderPaymentRisk({client:db,paymentIntentId:proof.paymentIntentId,chargeId:proof.chargeId,stripeEventId:risk.stripeEventId,kind:"refund"});
   const historical={...risk,refundedAmountUsdMinor:2000,confirmedFullRefund:true as const,
     historicalRefundReplay:{userId,lotId:lots[0].id,frozenAt:now}};
   await expect(freezeAiCreditWalletForVerifiedStripeRisk({...historical,stripeEventId:`evt_missing_${nonce}`})).rejects.toThrow("STRIPE_HISTORICAL_REFUND_REPLAY_CONFLICT");
   const replays=await Promise.allSettled([freezeAiCreditWalletForVerifiedStripeRisk(historical),freezeAiCreditWalletForVerifiedStripeRisk(historical)]);
   expect(replays.filter(x=>x.status==="fulfilled")).toEqual([{status:"fulfilled",value:{kind:"reconciled",created:false}}]);
   expect(replays.filter(x=>x.status==="rejected")).toHaveLength(1);
   expect(await db.aiCreditPaymentRiskEvent.count({where:{userId}})).toBe(1);
   const full={...risk,stripeEventId:`evt_full_${nonce}`,refundedAmountUsdMinor:2000,confirmedFullRefund:true as const};
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(full)).toEqual({kind:"reconciled",created:true});
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(full)).toEqual({kind:"reconciled",created:false});
   expect(await db.aiCreditWallet.findUnique({where:{userId}})).toMatchObject({riskFrozenAt:null});
   expect(await db.aiCreditLot.findUnique({where:{id:lots[0].id}})).toMatchObject({availableUnits:0n,reversedUnits:lots[0].grantedUnits,reversalTargetUnits:lots[0].grantedUnits,reversalShortfallUnits:0n});
   expect(await db.aiCreditPaymentReversalSnapshot.count({where:{lotId:lots[0].id}})).toBe(1);
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey}})).toMatchObject({revokedAt:now});
   expect(await db.platformBuilderPaymentRiskBarrier.findUnique({where:{paymentIntentId:proof.paymentIntentId}})).not.toBeNull();
   // A subsequent independently observed dispute must still freeze the wallet;
   // repeating full refund evidence cannot clear that distinct risk.
   const dispute={...risk,stripeEventId:`evt_dispute_${nonce}`,kind:"dispute" as const,providerObjectId:`dp_${nonce}`,refundedAmountUsdMinor:2000};
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(dispute)).toMatchObject({kind:"frozen"});
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(full)).toMatchObject({kind:"frozen"});
   expect(await db.aiCreditWallet.findUnique({where:{userId}})).toMatchObject({riskFrozenAt:now});
   // Verify the financial ledger remains append-only. The entire isolated
   // database is discarded by the harness; no per-record cleanup is allowed.
   await expect(db.aiCreditLedgerEntry.deleteMany({where:{userId}})).rejects.toThrow("AI credit ledger entries cannot be modified or deleted");
   expect(await db.aiCreditLedgerEntry.count({where:{userId,kind:"grant"}})).toBe(1);
  }finally{await db.$disconnect();}
 },90000);
 it.each([false,true])("settles one differential upgrade atomically, exposes capability and revokes dependent storage on risk (cross revision: %s)",async(crossRevision)=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),f=fixture(nonce),userId=`builder-upgrade-${nonce}`;
  const now=new Date(Math.floor(Date.now()/1000)*1000), start=new Date(now.getTime()-15*86400000),end=new Date(now.getTime()+15*86400000);
  const e={...evidence(nonce),priceId:f.plans[0]!.priceId,periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const monthly={evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`};
  const nextCatalog=crossRevision?fixture(`${nonce}_next`):f;
  const current=f.plans[0]!,target=nextCatalog.plans[1]!;
  const expected={userId,customerId:e.customerId,subscriptionId:e.subscriptionId,itemId:`si_${nonce}`,originalInvoiceId:e.invoiceId,productId:`prod_${nonce}`,current,target,periodStart:start.getTime()/1000,periodEnd:end.getTime()/1000,prorationDate:now.getTime()/1000,expectedAmountMinor:500};
  const proof={invoiceId:`in_upgrade_${nonce}`,invoicePaymentId:`inpay_upgrade_${nonce}`,paymentIntentId:`pi_upgrade_${nonce}`,chargeId:`ch_upgrade_${nonce}`,subscriptionId:e.subscriptionId,customerId:e.customerId,itemId:expected.itemId,originalInvoiceId:e.invoiceId,currentPriceId:current.priceId,targetPriceId:target.priceId,amountMinor:500,currency:"usd",periodStart:start,periodEnd:end,prorationDate:now};
  const storage={userId,resource:"build_managed_binary_bytes" as const};
  const settle=()=>fulfillVerifiedBuilderUpgrade({client:db,proof,expected,now});
  try{
   await db.platformBuilderCatalogRevision.create({data:{id:f.id,plans:f.plans.map(p=>({...p,features:[...p.features]}))}});
   await bindReviewedBuilderPrices(db,f.id);
   if(crossRevision){await db.platformBuilderCatalogRevision.create({data:{id:nextCatalog.id,plans:nextCatalog.plans.map(p=>({...p,features:[...p.features]}))}});await bindReviewedBuilderPrices(db,nextCatalog.id);}
   await db.user.create({data:{id:userId,stripeCustomerId:e.customerId}});
   await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:current.priceId,currentPeriodEnd:end}});
   const initial=await fulfillVerifiedBuilderMonthlyCredits({client:db,proof:monthly,now});
   if(initial.kind!=="fulfilled")throw Error("EXPECTED_MONTHLY_FUNDING");
   expect((await readBuilderPaidAccess({client:db,userId,now}))?.packageKey).toBe("basic");
   await expect(readBuilderUpgradeCommand({client:db,subscriptionId:e.subscriptionId,periodEnd:end,userId,revisionId:nextCatalog.id})).rejects.toThrow("BUILDER_UPGRADE_COMMAND_REQUIRED");
   await expect(settle()).rejects.toThrow("BUILDER_UPGRADE_COMMAND_REQUIRED");
   const command={client:db,expected,revisionId:nextCatalog.id,now};
   await expect(reserveBuilderUpgradeCommand({...command,now:new Date(now.getTime()+300001)})).rejects.toThrow("BUILDER_UPGRADE_QUOTE_EXPIRED");
   const attempts=await Promise.allSettled(Array.from({length:4},()=>reserveBuilderUpgradeCommand(command)));
   expect(attempts.filter(a=>a.status==="fulfilled")).toHaveLength(1);
   expect(attempts.filter(a=>a.status==="rejected")).toHaveLength(3);
   expect(await readBuilderUpgradeCommand({client:db,subscriptionId:e.subscriptionId,periodEnd:end,userId,revisionId:nextCatalog.id})).toEqual(expected);
   await expect(readBuilderUpgradeCommand({client:db,subscriptionId:e.subscriptionId,periodEnd:end,userId:"other",revisionId:nextCatalog.id})).rejects.toThrow("BUILDER_UPGRADE_COMMAND_REQUIRED");
   await expect(db.platformBuilderUpgradeCommand.update({where:{originalInvoiceId:e.invoiceId},data:{amountMinor:1n}})).rejects.toThrow("Builder upgrade payment evidence cannot be modified or deleted");
   await expect(settle()).rejects.toThrow("BUILDER_UPGRADE_OWNERSHIP_INVALID");
   await db.subscription.update({where:{stripeSubscriptionId:e.subscriptionId},data:{priceId:target.priceId}});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   const blocked={...proof,paymentIntentId:`pi_blocked_upgrade_${nonce}`,chargeId:`ch_blocked_upgrade_${nonce}`};
   await recordVerifiedBuilderPaymentRisk({client:db,paymentIntentId:blocked.paymentIntentId,chargeId:blocked.chargeId,stripeEventId:`evt_blocked_upgrade_${nonce}`,kind:"refund"});
   await expect(fulfillVerifiedBuilderUpgrade({client:db,proof:blocked,expected,now})).rejects.toThrow("BUILDER_PAYMENT_RISK_RECORDED");
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(1);
   const results=await Promise.all(Array.from({length:4},settle));
   expect(results.filter(r=>r.created)).toHaveLength(1);
   const upgrade=await db.platformBuilderUpgradePayment.findUniqueOrThrow({where:{originalInvoiceId:e.invoiceId},include:{lot:true}});
   expect(upgrade.lot).toMatchObject({userId,grantedUnits:250000n,availableUnits:250000n,expiresAt:end});
   expect(await db.aiCreditLot.findUnique({where:{id:initial.id}})).toMatchObject({grantedUnits:500000n,availableUnits:500000n});
   expect(await db.aiCreditLedgerEntry.count({where:{userId,kind:"grant"}})).toBe(2);
   expect(await db.platformBuilderPeriodPayment.count({where:{subscriptionId:e.subscriptionId}})).toBe(1);
   expect(await readBuilderPaidAccess({client:db,userId,now})).toMatchObject({packageKey:"intermediate",revisionId:nextCatalog.id});
   const capacity=await readPlatformResourceCapacity(db,storage,async()=>{throw Error("EXPECTED_INITIALIZED_STORAGE_ACCOUNT");});
   expect(capacity.capacity).toMatchObject({included:target.nativeStorageBytes,limit:target.nativeStorageBytes});
   await expect(fulfillVerifiedBuilderUpgrade({client:db,proof:{...proof,invoiceId:`in_conflict_${nonce}`},expected,now})).rejects.toThrow("BUILDER_UPGRADE_PERIOD_ALREADY_CHANGED");
   await expect(db.platformBuilderUpgradePayment.delete({where:{lotId:upgrade.lotId}})).rejects.toThrow("Builder upgrade payment evidence cannot be modified or deleted");
   // Original-payment risk must revoke the dependent upgrade, not just Basic storage.
   await recordVerifiedBuilderPaymentRisk({client:db,paymentIntentId:monthly.paymentIntentId,chargeId:monthly.chargeId,stripeEventId:`evt_original_risk_${nonce}`,kind:"refund"});
   expect(await readBuilderPaidAccess({client:db,userId,now})).toBeNull();
   const risk={client:db,sourceKey:`stripe:zoebuild:pi:${monthly.paymentIntentId}`,stripeEventId:`evt_original_risk_${nonce}`,kind:"refund" as const,providerObjectId:`re_${nonce}`,paymentIntentId:monthly.paymentIntentId,chargeId:monthly.chargeId,chargedAmountUsdMinor:1000,refundedAmountUsdMinor:100,now};
   expect(await freezeAiCreditWalletForVerifiedStripeRisk(risk)).toMatchObject({kind:"frozen",created:true});
   expect(await db.platformResourceGrant.findUnique({where:{sourceKey:`builder-storage-period:${upgrade.lotId}`}})).toMatchObject({revokedAt:now});
   await expect(settle()).rejects.toThrow("BUILDER_PAYMENT_RISK_RECORDED");
  }finally{await db.$disconnect();}
 },90000);

 it.each([false,true])("serializes paid downgrades with upgrades without modifying existing funding (cross revision: %s)",async(crossRevision)=>{
  const db=await localClient(),nonce=randomBytes(12).toString("hex"),f=fixture(nonce),userId=`builder-downgrade-${nonce}`;
  const now=new Date(Math.floor(Date.now()/1000)*1000),start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)),end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1));
  // Use a deterministic mid-period observation rather than depending on today's renewal hour.
  const nextCatalog=crossRevision?fixture(`${nonce}_next`):f;
  const at=new Date(start.getTime()+14*86400000),current=f.plans[1]!,lower=nextCatalog.plans[0]!,higher=nextCatalog.plans[2]!;
  const e={...evidence(nonce),priceId:current.priceId,amountDueMinor:current.unitAmountMinor,amountPaidMinor:current.unitAmountMinor,periodStart:start,periodEnd:end,subscriptionPeriodStart:start,subscriptionPeriodEnd:end};
  const monthly={evidence:e,invoicePaymentId:`inpay_${nonce}`,paymentIntentId:`pi_${nonce}`,chargeId:`ch_${nonce}`};
  const scope={userId,customerId:e.customerId,subscriptionId:e.subscriptionId,itemId:`si_${nonce}`,periodStart:start.getTime()/1000,periodEnd:end.getTime()/1000};
  const downgrade={client:db,now:at,expected:{...scope,currentPriceId:current.priceId,targetPriceId:lower.priceId,revisionId:nextCatalog.id,latestInvoiceId:e.invoiceId,targetAmountMinor:lower.unitAmountMinor}};
  const upgrade={client:db,now:at,revisionId:nextCatalog.id,expected:{...scope,originalInvoiceId:e.invoiceId,productId:`prod_${nonce}`,current,target:higher,prorationDate:at.getTime()/1000,expectedAmountMinor:500}};
  try{
   await db.platformBuilderCatalogRevision.create({data:{id:f.id,plans:f.plans.map(p=>({...p,features:[...p.features]}))}});
   await bindReviewedBuilderPrices(db,f.id);
   if(crossRevision){await db.platformBuilderCatalogRevision.create({data:{id:nextCatalog.id,plans:nextCatalog.plans.map(p=>({...p,features:[...p.features]}))}});await bindReviewedBuilderPrices(db,nextCatalog.id);}
   await db.user.create({data:{id:userId,stripeCustomerId:e.customerId}});
   await db.subscription.create({data:{userId,stripeCustomerId:e.customerId,stripeSubscriptionId:e.subscriptionId,status:"active",billingProduct:"builder_ai",priceId:current.priceId,currentPeriodEnd:end}});
   await fulfillVerifiedBuilderMonthlyCredits({client:db,proof:monthly,now:at});
   const attempts=await Promise.allSettled([reserveBuilderDowngradeCommand(downgrade),reserveBuilderUpgradeCommand(upgrade),reserveBuilderDowngradeCommand(downgrade)]);
   expect(attempts.filter(a=>a.status==="fulfilled")).toHaveLength(1);
   expect((await db.platformBuilderUpgradeCommand.count({where:{originalInvoiceId:e.invoiceId}}))+(await db.platformBuilderDowngradeCommand.count({where:{originalInvoiceId:e.invoiceId}}))).toBe(1);
   await expect(reserveBuilderDowngradeCommand(downgrade)).rejects.toThrow();
   await expect(reserveBuilderUpgradeCommand(upgrade)).rejects.toThrow();
   expect(await readBuilderPaidAccess({client:db,userId,now:at})).toMatchObject({packageKey:"intermediate",revisionId:f.id});
   expect(await db.aiCreditLot.count({where:{userId}})).toBe(1);
   expect(await db.subscription.findUnique({where:{stripeSubscriptionId:e.subscriptionId}})).toMatchObject({priceId:current.priceId,currentPeriodEnd:end});
   if(await db.platformBuilderDowngradeCommand.findUnique({where:{originalInvoiceId:e.invoiceId}}))await expect(db.platformBuilderDowngradeCommand.delete({where:{originalInvoiceId:e.invoiceId}})).rejects.toThrow("Builder upgrade payment evidence cannot be modified or deleted");
  }finally{await db.$disconnect();}
 },90000);

});

it.runIf(process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE")("serializes concurrent owner growth with preview and database usage and rejects stale cleanup",async()=>{
 const db=await localClient(),userId="storage-"+randomUUID();
 const scope={userId,resource:MANAGED_BINARY_RESOURCE};
 const {reconcileAccountStorage}=await import("./platformResourceLedger");
 vi.stubEnv("ZOEBUILD_RETAINED_STORAGE_ADMISSION","1");
 try{
  await db.user.create({data:{id:userId}});
  await db.platformResourceAccount.create({data:{...scope,includedUnits:100n,meteredAt:new Date()}});
  // Positive database bytes without an owner allocation journal are not
  // admissible, even with a fresh observation. Preserve that production fence.
  const unsupportedAt=Date.now();
  await expect(reconcileAccountStorage(db,userId,{preview:{bytes:26,pendingBytes:4,observedAt:unsupportedAt},admit:true,
    database:{bytes:10n,observedAt:new Date(unsupportedAt)}})).rejects.toThrow("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
  const project=await db.codeProject.create({data:{ownerId:userId,title:"Storage fixture",language:"web",workspace:{}}});
  const build=await db.buildProject.create({data:{codeProjectId:project.id,status:"draft"}});
  const allocationId=randomBytes(16).toString("hex"),runtime=randomUUID(),migration=randomUUID();
  await db.buildSecret.createMany({data:[runtime,migration].map(id=>({id,buildProjectId:build.id,algorithm:"aes-256-gcm",
    iv:randomBytes(12),authTag:randomBytes(16),ciphertext:randomBytes(32)}))});
  const resource=await db.buildResource.create({data:{buildProjectId:build.id,provider:"zoebuild-independent-postgres-v1",
    type:"database",status:"provisioning",providerRef:allocationId,secretRef:"zoebuild-secret:v1:"+runtime,
    config:{ownerId:userId,schemaVersion:1,environment:"development",allocationId,clusterSystemId:"123",
      migrationSecretRef:"zoebuild-secret:v1:"+migration}}});
  const ready=await db.buildResource.update({where:{id:resource.id},data:{status:"ready"}});
  // The new source head is independently metered; preserve the original
  // 100-byte test budget for preview, database and publication growth.
  const [meter]=await db.$queryRaw<Array<{bytes:bigint}>>`SELECT "retainedPayloadBytes" AS bytes FROM "CodeProject" WHERE id=${project.id}`;
  const sourceBytes=meter!.bytes;
  expect(sourceBytes).toBeGreaterThan(0n);
  await db.platformResourceAccount.update({where:{userId_resource:scope},data:{includedUnits:100n+sourceBytes}});
  const observedAt=Math.max(Date.now(),ready.updatedAt.getTime())+1;
  const preview={bytes:26,pendingBytes:4,observedAt};
  await reconcileAccountStorage(db,userId,{preview,admit:true,database:{bytes:10n,observedAt:new Date(observedAt)}});
  const results=await Promise.all(["manual","ai"].map(operationKey=>reservePlatformResource(db,{...scope,operationKey,maximumUnits:40n})));
  expect(results.map(r=>r.kind).sort()).toEqual(["capacity_required","reserved"]);
  await expect(db.$transaction(tx=>reservePlatformResourceInTransaction(tx,{...scope,operationKey:"support",maximumUnits:21n,admitBeyondCapacity:true}))).resolves.toMatchObject({kind:"capacity_required"});
  await expect(reconcileAccountStorage(db,userId,{preview:{...preview,bytes:80,observedAt:observedAt+1},admit:true})).rejects.toThrow("RESOURCE_STORAGE_CAPACITY_REQUIRED");
  const capacity=async()=>(await readNativeRetainedStorageInventory(db,userId)).capacity;
  expect(await capacity()).toMatchObject({used:(36n+sourceBytes).toString(),reserved:"44",remaining:"20"});
  await reconcileAccountStorage(db,userId,{preview:{...preview,bytes:0,pendingBytes:0,observedAt:observedAt+2}});
  await reconcileAccountStorage(db,userId,{preview});
  expect(await capacity()).toMatchObject({used:(10n+sourceBytes).toString(),reserved:"40",remaining:"50"});
  const {reservePublicationStorage}=await import("./platformResourceLedger");
  const key="published-artifacts/"+userId+"/"+build.id+"/1/"+"a".repeat(64)+"/"+"b".repeat(64);
  const settle=await reservePublicationStorage(db,userId,key,35);
  expect(await capacity()).toMatchObject({used:(10n+sourceBytes).toString(),reserved:"75",remaining:"15"});
  await settle();
  await (await reservePublicationStorage(db,userId,key,35))();
  expect(await capacity()).toMatchObject({used:(45n+sourceBytes).toString(),reserved:"40",remaining:"15"});
  await expect(reservePublicationStorage(db,userId,key+"c",16)).rejects.toThrow("RESOURCE_STORAGE_CAPACITY_REQUIRED");
 }finally{vi.unstubAllEnvs();await db.$disconnect();}
},30000);

it.runIf(process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE")("initializes verified absence, blocks unknown archived usage and fences restart inventory",async()=>{
 const db=await localClient(),userId="storage-legacy-"+randomUUID();
 const scope={userId,resource:MANAGED_BINARY_RESOURCE};
 const {initializeFirstPreviewInventory,reconcileAccountStorage}=await import("./platformResourceLedger");
 vi.stubEnv("ZOEBUILD_RETAINED_STORAGE_ADMISSION","1");
 try{
  await db.user.create({data:{id:userId}});
  await db.platformResourceAccount.create({data:{...scope,includedUnits:1000000n,meteredAt:new Date()}});
  const grow=(operationKey:string)=>reservePlatformResource(db,{...scope,operationKey,maximumUnits:1n});
  expect(await grow("empty")).toMatchObject({kind:"reserved"});
  await db.$transaction(tx=>initializeFirstPreviewInventory(tx,userId));
  const row=()=>db.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:scope}});
  expect(await row()).toMatchObject({previewBytes:0n,previewPendingBytes:0n});
  const project=await db.codeProject.create({data:{ownerId:userId,title:"Archived",archivedAt:new Date(),language:"web",workspace:{}}});
  const build=await db.buildProject.create({data:{codeProjectId:project.id,status:"archived"}});
  await db.platformResourceAccount.update({where:{userId_resource:scope},data:{previewBytes:null,previewPendingBytes:null,previewObservedAt:null}});
  await db.$transaction(tx=>initializeFirstPreviewInventory(tx,userId));
  await expect(grow("unknown")).rejects.toThrow("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
  const allocationId=randomBytes(16).toString("hex"),runtime=randomUUID(),migration=randomUUID();
  await db.buildSecret.createMany({data:[runtime,migration].map(id=>({id,buildProjectId:build.id,algorithm:"aes-256-gcm",
    iv:randomBytes(12),authTag:randomBytes(16),ciphertext:randomBytes(32)}))});
  const resource=await db.buildResource.create({data:{buildProjectId:build.id,provider:"zoebuild-independent-postgres-v1",
    type:"database",status:"provisioning",providerRef:allocationId,secretRef:"zoebuild-secret:v1:"+runtime,
    config:{ownerId:userId,schemaVersion:1,environment:"development",allocationId,clusterSystemId:"123",
      migrationSecretRef:"zoebuild-secret:v1:"+migration}}});
  await db.buildResource.update({where:{id:resource.id},data:{status:"ready"}});
  const t=Date.now()+5;
  const preview={bytes:30,pendingBytes:50,observedAt:t};
  await reconcileAccountStorage(db,userId,{preview});
  await expect(grow("unknown-db")).rejects.toThrow("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
  await reconcileAccountStorage(db,userId,{database:{bytes:200n,observedAt:new Date(t)}});
  expect(await grow("known")).toMatchObject({kind:"reserved"});
  await reconcileAccountStorage(db,userId,{database:{bytes:0n,observedAt:new Date(t-1)}});
  expect((await row()).applicationDatabaseBytes).toBe(200n);
  const restart={bytes:0,pendingBytes:0,observedAt:t+5};
  expect(await reconcileAccountStorage(db,userId,{preview:restart,expectedPreviewAt:null})).toBe(false);
  await expect(reconcileAccountStorage(db,userId,{preview:{...restart,observedAt:t-1},admit:true})).rejects.toThrow("STALE_MEASUREMENT");
  expect(await row()).toMatchObject({previewBytes:30n,previewPendingBytes:50n});
  expect(await reconcileAccountStorage(db,userId,{preview:restart,expectedPreviewAt:t})).toBe(true);
  expect(await row()).toMatchObject({previewBytes:0n,previewPendingBytes:0n});
  await db.platformResourceAccount.update({where:{userId_resource:scope},data:{applicationObservedAt:new Date(1)}});
  await expect(grow("stale")).rejects.toThrow("RESOURCE_STORAGE_MEASUREMENT_REQUIRED");
  expect((await row()).applicationDatabaseBytes).toBe(200n);
 }finally{vi.unstubAllEnvs();await db.$disconnect();}
},30000);
