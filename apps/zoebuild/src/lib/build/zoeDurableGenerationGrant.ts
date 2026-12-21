import "server-only";
import {readZoeSavedRepairScope} from "./zoeSavedRepairScope";
import {createCipheriv,createDecipheriv,createHmac,randomBytes} from "node:crypto";
import {NextRequest} from "next/server";
import {SUPPORT_COOKIE} from "@/lib/auth/supportPolicy";
import {isOpaque,SESSION_COOKIE,sha256} from "@/lib/auth/buildHandoff";
import {aiCreditResultKeyring,type AiCreditResultKeyring,type AiCreditResultKeyId} from "./aiCreditResultCrypto";
import {isZoeOperationUuid} from "./aiBillingOperationIdentity";
import type {ZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";

export const GENERATION_RECOVERY_LIMIT=5;
// Job authorization has its own bounded recovery deadline, independent of
// browser session expiry or renewal. Recovery never silently extends it.
export const GENERATION_GRANT_TTL=7*24*60*60*1000;
export type GenerationScope=Readonly<{rowId:string;userId:string;projectId:string;operationId:string;sourceVersion:number}>;
export type GenerationGrant=Readonly<{sessionHash:string;funding:"paid"|"free_generation";expiresAt:number;recoveries:number;route:"intent"|"edit";body:Record<string,unknown>}>;
export type SealedGenerationGrant=Readonly<{format:1;keyId:AiCreditResultKeyId;nonce:string;tag:string;ciphertext:string}>;
export type GenerationRecoveryBinding=Readonly<{scope:GenerationScope;grant:GenerationGrant;ownership:ZoeGenerationOwnership;priorRunning:boolean}>;
// Only a server-created Request object carries this capability, not a header.
// Global storage preserves identity across dev HMR module reconstruction.
const globalBindings=globalThis as typeof globalThis&{__zoeGenerationRecoveryBindings?:WeakMap<Request,GenerationRecoveryBinding>};
const bindings=globalBindings.__zoeGenerationRecoveryBindings??=new WeakMap();
export const durableGenerationBinding=(req:Request)=>bindings.get(req);
export function bindDurableGenerationRequest(req:Request,binding:GenerationRecoveryBinding){
  if(bindings.has(req)||req.method!=="POST"||binding.scope.projectId!==binding.ownership.projectId||!["intent","edit","answer"].some(route=>new URL(req.url).pathname===`/api/build/projects/${binding.scope.projectId}/assistant/${route}`))throw Error("GENERATION_BINDING_INVALID");
  bindings.set(req,binding);
}
export function forwardDurableGenerationBinding(from:Request,to:Request){const b=bindings.get(from);if(b)bindDurableGenerationRequest(to,b);}
export function generationSessionHash(req:Request):string|null{
  const bound=bindings.get(req);if(bound)return bound.grant.sessionHash;
  const store=new NextRequest("https://zoebuild.invalid/",{headers:{cookie:req.headers.get("cookie")??""}}).cookies;
  const token=store.has(SUPPORT_COOKIE)?store.get(SUPPORT_COOKIE)?.value:store.get(SESSION_COOKIE)?.value;
  return isOpaque(token)?sha256(token):null;
}
function keys(){return aiCreditResultKeyring({v1:process.env.ZOEBUILD_AI_RESULT_KEY_V1,v2:process.env.ZOEBUILD_AI_RESULT_KEY_V2,v3:process.env.ZOEBUILD_AI_RESULT_KEY_V3,activeKeyId:process.env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID});}
const hex=/^[a-f0-9]{64}$/;
const maxBodyBytes=128*1024;
function object(v:unknown):v is Record<string,unknown>{return !!v&&typeof v==="object"&&!Array.isArray(v);}
function validScope(s:GenerationScope){return !!s.userId&&s.userId.length<=160&&/^[a-zA-Z0-9_-]{1,48}$/.test(s.projectId)&&s.operationId.startsWith(`zb:edit:${s.projectId}:`)&&isZoeOperationUuid(s.operationId.slice(`zb:edit:${s.projectId}:`.length))&&Number.isSafeInteger(s.sourceVersion)&&s.sourceVersion>=0&&s.rowId.length<=100&&s.rowId.length>0;}
/** Only the original normal continuation lane is replayable. Operator-only
 * recovery and operator-only commands do not acquire a normal continuation grant.
 * A saved-revision repair has its own explicit bounded edit scope. Existing-media reuse requires explicit bound admission. */
export function validGenerationGrant(value:unknown,scope:GenerationScope):value is GenerationGrant{
  if(!validScope(scope)||!object(value)||Object.keys(value).sort().join(",")!=="body,expiresAt,funding,recoveries,route,sessionHash"||typeof value.sessionHash!=="string"||!hex.test(value.sessionHash)||
    (value.funding!=="paid"&&value.funding!=="free_generation")||typeof value.expiresAt!=="number"||!Number.isSafeInteger(value.expiresAt)||value.expiresAt<=0||
    typeof value.recoveries!=="number"||!Number.isSafeInteger(value.recoveries)||value.recoveries<0||value.recoveries>GENERATION_RECOVERY_LIMIT||
    (value.route!=="intent"&&value.route!=="edit")||!object(value.body))return false;
  const b=value.body;
  if(b.autoContinue!==true||b.baseVersion!==scope.sourceVersion||(b.autoApplyVerified!==undefined&&typeof b.autoApplyVerified!=="boolean"))return false;
  const allowed=value.route==="intent"?["prompt","baseVersion","previousInstructions","conversation","autoContinue","autoApplyVerified","initialGeneration"]:
    ["prompt","baseVersion","conversation","pagePath","autoContinue","autoApplyVerified","standaloneDraft","agentImageGenerationRequired","resumeCheckpoint","verificationOnly","verificationDraftSha256","upgradeExistingMedia","savedRepair"];
  if(Object.keys(b).some(k=>!allowed.includes(k)))return false;
  if(b.savedRepair!==undefined){
    const repair=readZoeSavedRepairScope(b.savedRepair,scope.sourceVersion);
    if(!repair||JSON.stringify(repair)!==JSON.stringify(b.savedRepair)||value.route!=="edit"||Object.keys(b).some(k=>!["prompt","baseVersion","conversation","autoContinue","autoApplyVerified","savedRepair"].includes(k)))return false;
  }
  if(value.route==="intent"&&((scope.sourceVersion===0)!==(b.initialGeneration===true)))return false;
  if(b.verificationOnly!==undefined||b.verificationDraftSha256!==undefined){if(b.verificationOnly!==true||b.resumeCheckpoint!==true||value.route!=="edit"||typeof b.verificationDraftSha256!=="string"||!hex.test(b.verificationDraftSha256))return false;}
  if(b.upgradeExistingMedia!==undefined&&(b.upgradeExistingMedia!==true||value.route!=="edit"||b.resumeCheckpoint!==true||b.verificationOnly!==undefined))return false;
  if(b.resumeCheckpoint===true){if(value.route!=="edit"||Object.keys(b).some(k=>!["resumeCheckpoint","baseVersion","autoContinue","autoApplyVerified","verificationOnly","verificationDraftSha256","upgradeExistingMedia"].includes(k)))return false;}
  else if(typeof b.prompt!=="string"||!b.prompt.trim()||b.prompt.length>8000||!Array.isArray(b.conversation)||b.conversation.length>6||b.conversation.some(v=>typeof v!=="string"||v.length>1000))return false;
  return Buffer.byteLength(JSON.stringify(value),"utf8")<=maxBodyBytes;
}
function aad(scope:GenerationScope,keyId:string){return Buffer.from(JSON.stringify(["zoebuild-generation-grant-v1",keyId,scope.rowId,scope.userId,scope.projectId,scope.operationId,scope.sourceVersion]));}
function key(ring:AiCreditResultKeyring,id:AiCreditResultKeyId){const raw=ring.keys[id];if(!raw)throw Error("GENERATION_GRANT_KEY_UNAVAILABLE");return createHmac("sha256",raw).update("zoebuild-generation-grant-v1").digest();}
export function sealGenerationGrant(scope:GenerationScope,grant:GenerationGrant,ring=keys()):SealedGenerationGrant{
  if(!validGenerationGrant(grant,scope))throw Error("GENERATION_GRANT_INVALID");
  const id=ring.activeKeyId,nonce=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key(ring,id),nonce);cipher.setAAD(aad(scope,id));
  const bytes=Buffer.concat([cipher.update(JSON.stringify(grant),"utf8"),cipher.final()]);
  return {format:1,keyId:id,nonce:nonce.toString("base64"),tag:cipher.getAuthTag().toString("base64"),ciphertext:bytes.toString("base64")};
}
export function openGenerationGrant(scope:GenerationScope,raw:unknown,ring=keys()):GenerationGrant{
  try{
    if(!object(raw)||Object.keys(raw).sort().join(",")!=="ciphertext,format,keyId,nonce,tag"||raw.format!==1||!(raw.keyId==="v1"||raw.keyId==="v2"||raw.keyId==="v3")||typeof raw.nonce!=="string"||typeof raw.tag!=="string"||typeof raw.ciphertext!=="string"||raw.ciphertext.length>2*maxBodyBytes)throw Error();
    const nonce=Buffer.from(raw.nonce,"base64"),tag=Buffer.from(raw.tag,"base64");if(nonce.length!==12||tag.length!==16)throw Error();
    const decipher=createDecipheriv("aes-256-gcm",key(ring,raw.keyId),nonce);decipher.setAAD(aad(scope,raw.keyId));decipher.setAuthTag(tag);
    const value:unknown=JSON.parse(Buffer.concat([decipher.update(Buffer.from(raw.ciphertext,"base64")),decipher.final()]).toString("utf8"));
    if(!validGenerationGrant(value,scope))throw Error();return value;
  }catch{throw Error("GENERATION_GRANT_AUTHENTICATION_FAILED");}
}
export function generationGrantForRequest(req:Request,scope:GenerationScope,route:GenerationGrant["route"],body:Record<string,unknown>,funding:GenerationGrant["funding"]):SealedGenerationGrant|null{
  if(body.autoContinue!==true)return null;
  const bound=bindings.get(req),sessionHash=generationSessionHash(req);
  if(!sessionHash)throw Error("GENERATION_GRANT_SESSION_UNAVAILABLE");
  if(bound&&(bound.scope.userId!==scope.userId||bound.scope.projectId!==scope.projectId||bound.scope.operationId!==scope.operationId||bound.scope.sourceVersion!==scope.sourceVersion||bound.grant.funding!==funding||bound.grant.expiresAt<=Date.now()))throw Error("GENERATION_GRANT_SCOPE_CHANGED");
  if(body.verificationOnly===true&&(!bound||bound.grant.body.verificationOnly!==true||bound.grant.body.verificationDraftSha256!==body.verificationDraftSha256))throw Error("GENERATION_GRANT_SCOPE_CHANGED");
  if(bound?.grant.body.verificationOnly===true&&body.verificationOnly!==true)throw Error("GENERATION_GRANT_SCOPE_CHANGED");
  if(body.upgradeExistingMedia===true&&bound?.grant.body.upgradeExistingMedia!==true)throw Error("GENERATION_GRANT_SCOPE_CHANGED");
  const grant:GenerationGrant={sessionHash,funding,expiresAt:bound?.grant.expiresAt??Date.now()+GENERATION_GRANT_TTL,recoveries:bound?bound.grant.recoveries+(bound.priorRunning?1:0):0,route,body};
  if(!validGenerationGrant(grant,scope))throw Error("GENERATION_GRANT_REPLAY_INVALID");
  return sealGenerationGrant(scope,grant);
}
