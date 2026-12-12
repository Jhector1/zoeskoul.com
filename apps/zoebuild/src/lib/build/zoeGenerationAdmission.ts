import "server-only";
import {durableGenerationBinding,generationGrantForRequest,type GenerationGrant,type GenerationScope} from "./zoeDurableGenerationGrant";
import {ZoeAgentExecutionError} from "./zoeAgentExecution";

export async function acquireGenerationAdmission(req:Request,input:GenerationScope&{route:GenerationGrant["route"];body:Record<string,unknown>;funding:GenerationGrant["funding"]}){
  const bound=durableGenerationBinding(req);
  // Only the journal supervisor may supply execution ownership. Submission
  // commands may create durable rows, but cannot acquire model execution here.
  if(!bound||input.body.autoContinue!==true)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  if(bound.scope.projectId!==input.projectId||bound.scope.userId!==input.userId||bound.scope.operationId!==input.operationId||bound.scope.sourceVersion!==input.sourceVersion||bound.grant.funding!==input.funding)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  await bound.ownership.check();
  const grant=generationGrantForRequest(req,input,input.route,input.body,input.funding);
  if(!grant)throw new ZoeAgentExecutionError("AGENT_EXECUTION_SCOPE_CHANGED");
  return {ownership:bound.ownership,supervisorOwned:true,continuationGrant:grant,recoveryOf:bound.priorRunning?bound.scope.rowId:undefined,queueOf:!bound.priorRunning&&input.sourceVersion>0?bound.scope.rowId:undefined};
}
