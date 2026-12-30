import {publishCreditCatalog,publishCreditReview,publishCreditSales,creditReviewStatus,activeCreditPacks} from "./zoeBuildAiCreditCatalog.server";
import {REUSABLE_CREDIT_REVIEW_FIELDS} from "./zoeBuildAiCreditReviewPolicy";
import { expect, test, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { prisma } from "@zoeskoul/db";
import { ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET as economics } from "@zoeskoul/platform-server/ai-credits/math";
import {
  publishPolicyRevision,
  listPolicyHistory,
} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import { paymentWork } from "../../../../payment/src/security";
import {
  CREDIT_REVIEW_FIELDS,
  parseCreditCatalogPolicy,
  publicCreditPack,
} from "./zoeBuildAiCreditCatalogPolicy";
import {
  creditSalesStatus,
  readCreditCatalogRevision,
  parseCreditSalesPolicy,
} from "./zoeBuildAiCreditCatalog.server";

const provider=vi.hoisted(()=>({retrieve:vi.fn()}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({prices:provider})}));
vi.mock("server-only", () => ({}));

// Use Web's alias resolver for the extracted handler, with only the isolated
// Payments login. Seed historical policy records without exercising provider IO.
test.runIf(process.env.PAYMENT_TEST_DATABASE === "isolated22" && process.env.V22_OFFERS === "1")(
  "reads a published offer, preserves terms, and refuses stale sales authority",
  async () => {
    const db = new URL(process.env.DATABASE_URL!);
    expect([db.host, db.username, db.pathname, db.search]).toEqual([
      "127.0.0.2:5432",
      "zoeskoul_payment",
      "/zoeskoul",
      "",
    ]);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ZOEBUILD_AI_CREDIT_FUNDING_MODE", "live");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_fixture_simulation");
    vi.stubEnv("ZOEBUILD_AI_CREDIT_LIVE_PRODUCT_ID", "prod_fixture");
    try {
      await paymentWork("platform", async () => {
        const actorId = JSON.parse(process.env.V22_FIXTURE!).tenantId;
        const pack = {
          priceId: "price_" + randomBytes(10).toString("hex"),
          amountUsdMinor: 500,
          creditUnits: "500000",
        };
        const configuration = {
          schemaVersion: 1,
          conversionVersionId: economics.conversion.versionId,
          packs: [
            {
              ...pack,
              processorFeeUpperBoundUsdNano: "750000000",
              evidenceRefs: Object.fromEntries(CREDIT_REVIEW_FIELDS.map((k, i) => [k, "fixture-only-" + i])),
            },
          ],
        };
        const publish = (expectedRevisionId: string | null) =>
          publishPolicyRevision(
            { client: prisma, actorId, expectedRevisionId, configuration },
            "builder_credit_topup",
            parseCreditCatalogPolicy,
          );
        const prior = (await readCreditCatalogRevision())?.id ?? null;
        const active = await publish(prior);
        const sales = await creditSalesStatus();
        await publishPolicyRevision(
          {
            client: prisma,
            actorId,
            expectedRevisionId: sales.revision?.id ?? null,
            configuration: { schemaVersion: 1, enabled: true, catalogRevisionId: active.id },
          },
          "builder_credit_sales",
          parseCreditSalesPolicy,
        );
        expect((await creditSalesStatus()).enabled).toBe(true);
        expect((await readCreditCatalogRevision())?.configuration.packs.map(publicCreditPack)).toEqual([
          pack,
        ]);
        await expect(publish(prior)).rejects.toThrow("BUILDER_CAPABILITY_REVISION_CONFLICT");
        const next=await publish(active.id);
        expect((await creditSalesStatus()).enabled).toBe(false);
        const review=await publishCreditReview({actorId,expectedRevisionId:(await creditReviewStatus()).revision?.id??null,
          draft:{fixedFeeUsdNano:"300000000",feeRateBps:400,maximumAmountUsdMinor:10000,
            evidenceRefs:Object.fromEntries(REUSABLE_CREDIT_REVIEW_FIELDS.map((key,i)=>[key,"fixture-evidence-"+i]))}});
        expect(await creditReviewStatus()).toMatchObject({ready:true,revision:{id:review.id}});
        provider.retrieve.mockResolvedValue({id:"price_reviewed_"+pack.priceId,product:{id:"prod_fixture",active:true,livemode:true},
          active:true,livemode:true,currency:"usd",unit_amount:500,type:"one_time",billing_scheme:"per_unit",recurring:null,custom_unit_amount:null});
        const reviewed=await publishCreditCatalog({actorId,expectedRevisionId:next.id,expectedReviewRevisionId:review.id,
          offers:[{...pack,priceId:"price_reviewed_"+pack.priceId}]});
        await publishCreditSales({actorId,expectedRevisionId:(await creditSalesStatus()).revision!.id,expectedCatalogRevisionId:reviewed.id,enabled:true});
        expect(await activeCreditPacks("live")).toEqual([{...pack,priceId:"price_reviewed_"+pack.priceId}]);
        const history = await listPolicyHistory(prisma, "builder_credit_topup", parseCreditCatalogPolicy);
        expect(history.find((row) => row.id === active.id)?.configuration).toEqual(configuration);
      });
    } finally {
      vi.unstubAllEnvs();
    }
  },
  30000,
);
