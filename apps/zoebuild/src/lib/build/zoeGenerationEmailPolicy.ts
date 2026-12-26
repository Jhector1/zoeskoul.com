import {createHash} from "node:crypto";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import type {ZoeGenerationCompletionOutcome} from "./zoeGenerationCompletionEmail";

export type GenerationEmailRun=Readonly<{
  id:string; status:string; errorCode:string|null; completedAt:Date|null;
  lane:"execution"|"queue"|"stop"; continuation:boolean;
}>;
export function generationEmailId(userId:string,projectId:string,operationId:string,rootExecutionId:string){
  return createHash("sha256").update(JSON.stringify(["zoe-generation-email-v1",userId,projectId,operationId,rootExecutionId])).digest("hex");
}
export function verifiedGenerationMailbox(value:{email:string|null;emailVerified:Date|null}|null|undefined){
  const email=value?.email?.trim();
  return value?.emailVerified&&email&&email.length<=254&&/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)?email:null;
}
export function generationMailboxSha256(email:string){return createHash("sha256").update(email).digest("hex");}
export function validGenerationEmailRoot(value:unknown):value is string{return isZoeOperationUuid(value)&&value===value.toLowerCase();}
/** Queue success only means handoff. A reconstructed epoch is never terminal.
 * Read the entire exact recovery chain in one database snapshot. Ambiguous
 * evidence cannot authorize a send. An initial queue with a revoked grant is
 * paused and requires an explicit new authorization (or an exact Stop). */
export function generationEmailOutcome(rows:readonly GenerationEmailRun[]):ZoeGenerationCompletionOutcome|null{
  if(rows.length>100||rows.some(r=>r.lane==="execution"&&r.status==="running"||r.lane==="queue"&&r.status==="queued"&&r.continuation))return null;
  const terminal=rows.filter(r=>r.lane==="execution"&&r.errorCode!=="AGENT_EXECUTION_RECONSTRUCTED");
  if(terminal.length>1)return null;
  const outcome=(r:GenerationEmailRun):ZoeGenerationCompletionOutcome|null=>r.completedAt&&!r.continuation&&(r.status==="succeeded"||r.status==="failed"||r.status==="canceled")?r.status:null;
  if(terminal.length===1)return outcome(terminal[0]!);
  const queue=rows.filter(r=>r.lane==="queue");
  if(queue.length!==1)return null;
  const q=queue[0]!;
  if(rows.some(r=>r.lane==="stop"&&r.status==="canceled"&&r.errorCode==="AGENT_EXECUTION_STOP_REQUESTED"&&!!r.completedAt)&&!q.continuation)return "canceled";
  if(q.status==="failed"||q.status==="canceled")return outcome(q);
  if(q.status==="queued"&&!q.continuation)return "failed";
  return null;
}
