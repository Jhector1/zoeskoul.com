import { requirePlatformPriceForProduct, type PlatformPriceRecord } from "./productCatalog";
import { positiveInteger, ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET } from "../ai-credits/creditMath";

export type ProviderRecurringPrice = Readonly<{
  id: string;
  active: boolean;
  currency: string;
  unit_amount: number | null;
  recurring: Readonly<{ interval: string; interval_count: number }> | null;
  nickname: string | null;
}>;

export type PublicPlatformBillingPlan = Readonly<{
  priceId: string;
  label: string;
  interval: string;
  intervalCount: number;
  currency: string;
  unitAmountMinor: number;
}>;

/** Server-authorized, active recurring price. No browser-controlled price selection. */
export function projectBuilderBillingPlan(
  catalog: readonly PlatformPriceRecord[],
  price: ProviderRecurringPrice,
): PublicPlatformBillingPlan {
  requirePlatformPriceForProduct({catalog, product: "builder_ai", priceId: price.id});
  if (!price.active || !price.recurring || typeof price.unit_amount !== "number" || !Number.isSafeInteger(price.unit_amount) ||
      (price.unit_amount ?? -1) < 0 || price.recurring.interval_count < 1 ||
      !Number.isInteger(price.recurring.interval_count) || !/^[a-z]{3}$/.test(price.currency)) {
    throw new Error("BILLING_PROVIDER_PRICE_INVALID");
  }
  return {
    priceId: price.id,
    label: price.nickname?.trim().slice(0, 100) || "Builder AI subscription",
    interval: price.recurring.interval,
    intervalCount: price.recurring.interval_count,
    currency: price.currency,
    unitAmountMinor: price.unit_amount!,
  };
}

/** A proposed package is not a saleable entitlement. Publishing the package
 * must additionally verify the provider product, credit fulfillment, and
 * resource/feature enforcement. This policy reuses the existing price catalog;
 * it does not introduce a second checkout allowlist. */
export const BUILDER_PACKAGE_KEYS = ["basic", "intermediate", "advanced"] as const;
export type BuilderPackageKey = typeof BUILDER_PACKAGE_KEYS[number];
export const BUILDER_PACKAGE_LABELS: Readonly<Record<BuilderPackageKey, string>> = Object.freeze({
  basic: "Basic", intermediate: "Intermediate", advanced: "Advanced",
});
export type BuilderPackageDraft = Readonly<{
  key: BuilderPackageKey;
  priceId: string;
  /** Customer-facing whole credits, not internal ledger units. */
  monthlyCredits: string;
  /** Native binary storage only; never mislabel as complete project storage. */
  nativeStorageBytes: string;
}>;
export type ReviewedBuilderPackage = PublicPlatformBillingPlan & Readonly<{
  key: BuilderPackageKey;
  monthlyCredits: string;
  monthlyCreditUnits: string;
  nativeStorageBytes: string;
  features: readonly string[];
  state: "draft";
}>;

/** Validate a complete, explicitly configured three-package draft against
 * already provider-verified prices. No values are inferred from nicknames,
 * browser inputs, Stripe amounts, or hardcoded commercial defaults. */
export function reviewBuilderPackageDrafts(input: Readonly<{
  catalog: readonly PlatformPriceRecord[];
  verifiedPrices: readonly ProviderRecurringPrice[];
  drafts: readonly BuilderPackageDraft[];
}>): readonly ReviewedBuilderPackage[] {
  if (input.drafts.length !== BUILDER_PACKAGE_KEYS.length ||
      new Set(input.drafts.map(d => d.key)).size !== BUILDER_PACKAGE_KEYS.length ||
      new Set(input.drafts.map(d => d.priceId)).size !== BUILDER_PACKAGE_KEYS.length ||
      new Set(input.verifiedPrices.map(p => p.id)).size !== input.verifiedPrices.length) {
    throw Error("BUILDER_PACKAGE_CATALOG_INVALID");
  }
  const factor = positiveInteger(ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion.creditUnitsPerCredit, "UNITS_PER_CREDIT");
  let previousCredits = 0n;
  let previousStorage = 0n;
  let previousPrice = 0;
  let currency: string | undefined;
  return Object.freeze(BUILDER_PACKAGE_KEYS.map(key => {
    const draft = input.drafts.find(d => d.key === key);
    const providerPrice = draft && input.verifiedPrices.find(p => p.id === draft.priceId);
    if (!draft || !providerPrice) throw Error("BUILDER_PACKAGE_PRICE_UNVERIFIED");
    const price = projectBuilderBillingPlan(input.catalog, providerPrice);
    // Monthly-only in V1: annual invoices need a separate monthly allocation schedule.
    if (price.interval !== "month" || price.intervalCount !== 1 || price.unitAmountMinor <= 0) {
      throw Error("BUILDER_PACKAGE_MONTHLY_PRICE_REQUIRED");
    }
    if ((currency && currency !== price.currency) || price.unitAmountMinor <= previousPrice) {
      throw Error("BUILDER_PACKAGE_PRICES_NOT_COMPARABLE");
    }
    currency = price.currency;
    previousPrice = price.unitAmountMinor;
    if (typeof draft.monthlyCredits !== "string" || typeof draft.nativeStorageBytes !== "string") {
      throw Error("BUILDER_PACKAGE_QUANTITY_INVALID");
    }
    const credits = positiveInteger(draft.monthlyCredits, "MONTHLY_CREDITS");
    const creditUnits = positiveInteger((credits * factor).toString(), "MONTHLY_CREDIT_UNITS");
    const storage = positiveInteger(draft.nativeStorageBytes, "NATIVE_STORAGE_BYTES");
    if (credits <= previousCredits || storage <= previousStorage) throw Error("BUILDER_PACKAGE_ALLOWANCES_NOT_ASCENDING");
    previousCredits = credits;
    previousStorage = storage;
    return Object.freeze({
      ...price, key, label: BUILDER_PACKAGE_LABELS[key],
      monthlyCredits: credits.toString(), monthlyCreditUnits: creditUnits.toString(),
      nativeStorageBytes: storage.toString(), features: BUILDER_PACKAGE_FEATURES[key], state: "draft" as const,
    });
  }));
}

