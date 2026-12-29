import "server-only";
import { readBoundedRequestBody } from "../commerce/readBoundedRequestBody";
import { timingSafeEqual } from "node:crypto";
import {databaseBrowserConfiguration} from "./projectDatabaseBrowserConfiguration";
import { BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES, type PreviewStorageFailure } from "@zoeskoul/build-executor-contracts";
import { attestCurrentTanstackSavedPreviewSource, readCurrentDetachedTanstackSavedPreviewMedia, type DetachedAuthorityStage } from "@/lib/build/reactPreviewSourceAttestationServer";

import { resolveStandaloneDatabaseRuntimeAuthority, StandaloneDatabaseRuntimeAuthorityUnavailable } from "@/lib/build/standaloneDatabaseRuntimeAuthority";

import { resolveStandaloneVerificationDatabaseAuthority } from "@/lib/build/standaloneVerificationDatabaseAuthority";

import { resolveStandaloneDevelopmentMigrationAuthority } from "@/lib/build/standaloneDevelopmentMigrationAuthority";


function storageFailure(error: unknown): PreviewStorageFailure {
  const reason = error instanceof Error ? error.message : "";
  switch (reason) {
    case "RESOURCE_STORAGE_CAPACITY_REQUIRED": return "PREVIEW_STORAGE_CAPACITY_REQUIRED";
    case "RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE": return "PREVIEW_STORAGE_DATABASE_UNAVAILABLE";
    case "RESOURCE_STORAGE_MEASUREMENT_REQUIRED": return "PREVIEW_STORAGE_MEASUREMENT_REQUIRED";
    case "RESOURCE_STALE_MEASUREMENT": return "PREVIEW_STORAGE_STALE_MEASUREMENT";
    case "RESOURCE_INVALID_MEASUREMENT":
    case "RESOURCE_INVALID_UNITS": return "PREVIEW_STORAGE_INVALID_MEASUREMENT";
    case "RESOURCE_ACCOUNT_UNAVAILABLE":
    case "RESOURCE_METERING_UNAVAILABLE": return "PREVIEW_STORAGE_ACCOUNT_UNAVAILABLE";
    default:
      return reason === "RESOURCE_STORAGE_INVENTORY_UNAVAILABLE" || /^NATIVE_STORAGE_[A-Z_]+$/.test(reason)
        ? "PREVIEW_STORAGE_INVENTORY_UNAVAILABLE" : "PREVIEW_STORAGE_AUTHORITY_UNAVAILABLE";
  }
}

const LIMIT = BUILD_EXECUTOR_HTTP_BODY_LIMIT_BYTES;
function respond(ok: boolean, status: number) {
  return Response.json({ ok }, { status, headers: {
    "Cache-Control": "no-store, max-age=0",
    "X-Content-Type-Options": "nosniff",
  } });
}

