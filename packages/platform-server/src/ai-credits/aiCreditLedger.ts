import { createHash } from "node:crypto";
import {builderFreeStorageBytes,builderMonthlyCreditUnits,readBuilderCommercialRevision} from "../billing/platformBuilderCommercialPolicy";
import { builderFreeMonthlyWindow, existingBuilderFreeMonthlyUnits } from "../billing/platformBuilderFreePolicy";
import { Prisma, type PrismaClient } from "@zoeskoul/db";
import { revokeBuilderStoragePeriodInTransaction, ensureManagedBinaryResourceAccount, lockPlatformResourceAccount, MANAGED_BINARY_RESOURCE } from "../billing/platformResourceLedger";
import {
  AiCreditError, allocateAiCreditUnits, nonnegativeInteger, positiveInteger,
  providerNanoUsdToCreditUnits, validateCreditConversion,
  type AiCreditConversion, LOCAL_IMAGE_RISK_BUDGET, isLocalImageRiskBudgetPrice, assertZoeCommercialConversion,
} from "./creditMath";
import {projectBuilderCreditLotBalance} from "../credits/creditLedgerCore";
import {splitCreditReservationAllocation,assertCreditSettlementCovered} from "../credits/creditTransactionCore";

/**
 * Trusted server-side ledger API. Never expose grant/reserve/settle as an
 * unauthenticated route, and never trust caller-supplied usage from a browser.
 * Reservations MUST precede paid model invocations. Provider uncertainty keeps
 * reservations held for reconciliation; it does not authorize a free release.
 */
const MAX_ID = 160;
type Tx = Prisma.TransactionClient;
type ClientInput = Readonly<{ client: PrismaClient; userId: string; now?: Date }>;

function required(value: string, label: string, maximum = MAX_ID): string {
  const normalized = value.trim();
  if (!normalized || normalized.length > maximum) throw new AiCreditError(`INVALID_${label}`);
  return normalized;
}
function atTime(value?: Date): Date {
  const now = value ?? new Date();
  if (!Number.isFinite(now.getTime())) throw new AiCreditError("INVALID_TIME");
  return now;
}
function eventKey(prefix: string, id: string, lotId?: string): string {
  return [prefix, id, lotId].filter(Boolean).join(":");
}
async function lockWallet(tx: Tx, userId: string) {
  // Native INSERT ... ON CONFLICT DO NOTHING avoids the read/insert race of
  // Prisma upsert on a never-before-seen wallet. A competing first writer waits
  // for the other transaction and then locks the same committed wallet row.
  await tx.aiCreditWallet.createMany({ data: [{ userId }], skipDuplicates: true });
  await tx.$queryRaw`SELECT "userId" FROM "AiCreditWallet" WHERE "userId" = ${userId} FOR UPDATE`;
}
async function ledger(tx: Tx, input: {
  userId: string; lotId: string; reservationId?: string;
  eventKey: string; kind: "grant" | "reserve" | "consume" | "release" | "expire" | "reverse";
  availableDelta?: bigint; reservedDelta?: bigint;
  consumedDelta?: bigint; expiredDelta?: bigint; reversedDelta?: bigint;
  costUsdNano?: string; pricingVersionId?: string;
}) {
  await tx.aiCreditLedgerEntry.create({
    data: {
      userId: input.userId, lotId: input.lotId, reservationId: input.reservationId,
      eventKey: input.eventKey, kind: input.kind,
      availableDelta: input.availableDelta ?? 0n,
      reservedDelta: input.reservedDelta ?? 0n,
      consumedDelta: input.consumedDelta ?? 0n,
      expiredDelta: input.expiredDelta ?? 0n,
      reversedDelta: input.reversedDelta ?? 0n,
      costUsdNano: input.costUsdNano, pricingVersionId: input.pricingVersionId,
    },
  });
}
async function expireLocked(tx: Tx, userId: string, now: Date) {
  const due = await tx.aiCreditLot.findMany({
    where: { userId, expiresAt: { lte: now }, availableUnits: { gt: 0n } },
  });
  for (const lot of due) {
    await tx.aiCreditLot.update({
      where: { id: lot.id },
      data: { availableUnits: { decrement: lot.availableUnits }, expiredUnits: { increment: lot.availableUnits } },
    });
    await ledger(tx, {
      userId, lotId: lot.id, eventKey: eventKey("expire", lot.id), kind: "expire",
      availableDelta: -lot.availableUnits, expiredDelta: lot.availableUnits,
    });
  }
}

/** Funding must follow verified recurring billing or a confirmed Stripe payment. */
type CreditGrantInput = Omit<ClientInput, "client"> & Readonly<{
  sourceKey: string; kind: "subscription" | "purchased";
  origin: "verified-subscription-period" | "verified-stripe-payment";
  units: string; expiresAt: Date | null;
}>;

export function grantAiCreditLot(input: CreditGrantInput & {client: PrismaClient}) {
  return input.client.$transaction(tx => grantAiCreditLotInTransaction(tx, input));
}

/** Internal only: callers can atomically persist verified funding evidence. */
export async function grantAiCreditLotInTransaction(tx: Tx, input: CreditGrantInput) {
  if (input.kind !== "subscription" && input.kind !== "purchased") throw new AiCreditError("SOURCE_KIND_MISMATCH");
  return writeAiCreditLotInTransaction(tx, input);
}

type FreeGrantInput = Omit<CreditGrantInput, "kind" | "origin"> & {kind:"free_monthly";origin:"verified-free-month"};
async function writeAiCreditLotInTransaction(tx: Tx, input: CreditGrantInput | FreeGrantInput) {
  const userId = required(input.userId, "USER");
  const sourceKey = required(input.sourceKey, "SOURCE");
  if ((input.kind === "subscription" && input.origin !== "verified-subscription-period") ||
      (input.kind === "purchased" && input.origin !== "verified-stripe-payment") ||
      (input.kind === "free_monthly" && input.origin !== "verified-free-month")) {
    throw new AiCreditError("SOURCE_KIND_MISMATCH");
  }
  const units = positiveInteger(input.units, "GRANT");
  const now = atTime(input.now);
  if (input.kind !== "purchased" && (!input.expiresAt || input.expiresAt <= now)) {
    throw new AiCreditError("INVALID_SUBSCRIPTION_EXPIRY");
  }
  if (input.expiresAt && !Number.isFinite(input.expiresAt.getTime())) {
    throw new AiCreditError("INVALID_EXPIRY");
  }
  await lockWallet(tx, userId);
  const existing = await tx.aiCreditLot.findUnique({ where: { sourceKey } });
  if (existing) {
    if (existing.userId !== userId || existing.kind !== input.kind || existing.grantedUnits !== units ||
        existing.expiresAt?.getTime() !== input.expiresAt?.getTime()) {
      throw new AiCreditError("GRANT_KEY_CONFLICT");
    }
    return { id: existing.id, created: false };
  }
  const wallet = await tx.aiCreditWallet.findUnique({where: {userId}, select: {riskFrozenAt: true}});
  if (wallet?.riskFrozenAt) throw new AiCreditError("AI_CREDIT_WALLET_RISK_FROZEN");
  const lot = await tx.aiCreditLot.create({
    data: { userId, sourceKey, kind: input.kind, grantedUnits: units,
      availableUnits: units, expiresAt: input.expiresAt },
  });
  await ledger(tx, { userId, lotId: lot.id, kind: "grant",
    eventKey: eventKey("grant", sourceKey), availableDelta: units });
  return { id: lot.id, created: true };
}

/** The Stripe subscription projection is written only by verified Web billing.
 * Terminal status alone is not sufficient: prove the canonical customer and
 * immutable reviewed price. A confirmed terminal cancellation ends access
 * even if Stripe retains the original invoice period end.
 * Unknown subscriptions, missing end evidence and pending checkout fail closed,
 * except for explicitly reviewed orphan history with unchanged evidence. */
