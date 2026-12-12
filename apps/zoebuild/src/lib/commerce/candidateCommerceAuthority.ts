import "server-only";
import {createHash} from "node:crypto";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {candidateCommerceImageUrl,candidateCommerceImageMime,CANDIDATE_COMMERCE_MAX_IMAGE,CANDIDATE_COMMERCE_MAX_JSON,parseCandidateCommerceFrame,parseCandidateCommerceScope,type CandidateCommerceScope,type CandidateCommerceReply} from "@zoeskoul/build-executor-contracts";
import {requireRunnerActorKey} from "@/lib/server/runnerActorKey";
import {resolveCommerceProvider} from "./commerceProviderResolver";
import {isNativeCommerceRead,isNativeProductRead,parseNativePreviewCommerce} from "./nativePreviewCommerceContract";
import {executePreviewCommerce} from "./commercePreviewOperations";
import {readBoundedRequestBody} from "./readBoundedRequestBody";
import {requireSharedShopifyCommerceBinding,shopifySharedRemotePorts} from "./shopifySharedCommerceBinding";
import {prepareSharedShopifyVerificationCredential} from "./shopifySharedInstallation";
import {CandidateCommerceAuthorityError} from "./candidateCommerceAuthorityError";
import {isCandidateCommerceEvidence,type ZoeCandidateCommerceEvidence} from "../build/zoeVerifiedCandidateEvidence";

