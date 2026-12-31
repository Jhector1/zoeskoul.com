import {randomUUID} from "node:crypto";
import {serviceProof,wireDigest} from "@zoeskoul/app-config/service-proof";
import type {HostingScope} from "@zoeskoul/hosting-core/identity";

export type Command =
 | {op:"publish";sourceVersion:number}
 | {op:"cancel";operationId:string}
 | {op:"history"|"domains"}
 | {op:"manage";headers:Record<string,string>}
 | {op:"domain";body:unknown};
export const endpoint="/v1/hosting";
export const deadline=30_000;
export function remoteHosting(){
 const mode=process.env.ZOEHOSTING_MODE;
 if(mode===undefined||mode==="embedded")return false;
 if(mode!=="private")throw Error("HOSTING_CONFIGURATION");
 return true;
}
export function secret(env=process.env){
 const key=env.ZOEHOSTING_BUILD_SECRET;
 if(!key||!/^[0-9a-f]{64}$/.test(key)||Object.entries(env).some(([k,v])=>k!=="ZOEHOSTING_BUILD_SECRET"&&v===key))
  throw Error("HOSTING_CONFIGURATION");
 return key;
}
export function sign(key:string,body:string,time:string,nonce:string){
 return serviceProof("zoehosting-v1",key,"POST",endpoint,"zoebuild",wireDigest(body),time,nonce);
}
export function signed(scope:HostingScope,command:Command,key:string){
 const body=JSON.stringify({scope,command}),time=String(Date.now()),nonce=randomUUID();
 return {body,headers:{"content-type":"application/json","x-hosting-service":"zoebuild",
  "x-hosting-time":time,"x-hosting-id":nonce,"x-hosting-proof":sign(key,body,time,nonce)}};
}
export async function hosting(scope:HostingScope,command:Command,signal:AbortSignal){
 const origin=process.env.ZOEHOSTING_INTERNAL_URL;
 if(origin!=="http://zoehosting:8079"&&!(process.env.NODE_ENV!=="production"&&origin&&/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin)))
  throw Error("HOSTING_ORIGIN");
 const init=signed(scope,command,secret());
 const response=await fetch(origin+endpoint,{...init,method:"POST",redirect:"error",cache:"no-store",
  signal:AbortSignal.any([signal,AbortSignal.timeout(deadline)])});
 if(response.headers.get("x-hosting-id")!==init.headers["x-hosting-id"]||!response.headers.get("content-type")?.startsWith("application/json")){
  await response.body?.cancel();throw Error("HOSTING_UNAVAILABLE");
 }
 return new Response(response.body,{status:response.status,headers:{"cache-control":"no-store","content-type":"application/json"}});
}
