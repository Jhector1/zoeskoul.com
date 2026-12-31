import "server-only";

import {isIP} from "node:net";
import {closeSync,constants,fstatSync,openSync,readSync} from "node:fs";
import {homedir} from "node:os";
import {join} from "node:path";

const API="https://api.cloudflare.com/client/v4";
const ZONE=/^[a-f0-9]{32}$/;
const PROVIDER_ID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const TOKEN=/^[A-Za-z0-9._-]{20,512}$/;
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const STATUS=/^[a-z][a-z0-9_]{1,31}$/;
const REVIEW="cloudflare-saas-2026-12-14";

export type CustomHostnameValidationMethod="http"|"txt"|"email";
export function customHostnameValidationMethod(value:unknown):CustomHostnameValidationMethod|null{
  return value==="http"||value==="txt"||value==="email"?value:null;
}
export type CustomHostnameValidationRecord=Readonly<{type:"TXT"|"CNAME";name:string;value:string}>;
export type CloudflareCustomHostname=Readonly<{
  id:string;hostname:string;status:string;sslStatus:string;
  validationMethod?:CustomHostnameValidationMethod|null;
  ownership:CustomHostnameValidationRecord|null;
  certificateValidation:readonly CustomHostnameValidationRecord[];
}>;
export type CloudflareCustomHostnameConfig=Readonly<{zoneId:string;apiToken:string;allowWrites:boolean;cnameTarget:string}>;

function hostname(value:string){
  if(value.length<4||value.length>253||value!==value.toLowerCase()||value.endsWith(".")||isIP(value)!==0)return false;
  const labels=value.split(".");return labels.length>=2&&labels.every(label=>LABEL.test(label));
}
function dnsName(value:string){return value.length<=253&&value===value.toLowerCase()&&value.split(".").length>=2&&value.split(".").every(label=>LABEL.test(label)||/^_[a-z0-9](?:[a-z0-9-]{0,61})$/.test(label));}
function record(type:unknown,name:unknown,value:unknown):CustomHostnameValidationRecord|null{
  const upper=typeof type==="string"?type.toUpperCase():"";
  if((upper!=="TXT"&&upper!=="CNAME")||typeof name!=="string"||!dnsName(name)||typeof value!=="string"||!value||value.length>2048||/[\r\n\0]/.test(value))return null;
  return {type:upper,name,value};
}
function parseResult(value:unknown,expected?:string,createdMethod?:CustomHostnameValidationMethod):CloudflareCustomHostname{
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  const v=value as Record<string,unknown>,ssl=v.ssl;
  if(typeof v.id!=="string"||!PROVIDER_ID.test(v.id)||typeof v.hostname!=="string"||!hostname(v.hostname)||expected&&v.hostname!==expected||typeof v.status!=="string"||!STATUS.test(v.status)||!ssl||typeof ssl!=="object"||Array.isArray(ssl))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  const s=ssl as Record<string,unknown>;
  if(typeof s.status!=="string"||!STATUS.test(s.status))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  const own=v.ownership_verification&&typeof v.ownership_verification==="object"&&!Array.isArray(v.ownership_verification)?v.ownership_verification as Record<string,unknown>:null;
  const ownership=own?record(own.type,own.name,own.value):null;
  const certificateValidation:CustomHostnameValidationRecord[]=[];
  if(s.validation_records!==undefined){
    if(!Array.isArray(s.validation_records)||s.validation_records.length>8)throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
    for(const raw of s.validation_records){
      if(!raw||typeof raw!=="object"||Array.isArray(raw))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
      const x=raw as Record<string,unknown>;
      const normalized=record("TXT",x.txt_name,x.txt_value)??record("CNAME",x.cname_name,x.cname_target);
      if(normalized)certificateValidation.push(normalized);
    }
  }
  return Object.freeze({id:v.id,hostname:v.hostname,status:v.status,sslStatus:s.status,validationMethod:customHostnameValidationMethod(s.method)??(s.method===undefined?createdMethod??null:null),ownership,certificateValidation:Object.freeze(certificateValidation)});
}
function token(name:string,value:string|undefined){if(!value||!TOKEN.test(value))throw Error(name);return value;}
/** Production credentials are provisioned once by canonical ZoeInfra and
 * mounted read-only into the active domain authority. A malformed file never falls back
 * to process environment. Injected environments remain a pure test seam. */
