/**
 * Safe error categories for ZoeBuild's source-edit route. Never include
 * arbitrary model/provider exception messages or user source in diagnostics.
 * All diagnostic fields are controlled vocabulary suitable for SSE, JSON,
 * and sanitized server logs. Does not change billing, retries, or authorization.
 */
export type ZoeEditFailureStage =
  | "setup"
  | "transport_setup"
  | "agent_inspection"
  | "proposal_validation"
  | "build_verification";

// Explicit allowlists only; never emit arbitrary exception messages/codes.
const envelopeCodes = ["AI_INPUT_PAYLOAD_TOO_LARGE", "AI_INPUT_SCHEMA_DEPTH_UNSUPPORTED",
  "AI_INPUT_SCHEMA_REPEATED_OBJECT", "AI_INPUT_SCHEMA_ACCESSOR_UNSUPPORTED",
  "AI_INPUT_SCHEMA_NON_JSON", "AI_INPUT_SCHEMA_SERIALIZATION_FAILED",
  "AI_INPUT_BYTE_CAP_INVALID", "AI_INPUT_UNPRICED_MEDIA", "AI_INPUT_TEXT_FIELD_INVALID"] as const;
const meterCodes = [
  "AI_METERING_INPUT_CEILING_EXCEEDED", "AI_METERING_INPUT_COUNT_FAILED",
  "AI_METERING_INPUT_COUNT_MISMATCH", "AI_METERING_OUTPUT_USAGE_OUTSIDE_RESERVATION",
  "AI_METERING_PROVIDER_OUTCOME_UNKNOWN", "AI_METERING_REPLAY_REVIEW_REQUIRED",
    "AI_METERING_INCOMPLETE_SETTLED", "AI_METERING_RESPONSE_REJECTED_SETTLED",
  "AI_METERING_ALREADY_RESERVED", "AI_METERING_SETTLEMENT_PENDING",
  "AI_METERING_ROUTE_STEP_INVALID", "AI_METERING_PRICE_SNAPSHOT_MISMATCH",
] as const;
const agentCodes = ["AGENT_INVALID_RESPONSE", "AGENT_INSPECTION_INCOMPLETE", "AGENT_BUILD_PAUSED", "AGENT_MEDIA_PAUSED", "AGENT_SHOPIFY_APPROVAL_REQUIRED"] as const;
type SafeFailureCode = typeof meterCodes[number] | typeof agentCodes[number] | typeof envelopeCodes[number];

export type ZoeEditFailureDiagnostic = Readonly<{
  stage: ZoeEditFailureStage;
  failureCode?: SafeFailureCode;
  providerFailure?: "incomplete" | "not_completed" | "ambiguous_output" | "inconsistent_output" |
    "no_text" | "invalid_json" | "network" | "timeout" | "http_error" | "unknown";
  providerStreamFailure?: "AI_JSON_STREAM_BODY_MISSING" | "AI_JSON_STREAM_NO_COMPLETION" | "AI_JSON_STREAM_TOO_LARGE" |
    "AI_JSON_STREAM_INVALID_EVENT" | "AI_JSON_STREAM_INCOMPLETE" | "AI_JSON_STREAM_PROVIDER_ERROR" |
    "AI_JSON_STREAM_READ_FAILED" | "AI_JSON_STREAM_IDENTITY_CONFLICT";
  providerHttpStatus?: number;
  incompleteReason?: "max_output_tokens" | "content_filter" | "unknown";
  reason:
    | "PROVIDER_REQUEST_FAILED"
    | "BILLING_EXECUTION_FAILED"
    | "MODEL_INPUT_PREFLIGHT"
    | "AGENT_RESPONSE_REJECTED"
    | "MODEL_RESPONSE_SYNTAX"
    | "SERVER_TYPE_FAILURE"
    | "REQUEST_ABORTED"
    | "UNKNOWN_GENERATION_FAILURE";
}>;

