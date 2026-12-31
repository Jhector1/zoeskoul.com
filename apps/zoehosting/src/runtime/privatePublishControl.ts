import "server-only";
import {hostedControlFailureClass,hostedControlFailureFenceCode} from "../publication/hostedPublicationFailureEvidence";
import { ZOEBUILD_HOSTING_LIMITS } from "@zoeskoul/build-executor-contracts";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { frameHostedDependencyStream, type HostedDependencySource } from "./hostedDependencyFrame";
export type { HostedDependencySource } from "./hostedDependencyFrame";
import { productionHostedScope, productionControlArgs } from "../authority/hostedProductionPolicy";
import {encodeFencedOperationHeader} from "../publication/hostedFencedProtocol";
import {snapshotHostedBundle,streamHostedBundle,type HostedBundle} from "../publication/verifiedHostedBundle";
import {isValidReservation} from "../domains/hostedHostname";
import type {PendingHostedPublication} from "@zoeskoul/hosting-core/hostedPublicationRecovery";

const ID=/^[A-Za-z0-9_-]{4,128}$/;
const HEX=/^[a-f0-9]{64}$/;
const MAX_BYTES=ZOEBUILD_HOSTING_LIMITS.publicationObjectBytes;
type ControlFailureEvidence=Readonly<{controllerClass?:string;controllerFenceCode?:string}>;
type HostedControlFailure=Error&{controllerClass?:string;controllerFenceCode?:string;code?:string};
function controlFailure(message:string,evidence:ControlFailureEvidence):HostedControlFailure {
  const error=new Error(message) as HostedControlFailure;
  if(evidence.controllerClass)error.controllerClass=evidence.controllerClass;
  if(evidence.controllerFenceCode){error.controllerFenceCode=evidence.controllerFenceCode;error.code=evidence.controllerFenceCode;}
  return error;
}
async function runProductionControlCommand(operation:"fenced-ack"|"fenced-apply"|"prepare-runtime"|"renew-runtime-grant"|"renew-route-grant"|"commit-runtime"|"admit-runtime"|"renewal-owner-status",bytes:Uint8Array|undefined,hostedProject:string,productionArgs:string[],stream?: (signal:AbortSignal)=>AsyncIterable<Uint8Array>):Promise<string> {
  if (!ID.test(hostedProject) || !["fenced-ack","fenced-apply","prepare-runtime","renew-runtime-grant","renew-route-grant","commit-runtime","admit-runtime","renewal-owner-status"].includes(operation)) throw new Error("Invalid hosted command");
  if(operation==="renewal-owner-status"&&(hostedProject!=="renewal-service"||bytes!==undefined||stream))throw Error("Invalid hosted renewal status command");
  if(operation==="admit-runtime"&&(!hostedProject||!productionArgs||!bytes||bytes.byteLength>65536||stream))throw Error("Invalid hosted admission command");
  if(operation==="commit-runtime"&&(!hostedProject||!productionArgs||!stream||bytes!==undefined))throw Error("Invalid hosted commit command");
  if((operation==="renew-runtime-grant"||operation==="renew-route-grant")&&(!hostedProject||!productionArgs||!bytes||bytes.byteLength>65536||stream))throw Error("Invalid hosted grant command");
  if(operation==="prepare-runtime" && (!hostedProject||!productionArgs||!stream||bytes!==undefined)) throw new Error("Invalid private runtime command");
  return new Promise<string>((resolve,reject)=>{
    const child=spawn("/usr/bin/ssh",productionArgs,{shell:false,stdio:["pipe","pipe","pipe"]});
    let size=0; const chunks:Buffer[]=[];
    let stderrSize=0;const stderr:Buffer[]=[];
    const stop=new AbortController();let written=!stream,settled=false;
    let inputFailure:string|undefined;
    const readEvidence=():ControlFailureEvidence=>{
      if(stderrSize>4096)return {};
      const text=Buffer.concat(stderr).toString("utf8");
      const controllerClass=hostedControlFailureClass(text);
      const controllerFenceCode=hostedControlFailureFenceCode(text);
      return {...(controllerClass?{controllerClass}:{}),...(controllerFenceCode?{controllerFenceCode}:{})};
    };
    const diagnostic=(reason:string,exitCode?:number|null,evidence:ControlFailureEvidence=readEvidence())=>{
      console.warn("[ZOE-HOSTED-CONTROL-FAILURE]",{operation,projectId:hostedProject,reason,...(typeof exitCode==="number"?{exitCode}:{}),...evidence});
    };
    const fail=(reason:string)=>{if(settled)return;settled=true;clearTimeout(timer);const evidence=readEvidence();diagnostic(reason,undefined,evidence);stop.abort();child.kill();reject(controlFailure("Private publishing control unavailable",evidence));};
    const timer=setTimeout(()=>fail("timeout"),(operation==="fenced-apply" || operation==="prepare-runtime" || operation==="commit-runtime") ? 480_000 : (operation==="renew-runtime-grant"||operation==="renew-route-grant"||operation==="renewal-owner-status") ? 7_000 : 30_000);
    child.on("error",()=>fail("ssh-process"));
    // A controller denial closes stdin early. Record that secondary condition
    // and wait for the child exit/stderr so the primary fence code is retained.
    child.stdin.on("error",()=>{if(settled||inputFailure)return;inputFailure="stdin";stop.abort();});
    child.stderr?.on("data",(chunk:Buffer)=>{stderrSize+=chunk.length;if(stderrSize<=4096)stderr.push(chunk);else stderr.length=0;});
    child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>65536)fail("response-limit");else chunks.push(chunk);});
    child.on("close",code=>{
      if(settled)return;
      const evidence=readEvidence();
      if(code===0 && size<=65536 && written && !inputFailure){settled=true;clearTimeout(timer);resolve(Buffer.concat(chunks).toString("utf8"));return;}
      settled=true;clearTimeout(timer);
      const reason=code===0?(inputFailure??"incomplete-input"):"remote-exit";
      diagnostic(reason,code,evidence);stop.abort();
      reject(controlFailure("Private publishing control failed",evidence));
    });
    if(stream)void pipeline(Readable.from(stream(stop.signal)),child.stdin,{signal:stop.signal}).then(()=>{written=true;},()=>{if(settled||inputFailure)return;inputFailure="input-stream";stop.abort();});
    else child.stdin.end(bytes);
  });
}

