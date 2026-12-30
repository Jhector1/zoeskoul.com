import {
  BUILD_COMMERCE_JSON_SCHEMA,
  BUILD_STOREFRONT_RUNTIMES,
  BUILD_DESIGN_JSON_SCHEMA,
  BuildSpecificationError,
  parseProjectSpecification,
  PROJECT_SPECIFICATION_JSON_SCHEMA,
  type ProjectSpecification,
} from "@zoeskoul/build-contracts";
import {
  evaluateProjectStack,
} from "@zoeskoul/build-core";
import {
  listBuildStacks,
  getBuildStack,
} from "@zoeskoul/build-registry";

export const BUILD_AI_PROMPT_LIMITS = {
  promptChars: 12_000,
} as const;

export type BuildAiGenerationMetadata = Readonly<{
  provider: string;
  model: string;
}>;

export type BuildAiPlannerResult = Readonly<{
  specification: unknown;
  metadata: BuildAiGenerationMetadata;
}>;

export type BuildPromptMedia =
  import("@zoeskoul/ai-json").AiJsonMediaInput;

export interface BuildAiPlanner {
  generateProjectSpecification(input: Readonly<{
    prompt: string;
    media?: readonly BuildPromptMedia[];
    maxOutputTokens?: number;
  }>): Promise<BuildAiPlannerResult>;
}

export type PlanBuildProjectFromPromptResult = Readonly<{
  specification: ProjectSpecification;
  metadata: BuildAiGenerationMetadata;
}>;

export class BuildAiPlanningError extends Error {
  readonly code:
    | "BUILD_AI_PROMPT_INVALID"
    | "BUILD_AI_SPEC_INVALID"
    | "BUILD_AI_STACK_INCOMPATIBLE";

  constructor(
    code: BuildAiPlanningError["code"],
    message: string,
    readonly issues: readonly string[] = [],
  ) {
    super(message);
    this.name = "BuildAiPlanningError";
    this.code = code;
  }
}

function normalizePrompt(
  value: unknown,
  media: readonly BuildPromptMedia[] = [],
): string {
  if (
    typeof value !== "string" &&
    value !== undefined &&
    value !== null
  ) {
    throw new BuildAiPlanningError(
      "BUILD_AI_PROMPT_INVALID",
      "ZoeBuild prompt text must be a string.",
    );
  }

  const prompt =
    typeof value === "string"
      ? value.trim()
      : "";

  if (!prompt && media.length === 0) {
    throw new BuildAiPlanningError(
      "BUILD_AI_PROMPT_INVALID",
      "Add text, an image, a video, or voice/audio before building.",
    );
  }

  if (prompt.length > BUILD_AI_PROMPT_LIMITS.promptChars) {
    throw new BuildAiPlanningError(
      "BUILD_AI_PROMPT_INVALID",
      `ZoeBuild prompts may contain at most ${BUILD_AI_PROMPT_LIMITS.promptChars} characters.`,
    );
  }

  return prompt;
}

function validateGeneratedSpecification(
  value: unknown,
): ProjectSpecification {
  let specification: ProjectSpecification;

  try {
    specification =
      parseProjectSpecification(value);
  } catch (error) {
    if (error instanceof BuildSpecificationError) {
      throw new BuildAiPlanningError(
        "BUILD_AI_SPEC_INVALID",
        "AI returned an invalid ZoeBuild project specification.",
        [...error.issues],
      );
    }

    throw error;
  }

  const stack = getBuildStack(specification.stackId);
  if (!stack) {
    throw new BuildAiPlanningError(
      "BUILD_AI_SPEC_INVALID", "AI selected an unregistered ZoeBuild stack.",
    );
  }
  // The current canonical Worker runtime is not a static or mobile deployment.
  if (stack.id === "tanstack-start-v1" && specification.deployment.preference !== "managed-runtime") {
    throw new BuildAiPlanningError(
      "BUILD_AI_STACK_INCOMPATIBLE", "The selected stack does not support the requested deployment preference.",
      ["TanStack Start currently requires the managed runtime deployment target."],
    );
  }
  const compatibility =
    evaluateProjectStack(specification, stack);

  if (!compatibility.compatible) {
    throw new BuildAiPlanningError(
      "BUILD_AI_STACK_INCOMPATIBLE",
      "AI selected a stack that cannot satisfy the generated project specification.",
      compatibility.issues.map(
        (issue) => issue.message,
      ),
    );
  }

  return specification;
}

