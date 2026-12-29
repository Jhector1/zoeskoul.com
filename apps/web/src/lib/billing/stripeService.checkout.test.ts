
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";

const ATTEMPT_ID = "4c37ca16-f26d-4f90-8b12-76b1f387f670";

const mocks = vi.hoisted(() => ({
  userFindUnique: vi.fn(),
  userUpdate: vi.fn(),
  subscriptionUpsert: vi.fn(),
  retireEnded: vi.fn(),
  fundFree: vi.fn(),
  customerRetrieve: vi.fn(),
  customerCreate: vi.fn(),
  checkoutList: vi.fn(),
  checkoutCreate: vi.fn(),
  checkoutRetrieve: vi.fn(),
  checkoutExpire: vi.fn(),
  releaseBillingCheckoutReservation: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({reconcileEndedBuilderFunding:mocks.retireEnded,fundBuilderFreeMonth:mocks.fundFree}));
vi.mock("@/lib/billing/billingCheckoutReservation", () => ({
  releaseVerifiedProductCheckout:mocks.releaseBillingCheckoutReservation,
  confirmLearningBillingIdentity:vi.fn(async()=>{}),confirmBuilderBillingIdentity:vi.fn(async()=>{}),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: mocks.userFindUnique,
      update: mocks.userUpdate,
    },
    subscription: {
      upsert: mocks.subscriptionUpsert,
    },
  },
}));
vi.mock("@/lib/billing/reconcileBuilderAiBillingForUser", () => ({
  reconcileBuilderAiBillingForUser: vi.fn(async () => ({
    id: "fg_test",
    active: true,
    changed: true,
  })),
}));

vi.mock("@/lib/stripe", () => ({
  getStripe: () => ({
    customers: {
      retrieve: mocks.customerRetrieve,
      create: mocks.customerCreate,
    },
    checkout: {
      sessions: {
        list: mocks.checkoutList,
        create: mocks.checkoutCreate,
        retrieve: mocks.checkoutRetrieve,
        expire: mocks.checkoutExpire,
      },
    },
  }),
}));

import {
  classifyCheckoutSessionIntent,
  createCheckoutSession,
  expireOpenCheckoutSession,
  findExistingCheckoutSessionForAttempt,
  upsertFromStripeSubscription,
} from "./stripeService";

