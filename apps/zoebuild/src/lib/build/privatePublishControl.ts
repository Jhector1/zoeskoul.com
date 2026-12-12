import "server-only";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { frameHostedDependencyStream, type HostedDependencySource } from "./hostedDependencyFrame";
export type { HostedDependencySource } from "./hostedDependencyFrame";
import { createHash } from "node:crypto";
import { productionHostedSelection, productionHostedScope, productionControlArgs } from "./hostedProductionPolicy";
import {encodeFencedOperation} from "./hostedFencedProtocol";
import {isValidReservation} from "./hostedHostname";
import type {PendingHostedPublication} from "./hostedPublicationRecovery";

const ID=/^[A-Za-z0-9_-]{4,128}$/;
const HEX=/^[a-f0-9]{64}$/;
const MAX_BYTES=56*1024*1024;
const SITE="http://127.0.0.1:33105/";

type Env=Readonly<Record<string,string|undefined>>;
export function privatePublishSelection(origin:string,projectId:string,env:Env) {
  const ownerId=env.ZOEBUILD_PRIVATE_PUBLISH_PILOT_OWNER ?? "";
  if (origin!=="http://localhost:3004" || env.NODE_ENV!=="development" || env.ZOEBUILD_PUBLISH_ENABLED!=="0" || env.ZOEBUILD_PRIVATE_PUBLISH_AUTOMATION!=="1" || !ID.test(ownerId) || !ID.test(projectId) || env.ZOEBUILD_PRIVATE_PUBLISH_AUTOMATION_PROJECT!==projectId) return null;
  return {ownerId};
}

/** Separate, explicitly selected development hosting lane. Never selects the legacy pilot. */
function dedicatedFencedSelection(projectId:string,env:Env,projects:string[],legacyId:string):boolean {
  return env.ZOEBUILD_HOSTED_FENCED_DEV==="1" && env.ZOEBUILD_HOSTED_FENCED_DEV_PROJECT===projectId && projectId==="cmwvhcusk0002u0dlwhxh9uh2" && projectId!==legacyId && !projects.includes(projectId);
}

export function hostedPublishSelection(origin:string,projectId:string,env:Env) {
  const ownerId=env.ZOEBUILD_HOSTED_PUBLISH_DEV_OWNER ?? "";
  const legacyId=env.ZOEBUILD_PRIVATE_PUBLISH_AUTOMATION_PROJECT ?? "";
  const projects=(env.ZOEBUILD_HOSTED_PUBLISH_DEV_PROJECTS ?? "").split(",");
  if (origin!=="http://localhost:3004" || env.NODE_ENV!=="development" || env.VERCEL_ENV==="production" || env.ZOEBUILD_PUBLISH_ENABLED!=="0" || env.ZOEBUILD_HOSTED_PUBLISH_DEV!=="1" || !ID.test(ownerId) || !ID.test(legacyId) || projects.length>2 || projects.some(id=>!ID.test(id)||id===legacyId) || new Set(projects).size!==projects.length || (!projects.includes(projectId) && !dedicatedFencedSelection(projectId,env,projects,legacyId))) return null;
  return {ownerId};
}

export function fencedInternalSelection(projectId:string,env:Env) {
  if(env.NODE_ENV!=="development"||env.ZOEBUILD_HOSTED_FENCED_DEV!=="1"||env.ZOEBUILD_HOSTED_FENCED_DEV_PROJECT!==projectId)return null;
  return hostedPublishSelection("http://localhost:3004",projectId,env);
}

export type PrivatePublishReceipt=Readonly<{deploymentId:string;sourceVersion:number;artifactHash:string;deployedAt:string;publicUrl:string;privatePilot:true}>;
type Activation={projectId:string;sourceVersion:number;objectSha256:string;artifactHash:string;bytes:Uint8Array};

