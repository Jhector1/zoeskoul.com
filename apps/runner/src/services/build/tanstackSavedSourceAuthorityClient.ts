import {isPreviewStorageFailure} from "@zoeskoul/build-executor-contracts";
import {PreviewSetupError} from "./previewSetupError.js";
import {PUBLICATION_RUNTIME_AUTHORITY_HTTP_MS,PublicationRuntimeAuthorityTimeout} from "./publicationRuntimeAuthorityBudget.js";
import {parseCandidateCommerceReply,CANDIDATE_COMMERCE_MAX_IMAGE,type CandidateCommerceScope,type CandidateCommerceFrame,type CandidateCommerceReply} from "@zoeskoul/build-executor-contracts";
import type {BrowserFailureObservation} from "@zoeskoul/build-executor-contracts";
import { parseDetachedTanstackBuildRequest, type ProductionBuildJobRequestV1 } from "@zoeskoul/build-executor-contracts";
import { resolveDetachedTanstackBuildSource, resolvedDetachedManifest } from "./tanstackDetachedMedia.js";

// Full saved-source verification can involve many immutable R2 objects. This
// deadline applies only to source read/attest, not DB or commerce authority.
export const SAVED_SOURCE_AUTHORITY_HTTP_MS = 60_000;

export class SavedSourceAuthorityConflict extends Error {
  constructor(){super("Saved-source authority rejected the request.");this.name="SavedSourceAuthorityConflict";}
}

type AuthorityOptions = Readonly<{endpoint?: string; secret?: string; fetchImpl?: typeof fetch;publicationRuntime?:true}>;

function authorityConnection(actorKey: string, options: AuthorityOptions) {
  if(!/^u:[0-9a-f]{64}$/.test(actorKey))throw new Error("Saved-source authority is not configured.");
  return privateConnection(options);
}

function privateConnection(options:AuthorityOptions){
  const endpoint = options.endpoint ?? process.env.ZOEBUILD_PREVIEW_AUTHORITY_URL;
  const secret = options.secret ?? process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
  if (!endpoint || !secret || secret.length < 32)
    throw new Error("Saved-source authority is not configured.");
  let url: URL;
  try { url = new URL(endpoint); }
  catch { throw new Error("Invalid saved-source authority endpoint."); }
  if (!(["https:", "http:"].includes(url.protocol)) || url.username || url.password || url.hash || url.search ||
      url.pathname !== "/api/internal/build/preview-source-authority")
    throw new Error("Invalid saved-source authority endpoint.");
  return {url,secret};
}

/** Shared service-only POST transport. Callers retain their own response policy. */
function postPrivateAuthority(connection:ReturnType<typeof authorityConnection>,body:unknown,signal:AbortSignal,options:AuthorityOptions):Promise<Response>{
 return (options.fetchImpl??fetch)(connection.url.toString(),{method:"POST",headers:{"content-type":"application/json","x-zoebuild-preview-authority":connection.secret},body:JSON.stringify(body),cache:"no-store",redirect:"error",signal});
}
async function readPrivateAuthorityJson(response:Response,maxBytes:number,allowConflict=false,fatalUtf8=false):Promise<unknown>{
 if((response.status!==200&&!(allowConflict&&response.status===409))||!response.body||!/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type")??"")){
  await response.body?.cancel().catch(()=>undefined);throw Error("unavailable");
 }
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];let length=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>maxBytes)throw Error("oversize");chunks.push(value);}}
 catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
 const bytes=Buffer.concat(chunks,length);
 return JSON.parse(fatalUtf8?new TextDecoder("utf-8",{fatal:true}).decode(bytes):bytes.toString("utf8"));
}

/** Private Runner -> ZoeBuild callback for the Phase 3F transaction's pre-
 * write and post-write checks. Not currently installed in a runtime route.
 * No local fallback or cached authorization is permitted on network failure.
 */