describe("createCheckoutSession", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_PRICE_MONTHLY_ID = "price_monthly";
    process.env.STRIPE_PRICE_YEARLY_ID = "price_yearly";
    process.env.TRIAL_DAYS = "7";
    process.env.AUTH_URL = "https://zoeskoul.test";

    mocks.userFindUnique.mockResolvedValue({
      email: "student@example.test",
      stripeCustomerId: "cus_1",
    });
    mocks.customerRetrieve.mockResolvedValue({
      id: "cus_1",
      deleted: false,
    });
    mocks.checkoutList.mockResolvedValue({ data: [] });
    mocks.subscriptionUpsert.mockResolvedValue({});
    mocks.releaseBillingCheckoutReservation.mockResolvedValue(true);
    mocks.checkoutCreate.mockResolvedValue({
      id: "cs_test_abc123",
      url: "https://checkout.stripe.test/cs_test_abc123",
    });
  });

  it("refuses a Builder platform price in the learning Checkout", async () => {
    const old = process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
    try {
      process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = "price_builder";
      await expect(createCheckoutSession({
        userId: "user_1", priceId: "price_builder", useTrial: false,
        callbackUrl: "/en/billing", checkoutAttemptId: ATTEMPT_ID,
      })).rejects.toThrow("BILLING_PRODUCT_PRICE_NOT_ALLOWED");
      expect(mocks.checkoutCreate).not.toHaveBeenCalled();
      expect(mocks.customerCreate).not.toHaveBeenCalled();
    } finally {
      if (old === undefined) delete process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
      else process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = old;
    }
  });

  it("uses the per-attempt UUID as Stripe POST idempotency and metadata", async () => {
    const expiresAt = new Date("2026-08-07T04:30:00.000Z");

    await createCheckoutSession({
      userId: "user_1",
      priceId: "price_monthly",
      useTrial: true,
      callbackUrl: "/en/subjects/sql",
      currency: "usd",
      appLocale: "en",
      checkoutAttemptId: ATTEMPT_ID,
      checkoutExpiresAt: expiresAt,
    });

    expect(mocks.checkoutCreate).toHaveBeenCalledTimes(1);
    const [params, requestOptions] = mocks.checkoutCreate.mock.calls[0];

    expect(requestOptions).toEqual({
      idempotencyKey: `zoeskoul-checkout:${ATTEMPT_ID}`,
    });
    expect(params).toMatchObject({
      mode: "subscription",
      customer: "cus_1",
      client_reference_id: "user_1",
      expires_at: Math.floor(expiresAt.getTime() / 1000),
      metadata: {
        userId: "user_1",
        checkoutAttemptId: ATTEMPT_ID,
        useTrial: "true",
      },
      subscription_data: {
        trial_period_days: 7,
        metadata: {
          userId: "user_1",
          priceId: "price_monthly",
          currency: "usd",
          checkoutAttemptId: ATTEMPT_ID,
        },
      },
    });

    expect(params.success_url).toContain(
      `checkout_attempt_id=${ATTEMPT_ID}`,
    );
    expect(params.cancel_url).toContain(
      `checkout_attempt_id=${ATTEMPT_ID}`,
    );
    expect(params.cancel_url).toContain("canceled=1");
  });

  it("applies one server-selected campaign coupon without sending manual-promotion parameters", async () => {
    await createCheckoutSession({ userId: "user_1", priceId: "price_monthly", useTrial: false, callbackUrl: "/en/billing", currency: "usd", appLocale: "en", checkoutAttemptId: ATTEMPT_ID, promotion: { id: "campaign_1", stripeCouponId: "coupon_20", percentOff: 20 } });
    const [params] = mocks.checkoutCreate.mock.calls[0];
    expect(params).toMatchObject({ discounts: [{ coupon: "coupon_20" }], metadata: { promotionCampaignId: "campaign_1", promotionPercentOff: "20" }, subscription_data: { metadata: { promotionCampaignId: "campaign_1", promotionPercentOff: "20" } } });
    expect(params.allow_promotion_codes).toBeUndefined();
  });

  it("preserves manual promotion codes without an automatic campaign", async () => {
    await createCheckoutSession({ userId: "user_1", priceId: "price_monthly", useTrial: false, callbackUrl: "/en/billing", currency: "usd", appLocale: "en", checkoutAttemptId: ATTEMPT_ID, promotion: null });
    const [params] = mocks.checkoutCreate.mock.calls[0];
    expect(params.allow_promotion_codes).toBe(true);
    expect(params.discounts).toBeUndefined();
  });

  it("rejects hinted subscription mapping when the Stripe customer belongs elsewhere", async () => {
    mocks.userFindUnique.mockResolvedValue({id:"user_1",trialUsedAt:null,stripeCustomerId:"cus_owner"});
    const candidate = {id:"sub_foreign",status:"active",customer:"cus_foreign",
      cancel_at_period_end:false,trial_end:null,metadata:{userId:"user_1"},
      items:{data:[{price:{id:"price_monthly"}}]}} as unknown as Stripe.Subscription;
    await expect(upsertFromStripeSubscription(candidate,"user_1")).resolves.toBeNull();
    expect(mocks.subscriptionUpsert).not.toHaveBeenCalled();
    expect(mocks.userUpdate).not.toHaveBeenCalled();
    expect(mocks.releaseBillingCheckoutReservation).not.toHaveBeenCalled();
  });
  it("does not consume a Zoéskoul learning trial for a Builder AI subscription", async () => {
    const previousPrices = process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
    const previousProducts = process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;

    try {
      process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = "price_builder";
      process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS = "prod_builder";

      mocks.userFindUnique.mockResolvedValue({
        id: "user_1",
        trialUsedAt: null,
        stripeCustomerId: "cus_1",
      });

      const remote = {
        id: "sub_builder_trial",
        status: "trialing",
        customer: "cus_1",
        cancel_at_period_end: false,
        trial_end: 1800000000,
        metadata: {
          userId: "user_1",
          billingProduct: "builder_ai",
        },
        items: {
          data: [{
            price: {
              id: "price_builder",
              product: "prod_builder",
            },
            current_period_end: 1800000000,
          }],
        },
      } as unknown as Stripe.Subscription;

      await upsertFromStripeSubscription(remote, "user_1");

      expect(mocks.subscriptionUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            billingProduct: "builder_ai",
          }),
          update: expect.objectContaining({
            billingProduct: "builder_ai",
          }),
        }),
      );

      expect(mocks.userUpdate).not.toHaveBeenCalled();

    } finally {
      if (previousPrices === undefined)
        delete process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
      else
        process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = previousPrices;

      if (previousProducts === undefined)
        delete process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;
      else
        process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS = previousProducts;
    }
  });

  it("activates Free only on verified terminal Builder cancellation, not a schedule or its reversal",async()=>{
    const prices=process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS,products=process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;
    try{
      process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS="price_builder";
      process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS="prod_builder";
      mocks.userFindUnique.mockResolvedValue({id:"user_1",trialUsedAt:null,stripeCustomerId:"cus_1"});
      const remote={id:"sub_builder_cancel",status:"active",customer:"cus_1",cancel_at_period_end:true,trial_end:null,
        metadata:{userId:"user_1",billingProduct:"builder_ai"},items:{data:[{price:{id:"price_builder",product:"prod_builder"},current_period_end:1800000000}]}} as unknown as Stripe.Subscription;
      await upsertFromStripeSubscription(remote,"user_1");
      await upsertFromStripeSubscription({...remote,cancel_at_period_end:false},"user_1");
      expect(mocks.retireEnded).not.toHaveBeenCalled();expect(mocks.fundFree).not.toHaveBeenCalled();
      await upsertFromStripeSubscription({...remote,status:"canceled"},"user_1");
      expect(mocks.subscriptionUpsert).toHaveBeenLastCalledWith(expect.objectContaining({update:expect.objectContaining({status:"canceled",cancelAtPeriodEnd:false})}));
      expect(mocks.retireEnded).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({userId:"user_1"}));
      expect(mocks.fundFree).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({userId:"user_1"}));
      expect(mocks.retireEnded.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.subscriptionUpsert.mock.invocationCallOrder[2]!);
    }finally{
      if(prices===undefined)delete process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;else process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS=prices;
      if(products===undefined)delete process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;else process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS=products;
    }
  });

  it("does not classify an unverified Builder price as a Builder subscription", async () => {
    const previousPrices = process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
    const previousProducts = process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;

    try {
      process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = "price_builder";
      process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS = "prod_builder";

      mocks.userFindUnique.mockResolvedValue({
        id: "user_1",
        trialUsedAt: null,
        stripeCustomerId: "cus_1",
      });

      const remote = {
        id: "sub_unverified_builder",
        status: "trialing",
        customer: "cus_1",
        cancel_at_period_end: false,
        trial_end: 1800000000,
        metadata: { userId: "user_1" },
        items: {
          data: [{
            price: { id: "price_builder" },
            current_period_end: 1800000000,
          }],
        },
      } as unknown as Stripe.Subscription;

      await upsertFromStripeSubscription(remote, "user_1");

      expect(mocks.subscriptionUpsert).toHaveBeenCalledWith(
        expect.objectContaining({
          create: expect.objectContaining({
            billingProduct: null,
          }),
          update: expect.objectContaining({
            billingProduct: null,
          }),
        }),
      );

      expect(mocks.userUpdate).not.toHaveBeenCalled();

    } finally {
      if (previousPrices === undefined)
        delete process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS;
      else
        process.env.ZOEBUILD_AI_STRIPE_PRICE_IDS = previousPrices;

      if (previousProducts === undefined)
        delete process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS;
      else
        process.env.ZOEBUILD_AI_STRIPE_PRODUCT_IDS = previousProducts;
    }
  });

  it("releases the matching durable Checkout reservation when a subscription is reconciled", async () => {
    mocks.userFindUnique.mockResolvedValue({
      id: "user_1",
      trialUsedAt: null,
      stripeCustomerId: "cus_1",
    });

    const saved = await upsertFromStripeSubscription(
      {
        id: "sub_1",
        status: "active",
        customer: "cus_1",
        current_period_end: 1_800_000_000,
        cancel_at_period_end: false,
        trial_end: null,
        metadata: {
          userId: "user_1",
          checkoutAttemptId: ATTEMPT_ID,
        },
        items: {
          data: [
            {
              price: { id: "price_monthly" },
            },
          ],
        },
      } as unknown as Stripe.Subscription,
      "user_1",
    );

    expect(saved).toMatchObject({
      userId: "user_1",
      status: "active",
      subscriptionId: "sub_1",
    });
    expect(mocks.releaseBillingCheckoutReservation).toHaveBeenCalledWith(
      "user_1",
      ATTEMPT_ID,
      "learning",
    );
  });

  it("finds an existing Checkout Session for one exact reserved attempt without creating a customer", async () => {
    mocks.checkoutList.mockResolvedValue({
      data: [
        {
          id: "cs_test_other",
          mode: "subscription",
          status: "open",
          metadata: { checkoutAttemptId: "7f9f8c4d-6a75-4e34-9e2f-6bf07aaf6971" },
        },
        {
          id: "cs_test_existing",
          mode: "subscription",
          status: "open",
          metadata: { checkoutAttemptId: ATTEMPT_ID },
        },
      ],
    });

    const found = await findExistingCheckoutSessionForAttempt({
      userId: "user_1",
      checkoutAttemptId: ATTEMPT_ID,
    });

    expect(found).toMatchObject({ id: "cs_test_existing" });
    expect(mocks.checkoutList).toHaveBeenCalledWith({
      customer: "cus_1",
      limit: 100,
      expand: ["data.line_items"],
    });
    expect(mocks.customerCreate).not.toHaveBeenCalled();
  });

  it("recovers a matching existing Session before issuing another Stripe POST", async () => {
    mocks.checkoutList.mockResolvedValue({
      data: [
        {
          id: "cs_test_existing",
          mode: "subscription",
          status: "open",
          metadata: { checkoutAttemptId: ATTEMPT_ID, useTrial: "false" },
          line_items: { data: [{ price: { id: "price_monthly" } }] },
          url: "https://checkout.stripe.test/cs_test_existing",
        },
      ],
    });

    const out = await createCheckoutSession({
      userId: "user_1",
      priceId: "price_monthly",
      useTrial: false,
      callbackUrl: "/en/subjects/sql",
      currency: "usd",
      appLocale: "en",
      checkoutAttemptId: ATTEMPT_ID,
    });

    expect(out).toEqual({
      id: "cs_test_existing",
      url: "https://checkout.stripe.test/cs_test_existing",
    });
    expect(mocks.checkoutCreate).not.toHaveBeenCalled();
  });

  it("recovers a completed Session with the local success URL when Stripe has no hosted URL", async () => {
    mocks.checkoutList.mockResolvedValue({
      data: [
        {
          id: "cs_test_complete",
          mode: "subscription",
          status: "complete",
          metadata: { checkoutAttemptId: ATTEMPT_ID, useTrial: "false" },
          line_items: { data: [{ price: { id: "price_monthly" } }] },
          url: null,
        },
      ],
    });

    const out = await createCheckoutSession({
      userId: "user_1",
      priceId: "price_monthly",
      useTrial: false,
      callbackUrl: "/en/subjects/sql",
      currency: "usd",
      appLocale: "en",
      checkoutAttemptId: ATTEMPT_ID,
    });

    expect(out.id).toBe("cs_test_complete");
    expect(out.url).toContain("session_id=cs_test_complete");
    expect(mocks.checkoutCreate).not.toHaveBeenCalled();
  });
});