function validServiceSecret(value: string | null): boolean {
  const expected = process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
  if (!expected || expected.length < 32 || !value) return false;
  const a = Buffer.from(value, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

async function readBoundedJson(req: Request, limit=LIMIT): Promise<unknown> {
  if (!req.body) throw new Error("invalid_body");
  // The authority dispatch owns Content-Length validation and status mapping.
  const bytes = await readBoundedRequestBody(req, limit, { ignoreContentLength: true });
  if (bytes === null) throw new Error("too_large");
  return JSON.parse(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"));
}

/** Dedicated authenticated server-to-server authority. Never use browser
 * cookies, origin headers, or a browser-supplied actor as proof of service
 * identity. This endpoint never changes a preview. Private data responses have separate gates.
 */
export async function handlePrivateRunnerAuthority(req: Request) {
  const browserCredential=req.headers.get("x-zoebuild-database-browser-authority");
  if(browserCredential!==null){
    const expected=databaseBrowserConfiguration()?.secret;
    if(!expected||! /^[a-f0-9]{64}$/.test(expected)||expected===process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET||expected===process.env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET||req.headers.has("x-zoebuild-preview-authority")||req.headers.has("x-zoebuild-fly-receiver-authority")||! /^[a-f0-9]{64}$/.test(browserCredential)||!timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(browserCredential,"hex")))return respond(false,403);
    let input:unknown;
    try{input=await readBoundedJson(req,4096);}catch{return respond(false,400);}
    if(!input||typeof input!=="object"||Array.isArray(input)||!["databaseBrowser","databaseBrowserEdit"].includes(Object.keys(input).join(",")))return respond(false,400);
    try{
      const {readProjectDatabaseBrowser,editProjectDatabaseBrowser}=await import("./projectDatabaseBrowserAuthority");
      const {DATABASE_BROWSER_MAX_RESPONSE}=await import("./projectDatabaseBrowserContract");
      const body=input as Record<string,unknown>;
      const result=Object.hasOwn(body,"databaseBrowserEdit")?await editProjectDatabaseBrowser(body.databaseBrowserEdit):await readProjectDatabaseBrowser(body.databaseBrowser);
      const bytes=JSON.stringify({ok:true,result});
      if(Buffer.byteLength(bytes)>DATABASE_BROWSER_MAX_RESPONSE)return respond(false,503);
      return new Response(bytes,{headers:{"Content-Type":"application/json","Cache-Control":"no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
    }catch{return respond(false,503);}
  }
  const flyCredential=req.headers.get("x-zoebuild-fly-receiver-authority");
  if(flyCredential!==null){
    const expected=process.env.ZOEBUILD_FLY_RECEIVER_AUTHORITY_SECRET;
    const runnerSecret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
    if(req.headers.has("x-zoebuild-preview-authority")||!expected||!runnerSecret||expected===runnerSecret||!/^[a-f0-9]{64}$/.test(expected)||!/^[a-f0-9]{64}$/.test(flyCredential)||!timingSafeEqual(Buffer.from(expected,"hex"),Buffer.from(flyCredential,"hex")))return respond(false,403);
    let input:unknown;
    try{input=await readBoundedJson(req,1024);}catch{return respond(false,400);}
    if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).join(",")!=="flyReceiverTransport")return respond(false,400);
    try{
      const {authorizeFlyReceiverTransport}=await import("./reactPreviewFlyOriginAuthority");
      const result=await authorizeFlyReceiverTransport((input as Record<string,unknown>).flyReceiverTransport);
      if(result===null)return respond(false,403);
      return Response.json({ok:true,proof:result===true?null:result},{headers:{"Cache-Control":"no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
    }catch{return respond(false,503);}
  }
  if (!validServiceSecret(req.headers.get("x-zoebuild-preview-authority")))
    return respond(false, 403);
  const stated = req.headers.get("content-length");
  if (stated && (!/^\d+$/.test(stated) || Number(stated) > LIMIT))
    return respond(false, 413);
  let body: unknown;
  try { body = await readBoundedJson(req); }
  catch { return respond(false, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body))
    return respond(false, 400);
  const input = body as Record<string, unknown>;
  if(process.env.NODE_ENV==="development"&&process.env.ZOEMAIL_GATEWAY_SECRET&&Object.keys(input).length===1&&"applicationMail" in input){
    try{
      const {token,identity,command}=input.applicationMail as {token:string;identity:import("./reactPreviewDevelopmentDurableGrant").DurablePreviewGrantIdentity;command:unknown};
      const {checkDurablePreviewGrant}=await import("./reactPreviewDevelopmentDurableGrant");
      await checkDurablePreviewGrant(token,identity);
      const {forwardApplicationMail}=await import("./applicationMail");
      return await forwardApplicationMail(identity.buildProjectId,identity.userId,command,true);
    }catch{return respond(false,403);}
  }
  if(Object.keys(input).length===1&&"previewStorage" in input){
    const {recordPreviewStorage}=await import("./managedBinaryResource");
    try{
      const message=input.previewStorage;
      if(message&&typeof message==="object"&&Object.keys(message).length===1&&
          "probe" in message&&message.probe==="v1"){
        const {verifyStorageMeasurementSchema}=await import("./managedBinaryResource");
        await verifyStorageMeasurementSchema();
        return Response.json({ok:true,previewStorage:"v1"},{headers:{"Cache-Control":"no-store"}});
      }
      if(!await recordPreviewStorage(input.previewStorage))return respond(false,403);
      return Response.json({ok:true,previewStorageObservedAt:(input.previewStorage as {observedAt:number}).observedAt},
        {headers:{"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff"}});
    }
    catch(error){
      const code=storageFailure(error);
      console.warn("Preview storage report rejected", {code});
      return Response.json({ok:false,code},{status:409,headers:{
        "Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff",
      }});
    }
  }
  if (Object.keys(input).length===1 && "candidateCommerce" in input) {
    const {resolveCandidateCommerceAuthority}=await import("@/lib/commerce/candidateCommerceAuthority");
    const result=await resolveCandidateCommerceAuthority(input.candidateCommerce);
    if(!result)return respond(false,409);
    return Response.json(result,{status:200,headers:{"Cache-Control":"no-store, max-age=0","X-Content-Type-Options":"nosniff"}});
  }
  // This additional private service operation is restricted to the explicitly
  // selected local test project. It is never a browser credential endpoint.
  if (Object.keys(input).length === 1 && "databaseRuntime" in input) {
    let result;
    try { result = await resolveStandaloneDatabaseRuntimeAuthority(input.databaseRuntime); }
    catch (error) {
      if(error instanceof StandaloneDatabaseRuntimeAuthorityUnavailable)return respond(false,503);
      throw error;
    }
    // Only this authenticated authority can issue a binding denial. Generic
    // ingress/authentication errors must suspend access, not unlink the lease.
    if (!result) return Response.json({ok:false,code:"APP_DATABASE_RUNTIME_AUTHORITY_DENIED"}, {status:409,headers:{
      "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
    }});
    return Response.json(result, {status:200,headers:{
      "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
    }});
  }
  if (Object.keys(input).length === 1 && "databaseVerification" in input) {
    const result = await resolveStandaloneVerificationDatabaseAuthority(input.databaseVerification);
    if (!result) return respond(false, 409);
    return Response.json(result, {status:200,headers:{
      "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
    }});
  }
  if (Object.keys(input).length === 1 && "databaseDevelopmentMigration" in input) {
    const result = await resolveStandaloneDevelopmentMigrationAuthority(input.databaseDevelopmentMigration);
    if (!result) return respond(false, 409);
    return Response.json(result, {status:200,headers:{
      "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
    }});
  }
  // A separately gated raw response; existing boolean attestation is unchanged.
  if (Object.keys(input).length === 3 && "actorKey" in input && "request" in input &&
      (input.detachedMedia === "read" || input.detachedMedia === "attest")) {
    const started = performance.now();
    const mode = input.detachedMedia;
    let stage: DetachedAuthorityStage = "manifest_parse";
    let status = 503;
    let mediaBytes: number | null = null;
    let cacheStats:{cacheHits:number;r2Reads:number;r2Bytes:number}|null=null;
    try {
      const bytes = await readCurrentDetachedTanstackSavedPreviewMedia({actorKey:input.actorKey, request:input.request, mode,
        reportStage: (value) => { stage = value; },reportCache: value=>{cacheStats=value;}});
      if (bytes === null) { status = 409; return respond(false, status); }
      mediaBytes = mode === "read" ? bytes.byteLength : null;
      status = 200;
      // Repeat the full owner/revision/dependency/byte verification, but do
      // not send the media again for pre-launch and post-readiness checks.
      if (input.detachedMedia === "attest") return respond(true, 200);
      return new Response(new Uint8Array(bytes), {status:200, headers:{
        "Content-Type":"application/octet-stream", "Content-Length":String(bytes.byteLength),
        "Cache-Control":"no-store, max-age=0", "X-Content-Type-Options":"nosniff",
      }});
    } catch { status = 503; return respond(false, status); }
    finally {
      // Failures and slow source operations are actionable in production. All
      // fields are bounded categories, counts and durations; no IDs or bytes.
      if (status !== 200 || performance.now() - started >= 5_000 || process.env.NODE_ENV === "development") {
        console.info("[ZOE-SOURCE-AUTHORITY]", JSON.stringify({mode, stage, status, mediaBytes, cacheStats,
          elapsedMs: Math.round(performance.now() - started)}));
      }
    }
  }
  if (Object.keys(input).length !== 2 || !("actorKey" in input) || !("request" in input))
    return respond(false, 400);
  try {
    const permitted = await attestCurrentTanstackSavedPreviewSource({
      actorKey: input.actorKey, request: input.request,
    });
    return respond(permitted, permitted ? 200 : 409);
  } catch {
    // DB outage and unexpected failures must never become authorization.
    return respond(false, 503);
  }
}