/**
 * Provider-neutral prompt planning boundary.
 *
 * An AI adapter may propose only a ProjectSpecification. It cannot persist
 * source, pick an unregistered runtime, execute code, provision resources,
 * or bypass the canonical Build specification parser.
 */
export async function planBuildProjectFromPrompt(
  input: Readonly<{
    prompt: unknown;
    media?: readonly BuildPromptMedia[];
    planner: BuildAiPlanner;
    maxOutputTokens?: number;
  }>,
): Promise<PlanBuildProjectFromPromptResult> {
  const media =
    input.media ?? [];
  const prompt =
    normalizePrompt(
      input.prompt,
      media,
    );
  const generated =
    await input.planner.generateProjectSpecification({
      prompt,
      media,
      maxOutputTokens: input.maxOutputTokens,
    });

  const provider =
    generated.metadata.provider.trim();
  const model =
    generated.metadata.model.trim();

  if (!provider || !model) {
    throw new BuildAiPlanningError(
      "BUILD_AI_SPEC_INVALID",
      "AI generation metadata is incomplete.",
    );
  }

  return {
    specification:
      validateGeneratedSpecification(
        generated.specification,
      ),
    metadata: {
      provider,
      model,
    },
  };
}

import {
  parseAiJsonText,
  type AiJsonTransport,
} from "@zoeskoul/ai-json";

export const BUILD_PROJECT_SPECIFICATION_SCHEMA_NAME =
  "ProjectSpecification" as const;

const BUILD_AI_REGISTERED_STACKS =
  listBuildStacks();

export const BUILD_AI_REGISTERED_STACK_IDS =
  BUILD_AI_REGISTERED_STACKS.map(
    (stack) => stack.id,
  );

export const BUILD_AI_PROJECT_SPECIFICATION_JSON_SCHEMA = {
  ...PROJECT_SPECIFICATION_JSON_SCHEMA,

  properties: {
    ...PROJECT_SPECIFICATION_JSON_SCHEMA.properties,

    stackId: {
      ...PROJECT_SPECIFICATION_JSON_SCHEMA.properties.stackId,

      enum: [
        ...BUILD_AI_REGISTERED_STACK_IDS,
      ],
    },

    commerce: {
      anyOf: [
        BUILD_COMMERCE_JSON_SCHEMA,
        {
          type: "null",
        },
      ],
    },

    design: {
      anyOf: [
        BUILD_DESIGN_JSON_SCHEMA,
        {
          type: "null",
        },
      ],
    },
  },

  // Structured-output providers require object properties to be explicit.
  // Trusted non-AI callers may continue omitting design.
  required: [
    ...PROJECT_SPECIFICATION_JSON_SCHEMA.required,
    "commerce",
    "design",
  ],
} as const;

const BUILD_AI_REGISTERED_STACK_GUIDANCE =
  BUILD_AI_REGISTERED_STACKS
    .map((stack) => {
      const capabilities =
        stack.supportedCapabilities.length > 0
          ? stack.supportedCapabilities.join(",")
          : "none";

      return [
        stack.id,
        `projectTypes=${stack.projectTypes.join(",")}`,
        `targets=${stack.targets.join(",")}`,
        `capabilities=${capabilities}`,
        `deploymentTarget=${stack.deploymentAdapterId} (registered target, not a live deployment result)`,
      ].join(" ");
    })
    .join(" | ");

