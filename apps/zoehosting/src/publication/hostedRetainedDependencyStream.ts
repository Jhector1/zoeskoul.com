import "server-only";
import {createHash,createHmac} from "node:crypto";
import type {ProductionBuildJobRequestV1,RuntimeDependencyReceiptV1} from "@zoeskoul/build-executor-contracts";
import {openRunnerRuntimeDependencyStream} from "@zoeskoul/platform-server/server/runnerClient";
import type {HostedDependencySource} from "../runtime/hostedDependencyFrame";
import type {TanstackPublishArtifactReference} from "../../../zoebuild/src/lib/build/tanstackPublishArtifact";
import {streamHostedBundle,VerifiedHostedBundle,type HostedBundle} from "./verifiedHostedBundle";

const ID=/^[A-Za-z0-9_-]{4,128}$/;
const HEX=/^[a-f0-9]{64}$/;
const OWNER=/^u:[a-f0-9]{64}$/;
const MAX_METADATA=256*1024;
const SIGN_KEYS=["artifactSha256","format","layerKey","lockSha256","packageSha256","runtimeImageId","snapshotSha256","treeBytes","treeEntries","treeSha256"] as const;
const TICKET_LIFETIME_MS=10*60_000;

type HostedBundleMetadata=Readonly<{
  kind:"node-server-bundle-v1";buildProjectId:string;sourceVersion:number;snapshotSha256:string;
  runtimeDependencies:RuntimeDependencyReceiptV1;
}>;

function need(value:unknown):asserts value{if(!value)throw Error("HOSTED_DEPENDENCY_EXPORT_UNAVAILABLE");}
function record(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==="object"&&!Array.isArray(value);}

/** Locate a top-level object key without parsing artifact payload bytes. */
function findTopLevelKey(text:string,key:string):number {
 let depth=0,inString=false,escape=false,index=-1;
 for(let i=0;i<text.length;i++){
  const ch=text[i]!;
  if(inString){
   if(escape){escape=false;continue;}
   if(ch==="\\"){escape=true;continue;}
   if(ch==='"'){
    inString=false;
    if(depth===1&&index>=0&&text.slice(index,i+1)===JSON.stringify(key)){
     let rest=i+1;while(rest<text.length&&/\s/.test(text[rest]!))rest++;
     if(text[rest]===":")return index;
    }
    index=-1;
   }
   continue;
  }
  if(ch==='"'&&depth===1)index=i;
  if(ch==='"' )inString=true;
  else if(ch==="{"||ch==="[")depth++;
  else if(ch==="}"||ch==="]")depth--;
 }
 return -1;
}

function parseRuntimeDependencies(value:unknown):RuntimeDependencyReceiptV1 {
 need(record(value));
 const receipt=value;
 need(Object.keys(receipt).sort().join(",")===SIGN_KEYS.join(","));
 need(receipt.format==="zoebuild-dependency-tree-v1");
 need(typeof receipt.runtimeImageId==="string"&&/^sha256:[a-f0-9]{64}$/.test(receipt.runtimeImageId));
 for(const key of ["layerKey","packageSha256","lockSha256","snapshotSha256","artifactSha256","treeSha256"] as const){
  need(typeof receipt[key]==="string"&&HEX.test(receipt[key] as string));
 }
 for(const key of ["treeBytes","treeEntries"] as const){
  const size=receipt[key];
  need(typeof size==="number"&&Number.isSafeInteger(size)&&size>0);
 }
 return receipt as unknown as RuntimeDependencyReceiptV1;
}

async function readHostedBundleMetadata(bundle:HostedBundle):Promise<HostedBundleMetadata> {
 const decoder=new TextDecoder();
 let text="";
 for await(const chunk of streamHostedBundle(bundle,new AbortController().signal)){
  text+=decoder.decode(chunk,{stream:true});
  need(text.length<=MAX_METADATA);
  const index=findTopLevelKey(text,"artifact");
  if(index<0)continue;
  let prefix=text.slice(0,index).trimEnd();
  if(prefix.endsWith(","))prefix=prefix.slice(0,-1);
  let parsed:unknown;
  try{parsed=JSON.parse(prefix+"}");}catch{throw Error("HOSTED_DEPENDENCY_EXPORT_UNAVAILABLE");}
  need(record(parsed));
  const keys=Object.keys(parsed).sort().join(",");
  need(keys==="buildProjectId,kind,runtimeDependencies,snapshotSha256,sourceVersion");
  need(parsed.kind==="node-server-bundle-v1"&&typeof parsed.buildProjectId==="string"&&ID.test(parsed.buildProjectId));
  need(typeof parsed.sourceVersion==="number"&&Number.isSafeInteger(parsed.sourceVersion)&&parsed.sourceVersion>0);
  need(typeof parsed.snapshotSha256==="string"&&HEX.test(parsed.snapshotSha256));
  return {kind:parsed.kind,buildProjectId:parsed.buildProjectId,sourceVersion:parsed.sourceVersion,
    snapshotSha256:parsed.snapshotSha256,runtimeDependencies:parseRuntimeDependencies(parsed.runtimeDependencies)};
 }
 throw Error("HOSTED_DEPENDENCY_EXPORT_UNAVAILABLE");
}