export async function assertCurrentTanstackSavedSourceAtZoeBuild(
  actorKey: string,
  request: ProductionBuildJobRequestV1,
  options: AuthorityOptions = {},
): Promise<void> {
  if (request.operation !== "production-build" || request.stackId !== "tanstack-start-v1" ||
      request.templateId !== "tanstack-start-v1") throw new Error("Saved-source authority is not configured.");
  const connection = authorityConnection(actorKey,options);
  const detached = resolvedDetachedManifest(request);
  if(detached && detached.sourceVersion<1)throw Error("Saved-source authority requires a committed revision.");
  const body = detached
    ? {actorKey,request:detached,detachedMedia:"attest"}
    : {actorKey,request};

  const signal = AbortSignal.timeout(SAVED_SOURCE_AUTHORITY_HTTP_MS);
  const started = performance.now();
  let status: number | null = null;
  try {
    const res = await postPrivateAuthority(connection,body,signal,options);
    status = res.status;
    if (!res.ok || (await res.json() as {ok?:unknown})?.ok !== true)
      throw new Error("Saved-source authority rejected the request.");
  } catch {
    console.warn("[ZOE-SAVED-SOURCE-AUTHORITY]", {mode:"attest", status,
      reason:signal.aborted?"deadline":status===null?"transport":"response-rejected",
      elapsedMs:Math.round(performance.now()-started)});
    if(status===409)throw new SavedSourceAuthorityConflict();
    throw new Error("Saved-source authority rejected the request.");
  }
}

/** Internal opt-in reader for saved sources, not an admission route. The
 * authority validates the exact manifest before returning a bounded raw body.
 * The existing detached resolver then validates each file before materialization. */
export async function resolveCurrentDetachedTanstackSavedSourceAtZoeBuild(
  actorKey: string, input: unknown, options: AuthorityOptions = {},
): Promise<ProductionBuildJobRequestV1> {
  const request = parseDetachedTanstackBuildRequest(input);
  const connection = authorityConnection(actorKey,options);
  const expected = request.binaryManifest.reduce((sum,file)=>sum+file.sizeBytes,0);
  const signal = AbortSignal.timeout(SAVED_SOURCE_AUTHORITY_HTTP_MS);
  const started = performance.now();
  let res: Response;
  try {
    res = await postPrivateAuthority(connection,{actorKey,request,detachedMedia:"read"},signal,options);
  } catch (error) {
    console.warn("[ZOE-SAVED-SOURCE-AUTHORITY]", {mode:"read", status:null,
      reason:signal.aborted?"deadline":"transport",elapsedMs:Math.round(performance.now()-started)});
    throw error;
  }
  if (res.status !== 200 || res.headers.get("content-type") !== "application/octet-stream" ||
      res.headers.get("content-length") !== String(expected) ||
      (res.headers.get("content-encoding") && res.headers.get("content-encoding") !== "identity")) {
    await res.body?.cancel().catch(()=>undefined);
    console.warn("[ZOE-SAVED-SOURCE-AUTHORITY]", {mode:"read",status:res.status,
      reason:"response-rejected",elapsedMs:Math.round(performance.now()-started)});
    if(res.status===409)throw new SavedSourceAuthorityConflict();
    throw new Error("Detached saved-source authority rejected the request.");
  }
  // Consume in manifest order. Do not retain a second, aggregate raw-media
  // buffer alongside the resolved request's base64 strings.
  const reader = res.body?.getReader();
  let received = 0;
  let chunk: Uint8Array = new Uint8Array(0);
  let offset = 0;
  let ended = !reader;
  async function nextChunk(): Promise<boolean> {
    while (!ended) {
      signal.throwIfAborted();
      const result = await reader!.read();
      signal.throwIfAborted();
      if (result.done) { ended = true; break; }
      received += result.value.byteLength;
      if (received > expected)
        throw new Error("Detached saved-source response exceeds authorized length.");
      if (result.value.byteLength === 0) continue;
      chunk = result.value;
      offset = 0;
      return true;
    }
    chunk = new Uint8Array(0);
    offset = 0;
    return false;
  }
  try {
    const resolved = await resolveDetachedTanstackBuildSource(request,async (_source,file)=>{
      // The parsed manifest already bounds each file and the aggregate.
      const bytes = Buffer.alloc(file.sizeBytes);
      let written = 0;
      while (written < bytes.length) {
        if (offset === chunk.byteLength && !(await nextChunk()))
          throw new Error("Detached saved-source response length mismatch.");
        const count = Math.min(bytes.length-written,chunk.byteLength-offset);
        bytes.set(chunk.subarray(offset,offset+count),written);
        written += count;
        offset += count;
        if (offset === chunk.byteLength) {
          chunk = new Uint8Array(0);
          offset = 0;
        }
      }
      return bytes;
    });
    // Even a valid final checksum is not sufficient: require exact EOF and
    // reject a trailing chunk or an aborted response before returning source.
    signal.throwIfAborted();
    if (offset !== chunk.byteLength || await nextChunk() || received !== expected)
      throw new Error("Detached saved-source response length mismatch.");
    signal.throwIfAborted();
    return resolved;
  } catch (error) {
    console.warn("[ZOE-SAVED-SOURCE-AUTHORITY]", {mode:"read",status:res.status,
      reason:signal.aborted?"deadline":"body-rejected",elapsedMs:Math.round(performance.now()-started)});
    await reader?.cancel().catch(()=>undefined);
    throw error;
  } finally { reader?.releaseLock(); }
}