export function readCustomHostnameCredentialFile(path:string):{zoneId:string;apiToken:string}{
  let fd:number|undefined;
  try{
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const st=fstatSync(fd);
    if(!st.isFile()||(st.mode&0o777)!==0o600||st.nlink!==1||st.size<1||st.size>4096||typeof process.getuid!=="function"||st.uid!==process.getuid())throw Error("invalid");
    const bytes=Buffer.alloc(4097);let length=0;
    while(length<bytes.length){const n=readSync(fd,bytes,length,bytes.length-length,null);if(!n)break;length+=n;}
    if(length!==st.size||length>4096)throw Error("invalid");
    const v:unknown=JSON.parse(bytes.subarray(0,length).toString("utf8"));
    if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="apiToken,zoneId")throw Error("invalid");
    const {zoneId,apiToken}=v as Record<string,unknown>;
    if(typeof zoneId!=="string"||!ZONE.test(zoneId)||typeof apiToken!=="string"||!TOKEN.test(apiToken))throw Error("invalid");
    return {zoneId,apiToken};
  }catch{throw Error("CUSTOM_DOMAIN_SECRET_FILE_INVALID");}
  finally{if(fd!==undefined)closeSync(fd);}
}
export function cloudflareCustomHostnameConfig(env:Readonly<Record<string,string|undefined>>=process.env,write=false):CloudflareCustomHostnameConfig{
  if(env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED!=="1"||env.ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW!==REVIEW||env.ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET!=="connect.zoebuild.site")throw Error("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  if(env===process.env&&env.NODE_ENV==="production"){
    if([env.CLOUDFLARE_ZONE_ID,env.CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN,env.CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN,env.CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN].some(Boolean))throw Error("CUSTOM_DOMAIN_LEGACY_ENV_CONFLICT");
    const c=readCustomHostnameCredentialFile(join(homedir(),".zoeskoul","secrets","zoebuild-custom-domain.json"));
    return {...c,allowWrites:write,cnameTarget:env.ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET};
  }
  if(!ZONE.test(env.CLOUDFLARE_ZONE_ID??""))throw Error("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  if(env.CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN||env.CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN)throw Error("CUSTOM_DOMAIN_LEGACY_ENV_CONFLICT");
  const apiToken=token("CUSTOM_DOMAIN_API_TOKEN_UNAVAILABLE",env.CLOUDFLARE_CUSTOM_HOSTNAME_API_TOKEN);
  return {zoneId:env.CLOUDFLARE_ZONE_ID!,apiToken,allowWrites:write,cnameTarget:env.ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET};
}
async function call(config:CloudflareCustomHostnameConfig,path:string,init:RequestInit,fetchImpl:typeof fetch){
  if(!path.startsWith(`/zones/${config.zoneId}/custom_hostnames`)||path.includes(".."))throw Error("CUSTOM_DOMAIN_PROVIDER_PATH_INVALID");
  const write=init.method!==undefined&&init.method!=="GET";
  if(write&&!config.allowWrites)throw Error("CUSTOM_DOMAIN_WRITE_NOT_AUTHORIZED");
  const credential=token("CUSTOM_DOMAIN_API_TOKEN_UNAVAILABLE",config.apiToken);
  const response=await fetchImpl(API+path,{...init,headers:{Authorization:`Bearer ${credential}`,Accept:"application/json",...(init.body?{"Content-Type":"application/json"}:{})},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
  const text=await response.text();if(text.length>262144)throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  let body:unknown;try{body=JSON.parse(text);}catch{throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");}
  if(!body||typeof body!=="object"||Array.isArray(body))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  const envelope=body as Record<string,unknown>;
  if(!response.ok||envelope.success!==true)throw Error(response.status===404?"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND":"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  return envelope.result;
}
export function createCloudflareCustomHostnameProvider(config:CloudflareCustomHostnameConfig,transport:typeof fetch=fetch,signal?:AbortSignal){
  const fetchImpl:typeof fetch=signal?(url,init)=>transport(url,{...init,signal:init?.signal?AbortSignal.any([init.signal,signal]):signal}):transport;
  const base=`/zones/${config.zoneId}/custom_hostnames`;
  return Object.freeze({
    async find(host:string){
      const query=new URLSearchParams({hostname:host,page:"1",per_page:"5"});
      const result=await call(config,base+`?${query}`,{method:"GET"},fetchImpl);
      if(!Array.isArray(result)||result.length>1)throw Error("CUSTOM_DOMAIN_PROVIDER_DUPLICATE");
      return result.length?parseResult(result[0],host):null;
    },
    async read(id:string,host:string){if(!PROVIDER_ID.test(id))throw Error("CUSTOM_DOMAIN_PROVIDER_ID_INVALID");return parseResult(await call(config,`${base}/${id}`,{method:"GET"},fetchImpl),host);},
    async create(host:string){
      if(!hostname(host)||!config.allowWrites)throw Error("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
      // Non-wildcard hostnames use automatic HTTP DCV after DNS points to the SaaS target.
      // Existing hostnames are not edited, and their provider-returned method is preserved.
      const method="http" as const;
      const body=JSON.stringify({hostname:host,ssl:{method,type:"dv",settings:{min_tls_version:"1.2"}}});
      return parseResult(await call(config,base,{method:"POST",body},fetchImpl),host,method);
    },
    async remove(id:string){
      if(!PROVIDER_ID.test(id)||!config.allowWrites)throw Error("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
      try{await call(config,`${base}/${id}`,{method:"DELETE"},fetchImpl);}catch(error){if(!(error instanceof Error)||error.message!=="CUSTOM_DOMAIN_PROVIDER_NOT_FOUND")throw error;}
    },
  });
}
