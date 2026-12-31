import { generationReservationKey, meteredFundingIdentityMatches, type MeteredFundingScope } from "./generationFundingIdentity";
import type { PrismaClient } from "@zoeskoul/db";
import { createHash, randomUUID } from "node:crypto";
import {
  priceAiJsonUsage,
  AiJsonIncompleteResponseError,
  AiJsonResponseRejectedError,
  AiJsonOpenAiStreamError,
  AiJsonInputEnvelopeError,
  AiJsonInputCountError,
  assertOpenAi30mCacheBilling,
  boundedAiJsonOutputTokens,
  assertAiJsonInputEnvelope,
  type AiJsonRequest,
  type AiJsonTextResult,
  type AiJsonTransport,
  type AiJsonUsage,
  type AiPricingVersion,
} from "@zoeskoul/ai-json";
import {
  reserveAiCredits,
  settleAiCredits,
} from "@zoeskoul/platform-server/ai-credits/ledger";
import type { AiCreditConversion } from "@zoeskoul/platform-server/ai-credits/math";
import { recordUncertainAiCreditCharge } from "@zoeskoul/platform-server/ai-credits/reconciliation";
import type { AiCreditResultJournal } from "./aiCreditResultJournal";
import type { AiCreditJournalResult } from "./aiCreditResultCrypto";
import { ZOE_EDIT_REQUEST_MAX_BYTES } from "./zoeSourceEditLimits";
import { bindAiCreditProviderRequest, captureAiCreditProviderResponse,
  recordAiCreditPricedProviderReceipt }
  from "@zoeskoul/platform-server/ai-credits/provider-request";

/**
 * E16C4A: server-only metered dispatch primitive.
 * Do NOT expose this configuration through browser input or AI output.
 * Live route wiring requires verified provider rates and hard output budgets.
 */
export type MeteredAiJsonExecution = Readonly<{
  transport: AiJsonTransport;
  request: AiJsonRequest;
  client: PrismaClient;
  userId: string;
  idempotencyKey: string;
  pricingCatalog: readonly AiPricingVersion[];
  pricingVersionId: string;
  conversion: AiCreditConversion;
  maximumUnits: string;
  /** Internal funding scope, never browser-controlled. */
  fundingScope?: MeteredFundingScope;
  agentStepOperationKey?: string;
  /** Server execution admission boundary, after count and before any new wallet hold. */
  beforeReserve?: () => Promise<void>;
  /** Server-only presentation sink, excluded from the counted and hashed request. */
  onCommentaryMessage?: AiJsonRequest["onCommentaryMessage"];
  /** Only provider-designated public summaries; never raw/private reasoning. */
  onReasoningSummaryDelta?: AiJsonRequest["onReasoningSummaryDelta"];
  /** Server-reviewed ceiling on the SAME provider request input tokens. */
  maxCombinedInputTokens: number;
  providerEnforcedInputLimit?: number;
  checkTextAuthorization?: import("@zoeskoul/platform-server/ai-credits/ledger").CheckTextAuthorization;
  /** Must equal the provider-enforced max_output_tokens, including reasoning. */
  maxBillableOutputTokens: number;
  occurredAt?: Date;
  /** Required by route-level paid execution; optional only for legacy unit consumers.
   * Every production required-mode call supplies the canonical durable journal. */
  resultJournal?: AiCreditResultJournal;
}>;

export class MeteredAiJsonError extends Error {
  constructor(readonly code: string, options?: ErrorOptions) {
    super(code, options);
    this.name = "MeteredAiJsonError";
  }
}

/** Only an authenticated count-only failure is eligible for same-ordinal recovery.
 * Never advance the model ordinal or replay an ambiguous paid dispatch. */
export function recoverableMeteredInputCount(error: unknown): boolean {
  return error instanceof MeteredAiJsonError && error.code === "AI_METERING_INPUT_COUNT_FAILED" &&
    error.cause instanceof AiJsonInputCountError && error.cause.retryable;
}

/** Server-authenticated correction eligibility; unknown charge outcomes and
 * refusals are terminal. The next ordinal is a new metered step, not a retry. */
