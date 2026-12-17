import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
export type RetainedGenerationTarget=Readonly<{executionId:string;operationId:string;sourceVersion:number}>;
export function readRetainedGenerationTarget(value:unknown,executionId:unknown,sourceVersion:unknown):RetainedGenerationTarget|null {
  if(!value||typeof value!=="object"||Array.isArray(value))return null;
  const v=value as Record<string,unknown>;
  if(Object.keys(v).sort().join(",")!=="executionId,operationId,sourceVersion"||!isZoeOperationUuid(v.executionId)||v.executionId!==executionId||!isZoeOperationUuid(v.operationId)||v.operationId!==v.operationId.toLowerCase()||typeof v.sourceVersion!=="number"||!Number.isSafeInteger(v.sourceVersion)||v.sourceVersion<0||v.sourceVersion!==sourceVersion)return null;
  return {executionId:v.executionId,operationId:v.operationId,sourceVersion:v.sourceVersion};
}
/** Only call from an explicit owner action. Never auto-retry or replay a prompt. */
export async function requestRetainedGenerationReauthorization(projectId:string,target:RetainedGenerationTarget,send:typeof fetch=fetch):Promise<"accepted"|"reconnect"|"changed"|"unconfirmed"> {
  if(!/^[A-Za-z0-9_-]{1,48}$/.test(projectId)||!readRetainedGenerationTarget(target,target.executionId,target.sourceVersion))return "changed";
  try{
    const res=await send(`/api/build/projects/${encodeURIComponent(projectId)}/assistant/submissions`,{method:"POST",credentials:"same-origin",signal:AbortSignal.timeout(15_000),headers:{"Content-Type":"application/json"},body:JSON.stringify({command:"reauthorize",confirmed:true,executionId:target.executionId,operationId:target.operationId,sourceVersion:target.sourceVersion})});
    const body=await res.json().catch(()=>null);
    if(res.status===202&&body?.ok===true&&body.receipt?.executionId===target.executionId&&["reauthorized","already-authorized"].includes(body.receipt?.state))return "accepted";
    if(res.status===401||body?.code==="BUILD_AUTH_REQUIRED"||body?.code==="GENERATION_REAUTHORIZATION_REQUIRED")return "reconnect";
    if(res.status===403||res.status===409||res.status===400)return "changed";
    return "unconfirmed";
  }catch{return "unconfirmed";}
}
