import { normalizeAiJsonUsage } from "./usage";
import { AiJsonInputEnvelopeError } from "./aiJsonInputEnvelope";
import {
  AI_JSON_DEFAULT_TEMPERATURE,
  assertAiJsonMediaSupported,
  boundedAiJsonOutputTokens,
  type AiJsonMediaInput,
  type AiJsonRequest,
  type AiJsonTextResult,
  type AiJsonTransport,
} from "./index";

type OpenAiFetchResponseLike = Readonly<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
  headers?: Readonly<{ get(name: string): string | null }>;
  body?: ReadableStream<Uint8Array> | null;
}>;

export type OpenAiFetchLike = (
  input: string,
  init?: Readonly<{
    method?: string;
    headers?: Readonly<Record<string, string>>;
    body?: string;
    signal?: AbortSignal;
  }>,
) => Promise<OpenAiFetchResponseLike>;

export type OpenAiAiJsonTransportOptions =
  Readonly<{
    model: string;
    apiKey?: string;
    baseURL?: string;
    fetchImpl?: OpenAiFetchLike;
  }>;

type OpenAiResponsePayload =
  Readonly<{
    id?: unknown;
    model?: unknown;
    /** Responses API status is authoritative: partial outputs are not valid JSON. */
    status?: unknown;
    incomplete_details?: unknown;
    output_text?: unknown;
    output?: readonly Readonly<{
      type?: unknown;
      phase?: unknown;
      role?: unknown;
      status?: unknown;
      summary?: readonly Readonly<{type?: unknown; text?: unknown}>[];
      content?: readonly Readonly<{
        type?: unknown;
        text?: unknown;
      }>[];
    }>[];
    /** Actual tier reported by Responses (may differ from requested tier). */
    service_tier?: unknown;
    error?: Readonly<{
      message?: unknown;
      type?: unknown;
      code?: unknown;
    }>;
  }>;

/** A terminal incomplete response can still carry authoritative usage. Do not
 * expose its partial text to callers or treat it as a successful JSON result. */
export class AiJsonIncompleteResponseError extends Error {
  constructor(
    readonly receipt: Pick<AiJsonTextResult, "usage" | "metadata">,
    readonly incompleteReason: "max_output_tokens" | "content_filter" | "unknown",
  ) {
    super("AI_JSON_RESPONSE_INCOMPLETE");
    this.name = "AiJsonIncompleteResponseError";
  }
}

/** A completed response with authoritative usage can still be unusable when
 * its output envelope is ambiguous. The metered caller settles the receipt,
 * but must never guess which message contains the structured result. */
export class AiJsonResponseRejectedError extends Error {
  constructor(
    readonly receipt: Pick<AiJsonTextResult, "usage" | "metadata">,
    readonly rejectionReason: "ambiguous_output" | "inconsistent_output" | "no_text",
  ) {
    super("AI_JSON_RESPONSE_REJECTED");
    this.name = "AiJsonResponseRejectedError";
  }
}

/** Bounded evidence from an interrupted original HTTPS stream. Identity is
 * not a terminal receipt and never authorizes settlement or redispatch. */
export type OpenAiStreamFailureCode = "AI_JSON_STREAM_BODY_MISSING" | "AI_JSON_STREAM_NO_COMPLETION" |
  "AI_JSON_STREAM_TOO_LARGE" | "AI_JSON_STREAM_INVALID_EVENT" | "AI_JSON_STREAM_INCOMPLETE" |
  "AI_JSON_STREAM_PROVIDER_ERROR" | "AI_JSON_STREAM_READ_FAILED" | "AI_JSON_STREAM_IDENTITY_CONFLICT";