import {createCandidateGrant,readCandidateGrant,claimCandidateGrant,finishCandidateGrant,closeCandidateGrant,sameCandidateGrant,type CandidateGrant} from "./candidateCommerceGrantStore";
const MAX_MEDIA=400;
const deny=()=>Error("Candidate commerce authority denied.");
async function binding(scope:CandidateCommerceScope,ownerId:string,prepare=false):Promise<{fingerprint:string;productRequired:boolean}>{
 const project=await prisma.buildProject.findFirst({where:{id:scope.projectId,stackId:"tanstack-start-v1",status:"draft",codeProject:{ownerId,visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true,specification:true}});
 if(!project||await requireRunnerActorKey(ownerId)!==scope.actorKey)throw deny();
 if(scope.sourceVersion===0&&!await (await import("../build/initialWorkspaceAuthority")).readActiveInitialWorkspaceExecution(prisma,{ownerId,buildProjectId:scope.projectId}))throw deny();
 const provider=await resolveCommerceProvider(prisma,{buildProjectId:scope.projectId,surface:"preview",capability:"catalog"});
 if(provider.provider!=="shopify"||provider.environment!=="test"||!provider.connection.externalAccountRef)throw deny();
 const connection=await requireSharedShopifyCommerceBinding(prisma,{buildProjectId:scope.projectId,storeId:provider.storeId,ownerId,environment:"test",connectionId:provider.connection.id,required:[]});
 if(connection.bindingId!==provider.connection.externalAccountRef)throw deny();
 const spec=project.specification as {requirements?:{commerce?:unknown}}|null;
 const productRequired=spec?.requirements?.commerce===true;
 const fingerprint=(revision:number)=>createHash("sha256").update(JSON.stringify([provider.storeId,provider.provider,provider.environment,provider.connection.id,provider.connection.externalAccountRef,connection.installationId,connection.bindingId,revision,provider.connection.config,productRequired])).digest("hex");
 if(prepare){
  const prepared=await prepareSharedShopifyVerificationCredential(prisma,{...connection.scope,required:[],...shopifySharedRemotePorts(),expectedBindingId:connection.bindingId,expectedInstallationId:connection.installationId});
  if(prepared.bindingId!==connection.bindingId||prepared.installationId!==connection.installationId)throw deny();
  const current=await binding(scope,ownerId);
  if(current.fingerprint!==fingerprint(prepared.revision))throw deny();
  if(process.env.NODE_ENV==="development")console.info("[ZOE-CANDIDATE-COMMERCE-PREPARED]",JSON.stringify({verificationId:scope.verificationId,credentialRevision:prepared.revision,rotated:prepared.revision!==connection.revision}));
  return current;
 }
 return {productRequired,fingerprint:fingerprint(connection.revision)};
}
export async function withCandidateCommerceGrant<T>(raw:CandidateCommerceScope,ownerId:string,run:()=>Promise<T>,requirements:Readonly<{requireProducts?:boolean}>={}):Promise<{result:T;successfulReads:number;commerceEvidence?:ZoeCandidateCommerceEvidence}>{
 const scope=parseCandidateCommerceScope(raw);if(!scope)throw new CandidateCommerceAuthorityError("scope");
 let bound:Awaited<ReturnType<typeof binding>>;
 try{bound=await binding(scope,ownerId,true);}catch{throw new CandidateCommerceAuthorityError("credential-preparation");}
 let grant:CandidateGrant;
 try{grant=await createCandidateGrant(scope,ownerId,bound.fingerprint,bound.productRequired||requirements.requireProducts===true);}catch{throw new CandidateCommerceAuthorityError("grant-admission");}
 let completed=false;
 try{
  const result=await run();
  let current:CandidateGrant;
  try{
   if((await binding(scope,ownerId)).fingerprint!==grant.binding)throw deny();
   const observed=await readCandidateGrant(scope);
   if(!observed||!sameCandidateGrant(observed,grant)||observed.busyToken)throw deny();
   current=observed;
  }catch{throw new CandidateCommerceAuthorityError("grant-finalization");}
  if(process.env.NODE_ENV==="development")console.info("[ZOE-CANDIDATE-COMMERCE-READS]",JSON.stringify({verificationId:scope.verificationId,productRequired:current.productRequired,qualifiedReads:current.successfulReads,methods:current.observedMethods}));
  completed=true;
  return {result,successfulReads:current.successfulReads,...(current.successfulReads>0?{commerceEvidence:{bindingSha256:grant.binding,productRequired:grant.productRequired}}:{})};
 }finally{
  try{await closeCandidateGrant(grant);}catch{
   console.warn("[ZOE-CANDIDATE-COMMERCE-DENIED]",JSON.stringify({verificationId:scope.verificationId,stage:"grant-cleanup"}));
   // Do not replace a real Runner error with a cleanup error.
   if(completed)throw new CandidateCommerceAuthorityError("grant-cleanup");
  }
 }

}
/** Revalidate retained observation against current owner, revision, actor and
 * the exact persisted test catalog route and both credential references.
 * No grant is opened, no provider write is possible, and no proof age is renewed. */
export async function candidateCommerceEvidenceCurrent(raw:CandidateCommerceScope,ownerId:string,evidence:unknown,requireProducts:boolean):Promise<boolean>{
 const scope=parseCandidateCommerceScope(raw);if(!scope||!isCandidateCommerceEvidence(evidence))return false;
 try{const current=await binding(scope,ownerId);return current.fingerprint===evidence.bindingSha256&&evidence.productRequired===(current.productRequired||requireProducts);}catch{return false;}
}
async function open(scope:CandidateCommerceScope,g:CandidateGrant){const current=await readCandidateGrant(scope);return !!current&&sameCandidateGrant(current,g)&&current.busyToken===g.busyToken;}
/** Called only by the existing private database runtime authority. A successful
 * browser receipt cannot substitute for a current independently observed read. */
export async function candidateCommerceGrantCurrent(raw:CandidateCommerceScope,ownerId:string,requireRead=false):Promise<boolean>{
 const scope=parseCandidateCommerceScope(raw);if(!scope)return false;
 try{
  const g=await readCandidateGrant(scope);
  if(!g||g.ownerId!==ownerId||(requireRead&&(g.busyToken||g.successfulReads<1)))return false;
  if((await binding(scope,ownerId)).fingerprint!==g.binding)return false;
  const current=await readCandidateGrant(scope);
  return !!current&&sameCandidateGrant(current,g)&&(!requireRead||(!current.busyToken&&current.successfulReads>0));
 }catch{return false;}

}
export function parseCandidateCommerceRead(bodyBase64:string){
 const frame=parseCandidateCommerceFrame({kind:"commerce-read",bodyBase64});
 if(frame.kind!=="commerce-read")throw deny();
 const parsed=parseNativePreviewCommerce(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(Buffer.from(frame.bodyBase64,"base64"))));
 if(!parsed||!isNativeCommerceRead(parsed.method))throw deny();
 return parsed;
}
/** Only image fields from the actual normalized provider result. No arbitrary
 * URLs in descriptions, metadata values, or user input become network grants. */