/** Service-only development database binding. Use the existing private
 * authority tunnel, not a generic outbound URL or application job fields. */
type DatabaseRuntimeRequest=Readonly<{action:"resolve";projectId:string;sourceVersion:number}|{action:"authorize";projectId:string;sourceVersion:number;bindingFingerprint:string}>;
type DatabaseRuntimeRebindRequest=Readonly<{action:"rebind";projectId:string;sourceVersion:number;previousSourceVersion:number;previousBindingFingerprint:string}>;
type DatabaseVerificationRequest=(DatabaseRuntimeRequest|Readonly<{action:"admit";projectId:string;sourceVersion:number;history:readonly {name:string;checksum:string}[]}|{action:"complete";projectId:string;sourceVersion:number}|{action:"runtime-resolve"|"runtime-debug-resolve";projectId:string;sourceVersion:number;browserSha256:string}|{action:"runtime-authorize"|"runtime-debug-authorize";projectId:string;sourceVersion:number;bindingFingerprint:string}|{action:"runtime-debug-close";projectId:string;sourceVersion:number}|{action:"runtime-relay-failure";projectId:string;sourceVersion:number;failure:{artifactSha256:string;browserSha256:string;code:"BROWSER_RELAY_FAILURE"}}|{action:"runtime-reject";projectId:string;sourceVersion:number;rejection:{artifactSha256:string;browserSha256:string;failedStep:number;observation?:BrowserFailureObservation}}|{action:"runtime-complete";projectId:string;sourceVersion:number;evidence:{artifactSha256:string;browserSha256:string;browserSteps:number;apiSha256:string|null;apiSteps:number}}>) & Readonly<{attemptId:string;snapshotSha256:string}>;
type DatabaseDevelopmentMigrationRequest=Readonly<{projectId:string;sourceVersion:number;attemptId:string;snapshotSha256:string;ticket:string}> & (
 Readonly<{action:"admit";history:readonly {name:string;checksum:string}[]}>|Readonly<{action:"resolve"|"complete"|"preflight"}>|Readonly<{action:"trusted-apply";files:readonly {path:string;content:string}[]}>|Readonly<{action:"authorize";bindingFingerprint:string}>);