function requestSourceSha256(request:ProductionBuildJobRequestV1,name:string){
 const rows=request.files.filter(file=>file.path===name);
 need(rows.length===1);
 return createHash("sha256").update(rows[0]!.content,"utf8").digest("hex");
}

/** Runner verifies exactly this HMAC over the owner, revision and immutable
 * dependency receipt. The application worker already holds the shared Runner
 * service secret; minting a short-lived export capability here avoids a new
 * build, allocation or migration when an already verified hosted bundle must
 * renew its dependency stream. */
export function mintHostedDependencyExportTicket(input:Readonly<{
  ownerKey:string;projectId:string;sourceVersion:number;receipt:RuntimeDependencyReceiptV1;secret:string;now?:number;
}>){
 const {ownerKey,projectId,sourceVersion,receipt,secret}=input;
 need(OWNER.test(ownerKey)&&ID.test(projectId)&&Number.isSafeInteger(sourceVersion)&&sourceVersion>0&&typeof secret==="string"&&secret.length>0);
 const expiresAtMs=(input.now??Date.now())+TICKET_LIFETIME_MS;
 const signature=createHmac("sha256",secret).update(JSON.stringify(["zoebuild-runtime-dependency-export-v1",ownerKey,projectId,sourceVersion,...SIGN_KEYS.map(key=>receipt[key]),expiresAtMs])).digest("hex");
 return {expiresAtMs,signature};
}

/** Resume the exact already-verified hosted publication bundle. The bundle
 * identity, saved source hashes and staged artifact reference must all agree
 * before a fresh short-lived dependency export stream is opened. Never
 * rebuilds the artifact, repeats database preparation or allocates a copy. */
export async function retainedHostedDependencySource(input:Readonly<{
  ownerId:string;projectId:string;sourceVersion:number;
  expected:TanstackPublishArtifactReference;request:ProductionBuildJobRequestV1;
  bundle:HostedBundle;actorKey:string;authorize:()=>Promise<void>;
}>):Promise<HostedDependencySource>{
 const {ownerId,projectId,sourceVersion,expected,request,bundle,actorKey,authorize}=input;
 need(expected.kind==="node-server-bundle-v1"&&expected.ownerId===ownerId&&expected.buildProjectId===projectId&&
   expected.sourceVersion===sourceVersion&&HEX.test(expected.snapshotSha256)&&HEX.test(expected.artifactSha256)&&
   HEX.test(expected.objectSha256)&&OWNER.test(actorKey));
 if(VerifiedHostedBundle.is(bundle))need(bundle.sha256===expected.objectSha256);
 else need(bundle instanceof Uint8Array&&createHash("sha256").update(bundle).digest("hex")===expected.objectSha256);
 const metadata=await readHostedBundleMetadata(bundle);
 const receipt=metadata.runtimeDependencies;
 need(metadata.kind==="node-server-bundle-v1"&&metadata.buildProjectId===projectId&&metadata.sourceVersion===sourceVersion);
 need(metadata.snapshotSha256===expected.snapshotSha256&&receipt.snapshotSha256===expected.snapshotSha256&&
   receipt.artifactSha256===expected.artifactSha256&&receipt.packageSha256===requestSourceSha256(request,"package.json")&&
   receipt.lockSha256===requestSourceSha256(request,"pnpm-lock.yaml"));
 const secret=process.env.RUNNER_SHARED_SECRET;
 need(typeof secret==="string"&&secret.length>0);
 return async signal=>{
  await authorize();
  const ticket=mintHostedDependencyExportTicket({ownerKey:actorKey,projectId,sourceVersion,receipt,secret});
  return openRunnerRuntimeDependencyStream(actorKey,{scope:{buildProjectId:projectId,sourceVersion,receipt},ticket},signal);
 };
}
