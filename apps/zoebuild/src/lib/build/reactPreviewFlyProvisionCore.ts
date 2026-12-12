import {isIP} from "node:net";
import {nativePreviewProjectLabel} from "./reactPreviewApplicationOrigin";
import {verifyFlyPreviewOrigin} from "./reactPreviewFlyOriginProof";

export type FlyProvisionConfig = {schemaVersion:1;hostname:string;organizationId:number;organizationSlug:string;operationId:string;image:string;region:string;receiverOrigin:string;phase:"app"|"app-created"|"ip"|"ip-pending"|"secret"|"machine"|"machine-pending"|"proof";appReceiptId?:string;appNumericId?:number;secretVersion?:number;machineId?:string;nextAt?:number;lease?:string;leaseUntil?:number};
export type FlyProvisionRow = {id:string;buildProjectId:string;providerRef:string|null;secretRef:string|null;config:FlyProvisionConfig};
export type FlyProvisionPatch = {config:FlyProvisionConfig;providerRef?:string;status?:"ready"};
const fail=():never=>{throw Error("FLY_ORIGIN_PROVISIONING_UNAVAILABLE");};
function obj(value:unknown):Record<string,unknown>{if(!value||typeof value!=="object"||Array.isArray(value))return fail();return value as Record<string,unknown>;}
function text(value:unknown):string{if(typeof value!=="string"||!value||value.length>256)return fail();return value;}
const HEX=/^[a-f0-9]{64}$/;
export function validFlyToken(token:string){return /^FlyV1 [!-~]{1,8192}$/.test(token);}
export function validateFlyProvisionConfig(value:unknown,projectId:string):FlyProvisionConfig{
 const c=obj(value);const host=nativePreviewProjectLabel(projectId)+".fly.dev";
 if(c.schemaVersion!==1||c.hostname!==host||typeof c.organizationId!=="number"||!Number.isSafeInteger(c.organizationId)||c.organizationId<=0||typeof c.organizationSlug!=="string"||!/^[a-z0-9][a-z0-9-]{0,62}$/.test(c.organizationSlug)||typeof c.operationId!=="string"||!/^[a-f0-9-]{36}$/.test(c.operationId)||typeof c.image!=="string"||!/^registry\.fly\.io\/[a-z0-9][a-z0-9-]{0,62}@sha256:[a-f0-9]{64}$/.test(c.image)||typeof c.region!=="string"||!/^[a-z]{3}$/.test(c.region)||typeof c.receiverOrigin!=="string"||!/^https:\/\/[a-z0-9]+(?:[.-][a-z0-9]+)+$/.test(c.receiverOrigin)||!['app','app-created','ip','ip-pending','secret','machine','machine-pending','proof'].includes(String(c.phase)))return fail();
 if(c.phase!=="app"&&(typeof c.appReceiptId!=="string"||!/^([a-zA-Z0-9_-]{1,128})$/.test(c.appReceiptId)||c.appReceiptId===nativePreviewProjectLabel(projectId)))return fail();
 if(c.phase==="app"&&c.appReceiptId!==undefined)return fail();
 if(c.appNumericId!==undefined&&(!Number.isSafeInteger(c.appNumericId)||Number(c.appNumericId)<=0))return fail();
 if(!["app","app-created"].includes(String(c.phase))&&c.appNumericId===undefined)return fail();
 if(c.secretVersion!==undefined&&(!Number.isSafeInteger(c.secretVersion)||Number(c.secretVersion)<0))return fail();
 if(c.machineId!==undefined&&(typeof c.machineId!=="string"||!/^[a-z0-9]{1,128}$/.test(c.machineId)))return fail();
 if(c.nextAt!==undefined&&(typeof c.nextAt!=="number"||!Number.isSafeInteger(c.nextAt)))return fail();
 if(c.leaseUntil!==undefined&&(typeof c.leaseUntil!=="number"||!Number.isSafeInteger(c.leaseUntil)))return fail();
 if(c.lease!==undefined&&(typeof c.lease!=="string"||!/^[a-f0-9-]{36}$/.test(c.lease)))return fail();
 return c as FlyProvisionConfig;
}
export function createFlyProvisionApi(token:string,request:typeof fetch=fetch){
 if(!validFlyToken(token))return fail();
 return async(path:string,body?:Record<string,unknown>,key?:string):Promise<unknown>=>{
  if(!/^\/apps(?:\/[a-z0-9-]+(?:\/(?:ip_assignments|secrets|machines))?)?$/.test(path))return fail();
  const r=await request("https://api.machines.dev/v1"+path,{method:body===undefined?"GET":"POST",headers:{Authorization:token,Accept:"application/json",...(body===undefined?{}:{"Content-Type":"application/json"}),...(key?{"Idempotency-Key":key}:{})},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
  if(!r.ok||!r.body){await r.body?.cancel().catch(()=>undefined);return fail();}
  const reader=r.body.getReader();const chunks:Uint8Array[]=[];let size=0;
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024*1024)return fail();chunks.push(value);}}finally{await reader.cancel().catch(()=>undefined);}
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
 };
}
export async function advanceFlyProvision(row:FlyProvisionRow,port:{api:ReturnType<typeof createFlyProvisionApi>;checkpoint:(patch:FlyProvisionPatch)=>Promise<void>;secret:string;readToken:string;prove?:typeof verifyFlyPreviewOrigin}){
 let c=validateFlyProvisionConfig(row.config,row.buildProjectId);const name=nativePreviewProjectLabel(row.buildProjectId);const path="/apps/"+name;
 if(!HEX.test(port.secret)||!row.secretRef)return fail();
 async function save(phase:FlyProvisionConfig["phase"],extra:Partial<FlyProvisionConfig>={},patch:Omit<FlyProvisionPatch,"config">={}){c={...c,...extra,phase};await port.checkpoint({config:c,...patch});}
 // A successful idempotent creation receipt is required before adopting any name.
 if(c.phase==="app"){
  const result=obj(await port.api("/apps",{name,org_slug:c.organizationSlug,network:name},c.operationId));
  // The creation receipt contains an opaque app ID. Persist it before GET.
  const id=text(result.id);if(id===name||!/^([a-zA-Z0-9_-]{1,128})$/.test(id))return fail();
  await save("app-created",{appReceiptId:id});return;
 }
 const app=obj(await port.api(path));const org=obj(app.organization);const appId=text(app.id);const numericId=app.internal_numeric_id;
 if(appId!==c.appReceiptId||app.name!==name||org.internal_numeric_id!==c.organizationId||org.slug!==c.organizationSlug||typeof numericId!=="number"||!Number.isSafeInteger(numericId)||numericId<=0||(row.providerRef!==null&&appId!==row.providerRef)||(c.appNumericId!==undefined&&numericId!==c.appNumericId))return fail();
 if(c.phase==="app-created"){if(row.providerRef!==null)return fail();await save("ip",{appNumericId:numericId},{providerRef:appId});return;}
 if(!row.providerRef)return fail();
 if(c.phase==="ip"||c.phase==="ip-pending"){
  const list=obj(await port.api(path+"/ip_assignments")).ips;
  if(!Array.isArray(list))return fail();
  const shared=list.filter(item=>{const ip=obj(item);return ip.shared===true&&ip.egress!==true&&typeof ip.ip==="string"&&isIP(ip.ip)===4;});
  if(shared.length>1)return fail();
  if(shared.length===1){await save("secret");return;}
  if(c.phase==="ip-pending")return; // ambiguous outcome: observe, never allocate again
  await save("ip-pending");await port.api(path+"/ip_assignments",{type:"shared_v4"});return;
 }
 if(c.phase==="secret"){
  // Repeat only the same secret value. Never log response bodies (which can contain it).
  const result=obj(await port.api(path+"/secrets",{values:{ZOEBUILD_FLY_TRANSPORT_SECRET:port.secret}}));
  if(!Number.isSafeInteger(result.version)||Number(result.version)<0)return fail();
  await save("machine",{secretVersion:Number(result.version)});return;
 }
 if(c.phase==="machine"||c.phase==="machine-pending"){
  const list=await port.api(path+"/machines");if(!Array.isArray(list)||list.length>1)return fail();
  if(list.length===1){const m=obj(list[0]);const mc=obj(m.config);const meta=obj(mc.metadata);const image=obj(m.image_ref);const id=text(m.id);
   if(meta.zoebuild_origin!==c.operationId||m.region!==c.region||image.digest!==c.image.split('@')[1]||!/^([a-z0-9]{1,128})$/.test(id))return fail();
   await save("proof",{machineId:id});return;}
  if(c.phase==="machine-pending")return; // names are not unique: never blind replay
  if(c.secretVersion===undefined)return fail();
  await save("machine-pending");
  await port.api(path+"/machines",{name:"zoebuild-preview",region:c.region,min_secrets_version:c.secretVersion,config:{image:c.image,env:{ZOEBUILD_FLY_RECEIVER_ORIGIN:c.receiverOrigin},metadata:{zoebuild_origin:c.operationId},auto_destroy:false,guest:{cpu_kind:"shared",cpus:1,memory_mb:256},restart:{policy:"on-failure"},services:[{protocol:"tcp",internal_port:8080,autostart:true,autostop:"stop",min_machines_running:0,ports:[{port:443,handlers:["tls","http"]}]}]}});return;
 }
 if(c.phase!=="proof"||!c.machineId)return fail();
 const machines=await port.api(path+"/machines");if(!Array.isArray(machines)||machines.length!==1)return fail();
 const machine=obj(machines[0]);const meta=obj(obj(machine.config).metadata);if(machine.id!==c.machineId||meta.zoebuild_origin!==c.operationId||obj(machine.image_ref).digest!==c.image.split('@')[1])return fail();
 await (port.prove??verifyFlyPreviewOrigin)({projectId:row.buildProjectId,host:c.hostname,appId,appNumericId:numericId,organizationId:c.organizationId,token:port.readToken,secret:port.secret});
 await save("proof",{leaseUntil:0},{status:"ready"});
}
