import {currentTask} from "../authority/admission";
import {checkSelection,delegateSelection} from "../authority/delegation";
import {admissionConflict} from "./admissionConflict";
import "server-only";
import {createHash} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {productionHostedConfig,productionHostedScope} from "../authority/hostedProductionPolicy";
import {HOSTED_MANAGEMENT_PROVIDER,decodeHostedManagementMetadata,hostedManagementMetadata,hostedManagementInput,type HostedManagementAction,type HostedManagementMetadata} from "@zoeskoul/hosting-core/hostedManagementCommandProtocol";
import type {PendingHostedPublication} from "@zoeskoul/hosting-core/hostedPublicationRecovery";

type Scope={ownerId:string;projectId:string};
type Input=PendingHostedPublication & Scope;
type Reader=Pick<PrismaClient,"buildRun">;
type Row={id:string;meta:unknown;status:"queued"|"running"|"succeeded"|"failed"|"canceled";errorCode:string|null};
const commandWhere=(s:Scope)=>({id:`hosted-management:${createHash("sha256").update(s.projectId).digest("hex")}`,buildProjectId:s.projectId,provider:HOSTED_MANAGEMENT_PROVIDER,operation:"deploy" as const});
const publishBusy=(s:Scope)=>({buildProjectId:s.projectId,provider:"zoebuild-hosted-publication-command-v1",operation:"deploy" as const,status:{in:["queued","running"] as ("queued"|"running")[]}});
function need(value:unknown):asserts value{if(!value)throw Error("HOSTED_MANAGEMENT_COMMAND_DENIED");}
const owned=(s:Scope)=>({id:s.projectId,stackId:"tanstack-start-v1",status:{not:"archived" as const},codeProject:{ownerId:s.ownerId,archivedAt:null}});
function view(s:Scope,row:Row){
 const m=decodeHostedManagementMetadata(row.meta,s);
 return {id:row.id,operationId:m.operationId,action:m.request,status:row.status,errorCode:row.errorCode};
}
export async function readHostedManagementCommand(client:Reader,s:Scope){
 const row=await client.buildRun.findFirst({where:commandWhere(s)});return row?view(s,row):null;
}
export async function hostedManagementBusy(client:Reader,s:Scope){
 const state=await readHostedManagementCommand(client,s);
 return state?.status==="queued"||state?.status==="running";
}
/** Browser cannot dispatch SSH. The serializable command admission and the
 * publication queue both inspect the other's pending row before admitting. */
export async function enqueueHostedManagement(client:PrismaClient,request:HostedManagementAction,input:Input){
 const s={ownerId:input.ownerId,projectId:input.projectId};
 need(productionHostedScope(s.projectId,s.ownerId,process.env));
 const meta=hostedManagementMetadata(request,input);
 if(request==="restore"||request==="retry")need(!await checkV1Feature(s.ownerId,"publish"));
 for(let attempt=0;attempt<3;attempt++){
  try{return await client.$transaction(async tx=>{
   const p=await tx.buildProject.findFirst({where:owned(s),select:{hostedActivation:{select:{generation:true,deploymentId:true}}}});
   need(p&&(p.hostedActivation?.generation??0n)===input.expectedGeneration);
   const existing=await tx.buildRun.findFirst({where:commandWhere(s)});
   if(existing&&(existing.status==="queued"||existing.status==="running"))throw Error("HOSTED_MANAGEMENT_COMMAND_BUSY");
   need(!await tx.buildRun.findFirst({where:publishBusy(s),select:{id:true}}));
   const pending=await tx.buildHostedPublicationOperation.findFirst({where:{buildProjectId:s.projectId,completedAt:null,supersededBy:null},select:{id:true,requestedByOwnerId:true,expectedGeneration:true,action:true}});
   if(request==="recover"||request==="retry"){
    need(pending&&pending.id===meta.operationId&&pending.requestedByOwnerId===s.ownerId&&pending.expectedGeneration===input.expectedGeneration&&pending.action===input.action);
   }else{
    need(!pending);
    if(request==="unpublish")need(!!p.hostedActivation?.deploymentId);
    else need(input.target&&p.hostedActivation?.deploymentId!==input.target.deploymentId);
   }
   const data={sourceVersion:input.target?.sourceVersion??null,meta,status:"queued" as const,startedAt:null,completedAt:null,errorCode:null,summary:"Hosted management queued"};
   if(existing){
    const changed=await tx.buildRun.updateMany({where:{...commandWhere(s),status:{in:["succeeded","failed","canceled"]},completedAt:{not:null}},data});
    need(changed.count===1);
    const row=await tx.buildRun.findFirst({where:commandWhere(s)});need(row);return view(s,row);
   }
   return view(s,await tx.buildRun.create({data:{...commandWhere(s),...data}}));
  },{isolationLevel:"Serializable"});}
  catch(e){if(!admissionConflict(e))throw e;}
 }
 throw Error("HOSTED_MANAGEMENT_COMMAND_BUSY");
}
function executable(meta:HostedManagementMetadata){
 return meta.request==="recover"||meta.request==="retry"||meta.action!=="publish";
}
/** Only the worker holding the production control credential executes.
 * Running/failed commands are never blindly replayed. A persisted completed
 * operation can settle a crashed command without another provider mutation. */
