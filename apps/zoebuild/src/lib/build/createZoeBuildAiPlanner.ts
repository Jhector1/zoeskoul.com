import {remoteTransport} from "@zoeskoul/ai-client/client";
import type {Scope} from "@zoeskoul/ai-client/protocol";
import {createBuildAiPlannerFromJsonTransport,type BuildAiPlanner} from "@zoeskoul/build-ai";
import type {AiJsonTransport} from "@zoeskoul/ai-json";
import {resolveZoeBuildAiConfig} from "@zoeskoul/ai-core/config";
export * from "@zoeskoul/ai-core/config";

export function createZoeBuildAiJsonTransport(
  config: ReturnType<typeof resolveZoeBuildAiConfig>, scope:Scope, signal?:AbortSignal,
): AiJsonTransport {
  return remoteTransport(config.provider,config.model,scope,undefined,signal);
}

export function createZoeBuildAiPlannerFromConfig(
  config: ReturnType<
    typeof resolveZoeBuildAiConfig
  >, scope:Scope,
): BuildAiPlanner {
  return createBuildAiPlannerFromJsonTransport(
    createZoeBuildAiJsonTransport(config,scope),
  );
}

export function createZoeBuildAiPlanner(scope:Scope): BuildAiPlanner {
  return createZoeBuildAiPlannerFromConfig(
    resolveZoeBuildAiConfig(
      process.env,
    ),scope,
  );
}
