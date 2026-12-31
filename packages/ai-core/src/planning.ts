import {requireTextPeerOrCredential} from "./zoeProductionBillingGate";
import {PROJECT_TEXT_CANDIDATE as V1_FREE_FAST_MODEL} from "./projectTextPolicyBounds";
import {
  BuildAiPlanningError,
  planBuildProjectFromPrompt,
  type BuildAiPlanner,
  type BuildPromptMedia,
  type PlanBuildProjectFromPromptResult,
} from "@zoeskoul/build-ai";

import {
  profileFromValidatedSpecification,
  resolveBuildModelRoute,
  type BuildModelCandidate,
  type BuildRequestProfile,
  type BuildRoutingMediaKind,
} from "@zoeskoul/build-routing";

import {ZoeBuildAiConfigurationError} from "./config";

type Policy={fundingScope?:string,pinnedCandidate?:BuildModelCandidate};
export type AttemptFactory=(input:{candidate:BuildModelCandidate,attemptIndex:number,metering:Policy})=>BuildAiPlanner;
export type ZoeBuildAiRoutingAttempt =
  Readonly<{
    provider: string;
    model: string;
    outcome:
      | "success"
      | "provider-unavailable"
      | "validation-failed";
  }>;

export type ZoeBuildAiRoutingMetadata =
  Readonly<{
    mode:
      | "auto"
      | "manual";
    profile:
      BuildRequestProfile;
    selected:
      Readonly<{
        provider: string;
        model: string;
      }>;
    attempts:
      readonly ZoeBuildAiRoutingAttempt[];
  }>;

export type CostAwareBuildPlanResult =
  Readonly<{
    plan:
      PlanBuildProjectFromPromptResult;
    routing:
      ZoeBuildAiRoutingMetadata;
  }>;

function hasCredential(provider:BuildModelCandidate["provider"]):boolean {
  try {requireTextPeerOrCredential(provider);return true;}catch{return false;}
}

function mediaKinds(
  media:
    readonly BuildPromptMedia[] =
      [],
): BuildRoutingMediaKind[] {
  return Array.from(
    new Set(
      media.map(
        (item) =>
          item.kind,
      ),
    ),
  );
}

function providerFailureStatus(
  error: unknown,
): number | null {
  if (
    typeof error ===
      "object" &&
    error !== null &&
    "status" in error &&
    typeof (
      error as {
        status?: unknown;
      }
    ).status ===
      "number"
  ) {
    return (
      error as {
        status: number;
      }
    ).status;
  }

  return null;
}

function isRetryableProviderFailure(
  error: unknown,
): boolean {
  const status =
    providerFailureStatus(
      error,
    );

  if (
    status === 429 ||
    (
      status !== null &&
      status >= 500 &&
      status <= 599
    )
  ) {
    return true;
  }

  const message =
    error instanceof Error
      ? error.message
          .toLowerCase()
      : String(error)
          .toLowerCase();

  return (
    message.includes(
      "high demand",
    ) ||
    message.includes(
      "unavailable",
    ) ||
    message.includes(
      "temporar",
    ) ||
    message.includes(
      "rate limit",
    ) ||
    /\((429|5\d\d)\)/.test(
      message,
    )
  );
}

function shouldEscalate(
  error: unknown,
): boolean {
  if (
    error instanceof
    BuildAiPlanningError
  ) {
    return (
      error.code === "BUILD_AI_SPEC_INVALID"
    );
  }

  return isRetryableProviderFailure(
    error,
  );
}

export function planningWorkflow(createMeteredZoeBuildAttemptPlanner:AttemptFactory){
function createCandidatePlanner(
  candidate: BuildModelCandidate,
  index: number,
  metering?: Policy,
): BuildAiPlanner {
  if (metering) {
    return {
      async generateProjectSpecification(input) {
        return createMeteredZoeBuildAttemptPlanner({
          candidate, attemptIndex: index, metering,
        }).generateProjectSpecification(input);
      },
    };
  }
  throw new Error("BUILD_AI_CREDITS_METERING_REQUIRED");
}

async function planCostAwareZoeBuildProject(
  input: Readonly<{
    prompt: string;
    media?:
      readonly BuildPromptMedia[];
    /** Server-only, verified per-attempt spend policy. Never browser-sourced. */
    metering?: Policy;
  }>,
): Promise<CostAwareBuildPlanResult> {
  // Every provider call requires verified pricing and a durable reservation.
  if (!input.metering) {
    throw new Error("BUILD_AI_CREDITS_METERING_REQUIRED");
  }
  if(input.media?.length)throw Error("BUILD_AI_METERING_MULTIMODAL_UNPRICED");
  const freeGeneration = input.metering?.fundingScope === "free_generation";
  // Free planning uses the same executor, with one bounded server-owned model.
  // No manual override or more expensive fallback can select a different model.
  const pinned = input.metering?.pinnedCandidate;
  const mode = "auto" as const;

  const candidates: readonly BuildModelCandidate[] =
    pinned
      ? (hasCredential(pinned.provider) ? [pinned] : [])
      : freeGeneration
      ? (hasCredential(V1_FREE_FAST_MODEL.provider) ? [{...V1_FREE_FAST_MODEL,tier:"economy",reason:"V1 metered Free text planning"}] : [])
      : resolveBuildModelRoute(
          mediaKinds(input.media),
          { billingEnforced: Boolean(input.metering) },
        ).candidates.filter(
          (candidate) =>
            hasCredential(
              candidate.provider,
            ),
        );

  if (
    candidates.length === 0
  ) {
    throw new ZoeBuildAiConfigurationError(
      "No configured ZoeBuild AI provider can handle this request.",
    );
  }

  const attempts:
    ZoeBuildAiRoutingAttempt[] =
      [];

  let lastError:
    unknown = null;

  for (
    let index = 0;
    index < candidates.length;
    index += 1
  ) {
    const candidate =
      candidates[index];

    // The model interprets the original prompt. The existing build-ai parser
    // and stack compatibility gate validate its result without overwriting it.
    const planner = createCandidatePlanner(candidate, index, input.metering);

    try {
      const plan =
        await planBuildProjectFromPrompt({
          prompt:
            input.prompt,
          media:
            input.media,
          planner,
        });

      attempts.push({
        provider:
          candidate.provider,
        model:
          candidate.model,
        outcome:
          "success",
      });

      return {
        plan,
        routing: {
          mode,
          profile: profileFromValidatedSpecification(plan.specification),
          selected: {
            provider:
              candidate.provider,
            model:
              candidate.model,
          },
          attempts,
        },
      };
    } catch (error) {
      lastError = error;

      const retry =
        mode === "auto" &&
        shouldEscalate(
          error,
        ) &&
        index <
          candidates.length - 1;

      attempts.push({
        provider:
          candidate.provider,
        model:
          candidate.model,
        outcome:
          error instanceof
          BuildAiPlanningError
            ? "validation-failed"
            : "provider-unavailable",
      });

      if (!retry) {
        throw error;
      }
    }
  }

  throw (
    lastError ??
    new Error(
      "ZoeBuild AI routing exhausted without a result.",
    )
  );
}

return planCostAwareZoeBuildProject;
}
