import type {createProjectAgent} from "@zoeskoul/ai-core/buildAgent";
import {activityReader,ZoeProjectAgentError} from "@zoeskoul/ai-core/buildAgentContract";
import {runWorkflow,type Authority} from "@zoeskoul/ai-client/workflow";
import {normalizeZoeAgentPublicUpdate} from "./zoeChatActivity";
import {publicZoeActivityText} from "./zoePublicActivityText";
import {ZoeAiCreditShortageError} from "../billing/creditShortage";

export * from "@zoeskoul/ai-core/buildAgentContract";
export {ZOE_AGENT_STEPS_PER_SLICE as ZOE_PROJECT_AGENT_MAX_STEPS} from "@zoeskoul/ai-core/zoeAgentStepBudget";
export const readZoeProjectAgentActivityAction=activityReader({normalizeZoeAgentPublicUpdate,publicZoeActivityText});
export function enabledMailProposals(){return process.env.NODE_ENV==="production" ? process.env.ZOEMAIL_PRODUCTION_ENABLED==="1" && process.env.ZOEMAIL_AI_ENABLED==="1" && (process.env.ZOEMAIL_DIRECTORY_ENABLED==="1"?!!process.env.ZOEMAIL_DIRECTORY_AI_KEY:!!process.env.ZOEMAIL_AI_ROUTES) : process.env.ZOEMAIL_AI_ENABLED==="1" && !!process.env.ZOEMAIL_GATEWAY_SECRET;}
type Agent=ReturnType<typeof createProjectAgent>["runZoeProjectAgent"];
export type AgentAuthority={authority?:Authority,editPolicy?:object};
export const runZoeProjectAgent=async({authority,...input}:Parameters<Agent>[0]&AgentAuthority):ReturnType<Agent>=>{
  if(!authority)throw Error("GENERATION_BINDING_INVALID");
  const result=await runWorkflow(authority,"project",{...input,mailProposalsEnabled:enabledMailProposals()});
  if(result.kind==="credit")throw new ZoeAiCreditShortageError();
  if(result.kind==="agent"){
    type Args=ConstructorParameters<typeof ZoeProjectAgentError>;
    throw new ZoeProjectAgentError(result.code as Args[0],result.progress as Args[1],result.pause as Args[2]);
  }
  if(result.kind!=="done")throw Error("ZOEAI_AGENT_UNAVAILABLE");
  return result.value as Awaited<ReturnType<Agent>>;
};
