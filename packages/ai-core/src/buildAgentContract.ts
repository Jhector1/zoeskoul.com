import {offeredProjectTools,type ProjectAction} from './tools';
import { parseAiJsonText, type AiJsonRequest } from "@zoeskoul/ai-json";
import type { WorkspaceStateV2 } from "@zoeskoul/learner-workspace/ide/types";
import {classifyZoeProposalRejection,readZoeProposalRejectionCategory,type ZoeProposalRejectionCategory} from "./zoeProposalRejectionEvidence";
import type {
  ZoeSourceSaveWarning,
  ShopifyApprovalProposal,
  BrowserFunctionalChecks,
  ZoeBrowserPlanCorrection,
  ZoeAgentCheckpointState,
  ZoeAgentBuildFeedback,
  buildZoeCapabilityEvidence,
  ZoeAgentImageIntent,
  ZoeAgentImagePort,
  TanstackSourceScope,
  ZoeDraftSyntaxDiagnostic
} from "../../../apps/zoebuild/src/lib/build/zoeProjectAgentPorts";

export type ZoeAgentResult = Readonly<{
  text: string;
  metadata: {reasoningSummary?: string};
  steps: number;
  fullyReadPaths: readonly string[];
  /** Server-generated terminal read result, never an application proposal. */
  databaseInspection?: string;
}>;

export type ZoeAgentFailureProgress = Readonly<{
  modelSteps: number;
  fullyReadFiles: number;
  stagedFiles: number;
  lastAction: string | null;
  actionCounts: Readonly<Record<string, number>>;
  madeProgress?: boolean;
  retainedMediaCount?: number;
  editConvergenceStalled?: true;
  equivalentRejectionBudgetExhausted?: true;
  equivalentRejectionCategory?: ZoeProposalRejectionCategory;
}>;

export class ZoeProjectAgentError extends Error {
  constructor(
    readonly code: "AGENT_INVALID_RESPONSE" | "AGENT_INSPECTION_INCOMPLETE" | "AGENT_BUILD_PAUSED" | "AGENT_MEDIA_PAUSED" | "AGENT_SHOPIFY_APPROVAL_REQUIRED",
    readonly progress?: ZoeAgentFailureProgress,
    readonly verificationPause?: ZoeAgentCheckpointState["verificationPause"],
  ) {
    super(code);
    this.name = "ZoeProjectAgentError";
  }
}

export function enabledMailProposals(){return process.env.NODE_ENV==="production" ? process.env.ZOEMAIL_PRODUCTION_ENABLED==="1" && process.env.ZOEMAIL_AI_ENABLED==="1" && !!process.env.ZOEMAIL_AI_ROUTES : process.env.ZOEMAIL_AI_ENABLED==="1" && !!process.env.ZOEMAIL_GATEWAY_SECRET;}
/** A server-supplied media catalog/selection tool. Optional existing-image optimization uses a separately admitted storage operation. Never generation or source save. */
export type ZoeAgentMediaTool = (action:Readonly<{kind:"media_list"|"media_select";path:string;query:string}>)=>Promise<unknown>;
export type ZoeShopifyDiscoveryPort=Readonly<{binding:string;read:(action:Readonly<{path:string;query:string}>)=>Promise<unknown>;approval?:Readonly<{media?:true;propose:(query:string)=>Promise<ShopifyApprovalProposal|null>;receipt:(write:ShopifyApprovalProposal)=>Promise<unknown>}>}>;
export type ZoeDatabaseSchemaPort=Readonly<{binding:string;read:(path:string)=>Promise<unknown>}>;
export function zoeProjectAgentResponseSchema(mediaAvailable=false,mediaGeneration=false,functionalVerification=false,publicProgress=false,shopifyDiscovery=false,databaseSchema=false,pagePlanning=false) {
  return {
    type: "object", additionalProperties: false,
    required: ["kind", "path", "query", "prefix", "offset", "limit", "summary", "edits", "patches", "reads", ...(publicProgress?["publicUpdate"]:[])],
    properties: {
      kind: {type: "string", enum: offeredProjectTools({pagePlanning,mediaAvailable,mediaGeneration,functionalVerification,shopifyDiscovery,databaseSchema,mail:enabledMailProposals()})},
      path: {type: "string"},
      query: {type: "string"},
      prefix: {type: "string"},
      offset: {type: "integer"},
      limit: {type: "integer"},
      summary: {type: "string"},
      ...(publicProgress?{publicUpdate:{type:"string"}}:{}),
      edits: {type: "array", items: {
        type: "object", additionalProperties: false, required: ["path", "content", "create"],
        properties: {path: {type: "string"}, content: {type: "string"}, create: {type: "boolean"}},
      }},
      patches: {type: "array", items: {
        type: "object", additionalProperties: false, required: ["path", "before", "after", "offset", "sha256"],
        properties: {path: {type: "string"}, before: {type: "string"}, after: {type: "string"}, offset: {type: "integer"}, sha256: {type: "string"}},
      }},
      reads: {type: "array", items: {
        type: "object", additionalProperties: false, required: ["path", "offset", "limit"],
        properties: {path: {type: "string"}, offset: {type: "integer"}, limit: {type: "integer"}},
      }},
    },
  };
}