/** Strict request boundary shared by Admin and future catalog publication. */
export function parseBuilderPackageDrafts(value: unknown): readonly BuilderPackageDraft[] {
  if (!Array.isArray(value) || value.length !== BUILDER_PACKAGE_KEYS.length) throw Error("BUILDER_PACKAGE_CATALOG_INVALID");
  return value.map(item => {
    if (!item || typeof item !== "object" || Array.isArray(item) ||
        Object.keys(item).sort().join(",") !== "key,monthlyCredits,nativeStorageBytes,priceId" ||
        !BUILDER_PACKAGE_KEYS.includes(item.key) || typeof item.priceId !== "string" ||
        !/^price_[A-Za-z0-9_]{1,150}$/.test(item.priceId) ||
        typeof item.monthlyCredits !== "string" || !/^[1-9][0-9]{0,18}$/.test(item.monthlyCredits) ||
        typeof item.nativeStorageBytes !== "string" || !/^[1-9][0-9]{0,18}$/.test(item.nativeStorageBytes)) {
      throw Error("BUILDER_PACKAGE_CATALOG_INVALID");
    }
    return {key:item.key,priceId:item.priceId,monthlyCredits:item.monthlyCredits,nativeStorageBytes:item.nativeStorageBytes};
  });
}

/** Proposed capabilities, not authorization. Runtime feature gates will use
 * these keys after publication/fulfillment acceptance. */
export const BUILDER_PACKAGE_FEATURES = Object.freeze({
  basic: Object.freeze(["website", "image", "publish", "custom_domain"] as const),
  intermediate: Object.freeze(["website", "image", "publish", "custom_domain", "video", "full_stack", "database"] as const),
  advanced: Object.freeze(["website", "image", "publish", "custom_domain", "video", "full_stack", "database", "team", "advanced_deploy"] as const),
});

type Binding=Readonly<{priceId:string;revisionId:string;packageKey:string}>;
export type LiveBuilderPrice=Readonly<{id:string;active:boolean;livemode:boolean;currency:string;unit_amount:number|null;
  lookup_key?:string|null;metadata?:Readonly<Record<string,string>>|null;type:string;billing_scheme:string;
  recurring:Readonly<{interval:string;interval_count:number;usage_type:string}>|null}>;
const deny=():never=>{throw Error("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");};
/** All three packages must agree, not just the price requested by the browser.
 * readReviewedBuilderCatalog has already verified the snapshot digest. The
 * provider adapter independently verifies each Stripe product allowlist entry. */
export function assertLiveBuilderCatalog(input:Readonly<{revisionId:string;plans:readonly ReviewedBuilderPackage[];
  bindings:readonly Binding[];prices:readonly LiveBuilderPrice[]}>):void {
  const {revisionId,plans,bindings,prices}=input;
  if(!/^[a-f0-9]{64}$/.test(revisionId)||plans.length!==3||bindings.length!==3||prices.length!==3||
    new Set(plans.map(p=>p.key)).size!==3||new Set(plans.map(p=>p.priceId)).size!==3||
    !["basic","intermediate","advanced"].every(k=>plans.some(p=>p.key===k)))deny();
  for(const plan of plans){
    const matches=bindings.filter(b=>b.priceId===plan.priceId);
    const provider=prices.filter(p=>p.id===plan.priceId);
    if(matches.length!==1||matches[0]?.revisionId!==revisionId||matches[0]?.packageKey!==plan.key||provider.length!==1)deny();
    const price=provider[0]!;
    if(price.lookup_key?.startsWith("zoebuild_v1_test_draft_")||price.metadata?.zoebuild_release==="v1-test-draft")deny();
    if(price.active!==true||price.livemode!==true||price.type!=="recurring"||price.billing_scheme!=="per_unit"||
      price.recurring?.usage_type!=="licensed"||price.recurring.interval!=="month"||price.recurring.interval_count!==1||
      plan.interval!=="month"||plan.intervalCount!==1||plan.currency!=="usd"||plan.currency!==price.currency||
      !Number.isSafeInteger(plan.unitAmountMinor)||plan.unitAmountMinor<=0||price.unit_amount!==plan.unitAmountMinor)deny();
  }
}