export function parsePrivatePublishReceipt(raw:string,projectId:string,expected?:Pick<Activation,"sourceVersion"|"objectSha256"|"artifactHash">):PrivatePublishReceipt|null {
  const data=JSON.parse(raw) as Record<string,unknown>|null;
  if (data===null && !expected) return null;
  if (!data || data.projectId!==projectId || typeof data.objectSha256!=="string" || !HEX.test(data.objectSha256) || typeof data.artifactSha256!=="string" || !HEX.test(data.artifactSha256) || typeof data.sourceVersion!=="number" || !Number.isSafeInteger(data.sourceVersion) || data.sourceVersion<1 || typeof data.activatedAt!=="string" || !Number.isFinite(Date.parse(data.activatedAt))) throw new Error("Invalid private activation receipt");
  if (expected && (data.sourceVersion!==expected.sourceVersion || data.objectSha256!==expected.objectSha256 || data.artifactSha256!==expected.artifactHash)) throw new Error("Private activation identity mismatch");
  return {deploymentId:data.objectSha256,sourceVersion:data.sourceVersion,artifactHash:data.artifactSha256,deployedAt:data.activatedAt,publicUrl:SITE,privatePilot:true};
}

/** Development operator only. No caller-controlled command, host, image, path or shell argument. */
export async function invokePrivatePublishControl(operation:"status"|"activate",input:{projectId:string}|Activation):Promise<PrivatePublishReceipt|null> {
  if (!privatePublishSelection("http://localhost:3004",input.projectId,process.env)) throw new Error("Private publishing control disabled");
  return invokeSelectedPublishControl(operation,input);
}

/** Called only after the authenticated owner and reserved hostname checks. */
export async function invokeHostedPublishControl(operation:"status"|"activate",input:{projectId:string}|Activation):Promise<PrivatePublishReceipt|null> {
  if (!hostedPublishSelection("http://localhost:3004",input.projectId,process.env) || (process.env.ZOEBUILD_HOSTED_FENCED_DEV==="1" && process.env.ZOEBUILD_HOSTED_FENCED_DEV_PROJECT===input.projectId)) throw new Error("Hosted publishing control disabled");
  return invokeSelectedPublishControl(operation,input,input.projectId);
}

async function invokeSelectedPublishControl(operation:"status"|"activate",input:{projectId:string}|Activation,hostedProject?:string):Promise<PrivatePublishReceipt|null> {
  const activation=operation==="activate" ? input as Activation : undefined;
  if (activation && (!activation.bytes || !activation.bytes.byteLength || activation.bytes.byteLength>MAX_BYTES || !HEX.test(activation.objectSha256) || createHash("sha256").update(activation.bytes).digest("hex")!==activation.objectSha256 || !HEX.test(activation.artifactHash) || !Number.isSafeInteger(activation.sourceVersion) || activation.sourceVersion<1)) throw new Error("Invalid activation input");
  const result=await runPrivateControlCommand(operation,activation?.bytes,hostedProject);
  return parsePrivatePublishReceipt(result,input.projectId,activation);
}