export class DatabaseRuntimeAuthorizationDenied extends Error {
  constructor(){super("APP_DATABASE_RUNTIME_AUTHORITY_DENIED");}
}
async function requestPrivateDatabaseAuthority(actorKey:string, input:DatabaseRuntimeRequest|DatabaseRuntimeRebindRequest|DatabaseVerificationRequest|DatabaseDevelopmentMigrationRequest, operation:"databaseRuntime"|"databaseVerification"|"databaseDevelopmentMigration", options:AuthorityOptions) {
  const connection=authorityConnection(actorKey,options);
  const runtimeResolution=operation==="databaseVerification"&&input.action==="runtime-resolve";
  const publicationAuthorization=options.publicationRuntime===true&&operation==="databaseVerification"&&input.action==="runtime-authorize";
  const started=performance.now();
  let signal:AbortSignal|undefined;
  try {
    // Verification completion is not a cheap authorization poll: it verifies
    // the recovery archive, copied data, migration history and runtime ACLs.
    // Keep one bounded request (never retry an ambiguous completion or DDL).
    const verificationCompletion=operation==="databaseVerification"&&input.action==="complete";
    // Runtime resolution also revalidates publication lineage and claims the
    // verification runtime before issuing credentials. Never replay the claim
    // on timeout: the original authority operation may still have committed.
    const timeoutMs=verificationCompletion?120_000:
      runtimeResolution?45_000:
      publicationAuthorization?PUBLICATION_RUNTIME_AUTHORITY_HTTP_MS:
      (operation==="databaseDevelopmentMigration"&&(input.action==="trusted-apply"||input.action==="admit"))?15*60_000:
      (input.action==="authorize"||input.action==="runtime-authorize"||input.action==="runtime-debug-authorize")?1500:
      (input.action==="runtime-complete"||input.action==="runtime-reject"||input.action==="runtime-relay-failure"||input.action==="runtime-debug-close"||(operation==="databaseDevelopmentMigration"&&input.action==="complete"))?45_000:10_000;
    signal=AbortSignal.timeout(timeoutMs);
    const response=await postPrivateAuthority(connection,{[operation]:{...input,actorKey}},signal,options);
    const possibleDenial=operation==="databaseRuntime"&&input.action==="authorize"&&response.status===409;
    const value=await readPrivateAuthorityJson(response,150_000,possibleDenial);
    if(possibleDenial){
      if(value&&typeof value==="object"&&!Array.isArray(value)&&Object.keys(value).sort().join(",")==="code,ok"&&
        (value as {ok?:unknown}).ok===false&&(value as {code?:unknown}).code==="APP_DATABASE_RUNTIME_AUTHORITY_DENIED")
        throw new DatabaseRuntimeAuthorizationDenied();
      throw Error("unavailable");
    }
    if(runtimeResolution)console.info("[ZOE-DB-RUNTIME-RESOLVE]",{outcome:"response-received",elapsedMs:Math.round(performance.now()-started)});
    return value;
  }catch(error){
    if(runtimeResolution)console.info("[ZOE-DB-RUNTIME-RESOLVE]",{outcome:signal?.aborted?"timeout":"unconfirmed",elapsedMs:Math.round(performance.now()-started)});
    if(publicationAuthorization&&"attemptId" in input)console.info("[ZOE-DB-PUBLICATION-AUTHORIZATION]",{attemptId:input.attemptId,outcome:signal?.aborted?"timeout":"unconfirmed",elapsedMs:Math.round(performance.now()-started)});
    if(options.publicationRuntime===true&&(publicationAuthorization||runtimeResolution)&&signal?.aborted)throw new PublicationRuntimeAuthorityTimeout();
    if(error instanceof DatabaseRuntimeAuthorizationDenied)throw error;
    throw Error(operation==="databaseRuntime"?"APP_DATABASE_RUNTIME_AUTHORITY_UNAVAILABLE":operation==="databaseDevelopmentMigration"?"APP_DATABASE_DEVELOPMENT_MIGRATION_AUTHORITY_DENIED":"APP_DATABASE_VERIFICATION_AUTHORITY_DENIED");
  }
}

