import {localProjectTextScope,resolveLocalProjectTextPolicy} from "./v1LocalProjectTextBilling";
import {PROJECT_TEXT_CANDIDATE,boundReviewedProjectTextPolicy} from "./projectTextPolicyBounds";
import { generationReservationKey, type GenerationFundingScope } from "./generationFundingIdentity";
import { ZOE_AGENT_MAX_NEXT_STEP } from "./zoeAgentStepBudget";
import type { PrismaClient } from "@zoeskoul/db";
import { prisma } from "@zoeskoul/platform-server/prisma";
import {
  assertAiJsonInputEnvelope,
  type AiJsonRequest,
  type AiJsonTransport,
} from "@zoeskoul/ai-json";
import type { BuildModelCandidate } from "@zoeskoul/build-routing";
import { executeMeteredAiJsonRequest, meteredTextPayloadBudget } from "./meteredAiJsonExecution";
import type { ZoeBuildMeteredPlanningContext } from "./meteredZoeBuildPlanning";
import { assertZoeProductionBillingReady } from "./zoeProductionBillingGate";
import { resolveProductionZoeBuildBillingProfile } from "./reviewedAiBillingRegistry";
import { deriveZoeBuildAttemptReservation } from "./verifiedAiCreditReservationPolicy";
import { createPrismaAiCreditResultJournal } from "./aiCreditResultJournal";

/**
 * V12J.9C: compose the EXISTING ledger-backed executor for the three ZoeBuild
 * AI routes. This does not grant production provider or commercial approval.
 * The production registry stays closed;
 * the separate explicitly scoped local test policy permits bounded acceptance.
 *
 * Never supply billing policy from browser input, LLM output or env JSON.
 */
export class ZoeBuildRequiredMeteringError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "ZoeBuildRequiredMeteringError";
  }
}

function identity(userId: string, operationId: string) {
  if (!userId.trim() || userId.length > 100 ||
      !operationId.trim() || operationId.length > 100) {
    throw new ZoeBuildRequiredMeteringError("AI_METERING_ROUTE_IDENTITY_INVALID");
  }
}

function candidateFor(transport: AiJsonTransport): BuildModelCandidate {
  const provider = transport.providerId;
  if (provider !== "openai" && provider !== "gemini" &&
      provider !== "claude" && provider !== "deepseek") {
    throw new ZoeBuildRequiredMeteringError("AI_METERING_ROUTE_PROVIDER_UNSUPPORTED");
  }
  if (!transport.model.trim() || transport.model.length > 160) {
    throw new ZoeBuildRequiredMeteringError("AI_METERING_ROUTE_MODEL_INVALID");
  }
  return {
    provider, model: transport.model, tier: "economy",
    reason: "Selected by trusted ZoeBuild assistant route",
  };
}

/**
 * Planner still builds the FULL system prompt and JSON schema before policy
 * review. Fallback attempts receive distinct idempotency keys in its existing
 * metered planner. No provider call or reservation occurs without approval.
 */
export function createRequiredZoeBuildPlanningMetering(input: Readonly<{
  userId: string;
  operationId: string;
  fundingScope?: GenerationFundingScope;
  client?: PrismaClient;
}>): ZoeBuildMeteredPlanningContext {
  identity(input.userId, input.operationId);
  return {
    // V1 paid and Free use the same canonical reviewed text model. No
    // unapproved fallback is selected by the routing planner.
    pinnedCandidate:PROJECT_TEXT_CANDIDATE,
    client: input.client ?? prisma,
    userId: input.userId,
    operationId: input.operationId,
    ...(input.fundingScope ? { fundingScope: input.fundingScope } : {}),
    async resolveAttemptPolicy(candidate, _attemptIndex, _request) {
      // Keep planning on the same local-or-production gate as answer/edit/intent.
      const at = new Date();
      if(localProjectTextScope(input.userId))return resolveLocalProjectTextPolicy({userId:input.userId,fundingScope:input.fundingScope,candidate,at,client:input.client});
      assertZoeProductionBillingReady(candidate, at);
      // Resolve again for the attempt's policy object. Approval cannot be
      // supplied by the planner or the user.
      return boundReviewedProjectTextPolicy(resolveProductionZoeBuildBillingProfile(candidate, at), "short_text");
    },
  };
}

/**
 * Wrap an already server-selected intent/edit transport. The transport cannot
 * be called until the applicable local acceptance or production policy passes.
 * `executeMeteredAiJsonRequest` alone owns reservation,
 * request binding, usage capture, receipt persistence and exact settlement.
 *
 * Private reasoning remains omitted. The explicit server-owned commentary
 * sink is presentation-only; metered identity and settlement are unchanged.
 */
