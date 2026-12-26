import {
  providerNanoUsdToCreditUnits,
  ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET,
  LOCAL_IMAGE_RISK_BUDGET, isLocalImageRiskBudgetPrice,
} from "@zoeskoul/platform-server/ai-credits/math";
import type { MediaGenerationInput } from "./zoeMediaGeneration";
import type { VideoGenerationInput } from "./zoeVideoGenerationInput";
import {IMAGE_BUDGET_MODEL,IMAGE_BUDGET_PREFIX,imageGenerationBudget,VIDEO_BUDGET_MODEL,VIDEO_BUDGET_PREFIX,videoGenerationBudget} from "./mediaGenerationBudget";

/** A price review covers ONE exact generation configuration. Its ceiling must
 * cover every billable input/output (including reference media), not just the
 * advertised output price. A ceiling is never a final settlement amount. */
export type MediaPricingShape = Readonly<{
  provider: "openai"; model: string; kind: "image";
  aspectRatio: MediaGenerationInput["aspectRatio"]; quality: MediaGenerationInput["quality"];
  background: MediaGenerationInput["background"]; hasReference: boolean;
}> | Readonly<{
  provider: "gemini"; model: string; kind: "video";
  aspectRatio: VideoGenerationInput["aspectRatio"]; durationSeconds: VideoGenerationInput["durationSeconds"];
  resolution: VideoGenerationInput["resolution"]; hasReference: boolean;
}>;
export type ReviewedMediaPrice = Readonly<{
  shape: MediaPricingShape;
  pricingVersionId: string;
  /** Immutable rate snapshot used for actual usage, not the reservation ceiling. */
  usageRateVersionId?: string;
  maximumCostUsdNano: string;
  sourceUrl: string;
  verifiedAt: string;
  effectiveUntil?:string;
  verifierId: string;
  allBillableInputsAndOutputsBounded: true;
}>;

// Strict ceiling registry for models with independently reviewed ceilings.
// The canonical image lane has a separate versioned usage-reservation policy.
const REVIEWED_MEDIA_PRICES: readonly ReviewedMediaPrice[] = Object.freeze([]);
export class ReviewedMediaPricingError extends Error {
  constructor(readonly code: string) { super(code); this.name = "ReviewedMediaPricingError"; }
}
const deny = (code: string): never => { throw new ReviewedMediaPricingError(code); };

export function mediaPricingShape(input: MediaGenerationInput, model: string): MediaPricingShape;
export function mediaPricingShape(input: VideoGenerationInput, model: string): MediaPricingShape;
export function mediaPricingShape(input: MediaGenerationInput | VideoGenerationInput, model: string): MediaPricingShape {
  return input.kind === "image" ? {
    provider: "openai", model, kind: "image", aspectRatio: input.aspectRatio,
    quality: input.quality, background: input.background, hasReference: input.referenceAssetId !== undefined,
  } : {
    provider: "gemini", model, kind: "video", aspectRatio: input.aspectRatio,
    durationSeconds: input.durationSeconds, resolution: input.resolution, hasReference: input.referenceAssetId !== undefined,
  };
}
function shapeKey(shape: MediaPricingShape): string {
  if (!shape.model?.trim() || shape.model.length > 128 || typeof shape.hasReference !== "boolean")
    return deny("MEDIA_BILLING_SHAPE_INVALID");
  if (shape.kind === "image" && shape.provider === "openai" &&
      ["1:1", "3:2", "2:3"].includes(shape.aspectRatio) &&
      ["low", "medium", "high"].includes(shape.quality) && ["opaque", "transparent"].includes(shape.background))
    return JSON.stringify([shape.provider,shape.model,shape.kind,shape.aspectRatio,shape.quality,shape.background,shape.hasReference]);
  if (shape.kind === "video" && shape.provider === "gemini" &&
      ["16:9", "9:16"].includes(shape.aspectRatio) && [5,10].includes(shape.durationSeconds) && (shape.resolution === "720p" || shape.resolution === "360p"))
    return JSON.stringify([shape.provider,shape.model,shape.kind,shape.aspectRatio,shape.durationSeconds,shape.resolution,shape.hasReference]);
  return deny("MEDIA_BILLING_SHAPE_INVALID");
}

/** Server-only reviewed pricing composition. Fixture registries are used for
 * tests; runtime composition must use the fixed trusted registry below, not a
 * client quote or a plan capability flag. Independent operation readiness and
 * authorization must still be checked before creating a job or hold. */
