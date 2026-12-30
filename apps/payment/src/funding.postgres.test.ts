import { test, expect, vi } from "vitest";
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@zoeskoul/db";
import {
  reviewBuilderPackageDrafts,
  BUILDER_PACKAGE_KEYS,
} from "@zoeskoul/platform-server/billing/platformBuilderPlans";
import { publishPolicyRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {
  readBuilderCommercialRevision,
  parseBuilderCommercialPolicy,
} from "@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy";
import {
  publishBuilderLiveCatalog,
  resolveBuilderLiveCatalogRevision,
  readBuilderLiveCatalogSelection,
} from "@zoeskoul/platform-server/billing/platformBuilderLiveCatalog";
import { fulfillVerifiedBuilderMonthlyCredits } from "@zoeskoul/platform-server/billing/platformBuilderPaidPeriod";
import { verifyBuilderInvoiceEvidence } from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";
import { getAiCreditBalance } from "@zoeskoul/platform-server/ai-credits/ledger";
import { readBuilderPaidAccess } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import { paymentWork } from "./security";

import {fixture} from "../acceptance/invoice";

test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22")(
  "review, publish, verify, settle once and read paid access with the Payments login",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_payment",
      "/zoeskoul",
      "",
    ]);
    vi.stubEnv("NODE_ENV", "production");
    const userId = JSON.parse(process.env.V22_FIXTURE!).tenantId;
    const n = randomBytes(10).toString("hex");
    const f = fixture(n);
    const proof = await verifyBuilderInvoiceEvidence(f.input);
    const { priceId, subscriptionId, customerId, periodEnd } = proof.evidence;
    const drafts = BUILDER_PACKAGE_KEYS.map((key, i) => ({
      key,
      priceId: i ? priceId + i : priceId,
      monthlyCredits: ["500", "2000", "6000"][i],
      nativeStorageBytes: String([10, 25, 100][i] * 1073741824),
    }));
    const prices = drafts.map((d, i) => ({
      id: d.priceId,
      nickname: null,
      active: true,
      currency: "usd",
      livemode: true,
      type: "recurring",
      billing_scheme: "per_unit",
      unit_amount: [1500, 3500, 7900][i],
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
    }));
    const plans = reviewBuilderPackageDrafts({
      drafts,
      verifiedPrices: prices,
      catalog: drafts.map((d) => ({ priceId: d.priceId, product: "builder_ai", tier: "subscription" })),
    });
    const revision = createHash("sha256").update(JSON.stringify(plans)).digest("hex");
    const configuration = {
      schemaVersion: 1,
      freeMonthlyCredits: "30",
      paidOffers: Object.fromEntries(
        plans.map((p) => [
          p.key,
          {
            monthlyCredits: p.monthlyCredits,
            nativeStorageBytes: p.nativeStorageBytes,
            unitAmountMinor: p.unitAmountMinor,
          },
        ]),
      ),
    };
    await paymentWork("platform", async () => {
      const previous = await prisma.platformCapabilityPolicyHead.findUnique({
        where: { product: "builder_commercial" },
      });
      const policy = await publishPolicyRevision(
        { client: prisma, expectedRevisionId: previous?.revisionId ?? null, actorId: userId, configuration },
        "builder_commercial",
        parseBuilderCommercialPolicy,
      );
      expect((await readBuilderCommercialRevision(prisma)).id).toBe(policy.id);
      await prisma.platformBuilderCatalogRevision.create({
        data: { id: revision, plans: JSON.parse(JSON.stringify(plans)) },
      });
      const current = await readBuilderLiveCatalogSelection(prisma);
      await publishBuilderLiveCatalog({
        client: prisma,
        actorId: userId,
        expectedRevisionId: current?.id ?? null,
        commercialRevisionId: policy.id,
        catalogRevisionId: revision,
        prices,
      });
      expect(await resolveBuilderLiveCatalogRevision(prisma, "a".repeat(64))).toBe(revision);
      await prisma.user.update({
        where: { id: userId },
        data: { stripeCustomerId: customerId },
        select: { id: true },
      });
      await prisma.subscription.create({
        data: {
          userId,
          stripeCustomerId: customerId,
          stripeSubscriptionId: subscriptionId,
          billingProduct: "builder_ai",
          priceId,
          status: "active",
          currentPeriodEnd: periodEnd,
        },
      });
      const client = prisma;
      expect(await readBuilderPaidAccess({ client, userId })).toBeNull();
      await fulfillVerifiedBuilderMonthlyCredits({ client, proof });
      const balance = await getAiCreditBalance({ client, userId });
      expect(balance.subscriptionAvailableUnits).toBe("500000");
      await fulfillVerifiedBuilderMonthlyCredits({ client, proof });
      expect(await getAiCreditBalance({ client, userId })).toEqual(balance);
      // An independent historical refund. The paid user above must remain intact.
      const refundUser=JSON.parse(process.env.V22_FIXTURE!).other;
      const older=fixture("historical22c",n);
      const history=await verifyBuilderInvoiceEvidence(older.input);
      await prisma.user.update({where:{id:refundUser},data:{stripeCustomerId:history.evidence.customerId},select:{id:true}});
      await prisma.subscription.create({data:{userId:refundUser,billingProduct:"builder_ai",status:"active",
        stripeSubscriptionId:history.evidence.subscriptionId,stripeCustomerId:history.evidence.customerId,
        currentPeriodEnd:history.evidence.periodEnd,priceId}});
      await fulfillVerifiedBuilderMonthlyCredits({client,proof:history});
      const stripeEventId="evt_historical22c", {chargeId,paymentIntentId}=history;
      const {recordVerifiedBuilderPaymentRisk}=await import("@zoeskoul/platform-server/billing/platformBuilderPaymentRiskBarrier");
      const {freezeAiCreditWalletForVerifiedStripeRisk}=await import("@zoeskoul/platform-server/ai-credits/ledger");
      await recordVerifiedBuilderPaymentRisk({client,paymentIntentId,chargeId,stripeEventId,kind:"refund"});
      await prisma.stripeEvent.create({data:{id:stripeEventId,type:"charge.refunded",objectId:chargeId,
        livemode:true,created:Math.floor(Date.now()/1000),processedAt:new Date(),status:"processed"}});
      expect(await freezeAiCreditWalletForVerifiedStripeRisk({client,kind:"refund",stripeEventId,
        sourceKey:"stripe:zoebuild:pi:"+paymentIntentId,providerObjectId:chargeId,paymentIntentId,chargeId,
        chargedAmountUsdMinor:1500,refundedAmountUsdMinor:1500})).toMatchObject({kind:"frozen"});
      const expected = { customerId, subscriptionId, priceId, periodEnd };
      for (const change of [
        { subscriptionId: "sub_other" },
        { customerId: "cus_other" },
        { priceId: "price_other" },
        { periodEnd: new Date(0) },
      ]) {
        expect(
          await readBuilderPaidAccess({ client, userId, expected: { ...expected, ...change } }),
        ).toBeNull();
      }
      expect(await readBuilderPaidAccess({ client, userId, expected })).toMatchObject({
        packageKey: "basic",
        revisionId: revision,
      });
      await expect(
        fulfillVerifiedBuilderMonthlyCredits({
          client,
          proof: { ...proof, evidence: { ...proof.evidence, customerId: "cus_other" } },
        }),
      ).rejects.toThrow();
    });
    vi.unstubAllEnvs();
  },
  30000,
);
