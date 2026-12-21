export const PUBLICATION_PHASES = ["AUTHORIZATION","SAVED_SOURCE","HOSTNAME","PRODUCTION_BUILD","ARTIFACT_STORAGE","HOSTED_RUNTIME"] as const;
export type PublicationPhase=typeof PUBLICATION_PHASES[number];
export const PUBLICATION_PHASE_LABELS:Record<PublicationPhase,string>={AUTHORIZATION:"Checking publishing authorization",SAVED_SOURCE:"Verifying saved revision",HOSTNAME:"Preparing site address",PRODUCTION_BUILD:"Building production application",ARTIFACT_STORAGE:"Storing and verifying build artifact",HOSTED_RUNTIME:"Preparing and activating hosted runtime"};
/** Milestone estimate, not elapsed build time. Reserve completion for confirmation. */
export function publicationStageProgress(phase:PublicationPhase|null|undefined):number {
 const index=phase?PUBLICATION_PHASES.indexOf(phase):-1;
 return index<0?5:Math.round((index+1)*90/PUBLICATION_PHASES.length);
}
const prefix="Hosted publication phase: ";
export const publicationPhaseSummary=(phase:PublicationPhase)=>prefix+phase;
export function readPublicationPhase(summary:unknown):PublicationPhase|null{
 return PUBLICATION_PHASES.find(phase=>summary===publicationPhaseSummary(phase))??null;
}

export const PUBLICATION_RETRY_DELAYS_MS=[2000,5000,10000,30000,60000] as const;
export const PUBLICATION_RETRY_RECONCILIATION_MS=30*60_000;
export const PUBLICATION_RETRY_PENDING_SUMMARY="Hosted publication automatic retry pending";
export type PublicationRetry=Readonly<{count:number;notBeforeMs?:number;deadlineMs?:number}>;
export function parsePublicationRetry(value:unknown):PublicationRetry|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(typeof v.count!=="number"||!Number.isSafeInteger(v.count)||v.count<0||v.count>PUBLICATION_RETRY_DELAYS_MS.length)return null;
 if(Object.keys(v).length===1&&v.count>0)return {count:v.count};
 if(Object.keys(v).length!==3||v.count>=PUBLICATION_RETRY_DELAYS_MS.length||typeof v.notBeforeMs!=="number"||!Number.isSafeInteger(v.notBeforeMs)||v.notBeforeMs<=0||typeof v.deadlineMs!=="number"||!Number.isSafeInteger(v.deadlineMs)||v.deadlineMs-v.notBeforeMs!==PUBLICATION_RETRY_RECONCILIATION_MS)return null;
 return {count:v.count,notBeforeMs:v.notBeforeMs,deadlineMs:v.deadlineMs};
}
export function schedulePublicationRetry(prior:PublicationRetry|undefined,now:number):PublicationRetry|null{
 const count=prior?.count??0,delay=PUBLICATION_RETRY_DELAYS_MS[count];
 if(delay===undefined||prior?.notBeforeMs!==undefined)return null;
 const notBeforeMs=now+delay;
 return {count,notBeforeMs,deadlineMs:notBeforeMs+PUBLICATION_RETRY_RECONCILIATION_MS};
}
export type PublicationRetryView=Readonly<{attempt:number;maxAttempts:number;state:"reconciling"|"retrying"|"exhausted";notBeforeMs?:number}>;