export function createRequiredZoeBuildAssistantTransport(input: Readonly<{
  transport: AiJsonTransport;
  client?: PrismaClient;
  userId: string;
  operationId: string;
  purpose: "intent" | "edit" | "answer";
  fundingScope?: GenerationFundingScope;
  /** Stable ordinal of a tool-driven model request within one logical edit. */
  stepIndex?: number;
  beforeReserve?: () => Promise<void>;
  onCommentaryMessage?: AiJsonRequest["onCommentaryMessage"];
  onReasoningSummaryDelta?: AiJsonRequest["onReasoningSummaryDelta"];
}>): AiJsonTransport {
  identity(input.userId, input.operationId);
  const candidate = candidateFor(input.transport);
  if (input.stepIndex !== undefined &&
      (!Number.isSafeInteger(input.stepIndex) || input.stepIndex < 0 || input.stepIndex >= ZOE_AGENT_MAX_NEXT_STEP ||
       input.purpose !== "edit")) {
    throw new ZoeBuildRequiredMeteringError("AI_METERING_ROUTE_STEP_INVALID");
  }
  // The original single-call identity is preserved for intent, answer and
  // page creation. Each agent step has its own durable retry-stable ledger key.
  const fundingScope = input.fundingScope;
  const operationKey = `${input.operationId}:${input.purpose}` +
    (input.stepIndex === undefined ? "" : `:step:${input.stepIndex}`);
  const idempotencyKey = generationReservationKey(input.userId, operationKey, fundingScope);
  return {
    providerId: input.transport.providerId,
    model: input.transport.model,
    capabilities: input.transport.capabilities,
    async generateJsonText(request: AiJsonRequest) {
      if (request.media?.length) {
        throw new ZoeBuildRequiredMeteringError("AI_METERING_ROUTE_MEDIA_UNPRICED");
      }
      // Validate full input before looking up any model policy, wallet or provider.
      assertAiJsonInputEnvelope(request, meteredTextPayloadBudget(input.purpose==="edit" && input.stepIndex!==undefined));
      const occurredAt = new Date();
      // Production and nonpilot requests retain the existing compiled gate.
      // The explicitly scoped local acceptance path has independent DB and funding checks.
      const reviewed = localProjectTextScope(input.userId)
        ? await resolveLocalProjectTextPolicy({userId:input.userId,fundingScope,candidate,at:occurredAt,client:input.client,
          purpose:input.purpose==="edit"&&input.stepIndex!==undefined?"agent_step":"short_text"})
        : (()=>{
          assertZoeProductionBillingReady(candidate, occurredAt);
          return boundReviewedProjectTextPolicy(resolveProductionZoeBuildBillingProfile(candidate, occurredAt),
            input.purpose==="edit"&&input.stepIndex!==undefined?"agent_step":"short_text");
        })();
      const ceiling = deriveZoeBuildAttemptReservation({
        candidate, policy: reviewed, occurredAt,
      });
      // Ignore caller-controlled presentation settings. The authenticated
      // server-owned agent may opt into provider public summaries; the meter
      // selects the exact per-ordinal request before count/reserve/bind.
      return executeMeteredAiJsonRequest({
        transport: input.transport,
        request: {
          system: request.system,
          user: request.user,
          schemaName: request.schemaName,
          ...(request.responseJsonSchema === undefined ? {} : {
            responseJsonSchema: request.responseJsonSchema,
          }),
          maxOutputTokens: ceiling.maxOutputTokens,
        },
        client: input.client ?? prisma,
        userId: input.userId,
        idempotencyKey,
        ...(input.stepIndex !== undefined ? { agentStepOperationKey:operationKey } : {}),
        ...(input.beforeReserve ? {beforeReserve:input.beforeReserve} : {}),
        ...(input.purpose==="edit"&&input.stepIndex!==undefined&&input.onCommentaryMessage?{onCommentaryMessage:input.onCommentaryMessage}:{}),
        ...(input.purpose==="edit"&&input.stepIndex!==undefined&&input.onReasoningSummaryDelta?{onReasoningSummaryDelta:input.onReasoningSummaryDelta}:{}),
        ...(fundingScope ? { fundingScope } : {}),
        pricingCatalog: ceiling.pricingCatalog,
        pricingVersionId: ceiling.pricingVersionId,
        conversion: ceiling.conversion,
        maximumUnits: ceiling.maximumUnits,
        maxCombinedInputTokens: reviewed.maxCombinedInputTokens,
        maxBillableOutputTokens: reviewed.maxBillableOutputTokens,
        occurredAt,
        resultJournal: createPrismaAiCreditResultJournal({
          client: input.client ?? prisma,
          encryptionKey: process.env.ZOEBUILD_AI_RESULT_KEY_V1,
              encryptionKeyV2: process.env.ZOEBUILD_AI_RESULT_KEY_V2,
              encryptionKeyV3: process.env.ZOEBUILD_AI_RESULT_KEY_V3,
              activeKeyId: process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID as "v1" | "v2" | "v3" | undefined,
        }),
      });
    },
  };
}