export function recoverableMeteredAgentStep(error: unknown): "OUTPUT_LIMIT" | "RESPONSE_ENVELOPE" | null {
  if (!(error instanceof MeteredAiJsonError)) return null;
  if (error.code === "AI_METERING_INCOMPLETE_SETTLED" &&
      error.cause instanceof AiJsonIncompleteResponseError &&
      error.cause.incompleteReason === "max_output_tokens") return "OUTPUT_LIMIT";
  if (error.code === "AI_METERING_RESPONSE_REJECTED_SETTLED" &&
      error.cause instanceof AiJsonResponseRejectedError &&
      (error.cause.rejectionReason === "ambiguous_output" || error.cause.rejectionReason === "inconsistent_output"))
    return "RESPONSE_ENVELOPE";
  return null;
}

/** Fixed platform text/schema PAYLOAD byte cap. NOT a billable-token upper bound.
 * A reviewed per-model tokenizer/guarantee is still required for live charges.
 */
export const MAX_METERED_TEXT_PAYLOAD_UTF8_BYTES = 64 * 1024;
/** Agent steps may contain the existing workspace source envelope. The actual
 * provider count and reviewed input/output token bounds still authorize spend.
 * Keep short chat/intent/planning on their reviewed existing envelope. */
export const MAX_METERED_AGENT_CONTEXT_PAYLOAD_UTF8_BYTES = ZOE_EDIT_REQUEST_MAX_BYTES;
export const meteredTextPayloadBudget = (agentStep:boolean) => agentStep
  ? MAX_METERED_AGENT_CONTEXT_PAYLOAD_UTF8_BYTES : MAX_METERED_TEXT_PAYLOAD_UTF8_BYTES;

/** Global Standard price review ONLY. Regional/FedRAMP/custom hosts may cost more. */
export const METERED_OPENAI_GLOBAL_ENDPOINT = "https://api.openai.com/v1";

const PROVIDERS = ["openai", "gemini", "claude", "deepseek"] as const;
function supportedProvider(value: string): AiJsonUsage["provider"] {
  if (!PROVIDERS.some((id) => id === value)) {
    throw new MeteredAiJsonError("AI_METERING_PROVIDER_UNSUPPORTED");
  }
  return value as AiJsonUsage["provider"];
}
function required(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 160) {
    throw new MeteredAiJsonError(`AI_METERING_INVALID_${label}`);
  }
  return trimmed;
}

/**
 * Do not return a generated result until the actual provider usage is
 * deterministically priced AND the existing wallet reservation is settled.
 * Missing usage, provider failure or settlement failure deliberately retains
 * the reservation for separate reconciliation; never assume a free request.
 */
