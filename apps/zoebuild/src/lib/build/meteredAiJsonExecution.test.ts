import {createHash} from "node:crypto";
import {generationReservationKey} from "@zoeskoul/ai-core/generationFundingIdentity";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@zoeskoul/db";
import type { AiJsonTextResult, AiJsonTransport, AiPricingVersion } from "@zoeskoul/ai-json";

const mocks = vi.hoisted(() => ({
  reserve: vi.fn(), settle: vi.fn(), journal: vi.fn(),
  bind: vi.fn(), capture: vi.fn(), receipt: vi.fn(),
}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger", () => ({
  reserveAiCredits: mocks.reserve,
  settleAiCredits: mocks.settle,
}));
vi.mock("@zoeskoul/platform-server/ai-credits/reconciliation", () => ({
  recordUncertainAiCreditCharge: mocks.journal,
}));
vi.mock("@zoeskoul/platform-server/ai-credits/provider-request", () => ({
  bindAiCreditProviderRequest: mocks.bind,
  captureAiCreditProviderResponse: mocks.capture,
  recordAiCreditPricedProviderReceipt: mocks.receipt,
}));
import { executeMeteredAiJsonRequest, recoverableMeteredAgentStep, recoverableMeteredInputCount, MeteredAiJsonError } from "./meteredAiJsonExecution";
import {AiJsonIncompleteResponseError,AiJsonResponseRejectedError,AiJsonOpenAiStreamError,AiJsonInputCountError} from "@zoeskoul/ai-json";