export async function advanceHostedManagement(client:PrismaClient,delegate=false):Promise<boolean>{
 need((currentTask()||process.env.ZOEHOSTING_PROCESS==="worker"||process.env.ZOEBUILD_GENERATION_WORKER_PROCESS==="1"));
 if(!productionHostedConfig(process.env))return false;
 const include={buildProject:{select:{codeProject:{select:{ownerId:true}}}}} as const;
 const where={id:currentTask()?.commandId,provider:HOSTED_MANAGEMENT_PROVIDER,operation:"deploy" as const,buildProject:{stackId:"tanstack-start-v1",status:{not:"archived" as const},codeProject:{archivedAt:null}}};
 const row=await client.buildRun.findFirst({where:{...where,status:"queued",completedAt:null},include,orderBy:[{updatedAt:"asc"},{id:"asc"}]})
  ??await client.buildRun.findFirst({where:{...where,status:"running"},include,orderBy:[{updatedAt:"asc"},{id:"asc"}]});
 if(!row)return false;
 checkSelection(row);
 if(delegate){return delegateSelection(client,row);}
 const s={ownerId:row.buildProject.codeProject.ownerId,projectId:row.buildProjectId};
 const meta=decodeHostedManagementMetadata(row.meta,s), input=hostedManagementInput(meta);
 need(row.id===commandWhere(s).id&&productionHostedScope(s.projectId,s.ownerId,process.env)&&executable(meta));
 const running={...commandWhere(s),status:"running" as const,completedAt:null,meta:{equals:meta}};
 const intentWhere={id:meta.operationId,buildProjectId:s.projectId,requestedByOwnerId:s.ownerId,action:meta.action,expectedGeneration:input.expectedGeneration,targetDeploymentId:input.target?.deploymentId??null,targetSourceVersion:input.target?.sourceVersion??null,targetArtifactHash:input.target?.artifactHash??null,targetObjectSha256:input.target?.objectSha256??null,supersededBy:null};
 const committed=async()=>!!await client.buildHostedPublicationOperation.findFirst({where:{...intentWhere,completedAt:{not:null}},select:{id:true}});
 const complete=async()=>client.buildRun.updateMany({where:running,data:{status:"succeeded",completedAt:new Date(),errorCode:null,summary:"Hosted management confirmed"}});
 if(row.status==="running"){
  if(await committed())await complete();
  else if(row.updatedAt.getTime()<Date.now()-10*60_000&&await client.buildHostedPublicationOperation.findFirst({where:{...intentWhere,completedAt:null},select:{id:true}})){
   // An interrupted command may have reached the provider. Only observe the
   // exact fenced acknowledgement; never reissue the provider mutation.
   try{
    const {recoverOwnedFencedPublication}=await import("./hostedFencedPublication");
    const proof=await recoverOwnedFencedPublication(client,input);
    if(proof.state==="completed"&&await committed())await complete();
   }catch{/* uncertain outcome stays fenced for operator review */}
   await client.buildRun.updateMany({where:running,data:{updatedAt:new Date()}});
  }
  // A running row without committed proof may belong to a live or interrupted
  // worker. Never redispatch it or block unrelated projects.
  return false;
 }
 const claim=await client.buildRun.updateMany({where:{...commandWhere(s),status:"queued",completedAt:null,meta:{equals:meta}},data:{status:"running",startedAt:new Date(),summary:"Hosted management running"}});
 if(claim.count!==1)return true;
 try{
  need(await client.buildProject.findFirst({where:owned(s),select:{id:true}}));
  if(meta.request==="restore"||meta.request==="retry")need(!await checkV1Feature(s.ownerId,"publish"));
  need(!await client.buildRun.findFirst({where:publishBusy(s),select:{id:true}}));
  if(!await committed()){
   const {executeOwnedFencedPublication,recoverOwnedFencedPublication,retryOwnedFencedRollback}=await import("./hostedFencedPublication");
   const result=await (meta.request==="recover"?recoverOwnedFencedPublication(client,input):meta.request==="retry"?retryOwnedFencedRollback(client,input):executeOwnedFencedPublication(client,input));
   need(result.state==="completed"&&await committed());
  }
  need((await complete()).count===1);
 }catch{
  if(await committed()){await complete();return true;}
  await client.buildRun.updateMany({where:running,data:{status:"failed",completedAt:new Date(),errorCode:"HOSTED_MANAGEMENT_UNCONFIRMED",summary:"Management operation not confirmed; refresh history"}});
 }
 return true;
}