async function assertEligibleFreeUser(tx:Tx,userId:string,now:Date,pendingAttemptId?:string) {
    const user=await tx.user.findUnique({where:{id:userId},select:{stripeCustomerId:true,billingCheckoutAttemptId:true,billingCheckoutReservedAt:true}});
    // The authenticated platform owner ID is sufficient; email is not an entitlement.
    // Legacy global reservations remain fenced until independently classified.
    // Only Builder-scoped pending Checkout can block Builder funding.
    if(!user || user.billingCheckoutAttemptId || user.billingCheckoutReservedAt)
      throw new AiCreditError("V1_FREE_ELIGIBILITY_REQUIRED");
    // Prisma can implicitly read the composite primary key (including
    // livemode), which the hosted-renewal role intentionally cannot SELECT.
    // Read exactly the reviewed columns, across both checkout modes.
    const pending=await tx.$queryRaw<Array<{attemptId:string;reservedAt:Date}>>`
      SELECT "attemptId","reservedAt" FROM "PlatformProductCheckoutReservation"
      WHERE "userId"=${userId} AND product='builder_ai'`;
    if(pendingAttemptId===undefined ? pending.length!==0 :
      pending.length!==1||pending[0]?.attemptId!==pendingAttemptId||!pending[0]?.reservedAt)
      throw new AiCreditError("V1_FREE_ELIGIBILITY_REQUIRED");
    const rows=await tx.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS (
      SELECT 1 FROM "Subscription" s WHERE s."userId"=${userId} AND s."billingProduct" IS DISTINCT FROM 'learning'
      AND NOT public.zoebuild_reviewed_legacy_subscription(s.id)
      AND NOT COALESCE(s."billingProduct"='builder_ai' AND s."stripeCustomerId"=${user.stripeCustomerId}
        AND s.status IN ('canceled','incomplete_expired') AND NOT s."cancelAtPeriodEnd"
        AND ((s.status='canceled' AND s."currentPeriodEnd" IS NOT NULL)
          OR (s.status='incomplete_expired' AND (s."currentPeriodEnd" IS NULL OR s."currentPeriodEnd"<=${now})))
        AND EXISTS(SELECT 1 FROM "PlatformBuilderCatalogPriceBinding" b WHERE b."priceId"=s."priceId"),false)
    ) AS blocked`;
    if(rows.length!==1||rows[0]?.blocked!==false)throw new AiCreditError("V1_FREE_ELIGIBILITY_REQUIRED");
}
/** Shared proof for an ended original or differential-upgrade lot. A local
 * missing-subscription tombstone has NULL period end and is not proof. The
 * original invoice period and lot expiry are immutable financial evidence. */
function terminalBuilderPayment() {
    return Prisma.sql`EXISTS (
      SELECT 1 FROM "PlatformBuilderPeriodPayment" p
      JOIN "Subscription" s ON s."stripeSubscriptionId"=p."subscriptionId" AND s."userId"=l."userId" AND s."stripeCustomerId"=p."customerId"
      JOIN "User" verified_owner ON verified_owner.id=s."userId" AND verified_owner."stripeCustomerId"=s."stripeCustomerId"
      WHERE s."billingProduct"='builder_ai' AND s.status='canceled' AND NOT s."cancelAtPeriodEnd"
        AND s."currentPeriodEnd" IS NOT NULL AND p."periodEnd"=l."expiresAt"
        AND EXISTS(SELECT 1 FROM "PlatformBuilderCatalogPriceBinding" b WHERE b."priceId"=s."priceId")
        AND (p."lotId"=l.id OR EXISTS(SELECT 1 FROM "PlatformBuilderUpgradePayment" u WHERE u."originalInvoiceId"=p."invoiceId" AND u."lotId"=l.id))
    )`;
}
async function endedBuilderLots(tx:Pick<Tx,"$queryRaw">,userId:string,now:Date) {
    return tx.$queryRaw<Array<{id:string;availableUnits:bigint;reservedUnits:bigint}>>`
      SELECT l.id,l."availableUnits",l."reservedUnits" FROM "AiCreditLot" l
      WHERE l."userId"=${userId} AND l.kind='subscription' AND l."expiresAt">${now}
        AND ${terminalBuilderPayment()} ORDER BY l.id`;
}
/** Must hold the owner and wallet locks. No refund classification, unfreeze,
 * invoice edits, or deletion. Unresolved holds remain on the original lot. */
async function retireEndedBuilderLots(tx:Tx,userId:string,now:Date) {
    const wallet=await tx.aiCreditWallet.findUnique({where:{userId},select:{riskFrozenAt:true}});
    if(wallet?.riskFrozenAt)return;
    for(const lot of await endedBuilderLots(tx,userId,now)) {
      await revokeBuilderStoragePeriodInTransaction(tx,{userId,lotId:lot.id,now});
      if(lot.reservedUnits!==0n||lot.availableUnits===0n)continue;
      await tx.aiCreditLot.update({where:{id:lot.id},data:{availableUnits:{decrement:lot.availableUnits},expiredUnits:{increment:lot.availableUnits}}});
      await ledger(tx,{userId,lotId:lot.id,eventKey:eventKey("terminate",lot.id),kind:"expire",availableDelta:-lot.availableUnits,expiredDelta:lot.availableUnits});
    }
}
/** Verified Web projection or authenticated activation may retry this safely.
 * A separate transaction commits retirement even when Free funding is blocked
 * by a pending Checkout or unresolved hold. */
export async function reconcileEndedBuilderFunding(input:ClientInput) {
    const userId=required(input.userId,"USER"),now=atTime(input.now);
    return input.client.$transaction(async tx=>{
      const owners=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
      if(owners.length!==1)throw new AiCreditError("V1_FREE_ELIGIBILITY_REQUIRED");
      await lockWallet(tx,userId);
      await retireEndedBuilderLots(tx,userId,now);
    });
}
async function assertFreeFunding(tx:Tx,userId:string,now:Date) {
    const wallet=await tx.aiCreditWallet.findUnique({where:{userId},select:{riskFrozenAt:true}});
    if(wallet?.riskFrozenAt)throw new AiCreditError("V1_FREE_FUNDING_CONFLICT");
    // Natural expiry or an explicitly retired terminal lot is acceptable.
    // Unclassified funding, live subscriptions and unsettled holds still fail closed.
    const rows=await tx.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS (
      SELECT 1 FROM "AiCreditLot" l WHERE l."userId"=${userId} AND l.kind='subscription'
      AND (l."expiresAt" IS NULL OR (l."expiresAt">${now} AND l."availableUnits"<>0)
        OR l."reservedUnits"<>0 OR NOT ${terminalBuilderPayment()})
    ) AS blocked`;
    if(rows.length!==1||rows[0]?.blocked!==false)throw new AiCreditError("V1_FREE_FUNDING_CONFLICT");
}
async function assertFreeStorage(tx:Tx,userId:string,now:Date,account:{meteredAt:Date|null}|null) {
    if(account&&!account.meteredAt)throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
    // Historical subscription grants are not deleted or counted as a new
    // allowance. Every such grant must be expired or revoked, and have a same-owner paid lot.
    // Unknown grant types retain the previous fail-closed behavior.
    const rows=await tx.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS (
      SELECT 1 FROM "PlatformResourceGrant" g WHERE g."userId"=${userId} AND g.resource='build_managed_binary_bytes'
      AND NOT COALESCE((g."endsAt"<=${now} OR g."revokedAt"<=${now}) AND EXISTS (
        SELECT 1 FROM "AiCreditLot" l WHERE l."userId"=g."userId" AND l.kind='subscription'
        AND g."sourceKey"=('builder-storage-period:'||l.id) AND g."endsAt"=l."expiresAt"
      ),false)
    ) AS blocked`;
    if(rows.length!==1||rows[0]?.blocked!==false)throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
}
/** Reuse the canonical free admission checks without funding a credit lot. */
export async function builderFreeEligibleInTransaction(tx:Tx,userId:string,now:Date){
  try {
    await assertEligibleFreeUser(tx,userId,now);
    await assertFreeFunding(tx,userId,now);
    const key={userId,resource:MANAGED_BINARY_RESOURCE};
    await assertFreeStorage(tx,userId,now,await tx.platformResourceAccount.findUnique({where:{userId_resource:key}}));
    return true;
  } catch(error){
    if(error instanceof AiCreditError && error.code.startsWith("V1_FREE_"))return false;
    throw error;
  }
}
async function lockEligibleFreeOwner(tx:Tx,userId:string,now:Date,retireEnded=false) {
    const owners=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    if(owners.length!==1)throw new AiCreditError("V1_FREE_ELIGIBILITY_REQUIRED");
    await assertEligibleFreeUser(tx,userId,now);
    await lockWallet(tx,userId);
    if(retireEnded)await retireEndedBuilderLots(tx,userId,now);
    await assertFreeFunding(tx,userId,now);
}
/** Pending Checkout presentation only. Never funds or reserves Free credits.
 * The provider adapter still verifies the exact remote Checkout session. */
export async function assertBuilderFreeCheckoutRecovery(input:ClientInput & {attemptId:string}) {
  const userId=required(input.userId,"USER"),now=atTime(input.now);
  await input.client.$transaction(async tx=>{
    await assertEligibleFreeUser(tx,userId,now,input.attemptId);
    await assertFreeFunding(tx,userId,now);
    const key={userId,resource:MANAGED_BINARY_RESOURCE};
    await assertFreeStorage(tx,userId,now,await tx.platformResourceAccount.findUnique({where:{userId_resource:key}}));
  },{isolationLevel:"RepeatableRead"});
}
function freeMonthSourceKey(userId:string,periodKey:string) {
  return `builder-free-month:${createHash("sha256").update(userId).digest("hex")}:${periodKey}`;
}
/** Read-only presentation, never a grant or permission to dispatch. Funding
 * and reservations recheck admission under canonical locks. */
export async function readBuilderFreeMonth(input:ClientInput) {
  const userId=required(input.userId,"USER"), now=atTime(input.now);
  const {periodKey,expiresAt}=builderFreeMonthlyWindow(now);
  return input.client.$transaction(async tx=>{
    await assertEligibleFreeUser(tx,userId,now);
    await assertFreeFunding(tx,userId,now);
    const key={userId,resource:MANAGED_BINARY_RESOURCE};
    const account=await tx.platformResourceAccount.findUnique({where:{userId_resource:key},select:{meteredAt:true,includedUnits:true}});
    await assertFreeStorage(tx,userId,now,account);
    const lot=await tx.aiCreditLot.findUnique({where:{sourceKey:freeMonthSourceKey(userId,periodKey)},select:{userId:true,kind:true,expiresAt:true,availableUnits:true,grantedUnits:true}});
    if(await tx.aiCreditLot.count({where:{userId,kind:"free_monthly",expiresAt:{gt:expiresAt}}})!==0)throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
    const revision=await readBuilderCommercialRevision(tx);
    const allowance={monthlyUnits:builderMonthlyCreditUnits(revision.configuration.freeMonthlyCredits).toString(),storageBytes:builderFreeStorageBytes(revision.configuration).toString(),expiresAt:expiresAt.toISOString()};
    if(!lot)return {...allowance,kind:"eligible" as const,availableUnits:null};
    if(lot.userId!==userId||lot.kind!=="free_monthly"||lot.expiresAt?.getTime()!==expiresAt.getTime()||!account?.meteredAt||account.includedUnits<=0n||lot.availableUnits<0n||lot.availableUnits>lot.grantedUnits)
      throw new AiCreditError("V1_FREE_PRESENTATION_CONFLICT");
    const purchased=await tx.aiCreditLot.aggregate({where:{userId,kind:"purchased",availableUnits:{gt:0n},OR:[{expiresAt:null},{expiresAt:{gt:now}}]},_sum:{availableUnits:true}});
    return {...allowance,storageBytes:account.includedUnits.toString(),monthlyUnits:existingBuilderFreeMonthlyUnits(lot.grantedUnits).toString(),kind:"active" as const,availableUnits:(lot.availableUnits+(purchased._sum.availableUnits??0n)).toString()};
  },{isolationLevel:"RepeatableRead"});
}

/** Trusted internal funding only. V1 does not require an email address or email verification. Eligible accounts may have a shared Stripe
 * customer and Learning subscriptions, plus verified terminal Builder history.
 * Pending checkout, unretired paid funding and unclassified history remain blocked.
 * Verified purchased credits may supplement the monthly allowance.
 * No provider dispatch or browser route is enabled by this function. */
export async function fundBuilderFreeMonth(input: ClientInput) {
  const userId = required(input.userId,"USER");
  const now = atTime(input.now);
  const {periodKey,expiresAt:end}=builderFreeMonthlyWindow(now);
  const sourceKey = freeMonthSourceKey(userId,periodKey);
  return input.client.$transaction(async tx=>{
    // Same owner-before-wallet lock ordering as paid fulfillment. Never use
    // a failed paid-access projection as evidence of Free eligibility.
    await lockEligibleFreeOwner(tx,userId,now,true);
    const key={userId,resource:MANAGED_BINARY_RESOURCE};
    const existing=await tx.aiCreditLot.findUnique({where:{sourceKey}});
    // Never synthesize a missing account for an already issued Free lot.
    if(existing&&!await tx.platformResourceAccount.findUnique({where:{userId_resource:key}}))throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
    await ensureManagedBinaryResourceAccount(tx,userId);
    const account=await lockPlatformResourceAccount(tx,key);
    await assertFreeStorage(tx,userId,now,account);
    // Only a new UTC month may change the storage baseline. Never delete
    // objects or clear existing usage/reservations when lowering capacity.
    // Preserve the account's already-issued monthly allowance on replay.
    if(existing&&(existing.userId!==userId||existing.kind!=="free_monthly"||existing.expiresAt?.getTime()!==end.getTime()||account.includedUnits<=0n))throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
    // An explicitly backdated request must not change a later month's allowance.
    if(await tx.aiCreditLot.count({where:{userId,kind:"free_monthly",expiresAt:{gt:end}}})!==0)throw new AiCreditError("V1_FREE_STORAGE_CONFLICT");
    const configuration=existing?null:(await readBuilderCommercialRevision(tx)).configuration;
    const storageBytes=configuration?builderFreeStorageBytes(configuration):account.includedUnits;
    if(configuration&&account.includedUnits!==storageBytes)
      await tx.platformResourceAccount.update({where:{userId_resource:key},data:{includedUnits:storageBytes}});
    await expireLocked(tx,userId,now);
    const units=existing?existingBuilderFreeMonthlyUnits(existing.grantedUnits):builderMonthlyCreditUnits(configuration!.freeMonthlyCredits);
    const grant=await writeAiCreditLotInTransaction(tx,{userId,sourceKey,kind:"free_monthly",origin:"verified-free-month",units:units.toString(),expiresAt:end,now});
    const lot=await tx.aiCreditLot.findUniqueOrThrow({where:{id:grant.id}});
    return {...grant,periodKey,expiresAt:end,availableUnits:lot.availableUnits.toString(),storageBytes:storageBytes.toString()};
  },{isolationLevel:"ReadCommitted"});
}

/** Recheck the selected revision and emergency stop at reservation and
 * dispatch. The optional cap is shared across all metered text revisions. */
export type CheckTextAuthorization = (at:Date)=>string|undefined;

export async function dailyTextSpend(tx:Pick<Tx,"$queryRaw">,at:Date) {
  const start=Date.UTC(at.getUTCFullYear(),at.getUTCMonth(),at.getUTCDate());
  // Charge the original maximum to this risk budget even after release,
  // reversal or settlement. No unconfirmed request can replenish it.
  const rows=await tx.$queryRaw<Array<{used:string}>>`
    SELECT COALESCE(SUM(CEIL("maximumUnits"::numeric * "creditValueUsdNano" * "markupDenominator" /
        ("creditUnitsPerCredit"::numeric * "markupNumerator"))),0)::text AS used
    FROM "AiCreditReservation" WHERE "pricingVersionId" LIKE 'zb-v1-price-%'
      AND "createdAt">=(to_timestamp(${start}::double precision / 1000) AT TIME ZONE 'UTC')
      AND "createdAt"<(to_timestamp(${start+86400000}::double precision / 1000) AT TIME ZONE 'UTC')`;
  if(rows.length!==1 || !/^(0|[1-9]\d*)$/.test(rows[0]!.used))throw new AiCreditError("AI_BILLING_BUDGET_UNAVAILABLE");
  return BigInt(rows[0]!.used);
}

export function textReservationCeiling(units:bigint,conversion:AiCreditConversion){
  const c=validateCreditConversion(conversion);
  const divisor=c.creditUnitsPerCredit*c.markupNumerator;
  return (units*c.creditValueUsdNano*c.markupDenominator+divisor-1n)/divisor;
}

/** Called only for a NEW hold inside the wallet transaction. Lock and read
 * use separate statements so a waiting reader observes the preceding commit. */
export async function checkTextBudget(tx:Tx, units:bigint, conversion:AiCreditConversion, check:CheckTextAuthorization){
  assertZoeCommercialConversion(conversion);
  const limit=check(new Date());
  if(limit===undefined)return {};
  if(!/^[1-9]\d{0,17}$/.test(limit)||units<=0n)throw new AiCreditError("AI_BILLING_BUDGET_UNAVAILABLE");
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('zoebuild:daily-text-budget',0))`;
  const [clock]=await tx.$queryRaw<Array<{ms:bigint;isolation:string}>>`
    SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS ms,current_setting('transaction_isolation') AS isolation`;
  const at=new Date(Number(clock?.ms));
  if(!clock||clock.isolation!=="read committed"||!Number.isFinite(at.getTime()))
    throw new AiCreditError("AI_BILLING_BUDGET_UNAVAILABLE");
  if(check(at)!==limit)throw new AiCreditError("AI_BILLING_BUDGET_CHANGED");
  const used=await dailyTextSpend(tx,at);
  if(used+textReservationCeiling(units,conversion)>BigInt(limit))
    throw new AiCreditError("AI_BILLING_BUDGET_EXHAUSTED");
  // Postgres now() is the transaction start and can precede a lock wait.
  return {createdAt:at};
}

