import {ZOEBUILD_RENDERER_LIMITS as limits} from "@zoeskoul/build-executor-contracts";
import {normalizeDevelopmentPreviewRelativePath} from "./tanstackDevelopmentPreviewRead.js";

export type StandaloneBrowserRequest=Readonly<{kind:"browser-request";path:string;method:"GET"|"POST";accept:string;contentType:string;cookie:string;bodyBase64:string}>;
const printable=(v:unknown,max:number):v is string=>typeof v==="string"&&v.length<=max&&/^[\x20-\x7e]*$/.test(v);
export function isStandaloneBrowserRpc(path:string):boolean {
 return /^_serverFn\/[a-f0-9]{64}(?:\?payload=[^&#]*)?$/.test(path);
}
export function parseStandaloneBrowserRequest(value:unknown):StandaloneBrowserRequest {
 const deny=():never=>{throw Error("Standalone browser request denied.");};
 if(!value||typeof value!=="object"||Array.isArray(value))return deny();
 const r=value as Record<string,unknown>;
 if(Object.keys(r).sort().join(",")!=="accept,bodyBase64,contentType,cookie,kind,method,path"||r.kind!=="browser-request"||!printable(r.path,4096)||!printable(r.accept,256)||!printable(r.contentType,180)||!printable(r.cookie,4096)||typeof r.bodyBase64!=="string"||r.bodyBase64.length>Math.ceil(limits.statefulRequestBodyBytes/3)*4||(r.method!=="GET"&&r.method!=="POST"))return deny();
 const path=normalizeDevelopmentPreviewRelativePath(r.path),rpc=isStandaloneBrowserRpc(path);
 if(!rpc&&!/^(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\/?)?$/.test(path))return deny();
 if(!rpc&&/^(?:api|_serverfn|__zoe_verification_host__)(?:\/|$)/i.test(path))return deny();
 if(r.method==="POST"){
  if(!rpc||path.includes("?")||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(r.contentType))return deny();
  const body=Buffer.from(r.bodyBase64,"base64");
  if(!body.length||body.length>limits.statefulRequestBodyBytes||body.toString("base64")!==r.bodyBase64)return deny();
  const parsed:unknown=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body));
  if(!parsed||typeof parsed!=="object"||Array.isArray(parsed))return deny();
 }else if(r.bodyBase64!==""||(r.contentType!==""&&(!rpc||!/^application\/json(?:;\s*charset=utf-8)?$/i.test(r.contentType))))return deny();
 return Object.freeze({kind:"browser-request",path,method:r.method,accept:r.accept,contentType:r.contentType,cookie:r.cookie,bodyBase64:r.bodyBase64});
}
export type StandaloneBrowserReply=Readonly<{status:number;headers:Readonly<Record<string,string>>;bodyBase64:string;setCookies:readonly string[]}>;
export function parseStandaloneBrowserReply(value:unknown):StandaloneBrowserReply {
 const deny=():never=>{throw Error("Standalone browser reply denied.");};
 if(!value||typeof value!=="object"||Array.isArray(value))return deny();
 const r=value as Record<string,unknown>;
 if(Object.keys(r).sort().join(",")!=="bodyBase64,headers,id,setCookies,status"||typeof r.status!=="number"||!Number.isInteger(r.status)||r.status<200||r.status>599||(r.status>=300&&r.status<400)||typeof r.bodyBase64!=="string"||r.bodyBase64.length>Math.ceil(limits.responseBodyBytes/3)*4||!r.headers||typeof r.headers!=="object"||Array.isArray(r.headers)||!Array.isArray(r.setCookies)||r.setCookies.length>8||!r.setCookies.every(c=>printable(c,4096)&&c.length>0))return deny();
 const body=Buffer.from(r.bodyBase64,"base64");if(body.length>limits.responseBodyBytes||body.toString("base64")!==r.bodyBase64)return deny();
 const headers=r.headers as Record<string,unknown>;
 if(!printable(headers["content-type"],180)||!headers["content-type"]||Object.entries(headers).some(([k,v])=>!(["content-type","x-tss-serialized","x-tss-raw"].includes(k)&&printable(v,180))))return deny();
 return {status:r.status,headers:headers as Record<string,string>,bodyBase64:r.bodyBase64,setCookies:r.setCookies as string[]};
}