export function diagnoseZoeEditFailure(
  error: unknown,
  stage: ZoeEditFailureStage,
): ZoeEditFailureDiagnostic {
  const name = error instanceof Error ? error.name : "";
  const reason: ZoeEditFailureDiagnostic["reason"] =
    name === "AiJsonInputEnvelopeError" ? "MODEL_INPUT_PREFLIGHT" :
    name === "ZoeBuildRequiredMeteringError" || name === "ZoeBuildBillingRegistryError" || name === "MeteredAiJsonError"
      ? "BILLING_EXECUTION_FAILED"
    : name === "ZoeProjectAgentError"
      ? "AGENT_RESPONSE_REJECTED"
    : name === "SyntaxError"
      ? "MODEL_RESPONSE_SYNTAX"
    : name === "TypeError"
      ? "SERVER_TYPE_FAILURE"
    : name === "AbortError"
      ? "REQUEST_ABORTED"
    : name === "APIError" || name === "ApiError" || name === "FetchError" ||
      name === "TimeoutError" || name === "AxiosError"
      ? "PROVIDER_REQUEST_FAILED"
    : "UNKNOWN_GENERATION_FAILURE";
  const code = error instanceof Error && "code" in error ? error.code : null;
  const failureCode = (name === "MeteredAiJsonError" || name === "ZoeBuildRequiredMeteringError")
    ? meterCodes.find(value => value === code)
    : name === "ZoeProjectAgentError" ? agentCodes.find(value => value === code)
    : name === "AiJsonInputEnvelopeError" ? envelopeCodes.find(value => value === code) : undefined;
  // The meter wraps the underlying transport exception. Only classify a
  // controlled vocabulary; never return its message or raw provider body.
  if (failureCode === "AI_METERING_INCOMPLETE_SETTLED") {
    const cause=error instanceof Error?error.cause:undefined;
    const candidate=cause instanceof Error&&"incompleteReason" in cause?cause.incompleteReason:undefined;
    return {stage,reason,failureCode,providerFailure:"incomplete",
      incompleteReason:candidate==="max_output_tokens"||candidate==="content_filter"?candidate:"unknown"};
  }
  if (failureCode === "AI_METERING_RESPONSE_REJECTED_SETTLED") {
    const cause=error instanceof Error?error.cause:undefined;
    const candidate=cause instanceof Error&&"rejectionReason" in cause?cause.rejectionReason:undefined;
    const providerFailure = candidate === "ambiguous_output" || candidate === "inconsistent_output" ||
      candidate === "no_text" ? candidate : "unknown";
    return {stage,reason,failureCode,providerFailure};
  }
  if (failureCode === "AI_METERING_INPUT_COUNT_FAILED") {
    const cause = error instanceof Error ? error.cause : undefined;
    const message = cause instanceof Error ? cause.message : "";
    const http = /^AI_INPUT_COUNT_PROVIDER_FAILED_([45][0-9]{2})$/.exec(message);
    const providerFailure = http ? "http_error" : message === "AI_INPUT_COUNT_TIMEOUT" ? "timeout" :
      message === "AI_INPUT_COUNT_NETWORK" ? "network" :
      message === "AI_INPUT_COUNT_INVALID_JSON" || message === "AI_INPUT_COUNT_INVALID_RESPONSE" ? "invalid_json" : "unknown";
    return {stage, reason, failureCode, providerFailure, ...(http ? {providerHttpStatus:Number(http[1])} : {})};
  }
  if (failureCode === "AI_METERING_PROVIDER_OUTCOME_UNKNOWN") {
    const cause = error instanceof Error ? error.cause : undefined;
    const message = cause instanceof Error ? cause.message : "";
    const streamFailures=["AI_JSON_STREAM_BODY_MISSING","AI_JSON_STREAM_NO_COMPLETION","AI_JSON_STREAM_TOO_LARGE","AI_JSON_STREAM_INVALID_EVENT","AI_JSON_STREAM_INCOMPLETE","AI_JSON_STREAM_PROVIDER_ERROR","AI_JSON_STREAM_READ_FAILED","AI_JSON_STREAM_IDENTITY_CONFLICT"] as const;
    const providerStreamFailure=streamFailures.find(value=>value===message);
    const http = /^OpenAI Responses API request failed \(([45][0-9]{2})\)(?::|\.)/.exec(message);
    const providerFailure: NonNullable<ZoeEditFailureDiagnostic["providerFailure"]> =
      providerStreamFailure === "AI_JSON_STREAM_READ_FAILED" ? "network" :
      providerStreamFailure === "AI_JSON_STREAM_INVALID_EVENT" ? "invalid_json" :
      providerStreamFailure ? "not_completed" :
      message === "AI_JSON_RESPONSE_INCOMPLETE" ? "incomplete" :
      message === "AI_JSON_RESPONSE_NOT_COMPLETED" ? "not_completed" :
      message === "OpenAI returned no text content" ? "no_text" :
      message === "OpenAI returned a non-JSON API response." ? "invalid_json" :
      http ? "http_error" :
      cause instanceof Error && (cause.name === "AbortError" || cause.name === "TimeoutError") ? "timeout" :
      cause instanceof TypeError ? "network" : "unknown";
    return {stage, reason, failureCode, providerFailure,
      ...(providerStreamFailure?{providerStreamFailure}:{}),
      ...(http ? {providerHttpStatus:Number(http[1])} : {})};
  }
  return { stage, reason, ...(failureCode ? {failureCode} : {}) };
}