export async function executeMeteredAiJsonRequest(
  input: MeteredAiJsonExecution,
): Promise<AiJsonTextResult> {
  const userId = required(input.userId, "USER");
  const idempotencyKey = required(input.idempotencyKey, "KEY");
  if (!meteredFundingIdentityMatches(idempotencyKey, input.fundingScope))
    throw new MeteredAiJsonError("AI_METERING_FUNDING_SCOPE_MISMATCH");
  const pricingVersionId = required(input.pricingVersionId, "PRICING_VERSION");
  const provider = supportedProvider(input.transport.providerId);
  const model = required(input.transport.model, "MODEL");
  if(input.fundingScope==="free_chat"&&(provider!=="openai"||model!=="gpt-6-luna"))
    throw new MeteredAiJsonError("AI_METERING_FREE_MODEL_REQUIRED");
  // The API max_output_tokens covers both visible and reasoning output.
  // A separately declared larger billable ceiling cannot be enforced by this
  // transport. Refuse it before any wallet reservation or provider call.
  const enforcedOutputLimit = boundedAiJsonOutputTokens(input.request);
  if (enforcedOutputLimit === undefined) {
    throw new MeteredAiJsonError("AI_METERING_OUTPUT_LIMIT_REQUIRED");
  }
  if (!Number.isSafeInteger(input.maxBillableOutputTokens) ||
      input.maxBillableOutputTokens !== enforcedOutputLimit) {
    throw new MeteredAiJsonError("AI_METERING_BILLABLE_OUTPUT_CAP_UNVERIFIED");
  }
  const now = input.occurredAt ?? new Date();
  if (!Number.isFinite(now.getTime())) {
    throw new MeteredAiJsonError("AI_METERING_INVALID_TIME");
  }
  if (input.request.media?.length) {
    // E16C2 does not price images/audio/video or multimodal tool fees.
    throw new MeteredAiJsonError("AI_METERING_MULTIMODAL_NOT_PRICED");
  }
  // Validate the COMPLETE caller-controlled text + JSON schema immediately before
  // wallet reservation. This guard rejects oversized/invalid payloads; it does
  // NOT authorize credit spending based on bytes or predict provider token fees.
  assertAiJsonInputEnvelope(input.request, meteredTextPayloadBudget(input.agentStepOperationKey!==undefined));
  // Snapshot the exact checked text/schema synchronously, so another callback
  // cannot enlarge/change it while the asynchronous wallet lock is held.
  // Deliberately do not forward unrecognized fields or unpriced media.
  const baseRequest: AiJsonRequest = {
    // Force Standard pricing at the authoritative server boundary. Never
    // inherit Project-level Fast/Flex/Ultrafast defaults or client tier hints.
    serviceTier: "default",
    system: input.request.system,
    user: input.request.user,
    schemaName: input.request.schemaName,
    maxOutputTokens: input.request.maxOutputTokens,
    ...(input.request.responseJsonSchema === undefined ? {} : {
      responseJsonSchema: JSON.parse(JSON.stringify(input.request.responseJsonSchema)) as NonNullable<AiJsonRequest["responseJsonSchema"]>,
    }),
  };
  const fingerprint=(request:AiJsonRequest)=>createHash("sha256")
    .update(JSON.stringify({provider,model,request})).digest("hex");
  let requestToDispatch=baseRequest;
  let priorKey:string|undefined;
  if(input.agentStepOperationKey!==undefined){
    const operation=input.agentStepOperationKey;
    if(input.fundingScope==="free_chat" || !/^zb:edit:[A-Za-z0-9_-]{1,48}:[0-9a-f-]{36}:edit:step:(0|[1-9][0-9]{0,9})$/.test(operation) ||
       idempotencyKey!==generationReservationKey(userId,operation,input.fundingScope))
      throw new MeteredAiJsonError("AI_METERING_ROUTE_STEP_INVALID");
    const alternateKey=generationReservationKey(userId,operation,input.fundingScope==="free_generation"?undefined:"free_generation");
    // One lookup covers both funding lanes and the immutable presentation
    // fingerprint. Recovery never needs a fresh provider count or wallet hold.
    const rows=await input.client.aiCreditReservation.findMany({where:{idempotencyKey:{in:[idempotencyKey,alternateKey]}},
      select:{userId:true,idempotencyKey:true,providerRequest:{select:{requestSha256:true}}},take:2});
    if(rows.length>1||rows.some(row=>row.userId!==userId||![idempotencyKey,alternateKey].includes(row.idempotencyKey)))
      throw new MeteredAiJsonError("AI_METERING_REPLAY_REVIEW_REQUIRED");
    const summarySupported=provider==="openai"&&/^(?:gpt-5|gpt-6|o[134])(?:[\w.-]|$)/i.test(model);
    const withSummary:AiJsonRequest={...baseRequest,requestReasoningSummary:true};
    const prior=rows[0];
    if(prior){
      priorKey=prior.idempotencyKey;
      const recorded=prior.providerRequest?.requestSha256;
      if(summarySupported&&recorded===fingerprint(withSummary))requestToDispatch=withSummary;
      else if(recorded!==fingerprint(baseRequest))throw new MeteredAiJsonError("AI_METERING_REPLAY_REVIEW_REQUIRED");
    }else if(summarySupported&&input.onReasoningSummaryDelta)requestToDispatch=withSummary;
  }
  const requestSha256=fingerprint(requestToDispatch);
  async function restoreResult(key:string):Promise<AiCreditJournalResult|null> {
    if(!input.resultJournal)return null;
    // Journal recovery can settle the original receipt, never a new charge.
    // Current product authority is needed before recovery and before disclosure.
    await input.beforeReserve?.();
    input.checkTextAuthorization?.(new Date());
    let recovered:AiCreditJournalResult|null;
    try { recovered=await input.resultJournal.restore({userId,idempotencyKey:key,requestSha256}); }
    catch(error) {throw new MeteredAiJsonError("AI_METERING_REPLAY_REVIEW_REQUIRED",{cause:error});}
    await input.beforeReserve?.();
    input.checkTextAuthorization?.(new Date());
    if(recovered?.terminalFailure?.kind==="incomplete")throw new MeteredAiJsonError("AI_METERING_INCOMPLETE_SETTLED",{
      cause:new AiJsonIncompleteResponseError(recovered,recovered.terminalFailure.reason)});
    if(recovered?.terminalFailure?.kind==="rejected")throw new MeteredAiJsonError("AI_METERING_RESPONSE_REJECTED_SETTLED",{
      cause:new AiJsonResponseRejectedError(recovered,recovered.terminalFailure.reason)});
    return recovered;
  }
  if(priorKey!==undefined){
    // A known ordinal may only recover its original recorded financial result.
    // The journal validates the historical receipt and confirmed settlement;
    // missing or uncertain outcomes must not enter the new-admission path.
    const recovered=await restoreResult(priorKey);
    if(recovered)return recovered;
    throw new MeteredAiJsonError(priorKey===idempotencyKey?"AI_METERING_ALREADY_RESERVED":"AI_METERING_REPLAY_REVIEW_REQUIRED");
  }
  // Validate matching, uniquely effective pricing and the full rate map BEFORE
  // acquiring credits or contacting the provider. Synthetic ZERO usage is used
  // only for price-catalog validation, never for charging an actual request.
  const verifiedVersion = priceAiJsonUsage({
    usage: {
      provider, inputTokens: 0, outputTokens: 0,
      cachedInputTokens: provider === "openai" ? 0 : null,
      cacheWriteInputTokens: provider === "openai" ? 0 : null,
      reasoningOutputTokens: null, providerRaw: {},
    },
    provider, model, occurredAt: now.toISOString(),
    catalog: input.pricingCatalog,
  });
  if (verifiedVersion.pricingVersionId !== pricingVersionId) {
    throw new MeteredAiJsonError("AI_METERING_PRICE_SNAPSHOT_MISMATCH");
  }

  // Only the canonical global API endpoint is in the reviewed Standard-rate
  // scope. Regional, FedRAMP, proxy and custom hosts require SEPARATE pricing
  // and residency reviews; the processing tier alone does not prove geography.
  // This property is captured by our first-party transport at construction.
  if (provider === "openai" &&
      input.transport.billingEndpointBaseUrl !== METERED_OPENAI_GLOBAL_ENDPOINT) {
    throw new MeteredAiJsonError("AI_METERING_PROCESSING_REGION_UNVERIFIED");
  }
  if (provider !== "openai" && provider !== "deepseek")
    throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_UNVERIFIED");
  if (!Number.isSafeInteger(input.maxCombinedInputTokens) || input.maxCombinedInputTokens < 1) {
    throw new MeteredAiJsonError("AI_METERING_INPUT_CEILING_INVALID");
  }
  if (provider === "deepseek") {
    // No trusted counting endpoint. Reserve the *entire* attested hard
    // provider limit, including framing, hidden input and cache reads.
    if (input.providerEnforcedInputLimit !== input.maxCombinedInputTokens)
      throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_UNVERIFIED");
    if (input.transport.billingEndpointBaseUrl !== "https://api.deepseek.com")
      throw new MeteredAiJsonError("AI_METERING_PROCESSING_REGION_UNVERIFIED");
  } else {
    if (typeof input.transport.countInputTokens !== "function")
      throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_UNVERIFIED");
    let providerCount: number;
    try {
      providerCount = await input.transport.countInputTokens(requestToDispatch);
    } catch (error) {
      // Only a typed count-only context rejection is safe to resize before a hold.
      if(error instanceof AiJsonInputEnvelopeError && error.code==="AI_INPUT_PAYLOAD_TOO_LARGE")throw error;
      throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_FAILED", { cause: error });
    }
    if (!Number.isSafeInteger(providerCount) || providerCount < 1) {
      throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_INVALID");
    }
    if (providerCount > input.maxCombinedInputTokens) {
      throw new MeteredAiJsonError("AI_METERING_INPUT_CEILING_EXCEEDED");
    }
  }

  await input.beforeReserve?.();
  const reservation = await reserveAiCredits({
    ...(input.checkTextAuthorization?{checkTextAuthorization:input.checkTextAuthorization}:{}),
    client: input.client, userId, idempotencyKey,
    maximumUnits: input.maximumUnits,
    pricingVersionId,
    conversion: input.conversion,
    ...(input.fundingScope ? {fundingScope:input.fundingScope} : {}),
    ...(input.agentStepOperationKey !== undefined ? {agentStepOperationKey:input.agentStepOperationKey} : {}),
    now,
  });
  if (!reservation.created || reservation.status !== "reserved") {
    // Never re-dispatch. Recover ONLY from the encrypted result tied to a
    // server-captured provider receipt and confirmed canonical settlement.
    const recovered=await restoreResult(idempotencyKey);
    if(recovered)return recovered;
    throw new MeteredAiJsonError("AI_METERING_ALREADY_RESERVED");
  }

  // The charge journal cannot alter financial state. If it fails, keep the
  // original held reservation and error; an aged-reservation scan finds it.
  async function journalHeld(reason: "AI_METERING_PROVIDER_OUTCOME_UNKNOWN" |
      "AI_METERING_SETTLEMENT_PENDING") {
    try {
      await recordUncertainAiCreditCharge({
        client: input.client, userId, idempotencyKey, reason,
      });
    } catch {
      // Never release a reservation or hide the original metering failure.
    }
  }

  // Bind the outbound trace ID durably before any paid generation request.
  // If this write fails, HOLD the wallet reservation and dispatch nothing.
  const clientRequestId = `zb-${randomUUID()}`;
  try {
    await bindAiCreditProviderRequest({
      client: input.client, userId, reservationId: reservation.id, idempotencyKey,
      provider, model, clientRequestId, requestSha256,
    });
  } catch (error) {
    await journalHeld("AI_METERING_SETTLEMENT_PENDING");
    throw new MeteredAiJsonError("AI_METERING_PROVIDER_BINDING_FAILED", { cause: error });
  }
  const boundRequest: AiJsonRequest = { ...requestToDispatch, clientRequestId,
    ...(provider==="openai"&&input.agentStepOperationKey&&input.onCommentaryMessage?{onCommentaryMessage:input.onCommentaryMessage}:{}),
    ...(requestToDispatch.requestReasoningSummary===true&&input.onReasoningSummaryDelta?{onReasoningSummaryDelta:input.onReasoningSummaryDelta}:{}) };

  let output: AiJsonTextResult;
  let incomplete: AiJsonIncompleteResponseError | undefined;
  let rejected: AiJsonResponseRejectedError | undefined;
  try {
    input.checkTextAuthorization?.(new Date());
  } catch (error) {
    // No dispatch occurred. Keep the linked hold for explicit reconciliation.
    await journalHeld("AI_METERING_SETTLEMENT_PENDING");
    throw new MeteredAiJsonError("AI_METERING_SETTLEMENT_PENDING",{cause:error});
  }
  try {
    output = await input.transport.generateJsonText(boundRequest);
  } catch (error) {
    // Only a typed terminal response from the existing OpenAI adapter may
    // enter the same receipt/usage validation and settlement path. Never use
    // partial JSON, invent usage, or retry the provider automatically.
    if (error instanceof AiJsonIncompleteResponseError) {
      incomplete = error;
      output = {...error.receipt, text:""};
    } else if (error instanceof AiJsonResponseRejectedError) {
      rejected = error;
      output = {...error.receipt, text:""};
    } else {
      // An interrupted HTTPS stream can have an authentic response identity
      // without a terminal result. Retain it for reconciliation only; never
      // invent usage, settle, or automatically issue another request.
      if(error instanceof AiJsonOpenAiStreamError){
        const {providerResponseId,providerHttpRequestId,bytes,events}=error.evidence;
        let identityCaptured=false;
        if(providerResponseId)try{
          await captureAiCreditProviderResponse({client:input.client,userId,reservationId:reservation.id,clientRequestId,provider,
            providerResponseId,...(providerHttpRequestId?{providerHttpRequestId}:{})});
          identityCaptured=true;
        }catch{/* Still hold and reconcile. */}
        console.warn("[ZOE-AI-STREAM-OUTCOME]",{code:error.code,bytes,events,responseIdentityObserved:!!providerResponseId,httpIdentityObserved:!!providerHttpRequestId,identityCaptured});
      }
      await journalHeld("AI_METERING_PROVIDER_OUTCOME_UNKNOWN");
      throw new MeteredAiJsonError("AI_METERING_PROVIDER_OUTCOME_UNKNOWN", { cause: error });
    }
  }
  try {
    if (typeof output.metadata?.providerResponseId !== "string") {
      throw new MeteredAiJsonError("AI_METERING_PROVIDER_RESPONSE_ID_MISSING");
    }
    // Persist HTTPS-origin response identifiers BEFORE possible financial settlement.
    // A missing/failed capture keeps the reservation held for independent review.
    await captureAiCreditProviderResponse({
      client: input.client, userId, reservationId: reservation.id, clientRequestId, provider,
      providerResponseId: output.metadata.providerResponseId,
      ...(output.metadata.providerHttpRequestId === undefined ? {} : {
        providerHttpRequestId: output.metadata.providerHttpRequestId,
      }),
    });
    const priced=priceReviewedTextReceipt({provider,model,output,occurredAt:now,
      maxCombinedInputTokens:input.maxCombinedInputTokens,maxBillableOutputTokens:input.maxBillableOutputTokens,
      pricingCatalog:input.pricingCatalog,pricingVersionId});
    // Only after every tier/usage/price/ceiling check, preserve a trusted
    // original-response receipt BEFORE trying the financial transaction.
    // A failure here retains the hold; it never makes a claim of zero usage.
    const usageSha256 = createHash("sha256")
      .update(JSON.stringify({ provider, model, clientRequestId,
        providerResponseId: output.metadata.providerResponseId,
        usage: output.usage, pricingVersionId: priced.pricingVersionId,
        costUsdNano: priced.costUsdNano }))
      .digest("hex");
    await recordAiCreditPricedProviderReceipt({
      client: input.client, userId, reservationId: reservation.id, clientRequestId, provider,
      providerResponseId: output.metadata.providerResponseId,
      pricingVersionId: priced.pricingVersionId, costUsdNano: priced.costUsdNano,
      usageSha256,
    });
    // Persist the authenticated provider output BEFORE money settlement. If
    // settlement crashes, an identical retry can recover the original receipt
    // and output without issuing a second provider request.
    // Preserve a terminal failure marker with verified usage, NEVER partial
    // response text. A replay must see the same outcome at the same ordinal.
    if (input.resultJournal) {
      const journalResult: AiCreditJournalResult = incomplete
        ? {...output, terminalFailure:{kind:"incomplete",reason:incomplete.incompleteReason}}
        : rejected ? {...output, terminalFailure:{kind:"rejected",reason:rejected.rejectionReason}} : output;
      await input.resultJournal.preserve({
        userId,idempotencyKey,requestSha256,reservationId:reservation.id,
        clientRequestId,providerResponseId:output.metadata.providerResponseId,
        pricingVersionId:priced.pricingVersionId,result:journalResult,
      });
    }
    await settleAiCredits({
      client: input.client, userId, idempotencyKey,
      pricedUsage: {
        pricingVersionId: priced.pricingVersionId,
        costUsdNano: priced.costUsdNano,
      },
    });
  } catch (error) {
    // In particular, SETTLEMENT_EXCEEDS_RESERVED retains the funds and never
    // returns the result. An operator must reconcile the actual provider bill.
    await journalHeld("AI_METERING_SETTLEMENT_PENDING");
    throw new MeteredAiJsonError("AI_METERING_SETTLEMENT_PENDING", { cause: error });
  }
  // Throw only AFTER successful settlement, outside the uncertain-charge catch.
  if (incomplete) throw new MeteredAiJsonError("AI_METERING_INCOMPLETE_SETTLED", {cause:incomplete});
  if (rejected) throw new MeteredAiJsonError("AI_METERING_RESPONSE_REJECTED_SETTLED", {cause:rejected});
  return output;
}