const events: string[] = [];
const price: AiPricingVersion = {
  id: "unit-model-2026", provider: "openai", model: "unit-model",
  effectiveFrom: "2026-10-01T00:00:00.000Z", currency: "USD",
  rates: [
    { category: "input", usdPerMillionTokens: "2.00" },
    { category: "output", usdPerMillionTokens: "8.00" },
    { category: "cached_input", usdPerMillionTokens: "0.50" },
    { category: "cache_write", usdPerMillionTokens: "0.00" },
  ],
};
const conversion = {
  versionId: "unit-conversion", creditUnitsPerCredit: "1000000",
  creditValueUsdNano: "1000000000",
  markupNumerator: "1", markupDenominator: "1",
};
const defaultGenerate = async (): Promise<AiJsonTextResult> => {
  events.push("provider");
  return {
    text: '{"ok":true}',
    usage: {
      provider: "openai" as const,
      inputTokens: 1000, outputTokens: 100, cachedInputTokens: 200,
      cacheWriteInputTokens: 0, reasoningOutputTokens: null, providerRaw: {},
    },
    metadata: { provider: "openai", model: "unit-model", schemaName: "x",
      temperature: 0, serviceTier: "default", providerResponseId: "resp-test-001" },
  };
};
const generate = vi.fn(defaultGenerate);
const defaultCountInputTokens = async () => { events.push("count"); return 1000; };
const countInputTokens = vi.fn(defaultCountInputTokens);
const transport = {
  providerId: "openai", model: "unit-model",
  billingEndpointBaseUrl: "https://api.openai.com/v1",
  capabilities: { text: true, image: false, audio: false, video: false },
  generateJsonText: generate,
  countInputTokens,
} satisfies AiJsonTransport;
const params = {
  transport, request: { system: "s", user: "u", schemaName: "x", maxOutputTokens: 1024 },
  client: {} as PrismaClient, userId: "unit-user", idempotencyKey: "unit-run",
  pricingCatalog: [price], pricingVersionId: price.id,
  conversion, maximumUnits: "1000000", maxCombinedInputTokens: 1000,
  maxBillableOutputTokens: 1024, occurredAt: new Date("2026-10-19T10:00:00Z"),
};
beforeEach(() => {
  events.length = 0;
  // clearAllMocks() keeps unconsumed mockResolvedValueOnce/rejectedValueOnce
  // responses. Reset them between cases to avoid replaying an unrelated test's
  // provider result after a fail-closed, pre-dispatch rejection.
  vi.resetAllMocks();
  generate.mockImplementation(defaultGenerate);
  countInputTokens.mockImplementation(defaultCountInputTokens);
  mocks.reserve.mockImplementation(async () => {
    events.push("reserve"); return { id: "r1", created: true, status: "reserved" };
  });
  mocks.settle.mockImplementation(async () => {
    events.push("settle"); return { id: "r1", created: true, settledUnits: "2100" };
  });
  mocks.journal.mockResolvedValue({caseId: "case-1", newEvent: true});
  mocks.bind.mockImplementation(async () => {events.push("bind");return {id:"binding-1",created:true};});
  mocks.capture.mockImplementation(async () => {events.push("capture");return {captured:true};});
  mocks.receipt.mockImplementation(async () => {events.push("receipt");return {recorded:true};});
});
describe("E16C4A metered JSON dispatch", () => {
  it("settles verified incomplete usage without exposing or journaling partial source",async()=>{
    const output=await defaultGenerate();events.length=0;
    generate.mockRejectedValueOnce(new AiJsonIncompleteResponseError({usage:output.usage,metadata:output.metadata},"max_output_tokens"));
    const journal={preserve:vi.fn(),restore:vi.fn()};
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal})).rejects.toThrow("AI_METERING_INCOMPLETE_SETTLED");
    expect(mocks.capture).toHaveBeenCalledOnce();expect(mocks.receipt).toHaveBeenCalledOnce();expect(mocks.settle).toHaveBeenCalledOnce();
    expect(mocks.journal).not.toHaveBeenCalled();
    expect(journal.preserve).toHaveBeenCalledWith(expect.objectContaining({result:expect.objectContaining({text:"",terminalFailure:{kind:"incomplete",reason:"max_output_tokens"}})}));
    const stored = journal.preserve.mock.calls[0]![0].result;
    mocks.reserve.mockResolvedValueOnce({id:"r1",created:false,status:"settled"});journal.restore.mockResolvedValueOnce(stored);
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal})).rejects.toMatchObject({code:"AI_METERING_INCOMPLETE_SETTLED",cause:{incompleteReason:"max_output_tokens"}});
    expect(generate).toHaveBeenCalledOnce();expect(mocks.settle).toHaveBeenCalledOnce();
  });
  it("settles a completed but ambiguous provider envelope without journaling guessed source",async()=>{
    const output=await defaultGenerate();events.length=0;
    generate.mockRejectedValueOnce(new AiJsonResponseRejectedError(
      {usage:output.usage,metadata:output.metadata},"ambiguous_output"));
    const journal={preserve:vi.fn(),restore:vi.fn()};
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal}))
      .rejects.toThrow("AI_METERING_RESPONSE_REJECTED_SETTLED");
    expect(events).toEqual(["count","reserve","bind","capture","receipt","settle"]);
    expect(journal.preserve).toHaveBeenCalledWith(expect.objectContaining({result:expect.objectContaining({text:"",terminalFailure:{kind:"rejected",reason:"ambiguous_output"}})}));
    expect(mocks.journal).not.toHaveBeenCalled();
    const stored = journal.preserve.mock.calls[0]![0].result;
    mocks.reserve.mockResolvedValueOnce({id:"r1",created:false,status:"settled"});journal.restore.mockResolvedValueOnce(stored);
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal})).rejects.toMatchObject({code:"AI_METERING_RESPONSE_REJECTED_SETTLED",cause:{rejectionReason:"ambiguous_output"}});
    expect(generate).toHaveBeenCalledOnce();expect(mocks.settle).toHaveBeenCalledOnce();
  });
  it("allows only verified recoverable terminal outcomes to continue",async()=>{
    const output=await defaultGenerate();
    const receipt={usage:output.usage,metadata:output.metadata};
    for(const reason of ["max_output_tokens","content_filter","unknown"] as const) {
      const error=new MeteredAiJsonError("AI_METERING_INCOMPLETE_SETTLED",{cause:new AiJsonIncompleteResponseError(receipt,reason)});
      expect(recoverableMeteredAgentStep(error)).toBe(reason==="max_output_tokens"?"OUTPUT_LIMIT":null);
    }
    for(const reason of ["ambiguous_output","inconsistent_output","no_text"] as const) {
      const error=new MeteredAiJsonError("AI_METERING_RESPONSE_REJECTED_SETTLED",{cause:new AiJsonResponseRejectedError(receipt,reason)});
      expect(recoverableMeteredAgentStep(error)).toBe(reason==="no_text"?null:"RESPONSE_ENVELOPE");
    }
    for(const code of ["AI_METERING_PROVIDER_OUTCOME_UNKNOWN","AI_METERING_ALREADY_RESERVED","AI_METERING_SETTLEMENT_PENDING"])
      expect(recoverableMeteredAgentStep(new MeteredAiJsonError(code))).toBeNull();
    expect(recoverableMeteredAgentStep(new Error("AI_METERING_INCOMPLETE_SETTLED"))).toBeNull();
  });
  it("retains an incomplete hold when usage is missing or exceeds the reservation",async()=>{
    const output=await defaultGenerate();
    for(const usage of [null,{...output.usage!,outputTokens:1025}]){
      generate.mockRejectedValueOnce(new AiJsonIncompleteResponseError({usage,metadata:output.metadata},"unknown"));
      await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    }
    expect(mocks.settle).not.toHaveBeenCalled();expect(mocks.receipt).not.toHaveBeenCalled();expect(mocks.journal).toHaveBeenCalledTimes(2);
  });
  it("retains a trusted incomplete receipt if financial settlement fails",async()=>{
    const output=await defaultGenerate();
    generate.mockRejectedValueOnce(new AiJsonIncompleteResponseError({usage:output.usage,metadata:output.metadata},"max_output_tokens"));
    mocks.settle.mockRejectedValueOnce(new Error("fixture settlement error"));
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.receipt).toHaveBeenCalledOnce();expect(mocks.journal).toHaveBeenCalledOnce();
  });
  it("passes general Free generation through the canonical reserve and settlement", async () => {
    const key = "zb:free-generation:unit-test";
    await executeMeteredAiJsonRequest({...params, idempotencyKey:key, fundingScope:"free_generation"});
    expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({idempotencyKey:key, fundingScope:"free_generation"}));
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
  });
  it("rejects scope mismatch before counting or dispatch", async () => {
    await expect(executeMeteredAiJsonRequest({...params, fundingScope:"free_generation"})).rejects.toThrow("AI_METERING_FUNDING_SCOPE_MISMATCH");
    await expect(executeMeteredAiJsonRequest({...params, idempotencyKey:"zb:free-generation:unit-test"})).rejects.toThrow("AI_METERING_FUNDING_SCOPE_MISMATCH");
    expect(events).toEqual([]);
  });

  it("stores an immutable priced receipt after checks and before settlement", async () => {
    await executeMeteredAiJsonRequest(params);
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
    expect(mocks.receipt).toHaveBeenCalledWith(expect.objectContaining({
      userId: params.userId, reservationId: "r1",
      pricingVersionId: price.id, costUsdNano: "2500000",
      providerResponseId: "resp-test-001",
      usageSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    }));
  });
  it("keeps funds held if priced usage cannot be recorded", async () => {
    mocks.receipt.mockRejectedValueOnce(new Error("DB unavailable"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.journal).toHaveBeenCalled();
  });
  it("never records trusted usage when provider tier fails validation", async () => {
    generate.mockImplementationOnce(async () => {
      const output = await defaultGenerate();
      return {...output, metadata: {...output.metadata, serviceTier: "priority"}};
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.receipt).not.toHaveBeenCalled();
  });
  it("reserves BEFORE the paid call and settles exact provider-reported usage", async () => {
    const response = await executeMeteredAiJsonRequest(params);
    expect(response.text).toBe('{"ok":true}');
    expect(countInputTokens).toHaveBeenCalledWith(expect.objectContaining({serviceTier: "default"}));
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({serviceTier: "default"}));
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
    // 800 ordinary input*2 + 200 cached*0.5 + 100 output*8 per million
    // = $0.0025 -> 2,500,000 USD nanodollars.
    expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({
      pricedUsage: { pricingVersionId: price.id, costUsdNano: "2500000" },
    }));
  });
  it("commits request linkage before provider dispatch and snapshots its identity", async () => {
    await executeMeteredAiJsonRequest(params);
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
    expect(mocks.bind).toHaveBeenCalledWith(expect.objectContaining({
      userId: params.userId, reservationId: "r1", idempotencyKey: params.idempotencyKey,
      provider: "openai", model: "unit-model", requestSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
      clientRequestId: expect.stringMatching(/^zb-[0-9a-f-]{36}$/),
    }));
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({
      clientRequestId: mocks.bind.mock.calls[0][0].clientRequestId,
    }));
    expect(mocks.capture).toHaveBeenCalledWith(expect.objectContaining({
      clientRequestId: mocks.bind.mock.calls[0][0].clientRequestId,
      providerResponseId: "resp-test-001",
    }));
  });
  it("holds without dispatch if authorization changes after the reservation",async()=>{
    const checkTextAuthorization=vi.fn(()=>{throw Error("revoked");});
    await expect(executeMeteredAiJsonRequest({...params,checkTextAuthorization})).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({checkTextAuthorization:expect.any(Function)}));
    expect(mocks.bind).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.journal).toHaveBeenCalledOnce();
  });
  it("does not dispatch or settle if pre-call identity cannot be stored", async () => {
    mocks.bind.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_PROVIDER_BINDING_FAILED");
    expect(generate).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.journal).toHaveBeenCalled();
  });
  it("holds provider money if returned response identity cannot be captured", async () => {
    mocks.capture.mockRejectedValueOnce(new Error("DB fail"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.journal).toHaveBeenCalled();
  });
  it("holds if provider omits its response ID", async () => {
    generate.mockImplementationOnce(async () => {
      const result = await defaultGenerate();
      return { ...result, metadata: { ...result.metadata, providerResponseId: undefined } };
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.capture).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("refuses uncapped metered calls before holding credits or calling a provider", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params,
      request: { ...params.request, maxOutputTokens: undefined },
    }))
      .rejects.toThrow("AI_METERING_OUTPUT_LIMIT_REQUIRED");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("refuses invalid output-token caps before reserving", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params,
      request: { ...params.request, maxOutputTokens: 0 },
    })).rejects.toThrow("AI_JSON_OUTPUT_LIMIT_INVALID");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("blocks missing, regional and custom endpoints before counting or reserving", async () => {
    for (const endpoint of [undefined, "https://eu.api.openai.com/v1",
      "https://us.api.openai.com/v1", "https://proxy.example.com/v1",
      "https://api.openai.com/v1/other"] as const) {
      await expect(executeMeteredAiJsonRequest({ ...params,
        transport: { ...transport, billingEndpointBaseUrl: endpoint },
      })).rejects.toThrow("AI_METERING_PROCESSING_REGION_UNVERIFIED");
    }
    expect(countInputTokens).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("requires a verified output allowance matching the enforced API cap", async () => {
    for (const allowance of [0, 1023, 1025, Number.NaN, 1.1]) {
      await expect(executeMeteredAiJsonRequest({ ...params,
        maxBillableOutputTokens: allowance,
      })).rejects.toThrow("AI_METERING_BILLABLE_OUTPUT_CAP_UNVERIFIED");
    }
    expect(countInputTokens).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("rejects oversized input before a wallet hold or paid provider call", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params,
      request: { ...params.request, user: "x".repeat(64 * 1024 + 1) },
    })).rejects.toThrow("AI_INPUT_PAYLOAD_TOO_LARGE");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("counts the complete JSON schema as paid-request input", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params,
      request: { ...params.request, responseJsonSchema: {
        type: "object", description: "z".repeat(64 * 1024),
      } },
    })).rejects.toThrow("AI_INPUT_PAYLOAD_TOO_LARGE");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("refuses malformed schema before reserving any credits", async () => {
    const schema: Record<string, unknown> = {};
    schema.self = schema;
    await expect(executeMeteredAiJsonRequest({ ...params,
      request: { ...params.request, responseJsonSchema: schema },
    })).rejects.toThrow("AI_INPUT_SCHEMA_REPEATED_OBJECT");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("dispatches a stable snapshot even if input changes while reserving", async () => {
    const schema = { type: "object", properties: { field: { type: "string" } } };
    const request = { ...params.request, user: "original", responseJsonSchema: schema };
    mocks.reserve.mockImplementationOnce(async () => {
      events.push("reserve");
      request.user = "changed-after-validation";
      schema.properties.field.type = "number";
      return { id: "r1", created: true, status: "reserved" };
    });
    await executeMeteredAiJsonRequest({ ...params, request });
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({
      user: "original",
      responseJsonSchema: { type: "object", properties: { field: { type: "string" } } },
    }));
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
  });
  it("blocks provider dispatch on insufficient credits", async () => {
    mocks.reserve.mockRejectedValueOnce(new Error("INSUFFICIENT_CREDITS"));
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("INSUFFICIENT_CREDITS");
    expect(generate).not.toHaveBeenCalled();
  });
  it("never repeats a paid call on idempotent reservation replay", async () => {
    mocks.reserve.mockResolvedValueOnce({ id: "r1", created: false, status: "reserved" });
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_ALREADY_RESERVED");
    expect(generate).not.toHaveBeenCalled();
  });
  it("rejects unknown price snapshots before spending", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params, pricingCatalog: [] }))
      .rejects.toThrow("PRICE_VERSION_NOT_UNIQUE");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("refuses unpriced media before reservation", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params, request: {
      ...params.request, media: [{ kind: "image", mimeType: "image/png", source: { type: "base64", data: "AA==" } }],
    } })).rejects.toThrow("AI_METERING_MULTIMODAL_NOT_PRICED");
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("holds the reserved credits if provider actually used a premium tier", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return { text: '{"ok":true}',
        usage: { provider: "openai" as const, inputTokens: 1000,
          outputTokens: 100, cachedInputTokens: 200,
          cacheWriteInputTokens: 0, reasoningOutputTokens: null, providerRaw: {} },
        metadata: {provider: "openai", model: "unit-model", schemaName: "x",
          temperature: 0, serviceTier: "priority", providerResponseId: "resp-test-001"},
      };
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture"]);
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("holds the reserved credits if actual provider tier is not reported", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return { text: '{"ok":true}',
        usage: { provider: "openai" as const, inputTokens: 1000,
          outputTokens: 100, cachedInputTokens: 200,
          cacheWriteInputTokens: 0, reasoningOutputTokens: null, providerRaw: {} },
        metadata: {provider: "openai", model: "unit-model", schemaName: "x", temperature: 0, providerResponseId: "resp-test-001"},
      };
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture"]);
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("settles exact provider cache-write costs using the reviewed category rate", async () => {
    const withPremium = { ...price, rates: price.rates.map(r =>
      r.category === "cache_write" ? {...r, usdPerMillionTokens: "2.50"} : r) };
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return { text: '{"ok":true}', usage: {
        provider:"openai", inputTokens: 1000, cachedInputTokens: 200,
        cacheWriteInputTokens: 300, outputTokens:100, reasoningOutputTokens: null,
        providerRaw: {input_tokens_details: {cache_write_tokens_details: {
          ttl_30m_tokens:300, ttl_12h_tokens:0,
        }}},
      }, metadata: {provider:"openai", model:"unit-model", schemaName:"x",
        temperature:0, serviceTier:"default", providerResponseId:"resp-test-001"} };
    });
    await executeMeteredAiJsonRequest({...params, pricingCatalog:[withPremium]});
    expect(mocks.settle).toHaveBeenCalledWith(expect.objectContaining({
      pricedUsage: {pricingVersionId:price.id, costUsdNano:"2650000"},
    }));
    expect(events).toEqual(["count","reserve","bind","provider","capture","receipt","settle"]);
  });
  for (const [name, details] of [
    ["unreviewed 12h write", {ttl_30m_tokens:299,ttl_12h_tokens:1}],
    ["unverified positive write", undefined],
    ["inconsistent provider write counts", {ttl_30m_tokens:200,ttl_12h_tokens:0}],
  ] as const) {
    it(`holds funds and never settles ${name}`, async () => {
      generate.mockImplementationOnce(async () => {
        events.push("provider");
        return {
          text:'{"ok":true}',
          usage:{provider:"openai" as const,inputTokens:1000,outputTokens:100,
            cachedInputTokens:200,cacheWriteInputTokens:300,
            reasoningOutputTokens:0,
            providerRaw:{input_tokens_details:{
              ...(details === undefined ? {} : {cache_write_tokens_details:details}),
            }}},
          metadata:{provider:"openai" as const,model:"unit-model",schemaName:"x",
            temperature:0,serviceTier:"default",providerResponseId:"resp-test-001"},
        };
      });
      await expect(executeMeteredAiJsonRequest(params))
        .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
      expect(mocks.settle).not.toHaveBeenCalled();
      expect(mocks.receipt).not.toHaveBeenCalled();
      expect(mocks.journal).toHaveBeenCalledWith(expect.objectContaining({
        reason:"AI_METERING_SETTLEMENT_PENDING",
      }));
      expect(events).toEqual(["count","reserve","bind","provider","capture"]);
    });
  }
  it("holds the reservation when the OpenAI cache-write counter is missing", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return { text: '{"ok":true}', usage: {
        provider:"openai", inputTokens:1000, cachedInputTokens:200,
        cacheWriteInputTokens:null, outputTokens:100, reasoningOutputTokens:null,
        providerRaw:{},
      }, metadata:{provider:"openai", model:"unit-model", schemaName:"x",
        temperature:0,serviceTier:"default", providerResponseId:"resp-test-001"} };
    });
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(events).toEqual(["count","reserve","bind","provider", "capture"]);
  });
  it("holds reservation when output billing exceeds the enforced maximum", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return {text: "ok", metadata: {provider: "openai", model: "unit-model",
        schemaName: "x", temperature: 0, serviceTier: "default", providerResponseId: "resp-test-001"},
        usage: {provider: "openai", inputTokens: 1000, cachedInputTokens: 0,
          cacheWriteInputTokens: 0, outputTokens: 1025,
          reasoningOutputTokens: 0, providerRaw: {}},
      };
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture"]);
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("holds reservation when reasoning tokens exceed reported output", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return {text: "ok", metadata: {provider: "openai", model: "unit-model",
        schemaName: "x", temperature: 0, serviceTier: "default", providerResponseId: "resp-test-001"},
        usage: {provider: "openai", inputTokens: 1000, cachedInputTokens: 0,
          cacheWriteInputTokens: 0, outputTokens: 50,
          reasoningOutputTokens: 51, providerRaw: {}},
      };
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture"]);
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("allows output exactly at the enforced maximum", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return {text: "ok", metadata: {provider: "openai", model: "unit-model",
        schemaName: "x", temperature: 0, serviceTier: "default", providerResponseId: "resp-test-001"},
        usage: {provider: "openai", inputTokens: 1000, cachedInputTokens: 0,
          cacheWriteInputTokens: 0, outputTokens: 1024,
          reasoningOutputTokens: 900, providerRaw: {}},
      };
    });
    await executeMeteredAiJsonRequest(params);
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt", "settle"]);
  });
  it("holds the reservation when usage is missing", async () => {
    generate.mockResolvedValueOnce({ text: "ok", usage: null,
      metadata: { provider: "openai", model: "unit-model", schemaName: "x", temperature: 0, providerResponseId: "resp-test-001" } } as never);
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("holds the reservation when provider fails after dispatch", async () => {
    generate.mockRejectedValueOnce(new Error("Provider timed out"));
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_PROVIDER_OUTCOME_UNKNOWN");
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("holds the reservation on settlement failure", async () => {
    mocks.settle.mockRejectedValueOnce(new Error("SETTLEMENT_EXCEEDS_RESERVED"));
    await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
  });
  it("rejects metered transports without a provider-side input count before credits", async () => {
    const uncounted = { ...transport, countInputTokens: undefined };
    await expect(executeMeteredAiJsonRequest({ ...params, transport: uncounted }))
      .rejects.toThrow("AI_METERING_INPUT_COUNT_UNVERIFIED");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("rejects a provider count larger than the reviewed input ceiling", async () => {
    countInputTokens.mockResolvedValueOnce(1001);
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_INPUT_CEILING_EXCEEDED");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("holds no credits on input-count provider failure", async () => {
    countInputTokens.mockRejectedValueOnce(new Error("count API down"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_INPUT_COUNT_FAILED");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });
  it("only permits same-ordinal recovery for a typed transient count-only failure",async()=>{
    for(const retryable of [true,false]){
      const cause=new AiJsonInputCountError("http_error",retryable,retryable?503:401);
      countInputTokens.mockRejectedValueOnce(cause);
      const error=await executeMeteredAiJsonRequest(params).catch(e=>e);
      expect(recoverableMeteredInputCount(error)).toBe(retryable);
      expect(recoverableMeteredAgentStep(error)).toBeNull();
      expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
    }
    expect(recoverableMeteredInputCount(new MeteredAiJsonError("AI_METERING_PROVIDER_OUTCOME_UNKNOWN",{cause:new AiJsonInputCountError("network",true)}))).toBe(false);
  });
  it("refuses non-OpenAI count estimates, even if a counter is present", async () => {
    await expect(executeMeteredAiJsonRequest({ ...params,
      transport: { ...transport, providerId: "deepseek", model: "unit-model" },
      pricingCatalog: [{ ...price, provider: "deepseek" }],
    })).rejects.toThrow("AI_METERING_INPUT_COUNT_UNVERIFIED");
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("holds the reservation if reported input billing exceeds reviewed bound", async () => {
    generate.mockImplementationOnce(async () => {
      events.push("provider");
      return { text: "ok", usage: {
        provider: "openai", inputTokens: 1001, outputTokens: 10,
        cachedInputTokens: 0, cacheWriteInputTokens: 0,
        reasoningOutputTokens: null, providerRaw: {},
      }, metadata: { provider: "openai", model: "unit-model", schemaName: "x", temperature: 0, providerResponseId: "resp-test-001" } } as never;
    });
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture"]);
  });
  it("does not silently price Gemini thinking tokens as free", async () => {
    const gemini = { ...transport, providerId: "gemini", model: "gemini-test" };
    generate.mockResolvedValueOnce({ text: "ok",
      usage: { provider: "gemini", inputTokens: 100, outputTokens: 50,
        reasoningOutputTokens: 10, cachedInputTokens: null, cacheWriteInputTokens: null, providerRaw: {} },
      metadata: { provider: "gemini", model: "gemini-test", schemaName: "x", temperature: 0 },
    } as never);
    await expect(executeMeteredAiJsonRequest({ ...params, transport: gemini,
      pricingCatalog: [{ ...price, provider: "gemini", model: "gemini-test" }] }))
      .rejects.toThrow("AI_METERING_INPUT_COUNT_UNVERIFIED");
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });
  it("journals a provider-uncertain charge without releasing funds", async () => {
    generate.mockRejectedValueOnce(new Error("network ended after dispatch"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_PROVIDER_OUTCOME_UNKNOWN");
    expect(mocks.journal).toHaveBeenCalledWith(expect.objectContaining({
      userId: "unit-user", idempotencyKey: "unit-run",
      reason: "AI_METERING_PROVIDER_OUTCOME_UNKNOWN",
    }));
    expect(mocks.settle).not.toHaveBeenCalled();
  });

  it("journals settlement uncertainty without replacing the original failure", async () => {
    mocks.settle.mockRejectedValueOnce(new Error("SETTLEMENT_EXCEEDS_RESERVED"));
    mocks.journal.mockRejectedValueOnce(new Error("journal temporarily unavailable"));
    await expect(executeMeteredAiJsonRequest(params))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.journal).toHaveBeenCalledWith(expect.objectContaining({
      reason: "AI_METERING_SETTLEMENT_PENDING",
    }));
    expect(events).toEqual(["count", "reserve", "bind", "provider", "capture", "receipt"]);
    expect(mocks.receipt).toHaveBeenCalledTimes(1);
  });
});

// V12J.10A: recovered results must not cause a second billable provider request.
describe("V12J.10A encrypted result journal composition", () => {
  it("persists original response after receipt and before settlement", async () => {
    const journal={preserve:vi.fn(async()=>{events.push("preserve")}),restore:vi.fn()};
    await executeMeteredAiJsonRequest({...params,resultJournal:journal});
    expect(events).toEqual(["count","reserve","bind","provider","capture","receipt","preserve","settle"]);
    expect(journal.preserve).toHaveBeenCalledWith(expect.objectContaining({
      userId:params.userId,idempotencyKey:params.idempotencyKey,
      requestSha256:expect.stringMatching(/^[a-f0-9]{64}$/),
      providerResponseId:"resp-test-001",reservationId:"r1",
    }));
  });
  it("returns an authorized saved result without second dispatch",async()=>{
    mocks.reserve.mockResolvedValue({id:"r1",created:false,status:"settled"});
    const cached=await defaultGenerate(); events.length=0;
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>cached)};
    const output=await executeMeteredAiJsonRequest({...params,resultJournal:journal});
    expect(output.text).toBe(cached.text);
    expect(events).toEqual(["count"]);
    expect(generate).not.toHaveBeenCalled();
    expect(mocks.bind).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(journal.restore).toHaveBeenCalledOnce();
  });
  it("fails closed when replay has no saved result",async()=>{
    mocks.reserve.mockResolvedValue({id:"r1",created:false,status:"reserved"});
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>null)};
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal}))
      .rejects.toThrow("AI_METERING_ALREADY_RESERVED");
    expect(generate).not.toHaveBeenCalled();
  });
  it("does not settle if encrypted storage fails",async()=>{
    const journal={preserve:vi.fn(async()=>{throw new Error("storage refused")}),restore:vi.fn()};
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal}))
      .rejects.toThrow("AI_METERING_SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.journal).toHaveBeenCalledOnce();
  });
  it("rejects replay evidence failure without re-dispatch",async()=>{
    mocks.reserve.mockResolvedValue({id:"r1",created:false,status:"reserved"});
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>{throw new Error("identity mismatch")})};
    await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal}))
      .rejects.toThrow("AI_METERING_REPLAY_REVIEW_REQUIRED");
    expect(generate).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
  });
});