export function collectCandidateCommerceImages(value:unknown,images:Set<string>,depth=0){
 if(depth>12)throw deny();
 if(!value||typeof value!=="object")return;
 if(Array.isArray(value)){for(const item of value)collectCandidateCommerceImages(item,images,depth+1);return;}
 const obj=value as Record<string,unknown>;
 for(const field of [obj.imageUrl,obj.image&&typeof obj.image==="object"?(obj.image as Record<string,unknown>).url:null]){
  if(field===null||field===undefined)continue;
  const url=candidateCommerceImageUrl(field);if(!url||(!images.has(url)&&images.size>=MAX_MEDIA))throw deny();
  images.add(url);
 }
 for(const [name,item] of Object.entries(obj))if(["nodes","fields","reference"].includes(name))collectCandidateCommerceImages(item,images,depth+1);
}
async function fetchImage(url:string):Promise<CandidateCommerceReply>{
 const response=await fetch(url,{method:"GET",headers:{accept:"image/avif,image/webp,image/png,image/jpeg,image/gif"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(8000)});
 const mime=response.headers.get("content-type")?.split(";",1)[0]?.trim().toLowerCase()??"";
 if(response.status!==200||!response.body||!/^image\/(jpeg|png|webp|gif|avif)$/.test(mime)){await response.body?.cancel().catch(()=>undefined);throw deny();}
 const body=await readBoundedRequestBody(response,CANDIDATE_COMMERCE_MAX_IMAGE);
 if(!body){await response.body.cancel().catch(()=>undefined);throw deny();}
 const bytes=Buffer.from(body);if(!candidateCommerceImageMime(bytes,mime))throw deny();
 return {status:200,contentType:mime,bodyBase64:bytes.toString("base64")};
}
export async function resolveCandidateCommerceAuthority(raw:unknown):Promise<CandidateCommerceReply|null>{
 if(!raw||typeof raw!=="object"||Array.isArray(raw)||Object.keys(raw).sort().join(",")!=="frame,scope")return null;
 const input=raw as {frame:unknown;scope:unknown};const scope=parseCandidateCommerceScope(input.scope);if(!scope)return null;
 let g:CandidateGrant|null=null,finished=false;
 let stage:"frame"|"grant-claim"|"binding-before"|"provider-read"|"binding-after"|"image-fetch"|"grant-finish"="frame";
 try{
  const frame=parseCandidateCommerceFrame(input.frame);
  const parsed=frame.kind==="commerce-read"?parseCandidateCommerceRead(frame.bodyBase64):null;
  stage="grant-claim";g=await claimCandidateGrant(scope,frame.kind==="commerce-read");if(!g)throw deny();
  stage="binding-before";if((await binding(scope,g.ownerId)).fingerprint!==g.binding||!await open(scope,g))throw deny();
  let reply:CandidateCommerceReply;
  let observed:{images:string[];observedMethods:Record<string,number>;successfulReads:number}|undefined;
  if(frame.kind==="commerce-read"&&parsed){
   stage="provider-read";const result=await executePreviewCommerce(scope.projectId,parsed.method,parsed.input,null);
   const bytes=Buffer.from(JSON.stringify({ok:true,result}));if(!bytes.length||bytes.length>CANDIDATE_COMMERCE_MAX_JSON)return null;
   stage="binding-after";if((await binding(scope,g.ownerId)).fingerprint!==g.binding||!await open(scope,g))throw deny();
   const images=new Set(g.images);collectCandidateCommerceImages(result,images);
   const observedMethods={...g.observedMethods,[parsed.method]:(g.observedMethods[parsed.method]??0)+1};
   observed={images:[...images],observedMethods,successfulReads:g.successfulReads+(!g.productRequired||isNativeProductRead(parsed.method)&&result!=null?1:0)};
   reply={status:200,contentType:"application/json",bodyBase64:bytes.toString("base64")};
  }else if(frame.kind==="commerce-image"){
   if(!g.images.includes(frame.url))return null;
   stage="image-fetch";reply=await fetchImage(frame.url);
   stage="binding-after";if((await binding(scope,g.ownerId)).fingerprint!==g.binding||!await open(scope,g))throw deny();
  }else return null;
  stage="grant-finish";finished=await finishCandidateGrant(g,observed);if(!finished)throw deny();return reply;
 }catch{
  if(process.env.NODE_ENV==="development")console.info("[ZOE-CANDIDATE-COMMERCE-DENIED]",JSON.stringify({verificationId:scope.verificationId,stage}));
  return null;
 }finally{if(g&&!finished)await finishCandidateGrant(g).catch(()=>false);}
}