type CreditReservationInput = Omit<ClientInput, "client"> & Readonly<{
  idempotencyKey: string;
  maximumUnits: string;
  pricingVersionId: string;
  conversion: AiCreditConversion;
  /** Trusted server-side scope only. Default paid path cannot consume Free lots. */
  fundingScope?: "free_chat" | "free_generation" | "admin_support";
  /** Acting platform administrator for `admin_support`. Never the customer. */
  adminSupportByUserId?: string;
  /** Trusted logical edit ordinal; mutually exclusive across funding lanes. */
  agentStepOperationKey?: string;
  checkTextAuthorization?:CheckTextAuthorization;
}>;

export async function reserveAiCredits(input: CreditReservationInput & {client: PrismaClient}) {
  return input.client.$transaction(tx => reserveAiCreditsInTransaction(tx, input));
}

/** Trusted server-only composition. The caller must commit the durable job and
 * this hold in the same transaction before dispatch, and abort on any failure.
 * Never invoke from a browser-facing grant/reservation API. */
export async function reserveAiCreditsInTransaction(tx: Tx, input: CreditReservationInput) {
  const userId = required(input.userId, "USER");
  const idempotencyKey = required(input.idempotencyKey, "RESERVATION_KEY");
  const maximumUnits = positiveInteger(input.maximumUnits, "RESERVATION");
  const pricingVersionId = required(input.pricingVersionId, "PRICE_VERSION");
  const conversion = validateCreditConversion(input.conversion);
  const authorize=()=>{
    if(input.checkTextAuthorization)
      return checkTextBudget(tx,maximumUnits,input.conversion,input.checkTextAuthorization);
    if(pricingVersionId.startsWith("zb-v1-price-"))throw new AiCreditError("AI_BILLING_AUTHORIZATION_REQUIRED");
    return {};
  };
  const now = atTime(input.now);
  // Explicit server-only scope. Preserve existing chat operation identities
  // until their route is retired; generic generation gets its own namespace.
  // No default paid reservation may spend Free lots or claim either namespace.
  const scope=input.fundingScope;
  const free=scope==="free_chat"||scope==="free_generation";
  const admin=scope==="admin_support";
  const keyScope=idempotencyKey.startsWith("zb:free-chat:")?"free_chat":
    idempotencyKey.startsWith("zb:free-generation:")?"free_generation":
    idempotencyKey.startsWith("zb:admin-support:")?"admin_support":undefined;
  if((scope!==undefined&&!free&&!admin)||scope!==keyScope)throw new AiCreditError("RESERVATION_FUNDING_SCOPE_MISMATCH");
  // Administrator support never debits the customer wallet. The acting admin is
  // recorded, the wallet is only ensured to satisfy the reservation foreign
  // key, and no lots are allocated. Settlement records the provider cost on the
  // reservation itself rather than consuming customer credits.
  if(admin){
    const adminId=input.adminSupportByUserId;
    if(typeof adminId!=="string"||!adminId.trim()||adminId.length>MAX_ID||adminId===userId)
      throw new AiCreditError("RESERVATION_ADMIN_SUPPORT_INVALID");
    await lockWallet(tx, userId);
    const prior=await tx.aiCreditReservation.findUnique({ where: { idempotencyKey } });
    if(prior){
      if(prior.userId!==userId||prior.maximumUnits!==maximumUnits||prior.pricingVersionId!==pricingVersionId||
        prior.conversionVersionId!==input.conversion.versionId||prior.adminSupportByUserId!==adminId)
        throw new AiCreditError("RESERVATION_KEY_CONFLICT");
      return { id: prior.id, status: prior.status, created: false };
    }
    const reservation=await tx.aiCreditReservation.create({ data: {
      ...await authorize(),userId,idempotencyKey,maximumUnits,pricingVersionId,adminSupportByUserId:adminId,
      conversionVersionId: input.conversion.versionId,...conversion,
    }});
    return { id: reservation.id, status: "reserved" as const, created: true };
  }
  if(free) await lockEligibleFreeOwner(tx,userId,now);
  else await lockWallet(tx, userId);
  if (input.agentStepOperationKey !== undefined) {
    const operation=input.agentStepOperationKey;
    if (scope==="free_chat" || !/^zb:edit:[A-Za-z0-9_-]{1,48}:[0-9a-f-]{36}:edit:step:(0|[1-9][0-9]{0,9})$/.test(operation))
      throw new AiCreditError("RESERVATION_AGENT_STEP_INVALID");
    const freeKey=`zb:free-generation:${createHash("sha256").update(JSON.stringify([userId,operation])).digest("hex")}`;
    if (idempotencyKey !== (free ? freeKey : operation)) throw new AiCreditError("RESERVATION_AGENT_STEP_INVALID");
    const alternate=await tx.aiCreditReservation.findUnique({where:{idempotencyKey:free?operation:freeKey}});
    // Wallet lock is shared by both lanes. An existing old-lane reservation
    // (including uncertain outcomes) must be recovered, never redispatched.
    if(alternate) throw new AiCreditError("RESERVATION_AGENT_STEP_FUNDING_CONFLICT");
  }
  const prior = await tx.aiCreditReservation.findUnique({ where: { idempotencyKey } });
  if (prior) {
    if (prior.userId !== userId || prior.maximumUnits !== maximumUnits ||
        prior.pricingVersionId !== pricingVersionId ||
        prior.conversionVersionId !== input.conversion.versionId ||
        prior.creditUnitsPerCredit !== conversion.creditUnitsPerCredit ||
        prior.creditValueUsdNano !== conversion.creditValueUsdNano ||
        prior.markupNumerator !== conversion.markupNumerator ||
        prior.markupDenominator !== conversion.markupDenominator) {
      throw new AiCreditError("RESERVATION_KEY_CONFLICT");
    }
    return { id: prior.id, status: prior.status, created: false };
  }
  // Under the same owner wallet lock as admission: one unresolved risk-budget
  // request at a time, and a durable circuit breaker on any observed overrun.
  // Existing reservations above remain replayable. No effect on other prices.
  if (isLocalImageRiskBudgetPrice(pricingVersionId)) {
    assertZoeCommercialConversion(input.conversion);
    if (maximumUnits.toString() !== LOCAL_IMAGE_RISK_BUDGET.maximumUnits)
      throw new AiCreditError("MEDIA_RISK_BUDGET_INVALID");
    const previous = await tx.aiCreditReservation.findMany({where:{userId,
      pricingVersionId:{in:[...LOCAL_IMAGE_RISK_BUDGET.priceVersions]}},
      select:{status:true,actualCostUsdNano:true}});
    if (previous.some(row=>row.status === "settled" &&
      (row.actualCostUsdNano === null || !/^(0|[1-9]\d*)$/.test(row.actualCostUsdNano) ||
        BigInt(row.actualCostUsdNano)>BigInt(LOCAL_IMAGE_RISK_BUDGET.providerBudgetUsdNano))))
      throw new AiCreditError("MEDIA_RISK_BUDGET_OVERRUN_REVIEW_REQUIRED");
    if (previous.some(row=>row.status === "reserved"))
      throw new AiCreditError("MEDIA_RISK_BUDGET_PENDING_REVIEW");
  }
  const wallet = await tx.aiCreditWallet.findUnique({where: {userId}, select: {riskFrozenAt: true}});
  if (wallet?.riskFrozenAt) throw new AiCreditError("AI_CREDIT_WALLET_RISK_FROZEN");
  await expireLocked(tx, userId, now);
  const lots = await tx.aiCreditLot.findMany({
    where: { userId, kind: { in: free ? ["free_monthly", "purchased"] : ["subscription", "purchased"] }, availableUnits: { gt: 0n }, OR: [ { expiresAt: null }, { expiresAt: { gt: now } } ] },
  });
  // A canceled period cannot fund a new reservation, even if retirement
  // is waiting on an old provider hold or a newly purchased plan is active.
  const ended=new Set(!free&&lots.some(l=>l.kind==="subscription")?(await endedBuilderLots(tx,userId,now)).map(l=>l.id):[]);
  const scopedLots=lots.filter(lot=>free?(lot.kind==="free_monthly"||lot.kind==="purchased"):lot.kind==="purchased"||(lot.kind==="subscription"&&!ended.has(lot.id)));
  const allocations = allocateAiCreditUnits(scopedLots, maximumUnits, now);
  const reservation = await tx.aiCreditReservation.create({
    data: {
      ...await authorize(),userId, idempotencyKey, maximumUnits, pricingVersionId,
      conversionVersionId: input.conversion.versionId,
      ...conversion,
    },
  });
  for (const allocation of allocations) {
    await tx.aiCreditLot.update({ where: { id: allocation.lotId },
      data: { availableUnits: { decrement: allocation.units }, reservedUnits: { increment: allocation.units } } });
    await tx.aiCreditReservationAllocation.create({
      data: { reservationId: reservation.id, lotId: allocation.lotId, reservedUnits: allocation.units },
    });
    await ledger(tx, { userId, lotId: allocation.lotId, reservationId: reservation.id,
      eventKey: eventKey("reserve", reservation.id, allocation.lotId), kind: "reserve",
      availableDelta: -allocation.units, reservedDelta: allocation.units,
      pricingVersionId });
  }
  return { id: reservation.id, status: "reserved" as const, created: true };
}

