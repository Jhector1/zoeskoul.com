import { describe, expect, it, vi } from "vitest";
import {
  boundedAiJsonOutputTokens,
  createClaudeAiJsonTransport,
  createDeepSeekAiJsonTransport,
  createGeminiAiJsonTransport,
  createOpenAiJsonTransport,
} from "./index";

const request = {
  system: "Return structured JSON.", user: "Generate.",
  schemaName: "BoundedExample", maxOutputTokens: 1536,
};

describe("provider-neutral bounded JSON execution", () => {
  it("rejects invalid caps before dispatch, and keeps uncapped calls explicit", () => {
    expect(boundedAiJsonOutputTokens({ ...request, maxOutputTokens: undefined })).toBeUndefined();
    for (const maxOutputTokens of [0, -1, 1.5, Number.NaN, 16385, Number.POSITIVE_INFINITY]) {
      expect(() => boundedAiJsonOutputTokens({ ...request, maxOutputTokens }))
        .toThrow("AI_JSON_OUTPUT_LIMIT_INVALID");
    }
  });
  it("OpenAI sends max_output_tokens to the Responses API", async () => {
    const fetchImpl = vi.fn(async (_url: string, init?: { body?: string }) => ({
      ok: true, status: 200,
      text: async () => JSON.stringify({ output_text: '{"ok":true}' }),
    }));
    const transport = createOpenAiJsonTransport({ model: "test-openai", apiKey: "unit", fetchImpl });
    await transport.generateJsonText(request);
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body!)).toMatchObject({ max_output_tokens: 1536 });
  });
  it("Gemini sends maxOutputTokens in generation config", async () => {
    const generateContent = vi.fn(async (_args: unknown) => ({ text: '{"ok":true}' }));
    const transport = createGeminiAiJsonTransport({model: "gemini-test", apiKey: "unit",
      clientFactory: () => ({models: {generateContent}})});
    await transport.generateJsonText(request);
    expect(generateContent.mock.calls[0]![0]).toMatchObject({ config: { maxOutputTokens: 1536 } });
  });
  it("Claude sends max_tokens to the Messages API", async () => {
    const create = vi.fn(async (_args: unknown) => ({content: [{type: "text", text: '{"ok":true}'}]}));
    const transport = createClaudeAiJsonTransport({model: "claude-test", apiKey: "unit",
      clientFactory: () => ({messages: {create}})});
    await transport.generateJsonText(request);
    expect(create.mock.calls[0]![0]).toMatchObject({max_tokens: 1536});
  });
  it("DeepSeek sends max_tokens to chat completions", async () => {
    const create = vi.fn(async (_args: unknown) => ({choices:[{message:{content:'{"ok":true}'}}]}));
    const transport = createDeepSeekAiJsonTransport({model:"deepseek-chat", apiKey:"unit",
      clientFactory: () => ({chat:{completions:{create}}})});
    await transport.generateJsonText(request);
    expect(create.mock.calls[0]![0]).toMatchObject({max_tokens:1536});
  });
});

it("isolates the DeepSeek SDK request from ambient OpenAI configuration and never retries a failure",async()=>{
  vi.stubEnv("OPENAI_ORG_ID","org-private");
  vi.stubEnv("OPENAI_PROJECT_ID","project-private");
  vi.stubEnv("OPENAI_API_KEY","other-key");
  vi.stubEnv("OPENAI_BASE_URL","https://wrong.invalid");
  vi.stubEnv("DEEPSEEK_API_KEY","unit-deepseek");
  vi.stubEnv("DEEPSEEK_BASE_URL",undefined);
  const http=vi.fn(async (_url:unknown,_init?:RequestInit)=>new Response("{}",{status:503}));
  vi.stubGlobal("fetch",http);
  try {
    const adapter=createDeepSeekAiJsonTransport({model:"unit-deepseek"});
    await expect(adapter.generateJsonText({system:"s",user:"u",schemaName:"x",maxOutputTokens:1024,
      clientRequestId:"zb-unit"})).rejects.toThrow();
    expect(http).toHaveBeenCalledOnce();
    const [url,init]=http.mock.calls[0]!;
    expect(String(url)).toBe("https://api.deepseek.com/chat/completions");
    expect(init?.redirect).toBe("error");
    const headers=new Headers(init?.headers);
    expect(headers.get("authorization")).toBe("Bearer unit-deepseek");
    expect(headers.get("openai-organization")).toBeNull();
    expect(headers.get("openai-project")).toBeNull();
    expect(headers.get("x-client-request-id")).toBe("zb-unit");
  } finally { vi.unstubAllGlobals();vi.unstubAllEnvs(); }
});
