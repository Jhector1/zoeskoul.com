import {createOpenAiJsonTransport,createClaudeAiJsonTransport,createDeepSeekAiJsonTransport,createGeminiAiJsonTransport,type AiJsonTransport} from "@zoeskoul/ai-json";
import type {resolveZoeBuildAiConfig} from "./config";
export function createProvider(
  config: ReturnType<typeof resolveZoeBuildAiConfig>,
): AiJsonTransport {
  if (config.provider === "openai") {
    return createOpenAiJsonTransport({
      model: config.model,
      apiKey:
        process.env.OPENAI_API_KEY,
    });
  }


  switch (config.provider) {
    case "gemini":
      return createGeminiAiJsonTransport({
        model: config.model,
      });

    case "claude":
      return createClaudeAiJsonTransport({
        model: config.model,
      });

    case "deepseek":
      return createDeepSeekAiJsonTransport({
        model: config.model,
      });
  }
}