export function deriveReviewedMediaQuote(input: Readonly<{
  shape: MediaPricingShape; occurredAt: Date; registry: readonly ReviewedMediaPrice[];
}>) {
  const key = shapeKey(input.shape);
  const matches = input.registry.filter(p => shapeKey(p.shape) === key);
  if (matches.length !== 1) return deny(matches.length ? "MEDIA_BILLING_PRICE_AMBIGUOUS" : "MEDIA_BILLING_PRICE_NOT_REVIEWED");
  const p = matches[0]!;
  // Production media uses a separate reviewed contract and budget. Do not
  // grant an open-ended ceiling to a future entry without explicit validity.
  if (input.registry===REVIEWED_MEDIA_PRICES&&!p.effectiveUntil) return deny("MEDIA_BILLING_PRICE_INVALID");
  const age = input.occurredAt.getTime() - Date.parse(p.verifiedAt);
  if (!Number.isFinite(age) || age < 0 || (p.effectiveUntil!==undefined && !(input.occurredAt.getTime()<Date.parse(p.effectiveUntil)))) return deny("MEDIA_BILLING_PRICE_STALE");
  if (!p.verifierId?.trim() || p.verifierId.length > 160 || !p.pricingVersionId?.trim() ||
      p.pricingVersionId.length > 160 || p.allBillableInputsAndOutputsBounded !== true ||
      typeof p.maximumCostUsdNano !== "string" || !/^[1-9]\d{0,18}$/.test(p.maximumCostUsdNano))
    return deny("MEDIA_BILLING_PRICE_INVALID");
  let source: URL;
  try { source = new URL(p.sourceUrl); } catch { return deny("MEDIA_BILLING_SOURCE_INVALID"); }
  const domains = input.shape.provider === "openai" ? ["openai.com"] : ["google.com", "ai.google.dev"];
  if (source.protocol !== "https:" || source.username || source.password || source.port ||
      !domains.some(d => source.hostname === d || source.hostname.endsWith(`.${d}`))) return deny("MEDIA_BILLING_SOURCE_INVALID");
  const conversion = ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
  const maximumUnits = providerNanoUsdToCreditUnits(p.maximumCostUsdNano, conversion).toString();
  return Object.freeze({pricingVersionId:p.pricingVersionId, maximumUnits, maximumCostUsdNano:p.maximumCostUsdNano, conversion});
}

/** Local risk budget is deliberately not a ReviewedMediaPrice: it makes no
 * assertion that the provider cost is bounded. Owner, DB and funding gates
 * remain in the authenticated media operation. Historical settlement uses the
 * immutable version even if the new-start switch is subsequently disabled. */
export function deriveLocalImageRiskBudgetQuote(shape:MediaPricingShape, occurredAt:Date) {
  if(shape.kind!=="image" || shape.provider!=="openai" || shape.model!==LOCAL_IMAGE_RISK_BUDGET.model ||
    shape.quality!=="medium" || shape.background!=="opaque" || shape.hasReference!==false)
    return deny("MEDIA_BILLING_PRICE_NOT_REVIEWED");
  const index=["1:1","3:2","2:3"].indexOf(shape.aspectRatio);
  if(index<0)return deny("MEDIA_BILLING_PRICE_NOT_REVIEWED");
  const time=occurredAt.getTime();
  if(!Number.isFinite(time)||time<Date.parse(LOCAL_IMAGE_RISK_BUDGET.validFrom)||time>=Date.parse(LOCAL_IMAGE_RISK_BUDGET.validUntil))
    return deny("MEDIA_BILLING_PRICE_STALE");
  const conversion=ZOEBUILD_OWNER_APPROVED_COMMERCIAL_TARGET.conversion;
  const maximumUnits=providerNanoUsdToCreditUnits(LOCAL_IMAGE_RISK_BUDGET.providerBudgetUsdNano,conversion).toString();
  if(maximumUnits!==LOCAL_IMAGE_RISK_BUDGET.maximumUnits)return deny("MEDIA_BILLING_PRICE_INVALID");
  return Object.freeze({pricingVersionId:LOCAL_IMAGE_RISK_BUDGET.priceVersions[index]!,maximumUnits,
    // Compatibility with the existing reservation shape. This is a budget,
    // not a ceiling; settlement recognizes the exact policy version.
    maximumCostUsdNano:LOCAL_IMAGE_RISK_BUDGET.providerBudgetUsdNano,conversion});
}
export function resolveReviewedMediaQuote(shape: MediaPricingShape, occurredAt = new Date()) {
  // The image lane uses a versioned product reservation, not an expiring pilot
  // or an assertion that all provider costs are bounded by a published price.
  return imageGenerationBudget(shape,occurredAt) ?? videoGenerationBudget(shape,occurredAt) ?? deriveReviewedMediaQuote({shape, occurredAt, registry:REVIEWED_MEDIA_PRICES});
}

export const GEMINI_VIDEO_USAGE_RATE_VERSION = "gemini-omni-1.2-flash-2026-12-01";
/** Settlement reviews use the original job time and immutable price version,
 * never a replacement price or a fresh reservation. Keep historical reviews
 * available until every bound reservation is resolved. */
