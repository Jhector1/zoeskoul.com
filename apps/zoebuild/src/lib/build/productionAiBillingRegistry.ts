import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import type { AiPricingVersion } from "@zoeskoul/ai-json";
import type { ZoeBuildVerifiedAttemptPolicy } from "./verifiedAiCreditReservationPolicy";
import type { ZoeBuildOperationalBillingReview } from "./productionAiBillingReadiness";
import type { ZoeBuildPublishedPriceReview } from "./publishedModelPriceReviews";

/** One root-controlled publication, mounted read-only into every consumer.
 * No env path override, browser values, compiled production fallback, network
 * discovery or automatic attestation. All admission validators still run. */
export const PRODUCTION_AI_BILLING_DIRECTORY = "/run/zoebuild-billing-approval";
const MAX_BYTES = 64 * 1024;
const categories = ["input", "cached_input", "cache_write", "output"] as const;
export type ProductionAiBillingRegistry = Readonly<{
  schemaVersion: 1;
  profiles: readonly ZoeBuildVerifiedAttemptPolicy[];
  priceReviews: readonly ZoeBuildPublishedPriceReview[];
  operationalReviews: readonly ZoeBuildOperationalBillingReview[];
}>;
function invalid(): never { throw Error("AI_BILLING_REGISTRY_INVALID"); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return invalid();
  return value as Record<string, unknown>;
}
function only(value: unknown): unknown {
  if (!Array.isArray(value) || value.length !== 1) return invalid();
  return value[0];
}
function exactKeys(value: Record<string,unknown>, keys: readonly string[]) {
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value,key))) invalid();
}
function iso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
/** Identity of immutable economic terms, NOT the renewable review dates. */
export function productionPriceVersionId(price: Omit<AiPricingVersion,"id">): string {
  const ordered = categories.map(category => {
    const entries = price.rates.filter(rate => rate.category === category);
    if (entries.length !== 1 || typeof entries[0]!.usdPerMillionTokens !== "string" ||
        !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(entries[0]!.usdPerMillionTokens)) return invalid();
    return [category,entries[0]!.usdPerMillionTokens];
  });
  if (price.provider !== "openai" || price.model !== "gpt-6-luna" || price.currency !== "USD" ||
      !iso(price.effectiveFrom) || price.effectiveUntil !== undefined || price.rates.length !== categories.length) return invalid();
  return "zb-v1-price-" + createHash("sha256").update(JSON.stringify([
    price.provider,price.model,price.currency,price.effectiveFrom,ordered,
  ])).digest("hex");
}
/** Parsing validates the immutable shape. Current timestamps, independent rate
 * matching, conversion and operational approvals are validated by the existing
 * resolver for each new attempt. Structural reads do not gate worker recovery
 * on evidence freshness. Pure parsing is also used by offline operator tests. */
export function parseProductionAiBillingRegistry(raw: string): ProductionAiBillingRegistry {
  if (Buffer.byteLength(raw,"utf8") > MAX_BYTES) return invalid();
  try {
    const data = record(JSON.parse(raw));
    exactKeys(data,["schemaVersion","profiles","priceReviews","operationalReviews"]);
    if (data.schemaVersion !== 1) return invalid();
    const profile = record(only(data.profiles));
    exactKeys(profile,["pricingCatalog","pricingVersionId","conversion","maxCombinedInputTokens","maxOutputTokens","maxBillableOutputTokens","evidence"]);
    const price = record(only(profile.pricingCatalog));
    exactKeys(price,["id","provider","model","currency","effectiveFrom","rates"]);
    const review = record(only(data.priceReviews));
    exactKeys(review,["provider","model","sourceUrl","observedAt","initialObservedAt","processingTier","region","longContextStartsAboveInputTokens","maximumModelOutputTokens","rates"]);
    const ops = record(only(data.operationalReviews));
    exactKeys(ops,["provider","model","pricingVersionId","conversionVersionId","reviewedAt","reviewerId","processingTier","processingEndpoint","regionScope","evidenceRefs"]);
    const evidence = record(profile.evidence);
    exactKeys(evidence,["sourceUrl","verifiedAt","verifierId","provider","model","pricingVersionId","inputLimitCoversAllBilledInput","outputLimitCoversReasoningTokens","noOtherBillableFeatures"]);
    const conversion = record(profile.conversion);
    exactKeys(conversion,["versionId","creditUnitsPerCredit","creditValueUsdNano","markupNumerator","markupDenominator"]);
    if (Object.values(conversion).some(v=>typeof v!=="string")) return invalid();
    const rates = record(review.rates); exactKeys(rates,categories);
    if (Object.values(rates).some(v=>typeof v!=="string") || !Array.isArray(price.rates)) return invalid();
    for (const rate of price.rates) exactKeys(record(rate),["category","usdPerMillionTokens"]);
    const id = productionPriceVersionId(price as unknown as AiPricingVersion);
    if (price.id !== id || profile.pricingVersionId !== id || evidence.pricingVersionId !== id || ops.pricingVersionId !== id ||
        profile.maxCombinedInputTokens !== 272_000 || profile.maxOutputTokens !== 16_384 || profile.maxBillableOutputTokens !== 16_384 ||
        evidence.provider !== "openai" || evidence.model !== "gpt-6-luna" || review.provider !== "openai" || review.model !== "gpt-6-luna" || ops.provider !== "openai" || ops.model !== "gpt-6-luna" ||
        evidence.inputLimitCoversAllBilledInput !== true || evidence.outputLimitCoversReasoningTokens !== true || evidence.noOtherBillableFeatures !== true ||
        typeof evidence.sourceUrl !== "string" || typeof evidence.verifierId !== "string" || typeof review.sourceUrl !== "string" ||
        !iso(evidence.verifiedAt) || !iso(review.initialObservedAt) || !iso(review.observedAt) || !iso(ops.reviewedAt) ||
        review.initialObservedAt !== price.effectiveFrom || review.initialObservedAt > review.observedAt ||
        ops.conversionVersionId !== conversion.versionId) return invalid();
    return data as unknown as ProductionAiBillingRegistry;
  } catch { return invalid(); }
}
/** Only the operator can replace this regular file. The directory bind (not
 * a file bind) makes atomic rename visible without recreating containers. */
export function readProductionAiBillingRegistry(): ProductionAiBillingRegistry {
  let fd: number | undefined;
  try {
    const dir = lstatSync(PRODUCTION_AI_BILLING_DIRECTORY);
    if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o022) !== 0) return invalid();
    fd = openSync(`${PRODUCTION_AI_BILLING_DIRECTORY}/current.json`,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st = fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o022) !== 0 || st.size < 1 || st.size > MAX_BYTES) return invalid();
    return parseProductionAiBillingRegistry(readFileSync(fd,"utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") throw Error("AI_BILLING_MODEL_NOT_REVIEWED");
    return invalid();
  } finally { if (fd !== undefined) closeSync(fd); }
}
