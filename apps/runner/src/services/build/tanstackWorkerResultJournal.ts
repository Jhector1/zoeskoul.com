import {createHash,randomUUID} from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {SOURCE_VERIFICATION_POLICY,ZOEBUILD_WORKER_RESULT_LIMITS as limits,classifyTanstackRuntimeHostRecovery,isHealthHttpEvidence,type ProductionBuildJobRequestV1} from "@zoeskoul/build-executor-contracts";

const DIRECTORY=".zoebuild-worker-results-v1";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256=/^[a-f0-9]{64}$/;
// A decoded artifact limit cannot also be its encoded JSON journal limit.
const MAX_RESULT_BYTES=limits.recordBytes;
const MAX_RETAINED_RESULTS=limits.retainedRecords;
const MAX_JOURNAL_BYTES=limits.journalBytes;
export class TanstackWorkerResultConflict extends Error {constructor(){super("Worker result journal identity mismatch or conflict.");this.name="TanstackWorkerResultConflict";}}
/** Export tickets live for fifteen minutes. Never replay a possibly expired
 * publishing capability; ten minutes is sufficient to reconcile a lost HTTP
 * response while forcing older positive revisions through fresh authority. */
export const WORKER_RESULT_MAX_AGE_MS=10*60_000;

export type TanstackWorkerResultIdentity=Readonly<{
  requestId:string;actorSha256:string;requestSha256:string;
}>;
type RecordV1=Readonly<{format:1;runtimePolicy?:string;negotiated?:true;requestId:string;actorSha256:string;requestSha256:string;resultSha256:string;createdAt:number;result:unknown}>;