export type InspectionAction = Readonly<{
  kind: ProjectAction;
  path: string; query: string; prefix: string; offset: number; limit: number;
  summary: string; edits: unknown[]; patches: unknown[]; reads: unknown[]; publicUpdate?:unknown;
}>;

export class ZoeAgentActionValidationError extends ZoeProjectAgentError {
  constructor(readonly correction: string, readonly diagnosticCode="AGENT_ACTION_SCHEMA_INVALID") {
    super("AGENT_INVALID_RESPONSE");
  }
}

export function parseAction(text: string, mediaAvailable=false,mediaGeneration=false,functionalVerification=false,publicProgress=false,shopifyDiscovery=false,databaseSchema=false,pagePlanning=false): InspectionAction {
  let value: unknown;
  if (!text.trim()) throw new ZoeAgentActionValidationError("Return one complete JSON action object.");
  try {
    value = parseAiJsonText<unknown>(text);
  } catch (error) {
    if (error instanceof SyntaxError ||
        (typeof error === "object" && error !== null && "name" in error && error.name === "SyntaxError")) {
      // Never replay the provider here. The authorized agent loop may use a
      // separate remaining ordinal for a corrective action.
      throw new ZoeAgentActionValidationError("The JSON could not be parsed. Escape source strings and close every string, array, and object.");
    }
    throw error;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ZoeAgentActionValidationError("Return an action object rather than an array or scalar.");
  }
  const item = value as Record<string, unknown>;
  const schema=zoeProjectAgentResponseSchema(mediaAvailable,mediaGeneration,functionalVerification,publicProgress,shopifyDiscovery,databaseSchema,pagePlanning);
  if (typeof item.kind!=="string" || !schema.properties.kind.enum.includes(item.kind))
    throw new ZoeAgentActionValidationError("Choose an action kind offered in the response schema.");
  if (Object.keys(item).some(key=>!Object.hasOwn(schema.properties,key)))
    throw new ZoeAgentActionValidationError("Remove fields outside the action schema.");
  for (const field of ["path","query","prefix","summary"] as const)
    if(typeof item[field]!=="string")throw new ZoeAgentActionValidationError(`The ${field} field must be a string.`);
  for (const field of ["offset","limit"] as const)
    if(!Number.isSafeInteger(item[field]))throw new ZoeAgentActionValidationError(`The ${field} field must be an integer.`);
  for (const field of ["edits","patches","reads"] as const)
    if((field==="edits" || item[field]!==undefined) && !Array.isArray(item[field]))
      throw new ZoeAgentActionValidationError(`The ${field} field must be an array.`);
  // Previous in-process fixtures omit fields introduced by later structured schemas.
  // Live structured provider output always includes both empty arrays.
  return { ...item, patches: item.patches ?? [], reads: item.reads ?? [] } as InspectionAction;
}

/** Read-only presentation classification using the SAME structured action
 * parser and actual offered tools. Invalid responses have no semantic label.
 * No request or checkpoint field changes; never use this result as authority. */
export function activityReader({normalizeZoeAgentPublicUpdate,publicZoeActivityText}:Pick<typeof import("../../../apps/zoebuild/src/lib/build/zoeProjectAgentPorts"),"normalizeZoeAgentPublicUpdate"|"publicZoeActivityText">){
function readZoeProjectAgentActivityAction(text:string,mediaAvailable:boolean,mediaGeneration:boolean,functionalVerification:boolean,publicProgress=false,shopifyDiscovery=false,databaseSchema=false,pagePlanning=false):{action:InspectionAction["kind"];publicUpdate?:string}|undefined {
  try{
    const selected=parseAction(text,mediaAvailable,mediaGeneration,functionalVerification,publicProgress,shopifyDiscovery,databaseSchema,pagePlanning);
    // Page planning is not accepted until the agent validates and checkpoints it.
    // Never show an unaccepted proposed sitemap as a customer-facing decision.
    const publicUpdate=publicProgress&&selected.kind!=="page_plan"?publicZoeActivityText(normalizeZoeAgentPublicUpdate(selected.publicUpdate),400):undefined;
    return {action:selected.kind,...(publicUpdate?{publicUpdate}:{})};
  }catch{return undefined;}
}

return readZoeProjectAgentActivityAction;
}