/** One set of provider-specific receipt checks for reviewed platform usage
 * and customer reservations. This function never moves funds. */
export function priceReviewedTextReceipt(input:Pick<MeteredAiJsonExecution,
  "pricingCatalog"|"pricingVersionId"|"maxCombinedInputTokens"|"maxBillableOutputTokens"> & {
  provider:AiJsonUsage["provider"]; model:string; occurredAt:Date; output:Pick<AiJsonTextResult,"usage"|"metadata">;
}) {
  const {output,provider,model,occurredAt,pricingVersionId}=input;
  if ((provider!=="openai"&&provider!=="deepseek") || !output.metadata.providerResponseId)
    throw new MeteredAiJsonError("AI_METERING_PROVIDER_RESPONSE_ID_MISSING");
  if (!output.usage || output.usage.provider !== provider ||
      output.metadata.provider !== provider || output.metadata.model !== model) {
    throw new MeteredAiJsonError("AI_METERING_USAGE_OR_MODEL_MISMATCH");
  }
  // OpenAI may return a different actual tier than requested. Never settle a
  // Standard-rate credit price against Fast/Ultrafast or an unknown tier.
  if (output.metadata.serviceTier !== "default" && !(provider==="deepseek" && output.metadata.serviceTier===undefined)) {
    throw new MeteredAiJsonError("AI_METERING_PROVIDER_TIER_UNVERIFIED");
  }
  // A higher billed-input total than the provider preflight promised is an
  // uncertain cost. Hold reservation for reconciliation; never undercharge.
  if (output.usage.inputTokens > input.maxCombinedInputTokens) {
    throw new MeteredAiJsonError("AI_METERING_INPUT_COUNT_MISMATCH");
  }
  // Never settle usage outside the server-reserved generation bound.
  // The OpenAI cap includes hidden reasoning tokens; reasoning is a subset
  // of output_tokens, not an extra priced output category.
  const outputTokens = output.usage.outputTokens;
  const reasoningTokens = output.usage.reasoningOutputTokens;
  if (!Number.isSafeInteger(outputTokens) || outputTokens < 0 ||
      outputTokens > input.maxBillableOutputTokens ||
      (reasoningTokens !== null &&
        (!Number.isSafeInteger(reasoningTokens) || reasoningTokens < 0 ||
          reasoningTokens > outputTokens))) {
    throw new MeteredAiJsonError("AI_METERING_OUTPUT_USAGE_OUTSIDE_RESERVATION");
  }
  if (output.usage.inputTokens === 0 && output.usage.outputTokens === 0) {
    throw new MeteredAiJsonError("AI_METERING_EMPTY_USAGE");
  }
  if (provider==="openai") assertOpenAi30mCacheBilling(output.usage);
  else {
    const {inputTokens,outputTokens,cachedInputTokens,cacheWriteInputTokens,providerRaw:raw}=output.usage;
    const details=raw.prompt_tokens_details as Record<string,unknown>|undefined;
    if (raw.prompt_tokens!==inputTokens || raw.completion_tokens!==outputTokens ||
        raw.total_tokens!==inputTokens+outputTokens || cachedInputTokens===null ||
        raw.prompt_cache_hit_tokens!==cachedInputTokens || raw.prompt_cache_miss_tokens!==inputTokens-cachedInputTokens ||
        cacheWriteInputTokens!==null || raw.cache_creation_input_tokens!==undefined || raw.cache_write_tokens!==undefined ||
        details?.cache_write_tokens!==undefined)
      throw new MeteredAiJsonError("AI_METERING_DEEPSEEK_USAGE_UNVERIFIED");
  }
  const priced = priceAiJsonUsage({
    usage: output.usage, provider, model,
    occurredAt: occurredAt.toISOString(), catalog: input.pricingCatalog,
  });
  if (priced.pricingVersionId !== pricingVersionId) {
    throw new MeteredAiJsonError("AI_METERING_PRICE_SNAPSHOT_MISMATCH");
  }
  return priced;
}