describe("Checkout plan-switch and expiration primitives", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.STRIPE_PRICE_MONTHLY_ID = "price_monthly";
    process.env.STRIPE_PRICE_YEARLY_ID = "price_yearly";
    process.env.TRIAL_DAYS = "7";
    process.env.AUTH_URL = "https://zoeskoul.test";
    mocks.userFindUnique.mockResolvedValue({ id: "user_1", email: "learner@example.test", stripeCustomerId: "cus_1", trialUsedAt: null });
    mocks.customerRetrieve.mockResolvedValue({ id: "cus_1", deleted: false });
    mocks.checkoutList.mockResolvedValue({ data: [] });
    mocks.checkoutCreate.mockResolvedValue({ id: "cs_test_created", url: "https://checkout.stripe.test/created", status: "open", mode: "subscription", metadata: {} });
  });

  it("classifies exact plan/trial intent and detects drift", () => {
    const session = { metadata: { priceId: "price_monthly", useTrial: "false" }, line_items: { data: [] } } as unknown as Stripe.Checkout.Session;
    expect(classifyCheckoutSessionIntent({ session, priceId: "price_monthly", useTrial: false })).toBe("match");
    expect(classifyCheckoutSessionIntent({ session, priceId: "price_yearly", useTrial: false })).toBe("mismatch");
    expect(classifyCheckoutSessionIntent({ session, priceId: "price_monthly", useTrial: true })).toBe("mismatch");
  });

  it("uses expanded line items to classify legacy Sessions", () => {
    const session = { metadata: { useTrial: "false" }, line_items: { data: [{ price: { id: "price_yearly" } }] } } as unknown as Stripe.Checkout.Session;
    expect(classifyCheckoutSessionIntent({ session, priceId: "price_yearly", useTrial: false })).toBe("match");
  });

  it("returns unknown rather than guessing incomplete legacy identity", () => {
    const session = { metadata: {}, line_items: { data: [] } } as unknown as Stripe.Checkout.Session;
    expect(classifyCheckoutSessionIntent({ session, priceId: "price_monthly", useTrial: false })).toBe("unknown");
  });

  it("finds an explicitly expired attempt and expands line items", async () => {
    mocks.checkoutList.mockResolvedValue({ data: [{ id: "cs_test_expired", mode: "subscription", status: "expired", metadata: { checkoutAttemptId: ATTEMPT_ID, useTrial: "false" }, line_items: { data: [{ price: { id: "price_monthly" } }] } }] });
    const found = await findExistingCheckoutSessionForAttempt({ userId: "user_1", checkoutAttemptId: ATTEMPT_ID });
    expect(found?.status).toBe("expired");
    expect(mocks.checkoutList).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_1", expand: ["data.line_items"] }));
  });

  it("accepts a concurrent expiration only when Stripe re-read proves expired", async () => {
    mocks.checkoutExpire.mockRejectedValue(new Error("already changed"));
    mocks.checkoutRetrieve.mockResolvedValue({ id: "cs_test_race", status: "expired" });
    await expect(expireOpenCheckoutSession("cs_test_race")).resolves.toMatchObject({ id: "cs_test_race", status: "expired" });
  });

  it("propagates expiration uncertainty when Stripe still reports open", async () => {
    mocks.checkoutExpire.mockRejectedValue(new Error("network down"));
    mocks.checkoutRetrieve.mockResolvedValue({ id: "cs_test_open", status: "open" });
    await expect(expireOpenCheckoutSession("cs_test_open")).rejects.toThrow("network down");
  });

  it("stores priceId in Checkout metadata", async () => {
    await createCheckoutSession({ userId: "user_1", priceId: "price_yearly", useTrial: false, callbackUrl: "/en/billing", currency: "usd", appLocale: "en", checkoutAttemptId: ATTEMPT_ID });
    const [params] = mocks.checkoutCreate.mock.calls[0];
    expect(params.metadata).toMatchObject({ checkoutAttemptId: ATTEMPT_ID, priceId: "price_yearly", useTrial: "false" });
  });

  it("refuses same-attempt recovery when Stripe intent drifted", async () => {
    mocks.checkoutList.mockResolvedValue({ data: [{ id: "cs_test_wrong", mode: "subscription", status: "open", url: "https://checkout.stripe.test/wrong", metadata: { checkoutAttemptId: ATTEMPT_ID, priceId: "price_yearly", useTrial: "false" }, line_items: { data: [] } }] });
    await expect(createCheckoutSession({ userId: "user_1", priceId: "price_monthly", useTrial: false, callbackUrl: "/en/billing", currency: "usd", appLocale: "en", checkoutAttemptId: ATTEMPT_ID })).rejects.toThrow("Existing Stripe Checkout intent does not match this attempt.");
    expect(mocks.checkoutCreate).not.toHaveBeenCalled();
  });
});