export class AiJsonOpenAiStreamError extends Error {
  constructor(readonly code: OpenAiStreamFailureCode, readonly evidence: Readonly<{
    bytes: number; events: number; providerResponseId?: string; providerHttpRequestId?: string;
  }>) { super(code); this.name = "AiJsonOpenAiStreamError"; }
}
const observedProviderId=(value:unknown):string|undefined=>typeof value==="string" &&
  /^[a-zA-Z0-9][a-zA-Z0-9._:/#-]{0,159}$/.test(value)?value:undefined;

/** Count-only transport failure: no generation or wallet reservation occurred.
 * Never attach raw provider bodies to this controlled diagnostic. */
export class AiJsonInputCountError extends Error {
  constructor(readonly failure: "network" | "timeout" | "http_error" | "invalid_json" | "invalid_response",
    readonly retryable: boolean, readonly status?: number) {
    super(status !== undefined ? `AI_INPUT_COUNT_PROVIDER_FAILED_${status}` :
      failure === "invalid_response" ? "AI_INPUT_COUNT_INVALID_RESPONSE" : `AI_INPUT_COUNT_${failure.toUpperCase()}`);
    this.name = "AiJsonInputCountError";
  }
}
const COUNT_RETRY_DELAYS_MS = [250, 1000] as const;
const COUNT_ATTEMPT_TIMEOUT_MS = 15000;

class OpenAiOutputExtractionError extends Error {
  constructor(readonly reason: AiJsonResponseRejectedError["rejectionReason"]) {
    super(reason);
  }
}

function getApiKey(
  apiKey?: string,
): string {
  const value =
    apiKey ??
    process.env.OPENAI_API_KEY;

  if (!value?.trim()) {
    throw new Error(
      "Missing OPENAI_API_KEY",
    );
  }

  return value.trim();
}

function normalizedBaseURL(
  value?: string,
): string {
  return (
    value?.trim() ||
    "https://api.openai.com/v1"
  ).replace(/\/+$/, "");
}

function resolveFetch(
  explicit?: OpenAiFetchLike,
): OpenAiFetchLike {
  if (explicit) {
    return explicit;
  }

  if (
    typeof globalThis.fetch !==
    "function"
  ) {
    throw new Error(
      "OpenAI transport requires global fetch. Use Node 18+.",
    );
  }

  return (url,init)=>globalThis.fetch(url,{...init,redirect:"error"});
}

function safeSchemaName(
  schemaName: string,
): string {
  const normalized =
    schemaName
      .trim()
      .replace(
        /[^A-Za-z0-9_-]+/g,
        "_",
      )
      .replace(/^_+|_+$/g, "")
      .slice(0, 64);

  return (
    normalized ||
    "ZoeBuildJson"
  );
}

function imageContent(
  media: AiJsonMediaInput,
): Record<string, unknown> {
  if (media.kind !== "image") {
    throw new Error(
      `OpenAI image mapper received ${media.kind} media.`,
    );
  }

  switch (media.source.type) {
    case "base64":
      return {
        type: "input_image",
        detail: "auto",
        image_url:
          `data:${media.mimeType};base64,${media.source.data}`,
      };

    case "url":
      return {
        type: "input_image",
        detail: "auto",
        image_url:
          media.source.url,
      };

    case "provider-file":
      return {
        type: "input_image",
        detail: "auto",
        file_id:
          media.source.providerRef,
      };
  }
}

function responseText(
  payload: OpenAiResponsePayload,
): string {
  const aggregate = typeof payload.output_text === "string" && payload.output_text.trim()
    ? payload.output_text : null;
  const messages = (payload.output ?? []).filter(item => item.type === "message");
  // Explicit Responses API phases distinguish intermediate commentary from
  // the authoritative final answer. Never infer a phase from text or position.
  // Unclassified multiple messages remain ambiguous, as do competing finals.
  if (messages.some(message => message.phase !== undefined && message.phase !== null)) {
    const finals = messages.filter(message => message.phase === "final_answer");
    if (payload.status !== "completed" || finals.length !== 1 ||
        messages.at(-1) !== finals[0] || messages.some(message =>
          (message.phase !== "commentary" && message.phase !== "final_answer") ||
          message.role !== "assistant" || message.status !== "completed" ||
          !Array.isArray(message.content) || message.content.length === 0 ||
          message.content.some(item => item.type !== "output_text" || typeof item.text !== "string"))) {
      throw new OpenAiOutputExtractionError("ambiguous_output");
    }
    const messageText = (message: (typeof messages)[number]) =>
      message.content!.map(item => item.text as string).join("");
    const finalText = messageText(finals[0]!);
    if (!finalText.trim()) throw new OpenAiOutputExtractionError("no_text");
    // The aggregate may contain all output_text blocks (including commentary)
    // or just the final text. It must agree exactly with one of those forms.
    if (aggregate !== null && aggregate !== finalText && aggregate !== messages.map(messageText).join("")) {
      throw new OpenAiOutputExtractionError("inconsistent_output");
    }
    if (messages.length > 1) console.info("[ZOE-AI-OUTPUT-PHASE]", {
      outcome: "explicit-final-selected", commentaryMessages: messages.length - 1, finalMessages: 1,
    });
    return finalText;
  }
  if (messages.length > 1) throw new OpenAiOutputExtractionError("ambiguous_output");
  if (messages.length === 0) {
    if (aggregate !== null) return aggregate;
    throw new OpenAiOutputExtractionError("no_text");
  }
  const content = Array.isArray(messages[0]!.content) ? messages[0]!.content : [];
  if (content.some(item => item.type !== "output_text")) {
    throw new OpenAiOutputExtractionError("ambiguous_output");
  }
  const fragments = content.flatMap(item => typeof item.text === "string" ? [item.text] : []);
  const joined = fragments.join("");
  if (!joined.trim()) {
    if (aggregate !== null) return aggregate;
    throw new OpenAiOutputExtractionError("no_text");
  }
  if (aggregate !== null && aggregate !== joined) {
    throw new OpenAiOutputExtractionError("inconsistent_output");
  }
  return aggregate ?? joined;
}

/** Called only after responseText has validated the entire response envelope.
 * Do not retain raw reasoning, final JSON, refusals, or unclassified messages.
 * The latest nonempty commentary is a bounded, transient presentation update. */
function latestProviderCommentary(payload: OpenAiResponsePayload): string | undefined {
  const messages = (payload.output ?? []).filter(item => item.type === "message" && item.phase === "commentary");
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = completedCommentary(messages[i]);
    if (text) return text;
  }
  return undefined;
}

