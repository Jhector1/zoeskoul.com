import "server-only";

import {isIP} from "node:net";

const API="https://api.cloudflare.com/client/v4";
const ZONE=/^[a-f0-9]{32}$/;
const PROVIDER_ID=/^[a-f0-9]{32}$/;
const TOKEN=/^[A-Za-z0-9._-]{20,512}$/;
const LABEL=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const STATUS=/^[a-z][a-z0-9_]{1,31}$/;
const REVIEW="cloudflare-saas-2026-12-14";

export type CustomHostnameValidationRecord=Readonly<{type:"TXT"|"CNAME";name:string;value:string}>;
export type CloudflareCustomHostname=Readonly<{
  id:string;hostname:string;status:string;sslStatus:string;
  ownership:CustomHostnameValidationRecord|null;
  certificateValidation:readonly CustomHostnameValidationRecord[];
}>;
export type CloudflareCustomHostnameConfig=Readonly<{zoneId:string;readToken:string;writeToken?:string;cnameTarget:string}>;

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
function parseResult(value:unknown,expected?:string):CloudflareCustomHostname{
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
      const normalized=record(x.status==="active"?"TXT":x.txt_name?"TXT":"CNAME",x.txt_name??x.cname_name,x.txt_value??x.cname_target);
      if(normalized)certificateValidation.push(normalized);
    }
  }
  return Object.freeze({id:v.id,hostname:v.hostname,status:v.status,sslStatus:s.status,ownership,certificateValidation:Object.freeze(certificateValidation)});
}
function token(name:string,value:string|undefined){if(!value||!TOKEN.test(value))throw Error(name);return value;}
export function cloudflareCustomHostnameConfig(env:Readonly<Record<string,string|undefined>>=process.env,write=false):CloudflareCustomHostnameConfig{
  if(env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED!=="1"||env.ZOEBUILD_CUSTOM_DOMAIN_PROVIDER_REVIEW!==REVIEW||!ZONE.test(env.CLOUDFLARE_ZONE_ID??"")||env.ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET!=="connect.zoebuild.site")throw Error("CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  const readToken=token("CUSTOM_DOMAIN_READ_TOKEN_UNAVAILABLE",env.CLOUDFLARE_CUSTOM_HOSTNAME_READ_TOKEN);
  const writeToken=write?token("CUSTOM_DOMAIN_WRITE_TOKEN_UNAVAILABLE",env.CLOUDFLARE_CUSTOM_HOSTNAME_WRITE_TOKEN):undefined;
  if(writeToken&&writeToken===readToken)throw Error("CUSTOM_DOMAIN_TOKEN_SCOPE_NOT_SEPARATED");
  return {zoneId:env.CLOUDFLARE_ZONE_ID!,readToken,...(writeToken?{writeToken}:{}),cnameTarget:env.ZOEBUILD_CUSTOM_DOMAIN_CNAME_TARGET};
}
async function call(config:CloudflareCustomHostnameConfig,path:string,init:RequestInit,fetchImpl:typeof fetch){
  if(!path.startsWith(`/zones/${config.zoneId}/custom_hostnames`)||path.includes(".."))throw Error("CUSTOM_DOMAIN_PROVIDER_PATH_INVALID");
  const write=init.method!==undefined&&init.method!=="GET",credential=write?config.writeToken:config.readToken;
  if(!credential)throw Error("CUSTOM_DOMAIN_WRITE_TOKEN_UNAVAILABLE");
  const response=await fetchImpl(API+path,{...init,headers:{Authorization:`Bearer ${credential}`,Accept:"application/json",...(init.body?{"Content-Type":"application/json"}:{})},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
  const text=await response.text();if(text.length>262144)throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  let body:unknown;try{body=JSON.parse(text);}catch{throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");}
  if(!body||typeof body!=="object"||Array.isArray(body))throw Error("CUSTOM_DOMAIN_PROVIDER_RESPONSE_INVALID");
  const envelope=body as Record<string,unknown>;
  if(!response.ok||envelope.success!==true)throw Error(response.status===404?"CUSTOM_DOMAIN_PROVIDER_NOT_FOUND":"CUSTOM_DOMAIN_PROVIDER_UNAVAILABLE");
  return envelope.result;
}
export function createCloudflareCustomHostnameProvider(config:CloudflareCustomHostnameConfig,fetchImpl:typeof fetch=fetch){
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
      if(!hostname(host)||!config.writeToken)throw Error("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
      const body=JSON.stringify({hostname:host,ssl:{method:"txt",type:"dv",settings:{min_tls_version:"1.2"}}});
      return parseResult(await call(config,base,{method:"POST",body},fetchImpl),host);
    },
    async remove(id:string){
      if(!PROVIDER_ID.test(id)||!config.writeToken)throw Error("CUSTOM_DOMAIN_PROVIDER_INPUT_INVALID");
      try{await call(config,`${base}/${id}`,{method:"DELETE"},fetchImpl);}catch(error){if(!(error instanceof Error)||error.message!=="CUSTOM_DOMAIN_PROVIDER_NOT_FOUND")throw error;}
    },
  });
}
