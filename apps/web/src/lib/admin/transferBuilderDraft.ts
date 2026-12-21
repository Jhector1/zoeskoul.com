import "server-only";
import {prisma} from "@/lib/prisma";
import {saveCodeProjectInTransaction} from "@zoeskoul/platform-server/projects/saveCodeProject";
import {Prisma} from "@zoeskoul/db";
import {randomUUID} from "node:crypto";

/** The only copyable V1 project is a pristine textual ZIP import, with no
 * external resources, publication, managed media, grants, assistant work,
 * hosted identity or other scope. Do not rewrite ownership of live resources. */
export async function transferBuilderDraft(input:{actorId:string;targetId:string;projectId:string;reason:string}){
  if(input.actorId===input.targetId||!(/^[A-Za-z0-9_-]{1,128}$/).test(input.projectId)||input.reason.trim().length<8||input.reason.length>160)return false;
  return prisma.$transaction(async tx=>{
    const [actor,target]=await Promise.all([
      tx.user.findUnique({where:{id:input.actorId},select:{roles:true}}),
      tx.user.findUnique({where:{id:input.targetId},select:{roles:true}}),
    ]);
    if(!actor?.roles.includes("admin")||!target||target.roles.includes("admin"))return false;
    const project=await tx.buildProject.findFirst({where:{
      id:input.projectId,status:"draft",stackId:"tanstack-start-v1",
      codeProject:{ownerId:input.actorId,currentVersion:1,archivedAt:null,scopeKind:"personal",visibility:"private",shareToken:null,creationRequestKey:null,
        meta:{path:["sourceOrigin"],equals:"zip-import"},grants:{none:{}}},
      runs:{none:{}},resources:{none:{}},secrets:{none:{}},deployments:{none:{}},hostedHostname:null,customDomains:{none:{}},
      hostedActivation:null,hostedPublicationOperations:{none:{}},artifacts:{none:{}},commerceStore:null,chatMessages:{none:{}},
      chatLineage:{none:{}},agentCheckpoints:{none:{}},browserReadGrants:{none:{}},previewAdmissionChallenges:{none:{}},
      mediaAssets:{none:{}},mediaOriginalPurges:{none:{}},fileFolders:{none:{}},managedBinaryRevisions:{none:{}},managedBinaryUploadIntents:{none:{}},
      shopifyMutationReceipts:{none:{}},productionRecordInsertReceipts:{none:{}},connectorBindings:{none:{}},candidateCommerceGrants:{none:{}},
    },select:{codeProjectId:true,stackId:true,specVersion:true,specification:true,codeProject:{select:{workspace:true,title:true,description:true,language:true,settings:true,meta:true,entryPath:true,activePath:true}}}});
    if(!project)return false;
    // ZIP imports are text only. Never transfer an inline binary/object reference.
    const workspace=project.codeProject.workspace as {nodes?:Array<{kind?:string;name?:string;binary?:unknown;content?:unknown}>};
    if(!Array.isArray(workspace?.nodes)||workspace.nodes.some(node=>node.kind==="file"&&(node.binary!==undefined||typeof node.content!=="string"||node.name==="pnpm-lock.yaml"||node.name==="zoebuild-dependency-approval.json")))return false;
    // A new source/project identity avoids sharing or rewriting any runtime
    // authority that a concurrent old-owner request could have obtained.
    const cp=project.codeProject;
    const asJson=(value:unknown)=>JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
    const saved=await saveCodeProjectInTransaction(tx,{ownerId:input.targetId,title:cp.title,description:cp.description,language:cp.language,
      workspace:asJson(cp.workspace),settings:cp.settings===null?null:asJson(cp.settings),meta:cp.meta===null?null:asJson(cp.meta),
      entryPath:cp.entryPath,activePath:cp.activePath,visibility:"private",scope:{kind:"personal"},createRevision:true,
      revisionNote:"Admin source handoff: "+input.reason,createdById:input.actorId});
    const copied=await tx.buildProject.create({data:{codeProjectId:saved.project.id,stackId:project.stackId,status:"draft",specVersion:project.specVersion,specification:project.specification===null?Prisma.JsonNull:asJson(project.specification)},select:{id:true}});
    // Preserve source ownership intentionally. The old owner may archive it
    // through ordinary deletion later; no live resources move across tenants.
    await tx.$executeRaw`INSERT INTO "ZoeBuildSupportAudit" (id,"ticketHash","actorId","targetId",action) VALUES (${randomUUID()},'transfer',${input.actorId},${input.targetId},${("copy "+input.projectId+" to "+copied.id+": "+input.reason).slice(0,240)})`;
    return true;
  },{isolationLevel:"Serializable"});
}
