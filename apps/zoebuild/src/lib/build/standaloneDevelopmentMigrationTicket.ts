import "server-only";
import {createHmac,timingSafeEqual} from "node:crypto";
import {parseExpectedMigrationHistory} from "./standaloneVerificationMigrationJournal";
import type {DevelopmentMigrationScope} from "./standaloneDevelopmentMigrationJournal";

const SHA=/^[a-f0-9]{64}$/;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MAX_TICKET_BYTES=256*1024;
export const DEVELOPMENT_MIGRATION_TICKET_TTL_MS=15*60_000;
/** Signed exact migration history. Nonempty baselines can only use the trusted server executor. */
export type DevelopmentMigrationTicket=Omit<DevelopmentMigrationScope,"authorityFingerprint"> & Readonly<{
 actorKey:string;executionId:string;operationId:string;checkpointSha256:string;
 bindingFingerprint:string;expiresAtMs:number;
}>;
export function developmentMigrationAuthorityKey(env:Readonly<Record<string,string|undefined>>){
 const key=env.ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY;
 return typeof key==="string"&&SHA.test(key)&&key!==env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET?key:null;
}
export function equalDevelopmentMigrationTag(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function canonical(value:unknown,now:number):DevelopmentMigrationTicket|null{
 if(!value||typeof value!=="object"||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 const {ownerId,projectId,sourceVersion,attemptId,snapshotSha256,resourceId,allocationId,actorKey,executionId,operationId,checkpointSha256,bindingFingerprint,expiresAtMs}=v;
 if(Object.keys(v).length!==15||typeof ownerId!=="string"||!ID.test(ownerId)||typeof projectId!=="string"||!ID.test(projectId)||typeof resourceId!=="string"||!ID.test(resourceId)||typeof sourceVersion!=="number"||!Number.isSafeInteger(sourceVersion)||sourceVersion<0||sourceVersion>=2147483647||typeof attemptId!=="string"||!UUID.test(attemptId)||typeof snapshotSha256!=="string"||!SHA.test(snapshotSha256)||typeof allocationId!=="string"||!/^[a-f0-9]{32}$/.test(allocationId)||typeof actorKey!=="string"||!/^u:[a-f0-9]{64}$/.test(actorKey)||typeof executionId!=="string"||!UUID.test(executionId)||typeof operationId!=="string"||!operationId.startsWith(`zb:edit:${projectId}:`)||!UUID.test(operationId.slice(`zb:edit:${projectId}:`.length))||typeof checkpointSha256!=="string"||!SHA.test(checkpointSha256)||typeof bindingFingerprint!=="string"||!SHA.test(bindingFingerprint)||typeof expiresAtMs!=="number"||!Number.isSafeInteger(expiresAtMs)||expiresAtMs<=now||expiresAtMs>now+DEVELOPMENT_MIGRATION_TICKET_TTL_MS||!Array.isArray(v.baseline))return null;
 const history=parseExpectedMigrationHistory(v.history),baseline=v.baseline.length===0?[]:parseExpectedMigrationHistory(v.baseline);
 if(!history||!baseline||baseline.length>history.length||baseline.some((m,i)=>m.name!==history[i]?.name||m.checksum!==history[i]?.checksum))return null;
 return {ownerId,projectId,sourceVersion,attemptId,snapshotSha256,resourceId,allocationId,baseline,history,actorKey,executionId,operationId,checkpointSha256,bindingFingerprint,expiresAtMs};
}
function mac(key:string,payload:string){return createHmac("sha256",Buffer.from(key,"hex")).update("zoebuild-development-migration-ticket-v1\0").update(payload).digest("hex");}
export function signDevelopmentMigrationTicket(input:DevelopmentMigrationTicket,key:string,now=Date.now()){
 const data=canonical(input,now);if(!data||!SHA.test(key))throw Error("APP_DATABASE_DEVELOPMENT_TICKET_DENIED");
 const payload=Buffer.from(JSON.stringify(data),"utf8").toString("base64url");
 if(payload.length+65>MAX_TICKET_BYTES)throw Error("APP_DATABASE_DEVELOPMENT_TICKET_DENIED");
 return `${payload}.${mac(key,payload)}`;
}
export function readDevelopmentMigrationTicket(token:unknown,key:string,now=Date.now()):DevelopmentMigrationTicket|null{
 try{
  if(typeof token!=="string"||token.length>MAX_TICKET_BYTES||!SHA.test(key))return null;
  const [payload,tag,...extra]=token.split(".");if(extra.length||!payload||!tag||!SHA.test(tag)||!equalDevelopmentMigrationTag(tag,mac(key,payload)))return null;
  const data=canonical(JSON.parse(Buffer.from(payload,"base64url").toString("utf8")),now);
  if(!data||Buffer.from(JSON.stringify(data),"utf8").toString("base64url")!==payload)return null;
  return data;
 }catch{return null;}
}
