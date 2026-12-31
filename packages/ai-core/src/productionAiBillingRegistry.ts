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
  schemaVersion: 1 | 2;
  routes?: Readonly<Record<TextOperation,string|null>>;
  dailyTextBudgetUsdNano?: string;
  disabledModels?: readonly string[];
  invalidModels?: readonly string[];
  changedModels?: readonly string[];
  profiles: readonly ZoeBuildVerifiedAttemptPolicy[];
  priceReviews: readonly ZoeBuildPublishedPriceReview[];
  operationalReviews: readonly ZoeBuildOperationalBillingReview[];
}>;
export const textOperations = ["freePlan","paidPlan","freeEdit","paidEdit","conversation"] as const;
export type TextOperation = typeof textOperations[number];
const routeKey = /^[a-z][a-z0-9_-]{0,31}\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/;

class RegistryFailure extends Error {
  constructor(readonly code:string,message="AI_BILLING_REGISTRY_INVALID") { super(message); }
}
function invalid(): never { throw new RegistryFailure("AI_BILLING_REGISTRY_INVALID"); }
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
/** Price identity stays independent of historical observation dates. */
export function productionPriceVersionId(price: Omit<AiPricingVersion,"id">): string {
  const ordered = categories.map(category => {
    const entries = price.rates.filter(rate => rate.category === category);
    if (entries.length !== 1 || typeof entries[0]!.usdPerMillionTokens !== "string" ||
        !/^(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(entries[0]!.usdPerMillionTokens)) return invalid();
    return [category,entries[0]!.usdPerMillionTokens];
  });
  if ((price.provider!=="openai"&&price.provider!=="deepseek")||!routeKey.test(price.provider+"/"+price.model) || price.currency !== "USD" ||
      (price.provider === "deepseek" && price.rates.some(rate=>rate.category==="cache_write" && Number(rate.usdPerMillionTokens)!==0)) ||
      !iso(price.effectiveFrom) || (price.effectiveUntil !== undefined && (!iso(price.effectiveUntil) || price.effectiveUntil <= price.effectiveFrom)) || price.rates.length !== categories.length) return invalid();
  return "zb-v1-price-" + createHash("sha256").update(JSON.stringify([
    price.provider,price.model,price.currency,price.effectiveFrom,ordered,...(price.effectiveUntil ? [price.effectiveUntil] : []),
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
    const dailyTextBudgetUsdNano=data.dailyTextBudgetUsdNano;
    if(dailyTextBudgetUsdNano!==undefined && (typeof dailyTextBudgetUsdNano!=="string"||
       !/^[1-9]\d{0,17}$/.test(dailyTextBudgetUsdNano)))return invalid();
    const budget=dailyTextBudgetUsdNano===undefined?[]:["dailyTextBudgetUsdNano"];
    if (data.schemaVersion === 1) {
      exactKeys(data,["schemaVersion","profiles","priceReviews","operationalReviews",...budget]);
      return parseModel(data);
    }
    if (data.schemaVersion !== 2) return invalid();
    exactKeys(data,["schemaVersion","routes","models",...budget]);
    const routes = record(data.routes);
    exactKeys(routes,textOperations);
    const models = Object.entries(record(data.models));
    if (models.length < 1 || models.length > 16) return invalid();
    for (const route of Object.values(routes))
      if (route !== null && (typeof route !== "string" || !routeKey.test(route))) return invalid();
    const entries: ProductionAiBillingRegistry[] = [];
    const invalidModels: string[] = [], changedModels:string[]=[];
    for (const [key, entry] of models) {
      if (!routeKey.test(key)) return invalid();
      // An unusable price, incomplete contract or invalid approval is local to
      // its exact key. The offline validator rejects any invalid entry.
      try {
        const model = record(entry);
        exactKeys(model,["profiles","priceReviews","operationalReviews"]);
        entries.push(parseModel(model,key));
      } catch (error) {
        invalidModels.push(key);
        if (error instanceof RegistryFailure && error.code==="AI_BILLING_TERMS_CHANGED") changedModels.push(key);
      }
    }
    return {schemaVersion:2,dailyTextBudgetUsdNano,disabledModels:entries.flatMap(x=>x.disabledModels??[]),
      routes:routes as Record<TextOperation,string|null>, invalidModels, changedModels,
      profiles:entries.flatMap(x=>x.profiles), priceReviews:entries.flatMap(x=>x.priceReviews),
      operationalReviews:entries.flatMap(x=>x.operationalReviews)};
  } catch (error) { if (error instanceof RegistryFailure) throw error; return invalid(); }
}

function parseModel(data:Record<string,unknown>, key?:string):ProductionAiBillingRegistry {
    const legacy = key === undefined;
    const profile = record(only(data.profiles));
    exactKeys(profile,["pricingCatalog","pricingVersionId","conversion","maxCombinedInputTokens","maxOutputTokens","maxBillableOutputTokens","evidence"]);
    const price = record(only(profile.pricingCatalog));
    if (typeof price.provider!=="string" || typeof price.model!=="string" || (price.provider+"/"+price.model) !== (key ?? "openai/gpt-6-luna")) return invalid();
    exactKeys(price,["id","provider","model","currency","effectiveFrom","rates",...(!legacy && price.effectiveUntil !== undefined ? ["effectiveUntil"] : [])]);
    const review = record(only(data.priceReviews));
    const rateKeys=legacy||Object.hasOwn(review,"rates")?["rates"]:[];
    exactKeys(review,["provider","model","sourceUrl","observedAt","initialObservedAt","processingTier","region","longContextStartsAboveInputTokens","maximumModelOutputTokens",...rateKeys]);
    const ops = record(only(data.operationalReviews));
    exactKeys(ops,["provider","model","pricingVersionId","conversionVersionId","reviewedAt","reviewerId","processingTier","processingEndpoint","regionScope",...(Object.hasOwn(ops,"evidenceRefs")?["evidenceRefs"]:[]),...(Object.hasOwn(ops,"verification")?["verification"]:[])]);
    const evidence = record(profile.evidence);
    exactKeys(evidence,["sourceUrl","verifiedAt","verifierId","provider","model","pricingVersionId","inputLimitCoversAllBilledInput","outputLimitCoversReasoningTokens","noOtherBillableFeatures",...(price.provider==="deepseek"?["providerEnforcedInputLimit"]:[])]);
    const conversion = record(profile.conversion);
    exactKeys(conversion,["versionId","creditUnitsPerCredit","creditValueUsdNano","markupNumerator","markupDenominator"]);
    if (Object.values(conversion).some(v=>typeof v!=="string")) return invalid();
    // A historical second rate matrix, if present, must agree. New v2
    // profiles can carry the rates just once, in the immutable catalog.
    if(!legacy&&!Object.hasOwn(review,"rates")&&Array.isArray(price.rates))
      review.rates=Object.fromEntries(price.rates.map(r=>[r.category,r.usdPerMillionTokens]));
    const rates = record(review.rates); exactKeys(rates,categories);
    if (Object.values(rates).some(v=>typeof v!=="string") || !Array.isArray(price.rates)) return invalid();
    for (const rate of price.rates) exactKeys(record(rate),["category","usdPerMillionTokens"]);
    const id = productionPriceVersionId(price as unknown as AiPricingVersion);
    if (price.id !== id || profile.pricingVersionId !== id || evidence.pricingVersionId !== id || ops.pricingVersionId !== id)
      throw new RegistryFailure("AI_BILLING_TERMS_CHANGED");
    if ((legacy && (profile.maxCombinedInputTokens !== 272_000 || profile.maxOutputTokens !== 16_384)) ||
        !Number.isSafeInteger(profile.maxCombinedInputTokens) || Number(profile.maxCombinedInputTokens)<1 || Number(profile.maxCombinedInputTokens)>272_000 ||
        !Number.isSafeInteger(profile.maxOutputTokens) || Number(profile.maxOutputTokens)<1 || Number(profile.maxOutputTokens)>16_384 ||
        profile.maxBillableOutputTokens !== profile.maxOutputTokens ||
        (price.provider==="deepseek" && evidence.providerEnforcedInputLimit !== profile.maxCombinedInputTokens) ||
        [evidence,review,ops].some(x=>x.provider!==price.provider || x.model!==price.model) ||
        evidence.inputLimitCoversAllBilledInput !== true || evidence.outputLimitCoversReasoningTokens !== true || evidence.noOtherBillableFeatures !== true ||
        typeof evidence.sourceUrl !== "string" || typeof evidence.verifierId !== "string" || typeof review.sourceUrl !== "string" ||
        typeof ops.reviewerId!=="string"||!ops.reviewerId.trim()||
        !iso(evidence.verifiedAt) || !iso(review.initialObservedAt) || !iso(review.observedAt) || !iso(ops.reviewedAt) ||
        review.initialObservedAt !== price.effectiveFrom || review.initialObservedAt > review.observedAt ||
        ops.conversionVersionId !== conversion.versionId) return invalid();
    const disabledModels:string[]=[];
    if(Object.hasOwn(ops,"verification")){
      // Never clear a previously recorded financial incident on upgrade.
      const prior=record(ops.verification);
      if(typeof prior.approvalSha256!=="string"||!/^[0-9a-f]{64}$/.test(prior.approvalSha256))return invalid();
      if(prior.outcome!=="verified"&&prior.outcome!=="unavailable")
        disabledModels.push(price.provider+"/"+price.model);
    }
    return {...data,disabledModels,schemaVersion:legacy?1:2} as unknown as ProductionAiBillingRegistry;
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
    const snapshot=parseProductionAiBillingRegistry(readFileSync(fd,"utf8"));
    const disabled=new Set(snapshot.disabledModels);
    for(const ops of snapshot.operationalReviews){
      if(blocked("disabled-"+ops.provider+"-"+ops.model)||
         (ops.verification&&blocked("blocked-"+ops.verification.approvalSha256)))
        disabled.add(ops.provider+"/"+ops.model);
    }
    return {...snapshot,disabledModels:[...disabled]};
  } catch (error) {
    if (error instanceof RegistryFailure) throw error;
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT")
      throw new RegistryFailure("AI_BILLING_PUBLICATION_MISSING","AI_BILLING_MODEL_NOT_REVIEWED");
    return invalid();
  } finally { if (fd !== undefined) closeSync(fd); }
}

/** Presence is sufficient to halt this exact model on every consumer. */
function blocked(name:string){
  try { lstatSync(PRODUCTION_AI_BILLING_DIRECTORY+"/"+name);return true; }
  catch(error){return (error as NodeJS.ErrnoException).code!=="ENOENT";}
}
