import {prisma} from "@zoeskoul/db";
import {hostingAuthorityReady,withHostingAdmission} from "./admission";
import {hostingDatabasePrivileges} from "./databasePrivileges";
import type {HostingScope} from "@zoeskoul/hosting-core/identity";
import type {Command} from "@zoeskoul/hosting-client/client";
import {productionHostedScope} from "./hostedProductionPolicy";
import {domainSettings,domainCommand} from "../domains/commands";
import {manage} from "../publication/management";
import {cancelQueuedPublication,enqueueHostedPublication} from "../publication/hostedPublicationCommand";

const deny=()=>Response.json({ok:false,code:"BUILD_FORBIDDEN"},{status:403});
export async function execute(scope:HostingScope,command:Command,signal:AbortSignal){
 const {projectId,ownerId}=scope;
 const config=productionHostedScope(projectId,ownerId,process.env);
 if(!config||!await prisma.buildProject.findFirst({where:{id:projectId,status:{not:"archived"},
  stackId:"tanstack-start-v1",codeProject:{ownerId,archivedAt:null}},select:{id:true}}))return deny();
 signal.throwIfAborted();
 // History is read-only. Domain GET may reconcile provider state, so it is gated.
 if(command.op==="history")return manage(config,{method:"GET",headers:new Headers()});
 return withHostingAdmission(prisma,"private-api",async()=>{
 signal.throwIfAborted();
 // After durable admission the worker, independent of this socket, owns recovery.
 switch(command.op){
  case "publish":{
   let result;
   try{result=await enqueueHostedPublication(prisma,scope,undefined,command.sourceVersion,signal)}
   catch(error){
    if(error instanceof Error&&error.message==="HOSTING_REVISION_CONFLICT")
     return Response.json({ok:false,code:error.message},{status:409});
    throw error;
   }
   return Response.json({ok:true,state:result.status,command:result,browserAccess:false},
     {status:["queued","running"].includes(result.status)?202:200});
  }
  case "cancel":{
   const ok=await cancelQueuedPublication(prisma,scope,command.operationId);
   return Response.json(ok?{ok}:{ok,code:"HOSTING_CANCEL_CONFLICT"},{status:ok?200:409});
  }
  case "domains":return domainSettings(scope,signal);
  case "domain":return domainCommand(scope,command.body,signal);
  case "manage":return manage(config,{method:"POST",headers:new Headers(command.headers)});
  default:throw Error("HOSTING_INVALID");
 }
 });
}
export async function claim(id:string){
 if(!await hostingDatabasePrivileges(prisma,"api"))throw Error("HOSTING_DATABASE_PRIVILEGES");
 // No cleanup privilege on other services' replay journals.
 return prisma.$transaction(async tx=>{
  await tx.$executeRaw`DELETE FROM "ZoeHostingNonce" WHERE nonce IN
    (SELECT nonce FROM "ZoeHostingNonce" WHERE expires<clock_timestamp() ORDER BY expires,nonce LIMIT 32)`;
  return await tx.$executeRaw`INSERT INTO "ZoeHostingNonce" VALUES (${id}::uuid,clock_timestamp()+interval '2 minutes') ON CONFLICT DO NOTHING`===1;
 });
}
export async function preflight(){
 const [row]=await prisma.$queryRaw<Array<{ok:boolean}>>`SELECT current_user='zoehosting_api'
  AND has_table_privilege('"ZoeHostingNonce"','INSERT')
  AND has_table_privilege('"ZoeHostingNonce"','SELECT')
  AND has_table_privilege('"ZoeHostingNonce"','DELETE')
  AND NOT has_table_privilege('"User"','UPDATE') AS ok`;
 return row?.ok===true&&await hostingDatabasePrivileges(prisma,"api");
}
export async function ready(){
 return await preflight()&&await hostingAuthorityReady(prisma,"private-api");
}