type FinalizeInput = Omit<ClientInput, "client"> & Readonly<{
  idempotencyKey: string; status: "settled" | "released";
  costUsdNano?: string; pricingVersionId?: string;
  /** Only the internal recovery entrypoint may enable this trusted-receipt branch. */
  recoverRecordedReceipt?: true;
  /** Only the verified local image completion adapter may request this policy. */
  absorbLocalImageOverrun?: true;
}>;

function finalize(input: FinalizeInput & {client: PrismaClient}) {
  return input.client.$transaction(tx => finalizeInTransaction(tx, input));
}

async function finalizeInTransaction(tx: Tx, input: FinalizeInput) {
  const userId = required(input.userId, "USER");
  const idempotencyKey = required(input.idempotencyKey, "RESERVATION_KEY");
  const now = atTime(input.now);
  const fromReceipt = input.recoverRecordedReceipt === true;
  const requestedPrice = fromReceipt ? null : required(input.pricingVersionId!, "PRICE_VERSION");
  const requestedCost = fromReceipt ? null : nonnegativeInteger(input.costUsdNano!, "COST").toString();
  await lockWallet(tx, userId);
  const reservation = await tx.aiCreditReservation.findUnique({
    where: { idempotencyKey }, include: { allocations: { include: { lot: true } } },
  });
  if (!reservation || reservation.userId !== userId) throw new AiCreditError("RESERVATION_NOT_FOUND");
  let pricingVersionId = requestedPrice;
  let costUsdNano = requestedCost;
  if (fromReceipt) {
    // The user supplies NO price, amount, or claimed evidence to this path.
    // Values are retrieved under the SAME wallet lock as the finalization.
    const receipt = await tx.aiCreditProviderRequest.findUnique({
      where: { reservationId: reservation.id },
      select: { provider: true, providerResponseId: true, clientRequestId: true,
        requestSha256: true, receiptPricingVersionId: true,
        receiptCostUsdNano: true, receiptUsageSha256: true },
    });
    if (!receipt || (receipt.provider !== "openai" && receipt.provider !== "deepseek") ||
        !receipt.providerResponseId || !receipt.clientRequestId ||
        !/^[a-f0-9]{64}$/.test(receipt.requestSha256) ||
        !receipt.receiptUsageSha256 || !/^[a-f0-9]{64}$/.test(receipt.receiptUsageSha256) ||
        !receipt.receiptPricingVersionId || receipt.receiptCostUsdNano === null) {
      throw new AiCreditError("TRUSTED_PROVIDER_RECEIPT_MISSING");
    }
    pricingVersionId = required(receipt.receiptPricingVersionId, "PRICE_VERSION");
    costUsdNano = nonnegativeInteger(receipt.receiptCostUsdNano, "COST").toString();
  }
  if (pricingVersionId === null || costUsdNano === null)
    throw new AiCreditError("SETTLEMENT_RECEIPT_REQUIRED");
  if (reservation.pricingVersionId !== pricingVersionId) throw new AiCreditError("PRICING_VERSION_MISMATCH");
  if (reservation.status !== "reserved") {
    if (reservation.status === input.status && reservation.actualCostUsdNano === costUsdNano)
      return { id: reservation.id, settledUnits: reservation.settledUnits.toString(), created: false };
    throw new AiCreditError("ALREADY_FINALIZED");
  }
  const conversion: AiCreditConversion = {
    versionId: reservation.conversionVersionId,
    creditUnitsPerCredit: reservation.creditUnitsPerCredit.toString(),
    creditValueUsdNano: reservation.creditValueUsdNano.toString(),
    markupNumerator: reservation.markupNumerator.toString(),
    markupDenominator: reservation.markupDenominator.toString(),
  };
  const policy = input.absorbLocalImageOverrun === true;
  if (policy) {
    if (input.status !== "settled" || fromReceipt || !isLocalImageRiskBudgetPrice(pricingVersionId) ||
      reservation.maximumUnits.toString() !== LOCAL_IMAGE_RISK_BUDGET.maximumUnits)
      throw new AiCreditError("MEDIA_RISK_BUDGET_INVALID");
    assertZoeCommercialConversion(conversion);
  }
  const measuredCharge = providerNanoUsdToCreditUnits(costUsdNano, conversion);
  if (measuredCharge > reservation.maximumUnits && !policy) {
    // Ordinary prices keep the original hold for financial reconciliation.
    throw new AiCreditError("SETTLEMENT_EXCEEDS_RESERVED");
  }
  // Preserve actualCostUsdNano and existing consume entries' actual cost.
  // Only customer credit consumption is capped for this approved policy.
  const charge = measuredCharge > reservation.maximumUnits ? reservation.maximumUnits : measuredCharge;
  if (input.status === "released" && (charge !== 0n || costUsdNano !== "0"))
    throw new AiCreditError("NONZERO_RELEASE");
  // Administrator support operations carry zero allocations and are never
  // debited to any customer lot. The reservation itself is the separate
  // provider-cost record: adminSupportByUserId, target userId, price and cost.
  if (reservation.adminSupportByUserId != null) {
    if (fromReceipt) throw new AiCreditError("ADMIN_SUPPORT_RECEIPT_UNSUPPORTED");
    await tx.aiCreditReservation.update({ where: { id: reservation.id }, data: {
      status: input.status, settledUnits: input.status === "settled" ? charge : 0n,
      actualCostUsdNano: costUsdNano, settledAt: now,
    }});
    return { id: reservation.id, settledUnits: charge.toString(), created: true };
  }
  let remaining = charge;
  const allocations = [...reservation.allocations].sort((a, b) => {
    if (a.lot.kind !== b.lot.kind) return a.lot.kind === "subscription" ? -1 : 1;
    const expiry = (a.lot.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER) -
      (b.lot.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER);
    return expiry || a.lot.createdAt.getTime() - b.lot.createdAt.getTime() || a.lotId.localeCompare(b.lotId);
  });
  for (const allocation of allocations) {
    const split=splitCreditReservationAllocation({reservedUnits:allocation.reservedUnits,remainingCharge:remaining});
    const {consumed,released}=split;
    remaining=split.remainingCharge;
    const expired = allocation.lot.expiresAt !== null && allocation.lot.expiresAt <= now;
    // A payment frozen by a verified refund may have a pending clawback.
    // Newly released held units are reversed in THIS transaction, before
    // becoming spendable. Already consumed units are never altered.
    const shortfall = allocation.lot.reversalShortfallUnits;
    const reverseOnRelease = !expired && released > 0n && shortfall > 0n
      ? (released < shortfall ? released : shortfall) : 0n;
    await tx.aiCreditLot.update({ where: { id: allocation.lotId }, data: {
      reservedUnits: { decrement: allocation.reservedUnits },
      ...(consumed > 0n ? { consumedUnits: { increment: consumed } } : {}),
      ...(released > 0n ? expired
        ? { expiredUnits: { increment: released } }
        : { availableUnits: { increment: released - reverseOnRelease } } : {}),
      ...(reverseOnRelease > 0n ? {
        reversedUnits: { increment: reverseOnRelease },
        reversalShortfallUnits: { decrement: reverseOnRelease },
      } : {}),
    } });
    await tx.aiCreditReservationAllocation.update({
      where: { reservationId_lotId: { reservationId: reservation.id, lotId: allocation.lotId } },
      data: { consumedUnits: consumed, releasedUnits: released },
    });
    if (consumed > 0n) await ledger(tx, {
      userId, lotId: allocation.lotId, reservationId: reservation.id,
      eventKey: eventKey("consume", reservation.id, allocation.lotId), kind: "consume",
      reservedDelta: -consumed, consumedDelta: consumed,
      costUsdNano, pricingVersionId,
    });
    if (released > 0n) await ledger(tx, {
      userId, lotId: allocation.lotId, reservationId: reservation.id,
      eventKey: eventKey("release", reservation.id, allocation.lotId), kind: "release",
      reservedDelta: -released,
      ...(expired ? { expiredDelta: released } : { availableDelta: released - reverseOnRelease }),
      ...(reverseOnRelease > 0n ? { reversedDelta: reverseOnRelease } : {}),
      pricingVersionId,
    });
  }
  // Corrupt/incomplete allocations cannot charge unreserved units; roll back
  // the same transaction, including all prior lot and ledger mutations.
  assertCreditSettlementCovered(remaining);
  if (fromReceipt) {
    // The audit and wallet deltas commit or roll back together, never apart.
    await tx.aiCreditReconciliationCase.createMany({
      data: [{ reservationId: reservation.id, userId }], skipDuplicates: true,
    });
    const heldCase = await tx.aiCreditReconciliationCase.findUnique({
      where: { reservationId: reservation.id }, select: { id: true, userId: true },
    });
    if (!heldCase || heldCase.userId !== userId)
      throw new AiCreditError("RECONCILIATION_CASE_CONFLICT");
    const audit = await tx.aiCreditReconciliationEvent.createMany({
      data: [{ caseId: heldCase.id,
        eventKey: `resolved:original-response:${reservation.id}`,
        reasonCode: "AI_RECONCILIATION_ORIGINAL_RESPONSE_SETTLED" }], skipDuplicates: true,
    });
    if (audit.count !== 1) throw new AiCreditError("RECONCILIATION_AUDIT_CONFLICT");
  }
  await tx.aiCreditReservation.update({ where: { id: reservation.id }, data: {
    status: input.status, settledUnits: charge, actualCostUsdNano: costUsdNano, settledAt: now,
  } });
  return { id: reservation.id, settledUnits: charge.toString(), created: true };
}

