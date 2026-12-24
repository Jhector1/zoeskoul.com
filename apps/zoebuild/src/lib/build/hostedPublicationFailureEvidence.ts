/** Safe diagnostics only. Preserve the publication state machine, durable
 * reconciliation code and original exception; never log raw SSH or provider output. */
const known=["FENCED_ARTIFACT_RECORD_CONFLICT","FENCED_DEPLOYMENT_RECORD_CONFLICT","FENCED_ARTIFACT_INVALID","FENCED_SOURCE_OR_GENERATION_CHANGED","FENCED_OPERATION_PENDING","FENCED_DATABASE_PREPARATION_MISSING","FENCED_SCOPE_INVALID","FENCED_RELEASE_DISABLED","HOSTED_PRODUCTION_DATABASE_PREPARATION_DENIED","HOSTED_PREPARATION_IDENTITY_INVALID","HOSTED_PREPARATION_SCOPE_DENIED","HOSTED_PREPARATION_SOURCE_UNAVAILABLE","HOSTED_PREPARATION_SNAPSHOT_MISMATCH","HOSTED_PREPARATION_TRANSPORT_UNAVAILABLE","HOSTED_PREPARATION_PRIOR_RECEIPT_INVALID","HOSTED_PREPARATION_PRIOR_BINDING_INVALID","OPERATION_PENDING","STALE_GENERATION","WRITE_CONFLICT","TARGET_MISMATCH","HOSTED_DATABASE_RUNTIME_RECONCILIATION_REQUIRED","HOSTED_STATIC_RUNTIME_RECONCILIATION_REQUIRED","P2002","P2034"] as const;
const SAFE_FENCE_CODE=/^[A-Z][A-Z0-9_]{2,95}$/;
export function hostedPublicationFailureCode(error:unknown):string {
  const knownCode=known.find(c=>(error instanceof Error&&error.message===c)||(error&&typeof error==="object"&&"code" in error&&error.code===c));
  if(knownCode)return knownCode;
  if(error instanceof Error&&SAFE_FENCE_CODE.test(error.message))return error.message;
  if(error&&typeof error==="object"){
    const sanitized="controllerFenceCode" in error?error.controllerFenceCode:"fenceCode" in error?error.fenceCode:"code" in error?error.code:undefined;
    if(typeof sanitized==="string"&&SAFE_FENCE_CODE.test(sanitized))return sanitized;
  }
  return "HOSTED_RUNTIME_CAUSE_UNCONFIRMED";
}
export type HostedRuntimeSubstage="database-preparation"|"admission"|"runtime-preparation"|"commit";
export async function observeHostedRuntimeSubstage<T>(projectId:string,operationId:string,stage:HostedRuntimeSubstage,run:()=>Promise<T>):Promise<T>{
  try{return await run();}catch(error){
    console.warn("[ZOE-HOSTED-RUNTIME-SUBSTAGE-FAILURE]",{projectId,operationId,stage,code:hostedPublicationFailureCode(error)});
    throw error;
  }
}
const controlClasses=["FenceError","ValueError","RuntimeError","OSError","PermissionError","FileNotFoundError","TimeoutError","CalledProcessError","TypeError","KeyError","JSONDecodeError"] as const;
export function hostedControlFailureClass(stderr:string):typeof controlClasses[number]|undefined {
  // The restricted host adapter already emits this exact class-only marker.
  // All other content, including arbitrary SSH stderr, remains private.
  const markers=stderr.split(/\r?\n/).flatMap(line=>{
    const m=/^PRODUCTION_CONTROL_FAILED=([A-Za-z]+)$/.exec(line);
    return m?controlClasses.filter(value=>value===m[1]):[];
  });
  return markers.length===1?markers[0]:undefined;
}
export function hostedControlFailureFenceCode(stderr:string):string|undefined {
  // A FenceError code is emitted only by the restricted controller adapter and
  // must still match a closed identifier shape. Arbitrary stderr is ignored.
  if(hostedControlFailureClass(stderr)!=="FenceError")return undefined;
  const markers=stderr.split(/\r?\n/).flatMap(line=>{
    const m=/^PRODUCTION_CONTROL_FENCE_CODE=([A-Z][A-Z0-9_]{2,95})$/.exec(line);
    return m?[m[1]]:[];
  });
  return markers.length===1?markers[0]:undefined;
}