/** Canonical production fenced transport. The caller has already established
 * authenticated ownership and the provider revalidates the exact operation. */
export async function invokeHostedFencedCommand(ownerId:string,projectId:string,operation:"fenced-ack"|"fenced-apply",frame?:Uint8Array):Promise<string> {
  const selected=productionHostedScope(projectId,ownerId,process.env);
  if (!selected || selected.ownerId!==ownerId ||
      (operation!=="fenced-ack" && operation!=="fenced-apply") ||
      (operation==="fenced-ack" ? frame!==undefined : !frame || frame.byteLength===0 || frame.byteLength>MAX_BYTES+16385))
    throw new Error("Fenced publishing control disabled or invalid");
  return runProductionControlCommand(operation,frame,projectId,productionControlArgs(projectId,operation));
}

/** A smoke receipt is NOT a fenced publication acknowledgement. Do not pass
 * it to completeHostedPublication or expose a public URL from this result. */
export type HostedPrivateRuntimeReceipt=Readonly<{state:"private-runtime-ready";projectId:string;operationId:string;objectSha256:string;publicRouting:false;databaseAdmitted:false}>;
export function parseHostedPrivateRuntimeReceipt(raw:string,input:PendingHostedPublication):HostedPrivateRuntimeReceipt {
  const v:unknown=JSON.parse(raw);
  const fields=["state","projectId","operationId","objectSha256","publicRouting","databaseAdmitted"];
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k)))throw Error("HOSTED_PRIVATE_RUNTIME_RECEIPT_INVALID");
  const r=v as Record<string,unknown>;
  if(input.action!=="publish"||input.expectedGeneration<0n||!input.target||!HEX.test(input.target.objectSha256)||r.state!=="private-runtime-ready"||r.projectId!==input.projectId||r.operationId!==input.operationId||r.objectSha256!==input.target.objectSha256||r.publicRouting!==false||r.databaseAdmitted!==false)throw Error("HOSTED_PRIVATE_RUNTIME_RECEIPT_INVALID");
  return {state:"private-runtime-ready",projectId:input.projectId,operationId:input.operationId,objectSha256:input.target.objectSha256,publicRouting:false,databaseAdmitted:false};
}

/** Internal first-publication transport only. The caller must first authorize
 * the exact durable preparation and claim; the host independently checks its
 * immutable admission. Nothing here activates a route or releases a secret. */