async function runPrivateControlCommand(operation:"status"|"activate"|"history"|"manage"|"fenced-ack"|"fenced-apply"|"prepare-runtime"|"renew-runtime-grant"|"renew-route-grant"|"commit-runtime"|"admit-runtime",bytes?:Uint8Array,hostedProject?:string,productionArgs?:string[],stream?: (signal:AbortSignal)=>AsyncIterable<Uint8Array>):Promise<string> {
  // Fixed server-owned remote commands. Release ids and expected pointers travel
  // as bounded JSON over stdin, never as shell arguments.
  const commands={status:'python3 -B "$HOME/.zoeskoul/publish-pilot-tools/control.py" status',activate:'python3 -B "$HOME/.zoeskoul/publish-pilot-tools/control.py" activate',history:'python3 -B "$HOME/.zoeskoul/publish-pilot-tools/control.py" history',manage:'python3 -B "$HOME/.zoeskoul/publish-pilot-tools/control.py" manage'} as const;
  // The only interpolated field is an allowlisted, shell-safe identifier.
  if (hostedProject!==undefined && (!ID.test(hostedProject) || (!["status","activate","fenced-ack","fenced-apply","prepare-runtime","renew-runtime-grant","renew-route-grant","commit-runtime","admit-runtime"].includes(operation)))) throw new Error("Invalid hosted command");
  if(operation==="admit-runtime"&&(!hostedProject||!productionArgs||!bytes||bytes.byteLength>65536||stream))throw Error("Invalid hosted admission command");
  if(operation==="commit-runtime"&&(!hostedProject||!productionArgs||!bytes||bytes.byteLength>MAX_BYTES+16385||stream))throw Error("Invalid hosted commit command");
  if((operation==="renew-runtime-grant"||operation==="renew-route-grant")&&(!hostedProject||!productionArgs||!bytes||bytes.byteLength>65536||stream))throw Error("Invalid hosted grant command");
  if(operation==="prepare-runtime" && (!hostedProject||!productionArgs||!stream||bytes!==undefined)) throw new Error("Invalid private runtime command");
  if(hostedProject===undefined && (operation==="fenced-ack" || operation==="fenced-apply")) throw new Error("Fenced command requires hosted project");
  const command=hostedProject===undefined ? commands[operation as keyof typeof commands] : `python3 -B "$HOME/.zoeskoul/publish-pilot-tools/${(operation==="fenced-ack" || operation==="fenced-apply") && hostedProject==="cmwvhcusk0002u0dlwhxh9uh2" ? "hosted_dedicated_fenced_control.py" : "hosted_control.py"}" ${hostedProject} ${operation}`;
  return new Promise<string>((resolve,reject)=>{
    const child=spawn("/usr/bin/ssh",productionArgs??["-T","-o","BatchMode=yes","-o","StrictHostKeyChecking=yes","-o","ConnectTimeout=10","-o","ServerAliveInterval=15","-o","ServerAliveCountMax=2","zoeskoul-dev",command],{shell:false,stdio:["pipe","pipe","ignore"]});
    let size=0; const chunks:Buffer[]=[];
    const stop=new AbortController();let written=!stream;
    const fail=()=>{clearTimeout(timer); stop.abort(); child.kill(); reject(new Error("Private publishing control unavailable"));};
    const timer=setTimeout(fail,(operation==="activate" || operation==="fenced-apply" || operation==="prepare-runtime" || operation==="commit-runtime") ? 480_000 : operation==="manage" ? 120_000 : (operation==="renew-runtime-grant"||operation==="renew-route-grant") ? 7_000 : 30_000);
    child.on("error",fail); child.stdin.on("error",fail);
    child.stdout.on("data",(chunk:Buffer)=>{size+=chunk.length;if(size>65536)fail();else chunks.push(chunk);});
    child.on("close",code=>{clearTimeout(timer);if(code===0 && size<=65536 && written)resolve(Buffer.concat(chunks).toString("utf8"));else {stop.abort();reject(new Error("Private publishing control failed"));}});
    if(stream)void pipeline(Readable.from(stream(stop.signal)),child.stdin,{signal:stop.signal}).then(()=>{written=true;},fail);
    else child.stdin.end(bytes);
  });
}

export type PrivateRetainedRelease=Readonly<{deploymentId:string;sourceVersion:number;artifactHash:string;createdAt:string}>;
export type PrivateReleaseHistory=Readonly<{active:PrivatePublishReceipt|null;releases:readonly PrivateRetainedRelease[]}>;
export type PrivateReleaseMutation=Readonly<{action:"restore"|"unpublish";target:string|null;expected:{objectSha256:string;activatedAt:string}|null}>;

export function parsePrivateReleaseHistory(raw:string,projectId:string):PrivateReleaseHistory {
  const state=JSON.parse(raw);
  if (!state || typeof state!=="object" || !Object.hasOwn(state,"active") || !Array.isArray(state.releases) || state.releases.length>5) throw new Error("Invalid retained deployment history");
  const active=parsePrivatePublishReceipt(JSON.stringify(state.active),projectId);
  const seen=new Set<string>();
  const releases:PrivateRetainedRelease[]=state.releases.map((r:Record<string,unknown>)=>{
    if (!r || typeof r!=="object" || typeof r.createdAt!=="string" || !Number.isFinite(Date.parse(r.createdAt))) throw new Error("Invalid retained deployment date");
    const release=parsePrivatePublishReceipt(JSON.stringify({...r,activatedAt:r.createdAt}),projectId);
    if (!release || seen.has(release.deploymentId)) throw new Error("Invalid retained deployment identity");
    seen.add(release.deploymentId);
    return {deploymentId:release.deploymentId,sourceVersion:release.sourceVersion,artifactHash:release.artifactHash,createdAt:r.createdAt};
  });
  if (active && !releases.some(r=>r.deploymentId===active.deploymentId && r.sourceVersion===active.sourceVersion && r.artifactHash===active.artifactHash)) throw new Error("Active release missing from history");
  return {active,releases};
}