function digest(value:string){return createHash("sha256").update(value,"utf8").digest("hex");}
function runtimePolicy(){
  return digest(JSON.stringify([SOURCE_VERIFICATION_POLICY,process.version,process.env.ZOEBUILD_BUILD_TOOLCHAIN??"vite",
    process.env.ZOEBUILD_THUMBNAIL_RENDERER_IMAGE_ID??"",process.env.ZOEBUILD_VERIFICATION_EPOCH??""]));
}
function validateIdentity(identity:TanstackWorkerResultIdentity){
  if(!UUID.test(identity.requestId)||!SHA256.test(identity.actorSha256)||!SHA256.test(identity.requestSha256))throw Error("Invalid Worker result identity.");
}
export function tanstackWorkerResultIdentity(actorKey:string,requestId:string,request:ProductionBuildJobRequestV1):TanstackWorkerResultIdentity{
  if(!/^u:[a-f0-9]{64}$/.test(actorKey)||!UUID.test(requestId))throw Error("Invalid Worker result identity.");
  return {requestId,actorSha256:digest(actorKey),requestSha256:digest(JSON.stringify(request))};
}
async function root(workspaceRoot:string,create:boolean){
  const directory=path.join(workspaceRoot,DIRECTORY);
  if(create)await fs.mkdir(directory,{recursive:true,mode:0o700});
  const stat=await fs.lstat(directory).catch((error:NodeJS.ErrnoException)=>{if(!create&&error.code==="ENOENT")return null;throw error;});
  if(!stat)return null;
  if(!stat.isDirectory()||stat.isSymbolicLink())throw Error("Unsafe Worker result journal directory.");
  if(create)await fs.chmod(directory,0o700);
  return directory;
}
async function syncDirectory(directory:string){const handle=await fs.open(directory,"r");try{await handle.sync();}finally{await handle.close();}}
function decode(raw:string,identity:TanstackWorkerResultIdentity,now:number):RecordV1|null{
  if(Buffer.byteLength(raw,"utf8")>MAX_RESULT_BYTES)throw Error("Worker result journal exceeds limit.");
  const value:unknown=JSON.parse(raw);
  if(!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid Worker result journal.");
  const record=value as Record<string,unknown>;
  if("runtimePolicy" in record&&(typeof record.runtimePolicy!=="string"||!SHA256.test(record.runtimePolicy)))
    throw new TanstackWorkerResultConflict();
  if(("negotiated" in record&&(record.negotiated!==true||!negotiationFailure(record.result)))||Object.keys(record).filter(k=>k!=="negotiated"&&k!=="runtimePolicy").sort().join(",")!=="actorSha256,createdAt,format,requestId,requestSha256,result,resultSha256"||record.format!==1||record.requestId!==identity.requestId||record.actorSha256!==identity.actorSha256||record.requestSha256!==identity.requestSha256||typeof record.resultSha256!=="string"||!SHA256.test(record.resultSha256)||typeof record.createdAt!=="number"||!Number.isSafeInteger(record.createdAt)||record.createdAt<1||record.createdAt>now+60_000||digest(JSON.stringify(record.result))!==record.resultSha256)throw new TanstackWorkerResultConflict();
  const ticket=(record.result as {dependencyExportTicket?:{expiresAtMs?:number}}|null)?.dependencyExportTicket;
  if(ticket&&(typeof ticket.expiresAtMs!=="number"||!Number.isSafeInteger(ticket.expiresAtMs)))throw new TanstackWorkerResultConflict();
  return now-record.createdAt<=WORKER_RESULT_MAX_AGE_MS&&(!ticket||ticket.expiresAtMs!>now)?record as unknown as RecordV1:null;
}
function negotiationFailure(result:unknown){
  const s=(result as {runtimeSmoke?:Record<string,unknown>}|null)?.runtimeSmoke;
  return s?.state==="failed"&&s.stage==="health"&&isHealthHttpEvidence(s.healthHttp,s.healthDiagnostic)&&s.healthHttp.status===406;
}
function retryableResult({result,negotiated,runtimePolicy:observedPolicy}:RecordV1){
  const smoke=(result as {runtimeSmoke?:Record<string,unknown>}|null)?.runtimeSmoke;
  // Old runtime receipts lack proof under the current policy. Retain the
  // original actor and request fence until a fresh attempt replaces them.
  if(smoke&&observedPolicy!==runtimePolicy())return true;
  // Refresh legacy, status-less failures under the original identity fence.
  return classifyTanstackRuntimeHostRecovery(smoke)!==null ||
    (smoke?.state==="failed"&&smoke.stage==="health"&&smoke.healthDiagnostic==="HEALTH_ENDPOINT_STATUS"&&
      (!smoke.healthHttp||!negotiated&&negotiationFailure(result)));
}
async function readRecord(target:string,identity:TanstackWorkerResultIdentity,now:number):Promise<RecordV1|null|undefined>{
  const stat=await fs.lstat(target).catch((error:NodeJS.ErrnoException)=>{if(error.code==="ENOENT")return null;throw error;});
  if(!stat)return undefined;
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size<2||stat.size>MAX_RESULT_BYTES)throw Error("Unsafe Worker result journal entry.");
  return decode(await fs.readFile(target,"utf8"),identity,now);
}
/** The route holds the existing exclusive production-build slot for this
 * lookup and subsequent write. Keep transient records as identity fences,
 * but never replay them as terminal results. */