/** Extract only OpenAI's returned reasoning-summary items, never private reasoning content. */
function providerReasoningSummary(payload: OpenAiResponsePayload): string | undefined {
  const parts = (payload.output ?? []).filter(item => item.type === "reasoning")
    .flatMap(item => item.summary ?? [])
    .filter(item => item.type === "summary_text" && typeof item.text === "string")
    .map(item => String(item.text));
  const text = parts.join("\n").trim().slice(0, 12_000);
  return text || undefined;
}

/** Only an explicitly completed assistant commentary message may be presented. */
function completedCommentary(item:unknown):string|undefined {
  if(!item||typeof item!=="object"||Array.isArray(item))return undefined;
  const value=item as NonNullable<OpenAiResponsePayload["output"]>[number];
  if(value.type!=="message"||value.phase!=="commentary"||value.role!=="assistant"||value.status!=="completed"||
    !Array.isArray(value.content)||!value.content.length||value.content.some(part=>!part||typeof part!=="object"||part.type!=="output_text"||typeof part.text!=="string"))return undefined;
  const text=value.content.map(part=>part.text as string).join("").trim();
  // Phase metadata is necessary, but a model can mislabel structured output.
  // Never render JSON/code-shaped commentary, or send unbounded text to the
  // presentation journal. Suppression does not alter authoritative final JSON.
  if(!text||/^(?:[\[{]|```)/.test(text)||/"(?:action|edits|patches|reads|content)"\s*:/.test(text))return undefined;
  return text.slice(0,800);
}
/** Strict SSE parser: presentation events never authorize code or billing. */
async function consumeOpenAiStream(
  response: OpenAiFetchResponseLike,
  onDelta?: (delta: string) => void,
  onCommentary?: AiJsonRequest["onCommentaryMessage"],
): Promise<{payload: OpenAiResponsePayload; summary?: string; emittedCommentary:Set<number>}> {
  // Count total wire traffic for diagnostics only. SSE repeats metadata for
  // every delta; a cumulative byte ceiling is not an output-token ceiling.
  let size=0, events=0;
  // Bound a single parser frame, not the request, task, or generated project.
  // Metered calls already carry their provider-enforced output-token ceiling.
  const maxFrameBytes=4_000_000;
  let providerResponseId:string|undefined;
  const providerHttpRequestId=observedProviderId(response.headers?.get("x-request-id"));
  const failure=(code:OpenAiStreamFailureCode)=>new AiJsonOpenAiStreamError(code,{
    bytes:size,events,...(providerResponseId?{providerResponseId}:{}),
    ...(providerHttpRequestId?{providerHttpRequestId}:{}),
  });
  if (!response.body) throw failure("AI_JSON_STREAM_BODY_MISSING");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let payload: OpenAiResponsePayload | null = null;
  let summary = "";
  let ended=false;
  const emittedCommentary=new Set<number>();
  const assertFrameSize=(raw:string)=>{
    if(Buffer.byteLength(raw,"utf8")>maxFrameBytes)throw failure("AI_JSON_STREAM_TOO_LARGE");
  };
  const onEvent = async (raw: string) => {
    assertFrameSize(raw);
    const line = raw.split("\n").filter(part => part.startsWith("data:"))
      .map(part => part.slice(5).trimStart()).join("\n");
    if (!line || line === "[DONE]") return;
    events++;
    let event:Record<string,unknown>;
    try {
      const parsed:unknown=JSON.parse(line);
      if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))throw Error("invalid");
      event=parsed as Record<string,unknown>;
    }catch{throw failure("AI_JSON_STREAM_INVALID_EVENT");}
    if(event.type==="response.created"||event.type==="response.in_progress"||event.type==="response.completed"||event.type==="response.incomplete"||event.type==="response.failed"){
      const candidate=event.response&&typeof event.response==="object"&&!Array.isArray(event.response)?event.response as OpenAiResponsePayload:null;
      const observed=observedProviderId(candidate?.id);
      if(providerResponseId&&observed&&observed!==providerResponseId){providerResponseId=undefined;throw failure("AI_JSON_STREAM_IDENTITY_CONFLICT");}
      if(observed)providerResponseId=observed;
      if(event.type==="response.completed"||event.type==="response.incomplete"){
        if(!candidate || (event.type==="response.completed"&&candidate.status!==undefined&&candidate.status!=="completed") ||
          (event.type==="response.incomplete"&&candidate.status!=="incomplete") ||
          (providerResponseId&&candidate.id!==providerResponseId))throw failure("AI_JSON_STREAM_INCOMPLETE");
        payload=candidate;
        return;
      }
      if(event.type==="response.failed")throw failure("AI_JSON_STREAM_INCOMPLETE");
    }
    if(event.type==="error")throw failure("AI_JSON_STREAM_PROVIDER_ERROR");
    if (event.type === "response.reasoning_summary_text.delta" && typeof event.delta === "string") {
      if (summary.length < 12_000) {
        const delta = event.delta.slice(0, 12_000 - summary.length);
        summary += delta;
        try{await onDelta?.(delta);}catch{/* Presentation only. */}
      }
    } else if(event.type==="response.output_item.done"&&onCommentary&&typeof event.output_index==="number"&&
      Number.isSafeInteger(event.output_index)&&event.output_index>=0&&!emittedCommentary.has(event.output_index)){
      const text=completedCommentary(event.item);
      if(text){
        // An attempted presentation callback must not be repeated at EOF.
        emittedCommentary.add(event.output_index);
        try{await onCommentary({outputIndex:event.output_index,text});}
        catch{/* Presentation failure cannot abandon provider receipt consumption. */}
      }
    }
  };
  try {
    // The authenticated terminal response, not TCP EOF, is the receipt.
    // Waiting for EOF after completion can discard an already received receipt
    // when a server/proxy keeps the connection open or the socket fails later.
    while (!payload) {
      let chunk:ReadableStreamReadResult<Uint8Array>;
      try{chunk=await reader.read();}catch{throw failure("AI_JSON_STREAM_READ_FAILED");}
      const {value,done}=chunk;
      if (done) {ended=true;break;}
      size += value.byteLength;
      buffer += decoder.decode(value, {stream: true});
      buffer = buffer.replace(/\r\n/g, "\n");
      // Drain complete frames before bounding the unfinished tail. A chunk may
      // legitimately contain many small frames whose total exceeds the guard.
      let start=0, end:number;
      while (!payload&&(end=buffer.indexOf("\n\n",start))>=0) {
        await onEvent(buffer.slice(start,end));
        start=end+2;
      }
      // Discard consumed wire data; no full-response transcript is retained.
      buffer=payload?"":buffer.slice(start);
      if(!payload)assertFrameSize(buffer);
    }
    if(!payload){buffer += decoder.decode();assertFrameSize(buffer);if(buffer.trim())await onEvent(buffer);}
    if (!payload) throw failure("AI_JSON_STREAM_NO_COMPLETION");
  } finally {
    // Release the reader even on errors. Do not let a pending or failed
    // transport cancellation turn an authenticated terminal receipt into a hold.
    if(!ended)try{void reader.cancel().catch(()=>{});}catch{/* cleanup only */}
    reader.releaseLock();
  }
  return {payload, summary: providerReasoningSummary(payload) ?? (summary.trim() || undefined),emittedCommentary};
}

function parsePayload(
  raw: string,
): OpenAiResponsePayload {
  try {
    return JSON.parse(
      raw,
    ) as OpenAiResponsePayload;
  } catch {
    throw new Error(
      "OpenAI returned a non-JSON API response.",
    );
  }
}

function errorMessage(
  payload: OpenAiResponsePayload,
  status: number,
): string {
  const message =
    payload.error &&
    typeof payload.error.message ===
      "string"
      ? payload.error.message.trim()
      : "";

  return message
    ? `OpenAI Responses API request failed (${status}): ${message}`
    : `OpenAI Responses API request failed (${status}).`;
}

/** The SAME canonical user/system/schema envelope powers counting and generation. */
function openAiResponsesBody(model: string, request: AiJsonRequest) {
  const maxOutputTokens = boundedAiJsonOutputTokens(request);
  if (request.serviceTier !== undefined && request.serviceTier !== "default") {
    throw new Error("AI_JSON_SERVICE_TIER_UNSUPPORTED");
  }
  const content:
    Record<string, unknown>[] =
    [];

  if (request.user.trim()) {
    content.push({
      type: "input_text",
      text: request.user,
    });
  }

  for (
    const media of
    request.media ?? []
  ) {
    content.push(
      imageContent(media),
    );
  }

  if (
    content.length === 0
  ) {
    throw new Error(
      "OpenAI request requires text or image input.",
    );
  }

  const format =
    request.responseJsonSchema
      ? {
          type:
            "json_schema",
          name:
            safeSchemaName(
              request.schemaName,
            ),
          strict: true,
          schema:
            request.responseJsonSchema,
        }
      : {
          type:
            "json_object",
        };

  const summarySupported = /^(?:gpt-5|gpt-6|o[134])(?:[\w.-]|$)/i.test(model);
  const body = {
    model,
    ...(request.requestReasoningSummary === true && summarySupported ? {
      reasoning: {summary: "auto" as const},
    } : {}),
    instructions:
      request.system,
    input: [
      {
        role: "user",
        content,
      },
    ],
    text: {
      format,
    },
    store: false,
    // Metered GPT-6 Luna pricing currently covers only the 30-minute cache-write
    // rate. Pin that lifetime explicitly; 12-hour writes must not be introduced
    // until a separate reviewed and metered price category is supported.
    ...(model === "gpt-6-luna" ? {
      prompt_cache_options: { mode: "implicit" as const, ttl: "30m" as const },
    } : {}),
    ...(maxOutputTokens === undefined ? {} : { max_output_tokens: maxOutputTokens }),
    ...(request.serviceTier === "default" ? {
      service_tier: "default" as const, truncation: "disabled" as const,
    } : {}),
  };
  return body;
}

/**
 * Provider-neutral OpenAI JSON transport.
 *
 * ZoeBuild uses the Responses API for text/image planning and Structured
 * Outputs. Audio and video deliberately remain unsupported here; they must be
 * normalized before this transport in a future preprocessing layer.
 */
export function createOpenAiJsonTransport(
  options:
    OpenAiAiJsonTransportOptions,
): AiJsonTransport {
  // Capture once: the token-count request, generated response, and billing
  // endpoint evidence cannot drift if a caller mutates options mid-request.
  const endpointBaseUrl = normalizedBaseURL(options.baseURL);
  const model =
    options.model.trim();

  if (!model) {
    throw new Error(
      "OpenAI model is required",
    );
  }

  const transport:
    AiJsonTransport = {
      providerId: "openai",
      model,
      billingEndpointBaseUrl: endpointBaseUrl,

      capabilities: {
        text: true,
        image: true,
        audio: false,
        video: false,
      },

      /** OpenAI Responses count endpoint: exact model/instructions/input/text envelope. */
      async countInputTokens(request: AiJsonRequest): Promise<number> {
        assertAiJsonMediaSupported(transport, request.media);
        if (request.media?.length) {
          throw new Error("AI_INPUT_COUNT_UNPRICED_MEDIA");
        }
        const body = openAiResponsesBody(model, {...request, requestReasoningSummary: false});
        // Generation-only options cannot change input tokenization. Keep the
        // same model/instructions/input/format and omit these count-only-unsupported fields.
        const { store: _store, max_output_tokens: _outputCap,
          prompt_cache_options: _cacheLifetime, service_tier: _serviceTier,
          truncation: _truncation, ...countBody } = body;
        const fetchImpl = resolveFetch(options.fetchImpl);
        const headers = {Authorization: `Bearer ${getApiKey(options.apiKey)}`, "Content-Type": "application/json"};
        const serialized = JSON.stringify(countBody);
        for (let attempt = 0; ; attempt++) {
          const signal = AbortSignal.timeout(COUNT_ATTEMPT_TIMEOUT_MS);
          let response: OpenAiFetchResponseLike | undefined;
          let raw: string;
          try {
            response = await fetchImpl(`${endpointBaseUrl}/responses/input_tokens`, {
              method: "POST", headers, body: serialized, signal,
            });
            raw = await response.text();
          } catch (error) {
            // Preserve HTTP refusal semantics even if an error body is unreadable.
            if (response && !response.ok) {
              if (response.status === 413) throw new AiJsonInputEnvelopeError("AI_INPUT_PAYLOAD_TOO_LARGE");
              const retryable = [408, 500, 502, 503, 504].includes(response.status);
              const failure = new AiJsonInputCountError("http_error", retryable, response.status);
              if (!retryable || attempt >= COUNT_RETRY_DELAYS_MS.length) throw failure;
              await new Promise<void>(resolve => setTimeout(resolve, COUNT_RETRY_DELAYS_MS[attempt]));
              continue;
            }
            const timeout = signal.aborted || (error instanceof Error && error.name === "TimeoutError");
            if (!timeout && !(error instanceof TypeError)) throw error;
            const failure = new AiJsonInputCountError(timeout ? "timeout" : "network", true);
            if (attempt >= COUNT_RETRY_DELAYS_MS.length) throw failure;
            await new Promise<void>(resolve => setTimeout(resolve, COUNT_RETRY_DELAYS_MS[attempt]));
            continue;
          }
          if (response.status === 413) throw new AiJsonInputEnvelopeError("AI_INPUT_PAYLOAD_TOO_LARGE");
          let payload: Record<string, unknown> | null = null;
          try {
            const value: unknown = JSON.parse(raw);
            if (value && typeof value === "object" && !Array.isArray(value)) payload = value as Record<string, unknown>;
          } catch { /* HTTP status remains authoritative for non-JSON errors. */ }
          if (!response.ok) {
            const error = payload?.error;
            const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
            if (response.status === 400 && code === "context_length_exceeded")
              throw new AiJsonInputEnvelopeError("AI_INPUT_PAYLOAD_TOO_LARGE");
            const retryable = [408, 429, 500, 502, 503, 504].includes(response.status) && code !== "insufficient_quota";
            const failure = new AiJsonInputCountError("http_error", retryable, response.status);
            if (!retryable || attempt >= COUNT_RETRY_DELAYS_MS.length) throw failure;
            // Honor a numeric Retry-After within the reviewed short retry window.
            // Longer throttling instructions fail closed rather than ignoring them.
            const retryAfter = response.headers?.get("retry-after");
            const retryMs = retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : 0;
            if (retryMs > 15000) throw new AiJsonInputCountError("http_error", false, response.status);
            await new Promise<void>(resolve => setTimeout(resolve, Math.max(COUNT_RETRY_DELAYS_MS[attempt], retryMs)));
            continue;
          }
          if (!payload) throw new AiJsonInputCountError("invalid_json", false);
          if (payload.object !== "response.input_tokens" || !Number.isSafeInteger(payload.input_tokens) ||
              typeof payload.input_tokens !== "number" || payload.input_tokens < 1) {
            throw new AiJsonInputCountError("invalid_response", false);
          }
          return payload.input_tokens;
        }
      },

      async generateJsonText(
        request: AiJsonRequest,
      ): Promise<AiJsonTextResult> {
        assertAiJsonMediaSupported(
          transport,
          request.media,
        );
        const apiKey =
          getApiKey(
            options.apiKey,
          );

        const fetchImpl =
          resolveFetch(
            options.fetchImpl,
          );

        const body = openAiResponsesBody(model, request);
        if (request.clientRequestId !== undefined &&
            (typeof request.clientRequestId !== "string" ||
              !/^[\x21-\x7E]{1,160}$/.test(request.clientRequestId))) {
          throw new Error("AI_JSON_CLIENT_REQUEST_ID_INVALID");
        }

        const streaming = typeof request.onReasoningSummaryDelta === "function" || typeof request.onCommentaryMessage==="function";
        const response =
          await fetchImpl(
            `${endpointBaseUrl}/responses`,
            {
              method: "POST",
              ...(request.signal ? {signal:request.signal} : {}),
              headers: {
                Authorization:
                  `Bearer ${apiKey}`,
                "Content-Type":
                  "application/json",
                ...(request.clientRequestId === undefined ? {} : {
                  "X-Client-Request-Id": request.clientRequestId,
                }),
              },
              body:
                JSON.stringify(
                  streaming ? {...body, stream: true} : body,
                ),
            },
          );

        if (!response.ok) {
          const failure = parsePayload(await response.text());
          throw new Error(errorMessage(failure, response.status));
        }
        const streamed = streaming ? await consumeOpenAiStream(response, request.onReasoningSummaryDelta,request.onCommentaryMessage) : null;
        const payload = streamed?.payload ?? parsePayload(await response.text());
        // HTTP 200 does not imply generation completed. In particular,
        // max_output_tokens includes reasoning tokens, so Structured Outputs
        // may be cut off mid-object despite a successful HTTP response.
        // Do not parse, repair, or automatically re-dispatch incomplete output:
        // this request may already have consumed billable tokens.
        const receipt = {
          usage: normalizeAiJsonUsage("openai", payload),
          metadata: {
            provider: "openai",
            model: typeof payload.model==="string" ? payload.model : request.clientRequestId ? "" : model,

            // Compatibility metadata only. We intentionally do not send
            // temperature to reasoning models such as GPT-6.1 Sol.
            temperature:
              AI_JSON_DEFAULT_TEMPERATURE,

            schemaName:
              request.schemaName,
            serviceTier: typeof payload.service_tier === "string"
              ? payload.service_tier : undefined,
            providerResponseId: typeof payload.id === "string" ? payload.id : undefined,
            providerHttpRequestId: response.headers?.get("x-request-id") ?? undefined,
          },
        };
        if (payload.status === "incomplete") {
          const details = payload.incomplete_details;
          const reason = details && typeof details === "object" && "reason" in details
            ? details.reason : undefined;
          throw new AiJsonIncompleteResponseError(receipt,
            reason === "max_output_tokens" || reason === "content_filter" ? reason : "unknown");
        }
        if (payload.status !== undefined && payload.status !== "completed") {
          throw new Error("AI_JSON_RESPONSE_NOT_COMPLETED");
        }
        try {
          const text = responseText(payload);
          // Some providers emit phase metadata only in the terminal envelope.
          // Recover missed explicitly completed commentary without duplicate display.
          if(request.onCommentaryMessage)for(const [outputIndex,item] of (payload.output??[]).entries()){
            if(streamed?.emittedCommentary.has(outputIndex))continue;
            const commentaryText=completedCommentary(item);
            if(commentaryText)try{await request.onCommentaryMessage({outputIndex,text:commentaryText});}catch{/* presentation only */}
          }
          const commentary = latestProviderCommentary(payload);
          return {
            ...receipt,
            text,
            metadata: {...receipt.metadata, reasoningSummary: streamed?.summary ?? providerReasoningSummary(payload),
              ...(commentary ? {commentary} : {})},
          };
        } catch (error) {
          if (error instanceof OpenAiOutputExtractionError) {
            // Shape-only telemetry: never log text, source, prompts, response
            // identifiers or arbitrary provider field values.
            const messages = (payload.output ?? []).filter(item => item.type === "message");
            console.warn("[ZOE-AI-OUTPUT-PHASE]", {
              outcome: "rejected", reason: error.reason,
              messages: messages.length,
              commentaryMessages: messages.filter(item => item.phase === "commentary").length,
              finalMessages: messages.filter(item => item.phase === "final_answer").length,
              unclassifiedMessages: messages.filter(item => item.phase !== "commentary" && item.phase !== "final_answer").length,
              nonTextMessages: messages.filter(item => !Array.isArray(item.content) || item.content.some(part => part.type !== "output_text" || typeof part.text !== "string")).length,
            });
            throw new AiJsonResponseRejectedError(receipt,error.reason);
          }
          throw error;
        }
      },
    };

  return transport;
}
