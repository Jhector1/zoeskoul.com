import type {claimZoeAgentExecution} from "./zoeAgentExecution";

export const ZOE_INTENT_EDIT_HANDOFF_HEADER="x-zoe-intent-edit-handoff";
type Claim=Awaited<ReturnType<typeof claimZoeAgentExecution>>;
type Scope=Readonly<{userId:string;buildProjectId:string;sourceVersion:number;operationId:string;executionId:string;funding:"paid"|"free_generation"}>;
type Handoff=Readonly<{scope:Scope;execution:Claim;retain:(work:Promise<unknown>)=>void}>;
// Only an in-process Request created by the authenticated intent route can
// carry this claim. A header, JSON property, or a new Request cannot recover it.
const pending=new WeakMap<Request,Handoff>();
export function bindZoeIntentEditHandoff(request:Request,handoff:Handoff):void {
  if(pending.has(request))throw Error("AGENT_INTENT_HANDOFF_CONFLICT");
  pending.set(request,handoff);
}
export function takeZoeIntentEditHandoff(request:Request,scope:Scope):Handoff|undefined {
  const handoff=pending.get(request);
  if(!handoff)return undefined;
  pending.delete(request);
  const original=handoff.scope;
  if(original.userId!==scope.userId||original.buildProjectId!==scope.buildProjectId||original.sourceVersion!==scope.sourceVersion||original.operationId!==scope.operationId||original.executionId!==scope.executionId||original.funding!==scope.funding)
    throw Error("AGENT_INTENT_HANDOFF_SCOPE_CHANGED");
  return handoff;
}
