import {NextResponse} from "next/server";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {BuildSourceConflictError} from "@zoeskoul/build-application";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {enforceBuildMutationOrigin} from "@/lib/server/enforceBuildMutationOrigin";
import {isQuickSupportAdmin,isQuickSupportEditablePath,assertQuickSupportActor} from "@/lib/build/quickSupport";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {createPrismaBuildProjectSourceWriter} from "@/lib/build/saveBuildProjectSource";
import {parseBuildWorkspaceMutation} from "@/lib/build/buildWorkspaceMutation";
import {readBoundedImportBody} from "@/lib/build/quickImportZip";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:object,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
export async function POST(req:Request){
  if(!enforceBuildMutationOrigin(req))return json({message:"Forbidden."},403);
  try{
    const session=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
    const userId=session.userId;
    if(!userId||!await isQuickSupportAdmin(prisma,userId))return json({message:"Forbidden."},403);
    const limit=await rateLimit("zoebuild-support:"+userId,{bucket:"zoebuild-source-save",limit:120,window:"1 h"});
    if(!limit.ok)return json({message:"Too many requests."},429);
    const body=JSON.parse((await readBoundedImportBody(req,3*1024*1024)).toString("utf8"));
    if(!body||typeof body!=="object"||typeof body.reason!=="string"||body.reason.trim().length<8||body.reason.length>160)return json({message:"A support ticket or reason is required (8–160 characters)."},400);
    const actor={userId,reason:body.reason.trim()};
    await assertQuickSupportActor(prisma,actor);
    if(body.action==="lookup"){
      if(typeof body.email!=="string"||body.email.length>254||!body.email.includes("@"))return json({message:"Enter the customer's exact email."},400);
      const customer=await prisma.user.findUnique({where:{email:body.email.trim()},select:{id:true}});
      console.info("[ZoeBuild support lookup]",{actorId:userId,ownerId:customer?.id??null,reason:actor.reason});
      const projects=customer?await prisma.buildProject.findMany({where:{status:{not:"archived"},codeProject:{ownerId:customer.id,archivedAt:null,currentVersion:{gt:0}}},select:{id:true,codeProject:{select:{title:true,currentVersion:true}}},take:100,orderBy:{updatedAt:"desc"}}):[];
      return json({projects:projects.map(p=>({id:p.id,title:p.codeProject.title,version:p.codeProject.currentVersion}))});
    }
    if(!["open","save"].includes(body.action)||typeof body.projectId!=="string"||body.projectId.length>128)return json({message:"Invalid support request."},400);
    const target=await prisma.buildProject.findFirst({where:{id:body.projectId,stackId:"tanstack-start-v1",status:{not:"archived"},codeProject:{archivedAt:null,currentVersion:{gt:0}}},select:{id:true,codeProject:{select:{ownerId:true}}}});
    if(!target)return json({message:"Project not found."},404);
    const ownerId=target.codeProject.ownerId;
    const project=await createPrismaBuildProjectReader(prisma).getOwnedBuildProject(ownerId,target.id);
    if(!project)return json({message:"Project not found."},404);
    const eligible=project.workspace.nodes.flatMap(node=>{
      if(node.kind!=="file"||node.binary)return [];
      const path=pathOf(project.workspace.nodes,node.id);
      return path&&isQuickSupportEditablePath(path)?[{id:node.id,path,content:node.content}]:[];
    });
    if(body.action==="open"){
      console.info("[ZoeBuild support open]",{actorId:userId,ownerId,projectId:target.id,reason:actor.reason,version:project.sourceVersion});
      return json({title:project.title,version:project.sourceVersion,files:eligible});
    }
    if(body.baseVersion!==project.sourceVersion)return json({message:"The customer changed the source. Reopen the project before saving."},409);
    const file=eligible.find(item=>item.id===body.fileId);
    if(!file||typeof body.content!=="string")return json({message:"Unsupported file edit."},400);
    const workspace=parseBuildWorkspaceMutation({...project.workspace,nodes:project.workspace.nodes.map(node=>node.id===file.id&&node.kind==="file"?{...node,content:body.content,updatedAt:Date.now()}:node)});
    console.info("[ZoeBuild support save attempt]",{actorId:userId,ownerId,projectId:target.id,reason:actor.reason,path:file.path,version:project.sourceVersion});
    const saved=await createPrismaBuildProjectSourceWriter(prisma,{supportActor:actor}).saveOwnedBuildProjectSource({ownerId,buildProjectId:target.id,baseVersion:project.sourceVersion,workspace});
    if(!saved)return json({message:"Project not found."},404);
    return json({ok:true,version:saved.sourceVersion});
  }catch(error){
    if(error instanceof BuildSourceConflictError)return json({message:"Source changed. Reopen before saving."},409);
    console.error("[ZoeBuild support] request failed");
    return json({message:"Support operation failed. No publication was requested."},400);
  }
}