/**
 * Persist a provider-verified Stripe refund/dispute risk under the existing
 * wallet lock. Prevent NEW grants/reservations without tampering with held
 * reservations, consumed units, or refund liability. The Stripe adapter must
 * independently retrieve the refund/dispute AND matching charge before call.
 * Never expose this internal primitive through a browser/anonymous endpoint.
 */
export async function freezeAiCreditWalletForVerifiedStripeRisk(input: Readonly<{
  client: PrismaClient;
  sourceKey: string;
  stripeEventId: string;
  kind: "refund" | "dispute";
  providerObjectId: string;
  paymentIntentId: string;
  chargeId: string;
  refundedAmountUsdMinor: number;
  // Independently retrieved Stripe Charge amount, never webhook metadata.
  chargedAmountUsdMinor: number;
  // Only the provider adapter may set this after verifying the complete set
  // of successful refunds for this exact charge and excluding active disputes.
  confirmedFullRefund?: true;
  // Explicit operator replay of a persisted refund, never a new risk event.
  historicalRefundReplay?: Readonly<{userId:string;lotId:string;frozenAt:Date}>;
  now?: Date;
}>): Promise<{kind: "frozen" | "reconciled"; created: boolean} | {kind: "not_funded"}> {
  const sourceKey = required(input.sourceKey, "SOURCE");
  const eventId = required(input.stripeEventId, "STRIPE_EVENT");
  const objectId = required(input.providerObjectId, "PROVIDER_OBJECT");
  const paymentIntentId = required(input.paymentIntentId, "PAYMENT_INTENT");
  const chargeId = required(input.chargeId, "CHARGE");
  if (!/^stripe:zoebuild:pi:pi_[A-Za-z0-9_]+$/.test(sourceKey) ||
      sourceKey !== `stripe:zoebuild:pi:${paymentIntentId}` ||
      !/^evt_[A-Za-z0-9_]+$/.test(eventId) ||
      !/^ch_[A-Za-z0-9_]+$/.test(chargeId) ||
      (input.kind !== "refund" && input.kind !== "dispute") ||
      !(input.kind === "refund" ? /^(?:re_|ch_)[A-Za-z0-9_]+$/ : /^dp_[A-Za-z0-9_]+$/).test(objectId) ||
      !Number.isSafeInteger(input.refundedAmountUsdMinor) || input.refundedAmountUsdMinor < 0 ||
      !Number.isSafeInteger(input.chargedAmountUsdMinor) || input.chargedAmountUsdMinor <= 0 ||
      input.refundedAmountUsdMinor > input.chargedAmountUsdMinor ||
      (input.confirmedFullRefund === true && (input.kind !== "refund" || input.refundedAmountUsdMinor !== input.chargedAmountUsdMinor))) {
    throw new AiCreditError("STRIPE_RISK_IDENTITY_INVALID");
  }
  const now = atTime(input.now);
  // Use the original ledger-granted source identity, never Stripe metadata.
  async function originalFunding(db: Pick<Tx,"aiCreditLot"|"platformBuilderPeriodPayment"|"platformBuilderUpgradePayment">) {
    const purchased = await db.aiCreditLot.findUnique({where:{sourceKey},select:{id:true,userId:true,kind:true}});
    const payment = await db.platformBuilderPeriodPayment.findUnique({where:{paymentIntentId},include:{lot:{select:{id:true,userId:true,kind:true}}}});
    const upgrade = await db.platformBuilderUpgradePayment.findUnique({where:{paymentIntentId},include:{lot:{select:{id:true,userId:true,kind:true}}}});
    if (payment && upgrade) throw new AiCreditError("STRIPE_RISK_FUNDING_CONFLICT");
    if (purchased && (payment || upgrade || purchased.kind!=="purchased"))
      throw new AiCreditError("STRIPE_RISK_FUNDING_CONFLICT");
    if (payment && (payment.lot.kind!=="subscription" || payment.chargeId!==chargeId || payment.amountMinor!==BigInt(input.chargedAmountUsdMinor)))
      throw new AiCreditError("STRIPE_RISK_FUNDING_CONFLICT");
    if (upgrade && (upgrade.lot.kind!=="subscription" || upgrade.chargeId!==chargeId || upgrade.amountMinor!==BigInt(input.chargedAmountUsdMinor)))
      throw new AiCreditError("STRIPE_RISK_FUNDING_CONFLICT");
    return purchased ?? payment?.lot ?? upgrade?.lot ?? null;
  }
  const knownLot = await originalFunding(input.client);
  if (!knownLot) return {kind: "not_funded"};
  return input.client.$transaction(async tx => {
    await lockWallet(tx, knownLot.userId);
    const lot = await originalFunding(tx);
    if (!lot || lot.id !== knownLot.id || lot.userId !== knownLot.userId || lot.kind !== knownLot.kind)
      throw new AiCreditError("STRIPE_RISK_FUNDING_CONFLICT");
    const eventKey = `stripe:zoebuild:risk:${eventId}`;
    if (input.historicalRefundReplay) {
      const expected = input.historicalRefundReplay;
      const wallet = await tx.aiCreditWallet.findUnique({where:{userId:lot.userId},select:{riskFrozenAt:true}});
      const prior = await tx.aiCreditPaymentRiskEvent.findUnique({where:{eventKey}});
      if (input.kind!=="refund" || input.confirmedFullRefund!==true || lot.kind!=="subscription" ||
          lot.userId!==expected.userId || lot.id!==expected.lotId ||
          !wallet?.riskFrozenAt || wallet.riskFrozenAt.getTime()!==expected.frozenAt.getTime() ||
          !prior || prior.userId!==expected.userId || prior.lotId!==expected.lotId ||
          prior.kind!=="refund" || prior.providerObjectId!==objectId ||
          prior.paymentIntentId!==paymentIntentId || prior.chargeId!==chargeId)
        throw new AiCreditError("STRIPE_HISTORICAL_REFUND_REPLAY_CONFLICT");
    }
    const inserted = await tx.aiCreditPaymentRiskEvent.createMany({
      data: [{eventKey, lotId: lot.id, userId: lot.userId, kind: input.kind,
        providerObjectId: objectId, paymentIntentId, chargeId,
        refundedAmountUsdMinor: BigInt(input.refundedAmountUsdMinor), observedAt: now}],
      skipDuplicates: true,
    });
    const saved = await tx.aiCreditPaymentRiskEvent.findUnique({where: {eventKey}});
    if (!saved || saved.lotId !== lot.id || saved.userId !== lot.userId ||
        saved.kind !== input.kind || saved.providerObjectId !== objectId ||
        saved.paymentIntentId !== paymentIntentId || saved.chargeId !== chargeId) {
      throw new AiCreditError("STRIPE_RISK_AUDIT_CONFLICT");
    }
    // Limit automatic subscription reconciliation to an independently verified
    // FULL refund of an original monthly payment with no dependent upgrade.
    // Partial, ambiguous, and upgraded periods retain the existing quarantine.
    const original = lot.kind === "subscription" ? await tx.platformBuilderPeriodPayment.findUnique({
      where:{paymentIntentId},select:{lotId:true,upgrade:{select:{lotId:true}},upgradeCommand:{select:{originalInvoiceId:true}}},
    }) : null;
    const reconcileSubscription = input.kind === "refund" && input.confirmedFullRefund === true &&
      lot.kind === "subscription" && original?.lotId === lot.id && !original.upgrade && !original.upgradeCommand;
    if (input.historicalRefundReplay && (!reconcileSubscription || inserted.count!==0))
      throw new AiCreditError("STRIPE_HISTORICAL_REFUND_REPLAY_CONFLICT");
    // Reuse the one immutable cumulative reversal ledger, never a second
    // balance or a synthetic refund. Keep consumed units and all holds intact.
    if ((lot.kind === "purchased" || reconcileSubscription) && input.kind === "refund" && input.refundedAmountUsdMinor > 0) {
      const current = await tx.aiCreditLot.findUnique({where: {id: lot.id}});
      if (!current || current.kind !== lot.kind || current.userId !== lot.userId)
        throw new AiCreditError("STRIPE_REVERSAL_LOT_CONFLICT");
      if (current.reversalTargetUnits > current.grantedUnits ||
          current.reversedUnits + current.reversalShortfallUnits !== current.reversalTargetUnits)
        throw new AiCreditError("STRIPE_REVERSAL_INVARIANT_CONFLICT");
      const chargedMinor = BigInt(input.chargedAmountUsdMinor);
      const refundedMinor = BigInt(input.refundedAmountUsdMinor);
      // Floor cumulative ratio once, not per event: no repeated rounding loss.
      const target = current.grantedUnits * refundedMinor / chargedMinor;
      if (target >= current.reversalTargetUnits) {
        const outstanding = target - current.reversedUnits;
        const apply = current.availableUnits < outstanding ? current.availableUnits : outstanding;
        const finalReversed = current.reversedUnits + apply;
        const shortfall = target - finalReversed;
        const recorded = await tx.aiCreditPaymentReversalSnapshot.createMany({
          data: [{lotId: lot.id, chargedAmountUsdMinor: chargedMinor,
            refundedAmountUsdMinor: refundedMinor, targetUnits: target,
            appliedUnits: apply, shortfallUnits: shortfall, observedAt: now}],
          skipDuplicates: true,
        });
        if (recorded.count === 0) {
          const prior = await tx.aiCreditPaymentReversalSnapshot.findUnique({
            where: {lotId_refundedAmountUsdMinor: {lotId: lot.id,
              refundedAmountUsdMinor: refundedMinor}},
          });
          if (!prior || prior.chargedAmountUsdMinor !== chargedMinor || prior.targetUnits !== target)
            throw new AiCreditError("STRIPE_REVERSAL_SNAPSHOT_CONFLICT");
          // Existing accounting snapshot cannot be applied a second time.
          if (target > current.reversalTargetUnits)
            throw new AiCreditError("STRIPE_REVERSAL_SNAPSHOT_CONFLICT");
        } else {
          await tx.aiCreditLot.update({where: {id: lot.id}, data: {
            availableUnits: {decrement: apply}, reversedUnits: {increment: apply},
            reversalTargetUnits: target, reversalShortfallUnits: shortfall,
          }});
          if (apply > 0n) await ledger(tx, {userId: lot.userId, lotId: lot.id,
            eventKey: `reverse:refund:${lot.id}:${refundedMinor}`,
            kind: "reverse", availableDelta: -apply, reversedDelta: apply});
        }
      }
    }
    if (lot.kind === "subscription") {
      await revokeBuilderStoragePeriodInTransaction(tx,{userId:lot.userId,lotId:lot.id,now});
      // A differential upgrade depends on its original paid period. A refund
      // or dispute of that period also revokes the dependent storage ceiling.
      if(original?.upgrade)await revokeBuilderStoragePeriodInTransaction(tx,{userId:lot.userId,lotId:original.upgrade.lotId,now});
    }
    if (reconcileSubscription) {
      const current = await tx.aiCreditLot.findUnique({where:{id:lot.id}});
      const wallet = await tx.aiCreditWallet.findUnique({where:{userId:lot.userId},select:{riskFrozenAt:true}});
      const events = await tx.aiCreditPaymentRiskEvent.findMany({where:{userId:lot.userId},
        select:{lotId:true,kind:true,paymentIntentId:true,chargeId:true,observedAt:true}});
      // Do not lift another payment's risk barrier, even if its wallet event
      // has not yet been recorded. The original immutable marker remains.
      const barrier = await tx.platformBuilderPaymentRiskBarrier.findUnique({where:{paymentIntentId}});
      const other = await tx.$queryRaw<Array<{blocked:boolean}>>`SELECT EXISTS (
        SELECT 1 FROM "PlatformBuilderPaymentRiskBarrier" r
        JOIN "PlatformBuilderPeriodPayment" p ON p."paymentIntentId"=r."paymentIntentId"
        JOIN "AiCreditLot" l ON l.id=p."lotId"
        WHERE l."userId"=${lot.userId} AND (l.id<>${lot.id} OR r.kind<>'refund' OR r."chargeId"<>${chargeId})
        UNION ALL
        SELECT 1 FROM "PlatformBuilderPaymentRiskBarrier" r
        JOIN "PlatformBuilderUpgradePayment" p ON p."paymentIntentId"=r."paymentIntentId"
        JOIN "AiCreditLot" l ON l.id=p."lotId" WHERE l."userId"=${lot.userId}
        UNION ALL
        SELECT 1 FROM "PlatformBuilderPaymentRiskBarrier" r
        JOIN "AiCreditLot" l ON l."sourceKey"=('stripe:zoebuild:pi:'||r."paymentIntentId")
        WHERE l."userId"=${lot.userId}
      ) AS blocked`;
      const isolated = events.length > 0 && events.every(e=>e.kind==="refund" && e.lotId===lot.id &&
        e.paymentIntentId===paymentIntentId && e.chargeId===chargeId);
      const freeze = wallet?.riskFrozenAt;
      const attributed = !freeze || events.some(e=>e.observedAt.getTime()===freeze.getTime());
      if (current && current.availableUnits===0n && current.reservedUnits===0n &&
          current.reversalTargetUnits===current.grantedUnits &&
          current.reversedUnits+current.reversalShortfallUnits===current.grantedUnits &&
          wallet && barrier?.kind==="refund" && barrier.chargeId===chargeId &&
          isolated && attributed && other.length===1 && other[0]?.blocked===false) {
        if (freeze) await tx.aiCreditWallet.updateMany({where:{userId:lot.userId,riskFrozenAt:freeze},data:{riskFrozenAt:null}});
        // Historical consumption remains an audited shortfall, not a new
        // grant or an automatic collection from unrelated funds.
        return {kind:"reconciled" as const,created:inserted.count===1};
      }
    }
    // Ambiguous risk, unresolved holds and disputes retain the freeze.
    await tx.aiCreditWallet.updateMany({where: {userId: lot.userId, riskFrozenAt: null},
      data: {riskFrozenAt: now}});
    return {kind: "frozen" as const, created: inserted.count === 1};
  });
}

