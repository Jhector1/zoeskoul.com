import {isSourceSaveWarning,type ZoeSourceSaveWarning} from "./zoeSourceSaveWarning";
import type { ZoeSourceEditProposal } from "./zoeTargetedSourceEdit";
import type {ZoeStoredAssistantReply} from "./zoeChatHistoryContract";

export type ZoeGenerationPause = Readonly<{
  nextStep:number; stagedFiles:number; madeProgress:boolean; message:string;
}>;
/** A committed result is distinct from a proposal. It never authorizes another save. */
export type ZoeGenerationCommit=Readonly<{baseVersion:number;sourceVersion:number;productionBuild:"passed"|"not-run";sourceWarning?:ZoeSourceSaveWarning;chatReceiptStored:true;outcome?:"verified"|"saved-with-warnings"}>;
export function readZoeGenerationCommit(value:unknown):ZoeGenerationCommit|null {
  if(!value||typeof value!=="object")return null;
  const v=value as Record<string,unknown>;
  if(typeof v.baseVersion!=="number"||!Number.isSafeInteger(v.baseVersion)||v.baseVersion<0||
    typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion!==v.baseVersion+1||
    v.chatReceiptStored!==true)return null;
  if(v.productionBuild==="not-run"&&isSourceSaveWarning(v.sourceWarning)&&v.verification===undefined)
    return {baseVersion:v.baseVersion,sourceVersion:v.sourceVersion,productionBuild:"not-run",sourceWarning:v.sourceWarning,chatReceiptStored:true,outcome:"saved-with-warnings"};
  if(v.productionBuild!=="passed"||v.sourceWarning!==undefined)return null;
  const outcome=(v.verification as {outcome?:unknown}|undefined)?.outcome??v.outcome;
  return {baseVersion:v.baseVersion,sourceVersion:v.sourceVersion,productionBuild:"passed",chatReceiptStored:true,
    ...(outcome==="verified"||outcome==="saved-with-warnings"?{outcome}:{})};
}
/** Both existing session choices must be explicitly carried by this request. */
export function requestedZoeBackgroundSave(autoContinue:unknown,autoApplyVerified:unknown):boolean {
  return autoContinue===true&&autoApplyVerified===true;
}
export type ZoeGenerationReply = Readonly<{
  ok?:boolean; code?:string; message?:string; proposal?:ZoeSourceEditProposal|null;
  clarification?:string|null; reasoningSummary?:string; paused?:ZoeGenerationPause; storedReply?:ZoeStoredAssistantReply; committed?:ZoeGenerationCommit;
}>;
export function readZoeGenerationPause(value:unknown):ZoeGenerationPause|null {
  if(!value || typeof value!=="object")return null;
  const p=value as Record<string,unknown>;
  if(typeof p.nextStep!=="number" || !Number.isSafeInteger(p.nextStep) || p.nextStep<0 || p.nextStep>2_147_483_647 || (p.nextStep===0 && p.madeProgress!==false) ||
     typeof p.stagedFiles!=="number" || !Number.isSafeInteger(p.stagedFiles) || p.stagedFiles<0 ||
     typeof p.madeProgress!=="boolean" || typeof p.message!=="string" || p.message.length>1000)return null;
  return {nextStep:p.nextStep,stagedFiles:p.stagedFiles,madeProgress:p.madeProgress,message:p.message};
}
/** The auto-continue choice carried by an explicitly submitted request authorizes continuation of
 * this exact task while it is making monotonic durable progress. Each resumed
 * request still passes through the server's task, owner, funding and ordinal
 * gates. Never retry a failed, unknown, canceled, stale, non-progressing or
 * unfunded request. */
// An execution authorization is bounded, not the lifetime of a project or
// draft. Explicit resume can authorize another window without losing source.
export const ZOE_MAX_AUTOMATIC_RESUMES = 4;
export const ZOE_MAX_EXISTING_EDIT_AUTOMATIC_RESUMES = 2;
export async function continueZoeGeneration(input:Readonly<{
  initial:ZoeGenerationReply|null; enabled:boolean; afterStep:number; maxAutomaticResumes?:number;
  check:()=>void; onPause:(pause:ZoeGenerationPause)=>void;
  resume:(pause:ZoeGenerationPause)=>Promise<ZoeGenerationReply|null>;
}>):Promise<ZoeGenerationReply|null> {
  let reply=input.initial, previous=input.afterStep, resumed=0;
  const max=input.maxAutomaticResumes??ZOE_MAX_AUTOMATIC_RESUMES;
  if(!Number.isSafeInteger(max)||max<0||max>ZOE_MAX_AUTOMATIC_RESUMES)throw Error("GENERATION_CONTINUATION_BUDGET_INVALID");
  while(true){
    const pause=reply?.ok===true?readZoeGenerationPause(reply.paused):null;
    if(!pause || reply?.proposal || reply?.clarification || !input.enabled || !pause.madeProgress || pause.nextStep<=previous)break;
    if(resumed>=max)return {...reply,paused:{...pause,madeProgress:false,message:`Automatic generation reached its execution budget. ${pause.stagedFiles} generated file(s) are preserved. Review the draft before resuming; the verified revision is unchanged.`}};
    input.check(); input.onPause(pause); previous=pause.nextStep;resumed++;
    reply=await input.resume(pause); input.check();
  }
  return reply;
}
