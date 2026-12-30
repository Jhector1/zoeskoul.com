import type { PrismaClient } from "@zoeskoul/db";
import { readReviewedBuilderCatalog } from "./platformBuilderPaidPeriod";
import type { ReviewedBuilderPackage } from "./platformBuilderPlans";

// Catalog membership is not proof of implementation. Planned capabilities are
// intentionally excluded from the policy until their release gates are met.
export const BUILDER_V1_ELIGIBLE_FEATURES = [
  "website", "image", "publish", "custom_domain", "video", "full_stack", "database",
] as const;
export type BuilderV1Feature = typeof BUILDER_V1_ELIGIBLE_FEATURES[number];
export type BuilderPaidAccess = Readonly<{
  packageKey: ReviewedBuilderPackage["key"];
  revisionId: string;
  periodEnd: Date;
  features: readonly BuilderV1Feature[];
}>;

type PaidRow = {
  customerId:string; subscriptionId:string; currentPriceId:string;
  revisionId: string; plans: unknown; packageKey: string; priceId: string;
  periodEnd: Date; amountMinor: bigint; grantedUnits: bigint; storageUnits: bigint;
  periodStart?: Date; upgradePriceId?: string | null; upgradePackageKey?: string | null;
  upgradeRevisionId?: string | null; upgradePlans?: unknown;
  upgradeAt?: Date | null; upgradeUnits?: bigint | null; upgradeStorage?: bigint | null;
};

/** Read-only policy decision. The caller supplies the already authenticated
 * internal user ID, never a client-selected owner. Existing project ownership,
 * operation readiness, metering and rate-limit checks remain mandatory. */
