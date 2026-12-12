import {completeAiBrowserAttempt,getOrCreateAiBrowserAttempt,type AiBrowserStorage} from "./aiBrowserAttemptRecovery";
import {readZoeSavedRepairScope,type ZoeSavedRepairScope} from "./zoeSavedRepairScope";
import type {createZoeAssistantRequestControl} from "./zoeAssistantRequestControl";

type Control=Pick<ReturnType<typeof createZoeAssistantRequestControl>,"signal"|"check"|"fetchCommand">;
type AdmissionStatus="queued"|"running"|"admitted"|"failed"|"canceled";
const statuses=new Set(["queued","running","admitted","failed","canceled","succeeded"]);
function receipt(value:unknown,id:string):AdmissionStatus|null{
  if(!value||typeof value!=="object"||!("ok" in value)||value.ok!==true||!("receipt" in value))return null;
  const r=value.receipt;
  if(!r||typeof r!=="object"||!("executionId" in r)||r.executionId!==id||!("submissionStatus" in r)||typeof r.submissionStatus!=="string"||!statuses.has(r.submissionStatus))return null;
  return r.submissionStatus==="succeeded"?"admitted":r.submissionStatus as AdmissionStatus;
}
export class ZoeFreshSubmissionError extends Error{
  constructor(readonly code:string,readonly status:number=0){super(code);this.name="ZoeFreshSubmissionError";}
}
/** Fresh saved-source editor admission. The browser retains only the existing
 * attempt identity and frozen context; the server atomically owns the user
 * turn and encrypted command. A receipt never means generation completed. */
export async function submitFreshZoeEditorCommand(input:{storage:AiBrowserStorage;projectId:string;sourceVersion:number;prompt:string;previousInstructions:readonly string[];conversation:readonly string[];autoApplyVerified:boolean;savedRepair?:ZoeSavedRepairScope;control:Control;stillCurrent:()=>boolean},transport:typeof fetch=fetch):Promise<{executionId:string;status:AdmissionStatus}>{
  const {storage,projectId,sourceVersion,control}=input;
  const check=()=>{control.check();if(!input.stillCurrent())throw new ZoeFreshSubmissionError("GENERATION_SUBMISSION_STALE");};
  check();
  const savedRepair=input.savedRepair===undefined?undefined:readZoeSavedRepairScope(input.savedRepair,sourceVersion);
  if(savedRepair===null)throw new ZoeFreshSubmissionError("GENERATION_SUBMISSION_INVALID");
  const scopeSha256=savedRepair?Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify(savedRepair)))),x=>x.toString(16).padStart(2,"0")).join(""):undefined;
  check();
  const attempt=await getOrCreateAiBrowserAttempt({storage,projectId,sourceVersion,prompt:input.prompt,files:[],previousInstructions:input.previousInstructions,conversation:input.conversation,durableAutoApplyVerified:input.autoApplyVerified,durableRepairScopeSha256:scopeSha256});
  check();
  const executionId=attempt.id,url=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`,stopUrl=`/api/build/projects/${encodeURIComponent(projectId)}/assistant/edit`;
  const query=new URLSearchParams({command:"submit",operationId:executionId,executionId,sourceVersion:String(sourceVersion)});
  const lookupUrl=`${url}?${query}`;
  // Leave the attempt intact until the editor actually acknowledges the
  // receipt. Closing or switching tabs before then retains the same identity.
  const finish=(status:AdmissionStatus)=>({executionId,status});
  // An older interrupted browser attempt has no durable submission marker.
  // Do not turn its uncertain provider operation into a new worker request.
  if(attempt.durableRepairScopeSha256!==scopeSha256)throw new ZoeFreshSubmissionError("GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED");
  if(attempt.durableAutoApplyVerified===undefined||attempt.conversation===null){
    const res=await transport(lookupUrl,{method:"GET",credentials:"same-origin",cache:"no-store",signal:control.signal}).catch(()=>null);
    const found=res?.ok?receipt(await res.json().catch(()=>null),executionId):null;
    control.check();
    if(found)return finish(found);
    throw new ZoeFreshSubmissionError("GENERATION_PREVIOUS_ATTEMPT_REVIEW_REQUIRED",res?.status);
  }
  // Reuse exact operation, turn, conversation and save authorization even
  // after a lost response. No second paid operation may be minted by retry.
  const body={command:"submit",operationId:executionId,clientTurnId:executionId,sourceVersion,body:{prompt:input.prompt,baseVersion:sourceVersion,...(savedRepair?{savedRepair}:{previousInstructions:attempt.previousInstructions}),conversation:attempt.conversation,autoContinue:true,autoApplyVerified:attempt.durableAutoApplyVerified}};
  const res=await control.fetchCommand(url,{method:"POST",credentials:"same-origin",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)},executionId,stopUrl).catch(()=>null);
  const value=await res?.json().catch(()=>null);
  control.check();
  const direct=res?.status===202?receipt(value,executionId):null;
  if(direct)return finish(direct);
  // A timeout, malformed receipt, or conflicting response never establishes
  // non-admission. Observation is safe and does not execute another command.
  const observed=await transport(lookupUrl,{credentials:"same-origin",cache:"no-store",signal:control.signal}).catch(()=>null);
  const found=observed?.ok?receipt(await observed.json().catch(()=>null),executionId):null;
  control.check();
  if(found)return finish(found);
  const code=typeof value?.code==="string"?value.code:"GENERATION_COMMAND_UNCONFIRMED";
  // A definitive rejection plus authoritative missing receipt allows a new
  // explicit instruction. Otherwise keep the same frozen identity for retry.
  if(res&&[400,401,402,403,409,413,429].includes(res.status)&&observed?.status===404&&!attempt.recovered){
    try{completeAiBrowserAttempt({storage,projectId,id:executionId});}catch{/* fail closed on next attempt */}
  }
  throw new ZoeFreshSubmissionError(code,res?.status);
}