export async function invokePrivateReleaseManagement(projectId:string,mutation?:PrivateReleaseMutation):Promise<PrivateReleaseHistory> {
  if (!privatePublishSelection("http://localhost:3004",projectId,process.env)) throw new Error("Private publishing control disabled");
  if (mutation && ((mutation.action!=="restore" && mutation.action!=="unpublish") || (mutation.action==="restore" ? typeof mutation.target!=="string" || !HEX.test(mutation.target) : mutation.target!==null) || (mutation.expected!==null && (!HEX.test(mutation.expected.objectSha256) || mutation.expected.activatedAt.length>64 || !Number.isFinite(Date.parse(mutation.expected.activatedAt)))))) throw new Error("Invalid release management input");
  const raw=await runPrivateControlCommand(mutation?"manage":"history",mutation?Buffer.from(JSON.stringify(mutation)):undefined);
  return parsePrivateReleaseHistory(raw,projectId);
}

/** Internal, explicitly opt-in fenced development transport; no initialization or public API. */
export async function invokeHostedFencedCommand(ownerId:string,projectId:string,operation:"fenced-ack"|"fenced-apply",frame?:Uint8Array):Promise<string> {
  const productionScope=productionHostedScope(projectId,ownerId,process.env);
  const selected=productionScope??fencedInternalSelection(projectId,process.env);
  if(productionScope&&operation!=="fenced-ack")throw Error("Fenced production mutation denied");
  const retainedRetry=frame!==undefined&&Buffer.from(frame.subarray(0,9)).equals(Buffer.from("ZBRETRY1\n"));
  if(retainedRetry&&(process.env.NODE_ENV!=="development"||productionHostedSelection(projectId,process.env)))throw new Error("Fenced retained retry disabled");
  if (!selected || selected.ownerId!==ownerId ||
      (operation!=="fenced-ack" && operation!=="fenced-apply") ||
      (operation==="fenced-ack" ? frame!==undefined : !frame || frame.byteLength===0 || frame.byteLength>MAX_BYTES+16385+(retainedRetry?9:0)))
    throw new Error("Fenced publishing control disabled or invalid");
  const production=productionHostedSelection(projectId,process.env);
  return runPrivateControlCommand(operation,frame,projectId,production?productionControlArgs(projectId,operation):undefined);
}

/** Development-only, existing fenced command and fixed SSH target. Stream bytes
 * through stdin; the independently authorized bundle contains the receipt. */
export async function invokeHostedFencedDependencyStream(ownerId:string,projectId:string,frame:Uint8Array,bundleBytes:number,source:HostedDependencySource):Promise<string>{
  const selected=fencedInternalSelection(projectId,process.env);
  if(process.env.NODE_ENV!=="development"||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||productionHostedSelection(projectId,process.env)||selected?.ownerId!==ownerId||!Number.isSafeInteger(bundleBytes)||bundleBytes<=0||bundleBytes>MAX_BYTES||frame.byteLength<=bundleBytes||frame.byteLength>bundleBytes+16385)throw new Error("Fenced dependency transport disabled or invalid");
  return runPrivateControlCommand("fenced-apply",undefined,projectId,undefined,signal=>frameHostedDependencyStream(frame,bundleBytes,source,signal));
}

/** A smoke receipt is NOT a fenced publication acknowledgement. Do not pass
 * it to completeHostedPublication or expose a public URL from this result. */