export async function readTanstackWorkerResult(workspaceRoot:string,identity:TanstackWorkerResultIdentity,now=Date.now()):Promise<unknown|null>{
  validateIdentity(identity);const directory=await root(workspaceRoot,false);if(!directory)return null;
  const target=path.join(directory,`${identity.requestId}.json`);
  const record=await readRecord(target,identity,now);
  if(record===undefined)return null;
  if(record){
    if(retryableResult(record)){
      console.info("[ZOE-WORKER-RESULT]",{requestId:identity.requestId,outcome:"retryable-browser-result"});return null;
    }
    return structuredClone(record.result);
  }
  await fs.unlink(target);await syncDirectory(directory);return null;
}
export async function writeTanstackWorkerResult(workspaceRoot:string,identity:TanstackWorkerResultIdentity,result:unknown,now=Date.now()):Promise<void>{
  validateIdentity(identity);
  const resultJson=JSON.stringify(result);if(resultJson===undefined||Buffer.byteLength(resultJson,"utf8")>limits.payloadBytes)throw Error("Worker result exceeds journal limit.");
  const header=JSON.stringify({format:1,...identity,...((result as {runtimeSmoke?:unknown}|null)?.runtimeSmoke?{runtimePolicy:runtimePolicy()}:{}),...(negotiationFailure(result)?{negotiated:true}:{}),resultSha256:digest(resultJson),createdAt:now});
  const directory=await root(workspaceRoot,true);if(!directory)throw Error("Worker result journal unavailable.");
  const target=path.join(directory,`${identity.requestId}.json`),temporary=path.join(directory,`.tmp-${identity.requestId}-${randomUUID()}`);
  try{
    const handle=await fs.open(temporary,"wx",0o600);try{
      // Write the exact already-hashed JSON once, without constructing another
      // complete encoded artifact string in the Runner heap.
      await handle.writeFile(header.slice(0,-1)+',"result":');
      await handle.writeFile(resultJson);await handle.writeFile("}");await handle.sync();
    }finally{await handle.close();}
    try{await fs.link(temporary,target);await syncDirectory(directory);}
    catch(error){
      if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;
      const existing=await readRecord(target,identity,now);
      if(!existing)throw new TanstackWorkerResultConflict();
      if(JSON.stringify(existing.result)===resultJson&&!retryableResult(existing))return;
      if(!retryableResult(existing))throw new TanstackWorkerResultConflict();
      // Only a validated transient result can be replaced. The exact actor and
      // candidate digest remain bound, and terminal receipts are immutable.
      // Same exclusive slot as read/prune/build; rename is atomic and fsynced.
      await fs.rename(temporary,target);await syncDirectory(directory);
    }
  }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
}

/** Called only by the existing exclusive production-build slot. Do not evict
 * unexpired receipts under pressure; refuse admission instead. */
export async function pruneTanstackWorkerResults(workspaceRoot:string,now=Date.now()):Promise<void>{
  const directory=await root(workspaceRoot,true);if(!directory)throw Error("Worker result journal unavailable.");
  let retained=0,retainedBytes=0,changed=false;
  for(const entry of await fs.readdir(directory,{withFileTypes:true})){
    const isRecord=entry.name.endsWith(".json")&&UUID.test(entry.name.slice(0,-5));
    const isTemporary=/^\.tmp-[a-f0-9-]{36}-[a-f0-9-]{36}$/i.test(entry.name);
    if((!isRecord&&!isTemporary)||!entry.isFile()||entry.isSymbolicLink())throw new TanstackWorkerResultConflict();
    const file=path.join(directory,entry.name),stat=await fs.lstat(file);
    if(!stat.isFile()||stat.isSymbolicLink())throw new TanstackWorkerResultConflict();
    if(isTemporary){
      if(now-stat.mtimeMs>WORKER_RESULT_MAX_AGE_MS){await fs.unlink(file);changed=true;}
      else retainedBytes+=stat.size;
      continue;
    }
    if(stat.size<2||stat.size>MAX_RESULT_BYTES)throw new TanstackWorkerResultConflict();
    const raw=await fs.readFile(file,"utf8"),candidate=JSON.parse(raw) as Partial<RecordV1>;
    const identity={requestId:entry.name.slice(0,-5),actorSha256:candidate.actorSha256??"",requestSha256:candidate.requestSha256??""};
    validateIdentity(identity);
    if(decode(raw,identity,now)===null){await fs.unlink(file);changed=true;}
    else {retained++;retainedBytes+=stat.size;}
  }
  if(changed)await syncDirectory(directory);
  if(retained>=MAX_RETAINED_RESULTS||retainedBytes+MAX_RESULT_BYTES>MAX_JOURNAL_BYTES)throw Error("Worker result journal capacity exhausted.");
}
