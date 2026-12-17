import type {ZoeGenerationReply} from "./zoeGenerationContinuation";
import type {ZoeAgentCheckpointDraft,ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

export type StandaloneRepairHandoff=Readonly<{snapshotSha256:string;nextStep:number;planSha256?:string;action:"standalone-compiler-preflight-rejected"|"standalone-browser-rejected"}>;
/** Compiler rejection binds source; browser rejection binds source and plan.
 * Missing historical plan identity fails closed. */
export function previouslyRejectedStandaloneCandidate(observations:ZoeAgentCheckpointState["observations"],key:"snapshotSha256"|"draftSha256",digest:string,planSha256?:string):boolean{
 return observations.some(o=>o.arguments[key]===digest&&(o.action==="standalone-compiler-preflight-rejected"||(o.action==="standalone-browser-rejected"&&(!planSha256||typeof o.arguments.planSha256!=="string"||o.arguments.planSha256===planSha256))));
}
export function previouslyRejectedStandaloneSnapshot(state:ZoeAgentCheckpointState,snapshotSha256:string,planSha256?:string):boolean{
 return previouslyRejectedStandaloneCandidate(state.observations,"snapshotSha256",snapshotSha256,planSha256);
}
/** Only the exact durable same-ordinal repair transition may trigger the next
 * model slice. Never use a generic HTTP failure or browser-supplied flag. */
export function matchesStandaloneRepairHandoff(draft:ZoeAgentCheckpointDraft|null|undefined,handoff:StandaloneRepairHandoff):draft is ZoeAgentCheckpointDraft{
 const state=draft?.state,last=state?.observations.at(-1);
 return (draft?.funding==="paid"||draft?.funding==="free_generation")&&state?.sourceScope==="standalone-draft"&&state.phase==="working"&&state.nextStep===handoff.nextStep&&!state.standaloneDependencyPreparation&&state.stagedEdits.length>0&&last?.action===handoff.action&&last.arguments.snapshotSha256===handoff.snapshotSha256&&(handoff.planSha256===undefined||last.arguments.planSha256===handoff.planSha256);
}

/** Resume a freshly persisted rejection even when it did not consume a model
 * ordinal. Ordinary slice continuation still requires monotonic model progress.
 * The caller's actual execution, ownership and funding checks own authorization. */
export async function continueStandaloneRepair(input:Readonly<{
 enabled:boolean;initialResume:boolean;
 run:(resume:boolean)=>Promise<{outcome:ZoeGenerationReply;handoff:StandaloneRepairHandoff|null}>;
 authorize:()=>Promise<void>;
 read:()=>Promise<ZoeAgentCheckpointDraft|null|undefined>;
 restore:(draft:ZoeAgentCheckpointDraft)=>void;
 conflict:()=>never;
}>):Promise<ZoeGenerationReply>{
 const seen=new Set<string>();let resume=input.initialResume;
 for(;;){
  const {outcome,handoff}=await input.run(resume);
  const rejectionKey=handoff?`${handoff.snapshotSha256}:${handoff.planSha256??"source"}`:"";
  if(!input.enabled||!handoff||outcome.ok!==true||!outcome.paused||seen.has(rejectionKey))return outcome;
  await input.authorize();
  const current=await input.read();
  if(!matchesStandaloneRepairHandoff(current,handoff))return input.conflict();
  seen.add(rejectionKey);input.restore(current);resume=true;
 }
}
