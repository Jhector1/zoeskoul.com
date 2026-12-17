import { isZoeOperationUuid } from "./aiBillingOperationIdentity";
import { INITIAL_BUILD_PROMPT_MAX_CHARS } from "./starterProjectSpecifications";
import { parseZoeChatSubmission } from "./zoeChatHistoryContract";

/** Initial launch is not an execution authorization or billing receipt. */
export type InitialBuildGeneration = Readonly<{ operationId: string; prompt: string }>;
export function parseInitialBuildGeneration(value: unknown): InitialBuildGeneration | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (Object.keys(raw).length !== 2 || !isZoeOperationUuid(raw.operationId) || typeof raw.prompt !== "string") return null;
  const operationId = raw.operationId.toLowerCase();
  const prompt = raw.prompt.trim();
  if (prompt.length > INITIAL_BUILD_PROMPT_MAX_CHARS || prompt.includes("\u0000") || !parseZoeChatSubmission({clientTurnId: operationId, role: "user", text: prompt})) return null;
  return {operationId, prompt};
}

/** Only a confirmed, exact creation receipt may navigate the browser. */
export function readInitialBuildLaunchReceipt(value:unknown,operationId:string):{buildProjectId:string;operationId:string}|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const payload=value as Record<string,unknown>;
  if(payload.ok!==true||!payload.launch||typeof payload.launch!=="object"||Array.isArray(payload.launch))return null;
  const launch=payload.launch as Record<string,unknown>;
  if(!isZoeOperationUuid(operationId)||launch.operationId!==operationId||launch.initialSourceVersion!==0||
    typeof launch.buildProjectId!=="string"||! /^[A-Za-z0-9_-]{1,48}$/.test(launch.buildProjectId))return null;
  return {buildProjectId:launch.buildProjectId,operationId};
}
