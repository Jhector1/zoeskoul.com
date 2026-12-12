import {createHash} from "node:crypto";

/** Operator-supplied synthetic checks, never accepted by a production-build job
 * or ordinary preview route. The plan is bound to the private runtime scope. */
export type StandalonePrivateApiCheck=Readonly<{
 method:"GET"|"POST"|"PUT"|"PATCH"|"DELETE";
 path:string;
 session:"a"|"b"|"anonymous";
 bodyJson?:string;
 status:number;
 expectJson?:Readonly<{keys:readonly string[];value:string|number|boolean|null}>;
}>;
export type StandalonePrivateApiEvidence=Readonly<{planSha256:string;stepsPassed:number}>;
const deny=():never=>{throw Error("APP_DATABASE_API_PLAN_DENIED");};
function record(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=="object"||Array.isArray(value))return deny();
 return value as Record<string,unknown>;
}
export function parseStandalonePrivateApiChecks(value:unknown):readonly StandalonePrivateApiCheck[]{
 if(!Array.isArray(value)||value.length<1||value.length>8)return deny();
 const checks:StandalonePrivateApiCheck[]=value.map((entry:unknown)=>{
  const r=record(entry);
  if(Object.keys(r).some(k=>!["method","path","session","bodyJson","status","expectJson"].includes(k)))return deny();
  const {method,path,session,bodyJson,status,expectJson}=r;
  if(method!=="GET"&&method!=="POST"&&method!=="PUT"&&method!=="PATCH"&&method!=="DELETE")return deny();
  if(typeof path!=="string"||path.length>240||!/^\/api\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path))return deny();
  if(session!=="a"&&session!=="b"&&session!=="anonymous")return deny();
  if(typeof status!=="number"||!Number.isSafeInteger(status)||status<200||status>499)return deny();
  if(bodyJson!==undefined){
   if(method==="GET"||typeof bodyJson!=="string"||Buffer.byteLength(bodyJson)>4096)return deny();
   try{record(JSON.parse(bodyJson));}catch{return deny();}
  }
  let assertion:StandalonePrivateApiCheck["expectJson"];
  if(expectJson!==undefined){
   const a=record(expectJson);
   if(Object.keys(a).sort().join(",")!=="keys,value"||!Array.isArray(a.keys)||a.keys.length<1||a.keys.length>8||!a.keys.every(k=>typeof k==="string"&&/^[A-Za-z0-9_-]{1,64}$/.test(k)&&!["__proto__","constructor","prototype"].includes(k)))return deny();
   const v=a.value;
   if(v!==null&&typeof v!=="boolean"&&!(typeof v==="number"&&Number.isSafeInteger(v))&&!(typeof v==="string"&&Buffer.byteLength(v)<=512))return deny();
   assertion=Object.freeze({keys:Object.freeze([...a.keys] as string[]),value:v as string|number|boolean|null});
  }
  return Object.freeze({method,path,session,status,...(bodyJson!==undefined?{bodyJson}:{}),...(assertion?{expectJson:assertion}:{})});
 });
 if(!checks.some(c=>c.method!=="GET")||!checks.some(c=>c.expectJson)||Buffer.byteLength(JSON.stringify(checks))>32768)return deny();
 return Object.freeze(checks);
}
export function standalonePrivateApiPlanSha256(checks:unknown):string{
 return createHash("sha256").update(JSON.stringify(parseStandalonePrivateApiChecks(checks)),"utf8").digest("hex");
}
