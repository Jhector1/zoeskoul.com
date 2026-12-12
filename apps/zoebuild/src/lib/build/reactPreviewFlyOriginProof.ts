import {createHmac,randomBytes,timingSafeEqual} from "node:crypto";
import {nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";

export const FLY_PREVIEW_PROVIDER="zoebuild-fly-preview-v1";
export const FLY_READY_PATH="/.well-known/zoebuild/fly-ready";
const HEX=/^[a-f0-9]{64}$/;
function denied():never{throw new Error("FLY_PREVIEW_ORIGIN_NOT_READY");}
function object(value:unknown):Record<string,unknown>{if(!value||typeof value!=="object"||Array.isArray(value))return denied();return value as Record<string,unknown>;}
async function bounded(response:Response,max:number):Promise<string>{
 if(!response.ok||!response.body)return denied();
 const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
 try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max)return denied();chunks.push(value);}}
 finally{await reader.cancel().catch(()=>undefined);}
 return Buffer.concat(chunks).toString("utf8");
}
export function flyPreviewReadyProof(host:string,nonce:string,secret:string):string{
 if(!HEX.test(nonce)||!HEX.test(secret))return denied();
 return createHmac("sha256",Buffer.from(secret,"hex")).update(`zoebuild-fly-ready-v1\n${host}\n${nonce}`).digest("hex");
}
export async function verifyFlyPreviewOrigin(input:Readonly<{
 projectId:string;host:string;appId:string;appNumericId:number;organizationId:number;token:string;secret:string;
}>,request:typeof fetch=fetch):Promise<void>{
 const name=nativePreviewProjectLabel(input.projectId);
 if(input.host!==`${name}.fly.dev`||!input.appId||input.appId.length>128||!Number.isSafeInteger(input.appNumericId)||input.appNumericId<=0||!Number.isSafeInteger(input.organizationId)||input.organizationId<=0||!HEX.test(input.secret)||!/^FlyV1 [!-~]{1,8192}$/.test(input.token))return denied();
 const api=await request(`https://api.machines.dev/v1/apps/${name}`,{method:"GET",headers:{Authorization:input.token,Accept:"application/json"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(6000)});
 const app=object(JSON.parse(await bounded(api,65536)));
 const org=object(app.organization);
 if(app.id!==input.appId||app.internal_numeric_id!==input.appNumericId||app.name!==name||org.internal_numeric_id!==input.organizationId)return denied();
 const nonce=randomBytes(32).toString("hex");
 const probe=await request(`https://${input.host}${FLY_READY_PATH}?nonce=${nonce}`,{method:"GET",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
 const actual=await bounded(probe,64),expected=flyPreviewReadyProof(input.host,nonce,input.secret);
 if(!HEX.test(actual)||!timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))return denied();
}