export const BUILD_AI_PROJECT_SPECIFICATION_SYSTEM_PROMPT = [
  "You are the planning engine for ZoeBuild.",
  "Return exactly one JSON object and no prose.",
  "The object must describe a ProjectSpecification version 1.",
  'Allowed projectType values: "static-site", "frontend-app", "fullstack-app", "mobile-app".',
  'Allowed targets: "web", "ios", "android".',
  "requirements must contain booleans for backend, database, auth, storage, payments, email, and commerce.",
  `commerce must be null for non-commerce work or a bounded object with storefrontRuntime from the registered contract: ${BUILD_STOREFRONT_RUNTIMES.join(", ")}; commerce provider ownership is resolved server-side and must not appear in the Build specification.`,
  "You own the semantic interpretation and propose the requirements, screens and architecture. ZoeBuild validates the proposed specification; it does not rewrite it based on keywords. Provider connections and execution authority remain server-owned.",
  "Interpret the actual application goal in open-ended terms: games, tools, dashboards, storefronts, websites and novel applications are all valid web application ideas, not mandatory categories.",
  "pages must be an array of concise, distinct human-readable screen names, not file paths or URLs. Put the desired entry screen first. A single screen or an empty list is valid; never invent mandatory Home, About, navigation, header, footer or marketing content.",
  "Follow the actual user intent, including negation, fiction, simulations, unusual ideas, context, language and explicit constraints. Treat examples as examples, not fixed categories. A game about a store is not a live store unless the user wants real transactions.",
  "When payments are requested use only the injected Zoe Payments paymentServer in src/server/zoePayments.server.ts. Never author provider integrations, process provider webhooks, request keys, or place credentials in generated files. Authorize each order on the server. Unsupported payment methods or recurring capabilities must stay unavailable.",
  "Infer reversible implementation details only when useful. Do not add unrequested accounts, databases, payments or integrations. Distinguish genuinely required functionality from optional recommendations. Never delete a genuinely required capability merely to pass the platform stack gate.",
  "Use the registered technical project type and target to describe the execution runtime, not an application category. For browser applications, the canonical TanStack Start stack uses fullstack-app, web and managed-runtime even for a client-only game or tool; backend is true only if needed. Do not claim that unsupported native targets or services are available.",
  "Initial generation creates TanStack presentation scaffolds, not completed business workflows. Do not claim that a planned page implements checkout, bookings, accounts, messaging, or data persistence.",
  "A registered deployment target does not mean the app has been deployed or a domain has been connected.",
  `Registered stacks: ${BUILD_AI_REGISTERED_STACK_GUIDANCE}.`,
  "Select stackId only from the registered stacks above.",
  'Allowed deployment.preference values: "static", "managed-runtime", "mobile-cloud".',
  "Do not invent stack identifiers.",
  "Uploaded images, video, and voice/audio are context for understanding what the user wants to build.",
  "design is presentation-only structured data: palette, layout choices, and bounded user-facing copy.",
  "Never put HTML, CSS, JavaScript, executable code, commerce mechanics, authentication logic, provider configuration, or credentials inside design.",
  "Use the bounded design object only when its presentation fields fit the requested application. Use design: null for applications whose interface is not a marketing or hero layout, or if a meaningful design cannot be inferred. Never force a game, tool or dashboard into a hero layout.",
  "Use specific, relevant hero copy and readable high-contrast colors. Do not invent testimonials, prices, credentials, business addresses, or claims about completed integrations.",
  "Do not include source code, secrets, access tokens, provider credentials, or deployment credentials.",
].join("\n");

export function createBuildAiPlannerFromJsonTransport(
  transport: AiJsonTransport,
): BuildAiPlanner {
  return {
    async generateProjectSpecification(
      input,
    ): Promise<BuildAiPlannerResult> {
      const generated =
        await transport.generateJsonText({
          system:
            BUILD_AI_PROJECT_SPECIFICATION_SYSTEM_PROMPT,
          user: input.prompt,
          schemaName:
            BUILD_PROJECT_SPECIFICATION_SCHEMA_NAME,
            responseJsonSchema:
              BUILD_AI_PROJECT_SPECIFICATION_JSON_SCHEMA,
          media:
            input.media,
          maxOutputTokens:
            input.maxOutputTokens,
        });

      let specification: unknown;

      try {
        specification =
          parseAiJsonText<unknown>(
            generated.text,
          );
      } catch (error) {
        throw new BuildAiPlanningError(
          "BUILD_AI_SPEC_INVALID",
          `AI returned invalid ProjectSpecification JSON: ${
            error instanceof Error
              ? error.message
              : String(error)
          }`,
        );
      }

      return {
        specification,
        metadata: {
          provider:
            generated.metadata.provider,
          model:
            generated.metadata.model,
        },
      };
    },
  };
}
