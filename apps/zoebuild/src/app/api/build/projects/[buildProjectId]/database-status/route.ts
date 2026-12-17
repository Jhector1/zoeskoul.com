import {bodyJsonResponse as json} from "@zoeskoul/platform-server/http";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 try {
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return json({code:"BUILD_AUTH_REQUIRED"},401);
  const {buildProjectId}=await ctx.params;
  const limited=await rateLimit(`zoebuild-database-status:${access.userId}`,{bucket:"zoebuild-database-status",limit:60,window:"1 m"});
  if(!limited.ok)return json({code:"RATE_LIMITED"},429);
  const project=await prisma.buildProject.findFirst({where:{id:buildProjectId,status:{not:"archived"},codeProject:{ownerId:access.userId,visibility:"private",scopeKind:"personal",archivedAt:null}},select:{id:true,resources:{where:{type:"database",provider:"zoebuild-independent-postgres-v1",status:{not:"deleted"},OR:[{config:{path:["environment"],equals:"development"}},{config:{path:["environment"],equals:"production"}}]},select:{status:true,config:true},take:3}}});
  if(!project)return json({code:"BUILD_PROJECT_NOT_FOUND"},404);
  const databases=project.resources.map(row=>{
   const config=row.config;
   if(!config||typeof config!=="object"||Array.isArray(config)||config.ownerId!==access.userId||(config.environment!=="development"&&config.environment!=="production"))throw Error("DATABASE_BINDING_INVALID");
   return {environment:config.environment,status:row.status==="ready"?"allocated":row.status==="provisioning"?"provisioning":"unverified"};
  });
  if(new Set(databases.map(d=>d.environment)).size!==databases.length)throw Error("DATABASE_BINDING_AMBIGUOUS");
  return json({ok:true,databases});
 } catch {return json({code:"DATABASE_STATUS_UNAVAILABLE"},503);}
}