export async function readBuilderPaidAccess(input: Readonly<{
  client: Pick<PrismaClient, "$queryRaw">; userId: string; now?: Date;
  // Payments may require the snapshot to match an independent provider read.
  expected?: Readonly<{customerId:string;subscriptionId:string;priceId:string;periodEnd:Date}>;
}>): Promise<BuilderPaidAccess | null> {
  const { client, userId } = input;
  const now = input.now ?? new Date();
  if (!userId.trim() || !Number.isFinite(now.getTime())) return null;
  // A single SQL statement sees a coherent committed snapshot, including a
  // risk marker recorded before the funded-wallet handler has finished.
  const rows = await client.$queryRaw<PaidRow[]>`
    WITH active AS (
      SELECT "userId","stripeCustomerId","stripeSubscriptionId","currentPeriodEnd","priceId" FROM "Subscription"
      WHERE "userId"=${userId} AND "billingProduct"='builder_ai'
        AND "status"='active' AND "currentPeriodEnd">${now}
    )
    SELECT s."stripeCustomerId" AS "customerId", s."stripeSubscriptionId" AS "subscriptionId",
           s."priceId" AS "currentPriceId", r.id AS "revisionId", r.plans, b."packageKey", p."priceId",
           p."periodEnd", p."periodStart", p."amountMinor", l."grantedUnits", g.units AS "storageUnits",
           up."targetPriceId" AS "upgradePriceId", ub."packageKey" AS "upgradePackageKey",
           ur.id AS "upgradeRevisionId", ur.plans AS "upgradePlans",
           up."prorationDate" AS "upgradeAt", ul."grantedUnits" AS "upgradeUnits", ug.units AS "upgradeStorage"
    FROM active s
    JOIN "User" u ON u.id=s."userId" AND u."stripeCustomerId"=s."stripeCustomerId"
    JOIN "PlatformBuilderPeriodPayment" p ON p."subscriptionId"=s."stripeSubscriptionId"
      AND p."customerId"=s."stripeCustomerId"
      AND p."periodEnd"=s."currentPeriodEnd"
    JOIN "AiCreditLot" l ON l.id=p."lotId" AND l."userId"=s."userId"
      AND l.kind='subscription' AND l."expiresAt"=p."periodEnd"
    JOIN "AiCreditWallet" w ON w."userId"=l."userId" AND w."riskFrozenAt" IS NULL
    JOIN "PlatformBuilderCatalogPriceBinding" b ON b."priceId"=p."priceId"
    JOIN "PlatformBuilderCatalogRevision" r ON r.id=b."revisionId"
    JOIN "PlatformResourceGrant" g ON g."sourceKey"=('builder-storage-period:' || l.id)
      AND g."userId"=s."userId" AND g.resource='build_managed_binary_bytes'
      AND g."startsAt"=p."periodStart" AND g."endsAt"=p."periodEnd" AND g."revokedAt" IS NULL
    LEFT JOIN "PlatformBuilderUpgradePayment" up ON up."originalInvoiceId"=p."invoiceId"
    LEFT JOIN "PlatformBuilderCatalogPriceBinding" ub ON ub."priceId"=up."targetPriceId"
    LEFT JOIN "PlatformBuilderCatalogRevision" ur ON ur.id=ub."revisionId"
    LEFT JOIN "AiCreditLot" ul ON ul.id=up."lotId" AND ul."userId"=s."userId"
      AND ul.kind='subscription' AND ul."expiresAt"=p."periodEnd"
    LEFT JOIN "PlatformResourceGrant" ug ON ug."sourceKey"=('builder-storage-period:' || ul.id)
      AND ug."userId"=s."userId" AND ug.resource='build_managed_binary_bytes'
      AND ug."startsAt"=up."prorationDate" AND ug."endsAt"=p."periodEnd" AND ug."revokedAt" IS NULL
    WHERE (SELECT count(*) FROM active)=1
      AND ((up."lotId" IS NULL AND p."priceId"=s."priceId") OR
           (up."targetPriceId"=s."priceId" AND ub."priceId" IS NOT NULL AND ur.id IS NOT NULL AND ul.id IS NOT NULL AND ug.id IS NOT NULL
            AND up."prorationDate"<=${now} AND NOT EXISTS (SELECT 1 FROM "PlatformBuilderPaymentRiskBarrier" risk
                        WHERE risk."paymentIntentId"=up."paymentIntentId")))
      AND p."periodStart"<=${now} AND p."periodEnd">${now}
      AND NOT EXISTS (SELECT 1 FROM "PlatformBuilderPaymentRiskBarrier" risk
                      WHERE risk."paymentIntentId"=p."paymentIntentId")
    LIMIT 2`;
  if (rows.length !== 1) return null;
  const row = rows[0]!;
  const expected = input.expected;
  if (expected && (row.customerId !== expected.customerId || row.subscriptionId !== expected.subscriptionId ||
      row.currentPriceId !== expected.priceId || row.periodEnd.getTime() !== expected.periodEnd.getTime())) return null;
  const plans = readReviewedBuilderCatalog({id:row.revisionId,plans:row.plans});
  const plan = plans.find(p => p.key === row.packageKey && p.priceId === row.priceId);
  if (!plan || BigInt(plan.unitAmountMinor) !== row.amountMinor ||
      BigInt(plan.monthlyCreditUnits) !== row.grantedUnits ||
      BigInt(plan.nativeStorageBytes) !== row.storageUnits) return null;
  let effective=plan,effectiveRevisionId=row.revisionId;
  if(row.upgradePriceId){
    if(!row.upgradeRevisionId)return null;
    const target=readReviewedBuilderCatalog({id:row.upgradeRevisionId,plans:row.upgradePlans}).find(p=>p.priceId===row.upgradePriceId&&p.key===row.upgradePackageKey);
    const start=row.periodStart?.getTime(),end=row.periodEnd.getTime(),at=row.upgradeAt?.getTime();
    if(!target||start===undefined||at===undefined||![start,end,at].every(Number.isSafeInteger)||start>at||at>=end||at>now.getTime()||target.unitAmountMinor<=plan.unitAmountMinor||["basic","intermediate","advanced"].indexOf(target.key)<=["basic","intermediate","advanced"].indexOf(plan.key)||BigInt(target.nativeStorageBytes)<=BigInt(plan.nativeStorageBytes)||BigInt(target.nativeStorageBytes)!==row.upgradeStorage)return null;
    const delta=(BigInt(target.monthlyCreditUnits)-BigInt(plan.monthlyCreditUnits))*BigInt(end-at)/BigInt(end-start);
    if(delta<=0n||delta!==row.upgradeUnits)return null;
    effective=target;effectiveRevisionId=row.upgradeRevisionId;
  }
  return {packageKey:effective.key, revisionId:effectiveRevisionId, periodEnd:row.periodEnd,
    features:BUILDER_V1_ELIGIBLE_FEATURES.filter(feature => effective.features.includes(feature))};
}

/** Paid-plan membership is necessary but not sufficient to dispatch a job. */
export function builderPaidFeatureAllowed(access: BuilderPaidAccess | null, feature: BuilderV1Feature): boolean {
  return access?.features.includes(feature) === true;
}