export type HostedPrivateRuntimeReceipt=Readonly<{state:"private-runtime-ready";projectId:string;operationId:string;objectSha256:string;publicRouting:false;databaseAdmitted:false}>;
export function parseHostedPrivateRuntimeReceipt(raw:string,input:PendingHostedPublication):HostedPrivateRuntimeReceipt {
  const v:unknown=JSON.parse(raw);
  const fields=["state","projectId","operationId","objectSha256","publicRouting","databaseAdmitted"];
  if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).length!==fields.length||!fields.every(k=>Object.hasOwn(v,k)))throw Error("HOSTED_PRIVATE_RUNTIME_RECEIPT_INVALID");
  const r=v as Record<string,unknown>;
  if(input.action!=="publish"||input.expectedGeneration!==0n||!input.target||!HEX.test(input.target.objectSha256)||r.state!=="private-runtime-ready"||r.projectId!==input.projectId||r.operationId!==input.operationId||r.objectSha256!==input.target.objectSha256||r.publicRouting!==false||r.databaseAdmitted!==false)throw Error("HOSTED_PRIVATE_RUNTIME_RECEIPT_INVALID");
  return {state:"private-runtime-ready",projectId:input.projectId,operationId:input.operationId,objectSha256:input.target.objectSha256,publicRouting:false,databaseAdmitted:false};
}

/** Internal first-publication transport only. The caller must first authorize
 * the exact durable preparation and claim; the host independently checks its
 * immutable admission. Nothing here activates a route or releases a secret. */
export async function invokeHostedPrivateRuntime(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:Uint8Array,source:HostedDependencySource):Promise<HostedPrivateRuntimeReceipt> {
  const selected=productionHostedScope(input.projectId,ownerId,process.env);
  if(!selected||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration!==0n||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||typeof source!=="function")throw Error("HOSTED_PRIVATE_RUNTIME_TRANSPORT_DENIED");
  const frame=encodeFencedOperation(input,bytes);
  const raw=await runPrivateControlCommand("prepare-runtime",undefined,input.projectId,productionControlArgs(input.projectId,"prepare-runtime"),signal=>frameHostedDependencyStream(frame,bytes.byteLength,source,signal));
  return parseHostedPrivateRuntimeReceipt(raw,input);
}

/** Immutable host admission from the already verified backend publication.
 * No image, domain, capacity, owner override or credential in the payload. */