/** Only after a verified and priced provider response: never supply estimated costs. */
export function settleAiCredits(input: ClientInput & Readonly<{
  idempotencyKey: string;
  pricedUsage: Readonly<{ pricingVersionId: string; costUsdNano: string }>;
}>) {
  return finalize({ client: input.client, userId: input.userId, now: input.now,
    idempotencyKey: input.idempotencyKey, status: "settled",
    pricingVersionId: input.pricedUsage.pricingVersionId,
    costUsdNano: input.pricedUsage.costUsdNano });
}

/** Trusted server-side composition: settle a validated provider charge and
 * its durable operation in the same caller-owned transaction. Never accept
 * browser-supplied cost or commit a partial operation on error. */
export function settleAiCreditsInTransaction(tx: Tx, input: Omit<ClientInput,"client"> & Readonly<{
  idempotencyKey: string;
  pricedUsage: Readonly<{pricingVersionId:string;costUsdNano:string}>;
  absorbLocalImageOverrun?: true;
}>) {
  return finalizeInTransaction(tx,{userId:input.userId,now:input.now,idempotencyKey:input.idempotencyKey,
    status:"settled",pricingVersionId:input.pricedUsage.pricingVersionId,costUsdNano:input.pricedUsage.costUsdNano,
    absorbLocalImageOverrun:input.absorbLocalImageOverrun});
}