export async function invokeHostedPrivateRuntime(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:HostedBundle,source:HostedDependencySource):Promise<HostedPrivateRuntimeReceipt> {
  const selected=productionHostedScope(input.projectId,ownerId,process.env);
  if(!selected||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration<0n||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||typeof source!=="function")throw Error("HOSTED_PRIVATE_RUNTIME_TRANSPORT_DENIED");
  const bundle=snapshotHostedBundle(bytes);
  const header=encodeFencedOperationHeader(input,bundle);
  const raw=await runProductionControlCommand("prepare-runtime",undefined,input.projectId,productionControlArgs(input.projectId,"prepare-runtime"),signal=>frameHostedDependencyStream(header,bundle,source,signal));
  return parseHostedPrivateRuntimeReceipt(raw,input);
}

/** Immutable host admission from the already verified backend publication.
 * No image, domain, capacity, owner override or credential in the payload. */
export async function invokeHostedRuntimeAdmission(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:HostedBundle|undefined,hostname:string,snapshotSha256:string,databaseRequired:boolean,previousAdmission?:Readonly<{host:string;operation:{operationId:string;projectId:string;expectedGeneration:"0";action:"publish";target:import("@zoeskoul/hosting-core/hostedPublicationRecovery").HostedPublicationTarget};snapshotSha256:string;databaseRequired:boolean}>):Promise<void>{
 const selected=productionHostedScope(input.projectId,ownerId,process.env);
 if(!selected||input.ownerId!==ownerId||(input.action!=="publish"&&(input.action!=="rollback"||!databaseRequired))||input.expectedGeneration<0n||!input.target||!isValidReservation(hostname)||!HEX.test(snapshotSha256)||typeof databaseRequired!=="boolean")throw Error("HOSTED_RUNTIME_ADMISSION_DENIED");
 const encoded=Buffer.from(encodeFencedOperationHeader(input,bytes));
 const operation=JSON.parse(encoded.subarray(0,encoded.indexOf(10)).toString("utf8"));
 const replacementAdmission={host:hostname,operation,snapshotSha256,databaseRequired};
 if(previousAdmission&&!(input.action==="publish"&&input.expectedGeneration===0n&&previousAdmission.host===hostname&&previousAdmission.databaseRequired===databaseRequired&&previousAdmission.operation.projectId===input.projectId&&previousAdmission.operation.operationId!==input.operationId&&previousAdmission.operation.target.sourceVersion<input.target.sourceVersion))throw Error("HOSTED_RUNTIME_SUPERSESSION_DENIED");
 const payload=Buffer.from(JSON.stringify(previousAdmission?{previousAdmission,replacementAdmission}:replacementAdmission));
 const raw=await runProductionControlCommand("admit-runtime",payload,input.projectId,productionControlArgs(input.projectId,"admit-runtime"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==4||!("state" in result)||result.state!=="runtime-admitted"||!("projectId" in result)||result.projectId!==input.projectId||!("operationId" in result)||result.operationId!==input.operationId||!("objectSha256" in result)||result.objectSha256!==input.target.objectSha256)throw Error("HOSTED_RUNTIME_ADMISSION_ACK_DENIED");
}

/** Server-owned, short-lived, secret-free authority renewal. */
export async function invokeHostedRuntimeGrant(grant:import("../renewal/hostedProductionRuntimeGrant").HostedProductionRuntimeGrant):Promise<void>{
 const selected=productionHostedScope(grant.projectId,grant.ownerId,process.env);
 if(!selected||Date.now()>=grant.expiresAtMs-2000)throw Error("HOSTED_RUNTIME_GRANT_DENIED");
 const raw=await runProductionControlCommand("renew-runtime-grant",Buffer.from(JSON.stringify(grant)),grant.projectId,productionControlArgs(grant.projectId,"renew-runtime-grant"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==3||!("state" in result)||result.state!=="runtime-grant-installed"||!("operationId" in result)||result.operationId!==grant.operationId||!("issuedAtMs" in result)||result.issuedAtMs!==grant.issuedAtMs)throw Error("HOSTED_RUNTIME_GRANT_ACK_DENIED");
}

/** Transport only; the durable claim and independently renewed grant are
 * required by the server caller and the production host. Secret is streamed
 * over authenticated SSH stdin, never a shell argument or a receipt. */
export async function invokeHostedDatabasePrivateRuntime(ownerId:string,input:PendingHostedPublication & {ownerId:string},dispatch:Parameters<import("./hostedProductionDatabasePreparation").HostedDatabaseRuntimeDispatch>[0],source:HostedDependencySource):Promise<import("./hostedProductionDatabasePreparation").HostedDatabaseRuntimeReceipt>{
 const selected=productionHostedScope(input.projectId,ownerId,process.env),c=dispatch.credential,t=dispatch.transport;
 if(!selected||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration<0n||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||c.purpose!=="runtime"||!/^zb_[a-f0-9]{40}$/.test(c.database)||c.username!==c.database+"_r"||!HEX.test(c.password)||!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_TRANSPORT_DENIED");
 const bundle=snapshotHostedBundle(dispatch.bytes);
 const header=encodeFencedOperationHeader(input,bundle);
 const handoff=Buffer.from(JSON.stringify({resourceId:c.resourceId,allocationId:c.allocationId,clusterSystemId:c.clusterSystemId,database:c.database,username:c.username,password:c.password,host:t.host,port:t.port,caPem:t.caPem})+"\n");
 if(handoff.byteLength>200000)throw Error("HOSTED_DATABASE_RUNTIME_HANDOFF_TOO_LARGE");
 try{
 const raw=await runProductionControlCommand("prepare-runtime",undefined,input.projectId,productionControlArgs(input.projectId,"prepare-runtime"),async function*(signal){
  if(!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_REVOKED");
  yield Buffer.from("ZBDB1\n");yield handoff;
  yield*frameHostedDependencyStream(header,bundle,async s=>{if(!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_REVOKED");return source(s);},signal);
 });
 const r=JSON.parse(raw) as Record<string,unknown>;
 if(!r||r.databaseAdmitted!==true)throw Error("HOSTED_DATABASE_RUNTIME_RECEIPT_INVALID");
 const receipt=parseHostedPrivateRuntimeReceipt(JSON.stringify({...r,databaseAdmitted:false}),input);
 if(!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_REVOKED");
 return {...receipt,databaseAdmitted:true};
 }finally{handoff.fill(0);}
}

/** Exact retained candidate commit; the host issues its durable FencedState
 * acknowledgement. A private smoke receipt is never a substitute. */
export async function invokeHostedRuntimeCommit(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:HostedBundle){
 if(!productionHostedScope(input.projectId,ownerId,process.env)||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration<0n)throw Error("HOSTED_RUNTIME_COMMIT_DENIED");
 const bundle=snapshotHostedBundle(bytes);
 const header=encodeFencedOperationHeader(input,bundle);
 return runProductionControlCommand("commit-runtime",undefined,input.projectId,productionControlArgs(input.projectId,"commit-runtime"),async function*(signal){
  if(signal.aborted)throw Error("HOSTED_BUNDLE_STREAM_CANCELLED");
  yield header;yield* streamHostedBundle(bundle,signal);
 });
}

/** Read the host's exclusive renewal owner through the same pinned SSH
 * transport. This status does not prove grant coverage or authorize a switch. */
export async function readHostedRenewalOwner():Promise<"worker"|"independent">{
 const subject="renewal-service",operation="renewal-owner-status";
 const raw=await runProductionControlCommand(operation,undefined,subject,productionControlArgs(subject,operation));
 const v:unknown=JSON.parse(raw);
 if(!v||typeof v!=="object"||Object.keys(v).length!==2||!("protocol" in v)||v.protocol!==1||!("owner" in v)||(v.owner!=="worker"&&v.owner!=="independent"))throw Error("HOSTED_RENEWAL_OWNER_STATUS_DENIED");
 return v.owner;
}

/** Committed HTTP lease only, issued by the worker; no public mutation. */
export async function invokeHostedRouteGrant(grant:import("../renewal/hostedProductionRouteGrant").HostedProductionRouteGrant):Promise<void>{
 if(!productionHostedScope(grant.projectId,grant.ownerId,process.env)||Date.now()>=grant.expiresAtMs-2000)throw Error("HOSTED_ROUTE_GRANT_DENIED");
 const raw=await runProductionControlCommand("renew-route-grant",Buffer.from(JSON.stringify(grant)),grant.projectId,productionControlArgs(grant.projectId,"renew-route-grant"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==3||!("state" in result)||result.state!=="route-grant-installed"||!("operationId" in result)||result.operationId!==grant.operationId||!("issuedAtMs" in result)||result.issuedAtMs!==grant.issuedAtMs)throw Error("HOSTED_ROUTE_GRANT_ACK_DENIED");
}