export async function invokeHostedRuntimeAdmission(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:Uint8Array,hostname:string,snapshotSha256:string,databaseRequired:boolean):Promise<void>{
 const selected=productionHostedScope(input.projectId,ownerId,process.env);
 if(!selected||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration!==0n||!input.target||!isValidReservation(hostname)||!HEX.test(snapshotSha256)||typeof databaseRequired!=="boolean")throw Error("HOSTED_RUNTIME_ADMISSION_DENIED");
 const encoded=Buffer.from(encodeFencedOperation(input,bytes));
 const operation=JSON.parse(encoded.subarray(0,encoded.indexOf(10)).toString("utf8"));
 const payload=Buffer.from(JSON.stringify({host:hostname,operation,snapshotSha256,databaseRequired}));
 const raw=await runPrivateControlCommand("admit-runtime",payload,input.projectId,productionControlArgs(input.projectId,"admit-runtime"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==4||!("state" in result)||result.state!=="runtime-admitted"||!("projectId" in result)||result.projectId!==input.projectId||!("operationId" in result)||result.operationId!==input.operationId||!("objectSha256" in result)||result.objectSha256!==input.target.objectSha256)throw Error("HOSTED_RUNTIME_ADMISSION_ACK_DENIED");
}

/** Server-owned, short-lived, secret-free authority renewal. */
export async function invokeHostedRuntimeGrant(grant:import("./hostedProductionRuntimeGrant").HostedProductionRuntimeGrant):Promise<void>{
 const selected=productionHostedScope(grant.projectId,grant.ownerId,process.env);
 if(!selected||Date.now()>=grant.expiresAtMs-2000)throw Error("HOSTED_RUNTIME_GRANT_DENIED");
 const raw=await runPrivateControlCommand("renew-runtime-grant",Buffer.from(JSON.stringify(grant)),grant.projectId,productionControlArgs(grant.projectId,"renew-runtime-grant"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==3||!("state" in result)||result.state!=="runtime-grant-installed"||!("operationId" in result)||result.operationId!==grant.operationId||!("issuedAtMs" in result)||result.issuedAtMs!==grant.issuedAtMs)throw Error("HOSTED_RUNTIME_GRANT_ACK_DENIED");
}

/** Transport only; the durable claim and independently renewed grant are
 * required by the server caller and the production host. Secret is streamed
 * over authenticated SSH stdin, never a shell argument or a receipt. */
export async function invokeHostedDatabasePrivateRuntime(ownerId:string,input:PendingHostedPublication & {ownerId:string},dispatch:Parameters<import("./hostedProductionDatabasePreparation").HostedDatabaseRuntimeDispatch>[0],source:HostedDependencySource):Promise<import("./hostedProductionDatabasePreparation").HostedDatabaseRuntimeReceipt>{
 const selected=productionHostedScope(input.projectId,ownerId,process.env),c=dispatch.credential,t=dispatch.transport;
 if(!selected||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration!==0n||process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT!=="1"||c.purpose!=="runtime"||!/^zb_[a-f0-9]{40}$/.test(c.database)||c.username!==c.database+"_r"||!HEX.test(c.password)||!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_TRANSPORT_DENIED");
 const frame=encodeFencedOperation(input,dispatch.bytes);
 const handoff=Buffer.from(JSON.stringify({resourceId:c.resourceId,allocationId:c.allocationId,clusterSystemId:c.clusterSystemId,database:c.database,username:c.username,password:c.password,host:t.host,port:t.port,caPem:t.caPem})+"\n");
 if(handoff.byteLength>200000)throw Error("HOSTED_DATABASE_RUNTIME_HANDOFF_TOO_LARGE");
 try{
 const raw=await runPrivateControlCommand("prepare-runtime",undefined,input.projectId,productionControlArgs(input.projectId,"prepare-runtime"),async function*(signal){
  if(!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_REVOKED");
  yield Buffer.from("ZBDB1\n");yield handoff;
  yield*frameHostedDependencyStream(frame,dispatch.bytes.byteLength,async s=>{if(!await dispatch.authorize())throw Error("HOSTED_DATABASE_RUNTIME_REVOKED");return source(s);},signal);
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
export async function invokeHostedRuntimeCommit(ownerId:string,input:PendingHostedPublication & {ownerId:string},bytes:Uint8Array){
 if(!productionHostedScope(input.projectId,ownerId,process.env)||input.ownerId!==ownerId||input.action!=="publish"||input.expectedGeneration!==0n)throw Error("HOSTED_RUNTIME_COMMIT_DENIED");
 return runPrivateControlCommand("commit-runtime",encodeFencedOperation(input,bytes),input.projectId,productionControlArgs(input.projectId,"commit-runtime"));
}

/** Committed HTTP lease only, issued by the worker; no public mutation. */
export async function invokeHostedRouteGrant(grant:import("./hostedProductionRouteGrant").HostedProductionRouteGrant):Promise<void>{
 if(!productionHostedScope(grant.projectId,grant.ownerId,process.env)||Date.now()>=grant.expiresAtMs-2000)throw Error("HOSTED_ROUTE_GRANT_DENIED");
 const raw=await runPrivateControlCommand("renew-route-grant",Buffer.from(JSON.stringify(grant)),grant.projectId,productionControlArgs(grant.projectId,"renew-route-grant"));
 const result:unknown=JSON.parse(raw);
 if(!result||typeof result!=="object"||Array.isArray(result)||Object.keys(result).length!==3||!("state" in result)||result.state!=="route-grant-installed"||!("operationId" in result)||result.operationId!==grant.operationId||!("issuedAtMs" in result)||result.issuedAtMs!==grant.issuedAtMs)throw Error("HOSTED_ROUTE_GRANT_ACK_DENIED");
}
