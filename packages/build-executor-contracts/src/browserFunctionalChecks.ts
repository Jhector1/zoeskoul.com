/** Declarative, bounded browser checks. No executable scripts, URLs, file uploads,
 * credentials or arbitrary selectors. Limits bound one isolated verification slice. */
export const BROWSER_CHECK_MAX_STEPS=16;
export type BrowserCheckStep=Readonly<
  {op:"navigate"|"assert-route";path:string} |
  {op:"click"|"assert-role";role:"button"|"link"|"checkbox"|"radio"|"tab";name:string} |
  {op:"fill";label:string;value:string} |
  {op:"select";label:string;value:string} |
  {op:"assert-text";text:string} |
  {op:"assert-value";label:string;value:string}
>;
export type BrowserFunctionalChecks=readonly BrowserCheckStep[];
export function isBrowserCheckRoute(value:unknown):value is string {
  return typeof value==="string" && value.length<=240 && !/[\x00-\x20\x7f]/.test(value) && /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/.test(value) &&
    !/^\/(?:api|_serverfn|__zoe_verification_host__)(?:\/|$)/i.test(value);
}
const text=(value:unknown,max:number,empty=false):value is string=>typeof value==="string" &&
  value.length<=max && (empty||value.trim().length>0) && !/[\x00-\x1f\x7f]/.test(value);
export function parseBrowserFunctionalChecks(value:unknown):BrowserFunctionalChecks {
  const invalid=()=>{throw new Error("Invalid functional browser checks.");};
  if(!Array.isArray(value)||value.length<1||value.length>BROWSER_CHECK_MAX_STEPS) return invalid();
  const steps:BrowserCheckStep[]=[];
  for(const raw of value){
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return invalid();
    const s=raw as Record<string,unknown>, keys=Object.keys(s).sort().join(",");
    if((s.op==="navigate"||s.op==="assert-route")&&keys==="op,path"&&isBrowserCheckRoute(s.path))steps.push({op:s.op,path:s.path});
    else if((s.op==="click"||s.op==="assert-role")&&keys==="name,op,role"&&text(s.name,160)&&
      (s.role==="button"||s.role==="link"||s.role==="checkbox"||s.role==="radio"||s.role==="tab"))steps.push({op:s.op,role:s.role,name:s.name});
    else if((s.op==="fill"||s.op==="select"||s.op==="assert-value")&&keys==="label,op,value"&&text(s.label,160)&&text(s.value,256,true))steps.push({op:s.op,label:s.label,value:s.value});
    else if(s.op==="assert-text"&&keys==="op,text"&&text(s.text,200))steps.push({op:s.op,text:s.text});
    else return invalid();
  }
  if(!steps.some(s=>s.op.startsWith("assert-")))return invalid();
  if(new TextEncoder().encode(JSON.stringify(steps)).length>8192)return invalid();
  return Object.freeze(steps.map(step=>Object.freeze(step)));
}
/** Trusted renderer observations contain no page content, credential or cookie value. */
export type BrowserFailureObservation=Readonly<{route:string|null;cookieCount:number|null;pendingRpc:number;rpcResponses:number;postSuccess:number;postFailure:number;lastRpcStatus:number}>;
export function parseBrowserFailureObservation(value:unknown):BrowserFailureObservation|null {
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).sort().join(",")!=="cookieCount,lastRpcStatus,pendingRpc,postFailure,postSuccess,route,rpcResponses")return null;
 const count=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n)&&n>=0&&n<=192;
 if(v.route!==null&&!isBrowserCheckRoute(v.route))return null;
 if((v.cookieCount!==null&&!count(v.cookieCount))||!count(v.pendingRpc)||!count(v.rpcResponses)||!count(v.postSuccess)||!count(v.postFailure)||v.postSuccess+v.postFailure>v.rpcResponses||typeof v.lastRpcStatus!=="number"||!Number.isSafeInteger(v.lastRpcStatus)||(v.lastRpcStatus!==0&&(v.lastRpcStatus<200||v.lastRpcStatus>599)))return null;
 return Object.freeze({route:v.route,cookieCount:v.cookieCount,pendingRpc:v.pendingRpc,rpcResponses:v.rpcResponses,postSuccess:v.postSuccess,postFailure:v.postFailure,lastRpcStatus:v.lastRpcStatus});
}
export type BrowserFunctionalEvidence=Readonly<{planSha256:string;stepsPassed:number}> | Readonly<{planSha256:string;failedStep:number;observation?:BrowserFailureObservation}>;