/**
 * Recover a settlement only from a durable, originally received HTTPS provider
 * response which was fully validated and priced BEFORE its receipt was recorded.
 * No caller-supplied claimed cost, provider invoice, or `not_billed` flag.
 * Wallet, allocation, reservation and reconciliation audit are ONE transaction.
 * An unknown provider outcome has no trusted receipt and remains held.
 * Server-internal entrypoint ONLY; no unauthenticated or browser route.
 */
export function settleAiCreditsFromRecordedProviderReceipt(input: ClientInput & Readonly<{
  idempotencyKey: string;
}>) {
  return finalize({ ...input, status: "settled", recoverRecordedReceipt: true });
}

/** Only when the model was NOT called or provider confirmed zero billable usage. */
export function releaseUnusedAiReservation(input: ClientInput & Readonly<{
  idempotencyKey: string; pricingVersionId: string;
  providerNotBilledConfirmed: true;
}>) {
  if (input.providerNotBilledConfirmed !== true) throw new AiCreditError("RELEASE_NOT_VERIFIED");
  return finalize({ client: input.client, userId: input.userId, now: input.now,
    idempotencyKey: input.idempotencyKey, status: "released",
    costUsdNano: "0", pricingVersionId: input.pricingVersionId });
}

export async function getAiCreditBalance(input: ClientInput) {
  const userId = required(input.userId, "USER");
  const now = atTime(input.now);
  return input.client.$transaction(async tx=>{
    const lots=await tx.aiCreditLot.findMany({where:{userId}});
    const ended=new Set(lots.some(l=>l.kind==="subscription")?(await endedBuilderLots(tx,userId,now)).map(l=>l.id):[]);
    // Paid balance is separate from Free. Keep unresolved holds visible.
    return projectBuilderCreditLotBalance(lots.filter((lot):lot is typeof lot & {kind:"subscription"|"purchased"}=>lot.kind==="subscription"||lot.kind==="purchased")
      .map(lot=>ended.has(lot.id)?{...lot,availableUnits:0n}:lot),now);
  },{isolationLevel:"RepeatableRead"});
}