export function requestStandaloneDatabaseRuntimeAuthority(actorKey:string,input:DatabaseRuntimeRequest|DatabaseRuntimeRebindRequest,options:AuthorityOptions={}) {
  return requestPrivateDatabaseAuthority(actorKey,input,"databaseRuntime",options);
}
/** Private, attempt-scoped migration authority; never a caller-supplied URL. */
export function requestStandaloneDatabaseVerificationAuthority(actorKey:string,input:DatabaseVerificationRequest,options:AuthorityOptions={}) {
  return requestPrivateDatabaseAuthority(actorKey,input,"databaseVerification",options);
}

/** Same private authority transport; no URL, secret, or signing key from a job. */
export function requestStandaloneDevelopmentMigrationAuthority(actorKey:string,input:DatabaseDevelopmentMigrationRequest,options:AuthorityOptions={}) {
 return requestPrivateDatabaseAuthority(actorKey,input,"databaseDevelopmentMigration",options);
}

/** Same private authority tunnel. Only a closed browser frame and exact
 * server-owned candidate correlation cross it; never a browser-supplied actor. */
export async function requestCandidateCommerceAuthority(scope:CandidateCommerceScope,frame:CandidateCommerceFrame,options:AuthorityOptions={}):Promise<CandidateCommerceReply>{
 const connection=authorityConnection(scope.actorKey,options);
 try{
  const response=await postPrivateAuthority(connection,{candidateCommerce:{scope,frame}},AbortSignal.timeout(15000),options);
  return parseCandidateCommerceReply(await readPrivateAuthorityJson(response,Math.ceil(CANDIDATE_COMMERCE_MAX_IMAGE/3)*4+1024,false,true),frame);
 }catch{throw Error("Candidate commerce authority unavailable.");}
}

/** Service-only measurements from the single, reconciled Runner. */
export async function reportPreviewStorage(actorKey:string,project:{buildProjectId:string;sourceVersion:number},
 measurement:{bytes:number;pendingBytes:number;observedAt:number},admit:boolean,options:AuthorityOptions={}){
 try {
   const response=await postPrivateAuthority(authorityConnection(actorKey,options),{previewStorage:{
     actorKey,buildProjectId:project.buildProjectId,sourceVersion:project.sourceVersion,admit,...measurement,
   }},AbortSignal.timeout(15000),options);
   const reply=await readPrivateAuthorityJson(response,1024,true,true) as
     {ok?:unknown;code?:unknown;previewStorageObservedAt?:unknown};
   if(response.status===409 && reply?.ok===false && isPreviewStorageFailure(reply.code))
     throw new PreviewSetupError(reply.code,"storage_report");
   if(response.status!==200||reply?.ok!==true||reply.previewStorageObservedAt!==measurement.observedAt)
     throw new PreviewSetupError("PREVIEW_STORAGE_ADMISSION_UNCONFIRMED","storage_report");
 } catch(error) {
   if(error instanceof PreviewSetupError)throw error;
   throw new PreviewSetupError("PREVIEW_STORAGE_AUTHORITY_UNAVAILABLE","storage_report");
 }
}

/** The release controller runs this from the closed candidate. A generic
 * health response cannot prove the authority can read the migrated ledger. */
export async function verifyPreviewStorageAuthority(options:AuthorityOptions={}){
 const response=await postPrivateAuthority(privateConnection(options),{previewStorage:{probe:"v1"}},
   AbortSignal.timeout(10000),options);
 const reply=await readPrivateAuthorityJson(response,1024) as {ok?:unknown;previewStorage?:unknown};
 if(reply?.ok!==true||reply.previewStorage!=="v1")throw Error("PREVIEW_STORAGE_AUTHORITY_INCOMPATIBLE");
}