export function deriveReviewedVideoSettlementQuote(input: Readonly<{
  pricingVersionId:string; model:string; aspectRatio:string|null; durationSeconds:number|null; resolution:string|null;
  createdAt:Date; registry:readonly ReviewedMediaPrice[];
}>) {
  const matches=input.registry.filter(p=>p.pricingVersionId===input.pricingVersionId);
  if(matches.length!==1)return deny("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");
  const p=matches[0]!;
  if(p.usageRateVersionId!==GEMINI_VIDEO_USAGE_RATE_VERSION || p.shape.kind!=="video" ||
    p.shape.provider!=="gemini" || p.shape.model!==input.model || p.shape.aspectRatio!==input.aspectRatio ||
    p.shape.durationSeconds!==input.durationSeconds || p.shape.resolution!==input.resolution)
    return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
  // Only the original reviewed version is relevant, even after a new price is published.
  return deriveReviewedMediaQuote({shape:p.shape,occurredAt:input.createdAt,registry:[p]});
}
export function resolveReviewedVideoSettlementQuote(input:Omit<Parameters<typeof deriveReviewedVideoSettlementQuote>[0],"registry">) {
  if(input.pricingVersionId.startsWith(VIDEO_BUDGET_PREFIX)){
    const {aspectRatio,durationSeconds,resolution}=input;
    if((aspectRatio!=="16:9"&&aspectRatio!=="9:16")||(durationSeconds!==5&&durationSeconds!==10)||(resolution!=="360p"&&resolution!=="720p"))return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
    const quote=videoGenerationBudget({kind:"video",provider:"gemini",model:input.model,aspectRatio,durationSeconds,resolution,hasReference:input.pricingVersionId.endsWith(":reference")},input.createdAt);
    if(!quote||quote.pricingVersionId!==input.pricingVersionId)return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
    return quote;
  }
  return deriveReviewedVideoSettlementQuote({...input,registry:REVIEWED_MEDIA_PRICES});
}

export const OPENAI_IMAGE_USAGE_RATE_VERSION = "gpt-image-2.5-flare-2026-12-01";
/** Resolve exactly the original reviewed request shape and immutable price. */
export function deriveReviewedImageSettlementQuote(input: Readonly<{
  pricingVersionId:string; shape:MediaPricingShape; createdAt:Date; registry:readonly ReviewedMediaPrice[];
}>) {
  const matches=input.registry.filter(p=>p.pricingVersionId===input.pricingVersionId);
  if(matches.length!==1)return deny("MEDIA_BILLING_SETTLEMENT_PRICE_NOT_REVIEWED");
  const p=matches[0]!;
  if(p.usageRateVersionId!==OPENAI_IMAGE_USAGE_RATE_VERSION || p.shape.kind!=="image" || input.shape.kind!=="image" ||
    shapeKey(p.shape)!==shapeKey(input.shape))return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
  return deriveReviewedMediaQuote({shape:p.shape,occurredAt:input.createdAt,registry:[p]});
}
export function resolveReviewedImageSettlementQuote(input:Omit<Parameters<typeof deriveReviewedImageSettlementQuote>[0],"registry">) {
  if(input.pricingVersionId.startsWith(IMAGE_BUDGET_PREFIX)){
    const quote=imageGenerationBudget(input.shape,input.createdAt);
    if(!quote||quote.pricingVersionId!==input.pricingVersionId)return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
    return quote;
  }
  if(isLocalImageRiskBudgetPrice(input.pricingVersionId)) {
    const quote=deriveLocalImageRiskBudgetQuote(input.shape,input.createdAt);
    if(quote.pricingVersionId!==input.pricingVersionId)return deny("MEDIA_BILLING_SETTLEMENT_PRICE_MISMATCH");
    return quote;
  }
  return deriveReviewedImageSettlementQuote({...input,registry:REVIEWED_MEDIA_PRICES});
}

/** Capability evidence is only a routing hint: one current reviewed shape for
 * this exact model must have a matching settlement-rate review. Dispatch still
 * checks the actual shape, funding, and reservation independently. */
export function hasReviewedMediaPrice(kind:"image"|"video",model:string,occurredAt=new Date(),registry:readonly ReviewedMediaPrice[]=REVIEWED_MEDIA_PRICES):boolean {
  if(registry===REVIEWED_MEDIA_PRICES&&kind==="image"&&model===IMAGE_BUDGET_MODEL&&
    imageGenerationBudget({kind:"image",provider:"openai",model,aspectRatio:"1:1",quality:"medium",background:"opaque",hasReference:false},occurredAt))return true;
  if(registry===REVIEWED_MEDIA_PRICES&&kind==="video"&&model===VIDEO_BUDGET_MODEL&&videoGenerationBudget({kind:"video",provider:"gemini",model,aspectRatio:"16:9",durationSeconds:5,resolution:"360p",hasReference:false},occurredAt))return true;
  const rate=kind==="image"?OPENAI_IMAGE_USAGE_RATE_VERSION:GEMINI_VIDEO_USAGE_RATE_VERSION;
  return registry.some(review=>{
    if(review.shape.kind!==kind||review.shape.model!==model||review.usageRateVersionId!==rate)return false;
    if(registry.filter(p=>p.pricingVersionId===review.pricingVersionId).length!==1)return false;
    try{deriveReviewedMediaQuote({shape:review.shape,occurredAt,registry});return true;}
    catch(error){if(error instanceof ReviewedMediaPricingError)return false;throw error;}
  });
}