describe("exact retained agent ordinal recovery",()=>{
  const operation="zb:edit:project-a:123e4567-e89b-42d3-a456-426614174000:edit:step:12";
  const alternate=generationReservationKey(params.userId,operation,"free_generation");
  const fingerprint=createHash("sha256").update(JSON.stringify({provider:"openai",model:transport.model,
    request:{serviceTier:"default",...params.request}})).digest("hex");
  const row=(key=operation,sha:string|null=fingerprint,userId=params.userId)=>({userId,idempotencyKey:key,providerRequest:{requestSha256:sha}});
  const fixture=(rows:ReturnType<typeof row>[])=>{
    const findMany=vi.fn(async()=>rows);
    const client={aiCreditReservation:{findMany}} as unknown as PrismaClient;
    return {...params,client,idempotencyKey:operation,agentStepOperationKey:operation};
  };
  it.each([operation,alternate])("restores the exact original result without a provider count or new reservation (%s)",async key=>{
    const cached=await defaultGenerate();events.length=0;
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>cached)};
    const beforeReserve=vi.fn(async()=>{}),checkTextAuthorization=vi.fn(()=>undefined);
    countInputTokens.mockRejectedValueOnce(Error("provider unavailable"));
    const input=fixture([row(key)]);
    expect(await executeMeteredAiJsonRequest({...input,resultJournal:journal,beforeReserve,checkTextAuthorization})).toEqual(cached);
    expect(input.client.aiCreditReservation.findMany).toHaveBeenCalledOnce();
    expect(journal.restore).toHaveBeenCalledWith({userId:params.userId,idempotencyKey:key,requestSha256:fingerprint});
    expect(beforeReserve).toHaveBeenCalledTimes(2);expect(checkTextAuthorization).toHaveBeenCalledTimes(2);
    expect(countInputTokens).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it.each([operation,alternate])("refuses an uncertain retained ordinal (%s)",async key=>{
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>null)};
    await expect(executeMeteredAiJsonRequest({...fixture([row(key)]),resultJournal:journal})).rejects.toThrow(key===operation?"AI_METERING_ALREADY_RESERVED":"AI_METERING_REPLAY_REVIEW_REQUIRED");
    expect(countInputTokens).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it.each([
    {rows:[row(operation,"a".repeat(64))]}, {rows:[row(operation,null)]},
    {rows:[row(operation,fingerprint,"other-owner")]}, {rows:[row(operation),row(alternate)]},
  ])("rejects conflicting or incomplete retained identity %#",async({rows})=>{
    const journal={preserve:vi.fn(),restore:vi.fn()};
    await expect(executeMeteredAiJsonRequest({...fixture(rows),resultJournal:journal})).rejects.toThrow("AI_METERING_REPLAY_REVIEW_REQUIRED");
    expect(journal.restore).not.toHaveBeenCalled();expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
  it.each([1,2])("checks current product authority before journal recovery and disclosure (denial %s)",async denyAt=>{
    const cached=await defaultGenerate();const journal={preserve:vi.fn(),restore:vi.fn(async()=>cached)};
    const denied=Error("revoked");let checks=0;
    const beforeReserve=vi.fn(async()=>{if(++checks===denyAt)throw denied;});
    await expect(executeMeteredAiJsonRequest({...fixture([row()]),beforeReserve,resultJournal:journal})).rejects.toBe(denied);
    expect(journal.restore).toHaveBeenCalledTimes(denyAt-1);
    expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
  it("preserves the typed settled failure without new inference",async()=>{
    const cached=await defaultGenerate();
    const journal={preserve:vi.fn(),restore:vi.fn(async()=>({...cached,text:"",terminalFailure:{kind:"incomplete" as const,reason:"max_output_tokens" as const}}))};
    await expect(executeMeteredAiJsonRequest({...fixture([row()]),resultJournal:journal})).rejects.toMatchObject({code:"AI_METERING_INCOMPLETE_SETTLED"});
    expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
});

it("checks durable Stop after input counting and before any wallet reservation",async()=>{
  const stop=Object.assign(new Error("stopped"),{code:"AGENT_EXECUTION_STOPPED"});
  await expect(executeMeteredAiJsonRequest({...params,beforeReserve:async()=>{throw stop;}})).rejects.toBe(stop);
  expect(countInputTokens).toHaveBeenCalledOnce();expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
});
it("admits agent source beyond the short-text 64 KiB envelope only after the real count gate",async()=>{
  const operation="zb:edit:project-a:123e4567-e89b-42d3-a456-426614174000:edit:step:72";
  const client={aiCreditReservation:{findMany:vi.fn(async()=>[])}} as unknown as PrismaClient;
  const input={...params,client,idempotencyKey:operation,agentStepOperationKey:operation,request:{...params.request,user:"x".repeat(70*1024)}};
  countInputTokens.mockResolvedValueOnce(params.maxCombinedInputTokens+1);
  await expect(executeMeteredAiJsonRequest(input)).rejects.toThrow("AI_METERING_INPUT_CEILING_EXCEEDED");
  expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  await executeMeteredAiJsonRequest(input);
  expect(countInputTokens).toHaveBeenCalledTimes(2);expect(mocks.reserve).toHaveBeenCalledOnce();expect(generate).toHaveBeenCalledOnce();
});


describe("GEN9J1 interrupted response identity",()=>{
 it("retains HTTPS identity for reconciliation, never settles or preserves partial output",async()=>{
  generate.mockRejectedValueOnce(new AiJsonOpenAiStreamError("AI_JSON_STREAM_READ_FAILED",{bytes:123,events:2,providerResponseId:"resp_fixture",providerHttpRequestId:"req_fixture"}));
  const journal={preserve:vi.fn(),restore:vi.fn()};
  await expect(executeMeteredAiJsonRequest({...params,resultJournal:journal})).rejects.toMatchObject({code:"AI_METERING_PROVIDER_OUTCOME_UNKNOWN"});
  expect(mocks.capture).toHaveBeenCalledWith(expect.objectContaining({reservationId:"r1",providerResponseId:"resp_fixture",providerHttpRequestId:"req_fixture",clientRequestId:mocks.bind.mock.calls[0][0].clientRequestId}));
  expect(mocks.journal).toHaveBeenCalledOnce();expect(mocks.settle).not.toHaveBeenCalled();expect(mocks.receipt).not.toHaveBeenCalled();expect(journal.preserve).not.toHaveBeenCalled();expect(generate).toHaveBeenCalledOnce();
 });
 it("still holds when an interrupted identity cannot be captured",async()=>{
  generate.mockRejectedValueOnce(new AiJsonOpenAiStreamError("AI_JSON_STREAM_READ_FAILED",{bytes:123,events:2,providerResponseId:"resp_fixture"}));mocks.capture.mockRejectedValueOnce(Error("database unavailable"));
  await expect(executeMeteredAiJsonRequest(params)).rejects.toThrow("AI_METERING_PROVIDER_OUTCOME_UNKNOWN");expect(mocks.journal).toHaveBeenCalledOnce();expect(mocks.settle).not.toHaveBeenCalled();expect(mocks.receipt).not.toHaveBeenCalled();expect(generate).toHaveBeenCalledOnce();
 });
});

// Public summaries are server-owned, counted and bound before dispatch. Old
// ordinals retain their original fingerprint, even after the feature changes.
describe("server-owned agent public-summary request identity",()=>{
  const operation="zb:edit:project-a:123e4567-e89b-42d3-a456-426614174000:edit:step:12";
  const model="gpt-6-summary-fixture";
  const reviewedPrice={...price,model};
  const summaryCallback=()=>{};
  const make=(rows:unknown[]=[])=>({...params,transport:{...transport,model},pricingCatalog:[reviewedPrice],idempotencyKey:operation,agentStepOperationKey:operation,
    client:{aiCreditReservation:{findMany:vi.fn(async()=>rows)}} as unknown as PrismaClient,
    onReasoningSummaryDelta:summaryCallback});
  function configure(){
    generate.mockImplementation(async()=>{const output=await defaultGenerate();return {...output,metadata:{...output.metadata,model}};});
  }
  it("counts and dispatches the same summary-enabled fresh ordinal",async()=>{
    configure();await executeMeteredAiJsonRequest(make());
    expect((countInputTokens.mock.calls as unknown[][])[0]?.[0]).toMatchObject({requestReasoningSummary:true});
    expect((generate.mock.calls as unknown[][])[0]?.[0]).toMatchObject({requestReasoningSummary:true,onReasoningSummaryDelta:summaryCallback});
    expect(mocks.reserve).toHaveBeenCalledOnce();expect(mocks.settle).toHaveBeenCalledOnce();
  });
  it("retains the exact old fingerprint and restores without a new provider call",async()=>{
    configure();const initial=make();const {onReasoningSummaryDelta:_,...old}=initial;
    await executeMeteredAiJsonRequest(old);
    const digest=mocks.bind.mock.calls[0]![0].requestSha256;
    generate.mockClear();countInputTokens.mockClear();mocks.reserve.mockClear();
    const result=await defaultGenerate();const journal={preserve:vi.fn(),restore:vi.fn(async()=>({...result,metadata:{...result.metadata,model}}))};
    await executeMeteredAiJsonRequest({...make([{userId:params.userId,idempotencyKey:operation,providerRequest:{requestSha256:digest}}]),resultJournal:journal});
    expect(journal.restore).toHaveBeenCalledWith(expect.objectContaining({requestSha256:digest}));expect(generate).not.toHaveBeenCalled();expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("recovers an originally summary-enabled ordinal even when presentation is now disabled",async()=>{
    configure();await executeMeteredAiJsonRequest(make());
    const digest=mocks.bind.mock.calls[0]![0].requestSha256;
    const {onReasoningSummaryDelta:_,...recovery}=make([{userId:params.userId,idempotencyKey:operation,providerRequest:{requestSha256:digest}}]);
    generate.mockClear();countInputTokens.mockClear();mocks.reserve.mockClear();
    const result=await defaultGenerate();const journal={preserve:vi.fn(),restore:vi.fn(async()=>({...result,metadata:{...result.metadata,model}}))};
    await executeMeteredAiJsonRequest({...recovery,resultJournal:journal});
    expect(journal.restore).toHaveBeenCalledWith(expect.objectContaining({requestSha256:digest}));
    expect(generate).not.toHaveBeenCalled();expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it("fails closed for an existing unmatched binding",async()=>{
    await expect(executeMeteredAiJsonRequest(make([{userId:params.userId,idempotencyKey:operation,providerRequest:{requestSha256:"a".repeat(64)}}])))
      .rejects.toThrow("AI_METERING_REPLAY_REVIEW_REQUIRED");
    expect(countInputTokens).not.toHaveBeenCalled();expect(mocks.reserve).not.toHaveBeenCalled();expect(generate).not.toHaveBeenCalled();
  });
});

import {createDeepSeekAiJsonTransport} from "@zoeskoul/ai-json";
describe("DeepSeek adapter through the canonical meter with synthetic HTTPS and ledger ports",()=>{
  function deepseek(overrides:Record<string,unknown>={}) {
    const response={id:"test-response",model:"unit-model",choices:[{finish_reason:"stop",message:{content:'{"ok":true}'}}],
      usage:{prompt_tokens:1000,prompt_cache_hit_tokens:200,prompt_cache_miss_tokens:800,completion_tokens:100,total_tokens:1100,
        completion_tokens_details:{reasoning_tokens:40}},...overrides};
    const create=vi.fn(async(_args:unknown,_opts?:unknown)=>{events.push("provider");return response;});
    const adapter=createDeepSeekAiJsonTransport({model:price.model,apiKey:"unit",baseURL:"https://api.deepseek.com",
      clientFactory:()=>({chat:{completions:{create}}})});
    return {create,input:{...params,transport:adapter,providerEnforcedInputLimit:1000,
      pricingCatalog:[{...price,provider:"deepseek" as const}]}};
  }
  it("binds the approved model and charges hits, misses and inclusive output exactly once",async()=>{
    const {input,create}=deepseek();
    const journal={preserve:vi.fn(),restore:vi.fn()};
    const result=await executeMeteredAiJsonRequest({...input,resultJournal:journal});
    expect(events).toEqual(["reserve","bind","provider","capture","receipt","settle"]);
    expect(result.usage).toMatchObject({cachedInputTokens:200,reasoningOutputTokens:40});
    for (const port of [mocks.bind,mocks.capture,mocks.receipt]) expect(port.mock.calls[0]![0].provider).toBe("deepseek");
    expect(create.mock.calls[0]![0]).toMatchObject({model:"unit-model",max_tokens:1024});
    expect(create.mock.calls[0]![1]).toMatchObject({headers:{"X-Client-Request-Id":mocks.bind.mock.calls[0]![0].clientRequestId}});
    expect(mocks.settle.mock.calls[0]![0].pricedUsage.costUsdNano).toBe("2500000");
    mocks.reserve.mockResolvedValueOnce({created:false,status:"settled"});journal.restore.mockResolvedValueOnce(result);
    expect(await executeMeteredAiJsonRequest({...input,resultJournal:journal})).toEqual(result);
    expect(create).toHaveBeenCalledOnce();
  });
  it("refuses guessed or narrowed input limits before funding",async()=>{
    const {input}=deepseek();
    await expect(executeMeteredAiJsonRequest({...input,providerEnforcedInputLimit:2000})).rejects.toThrow("INPUT_COUNT_UNVERIFIED");
    expect(events).toEqual([]);
  });
  it.each([{model:"another-model"},{service_tier:"priority"},{id:null},{usage:{prompt_tokens:1000,completion_tokens:100,total_tokens:1100}},
    {usage:{prompt_tokens:1000,prompt_cache_hit_tokens:200,prompt_cache_miss_tokens:801,completion_tokens:100,total_tokens:1100}}])("holds unverifiable results %#",async override=>{
    await expect(executeMeteredAiJsonRequest(deepseek(override).input)).rejects.toThrow("SETTLEMENT_PENDING");
    expect(mocks.settle).not.toHaveBeenCalled();expect(mocks.journal).toHaveBeenCalledOnce();
  });
});
