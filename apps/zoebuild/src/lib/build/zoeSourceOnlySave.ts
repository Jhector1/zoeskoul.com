import "server-only";
import {projectRequiresDatabase,createRegisteredWorkerVerificationJob} from "@zoeskoul/build-preparation";
import {requiresCandidateCommerceVerification} from "@zoeskoul/build-executor-contracts";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {pathOf} from "@zoeskoul/learner-workspace/ide/fsTree";
import {hasUnpublishedZoeMediaReferences} from "./zoeMediaPreviewReference";
type Specification=Parameters<typeof createRegisteredWorkerVerificationJob>[0]["specification"];
export function sourceOnlyWorkspaceAllowed(workspace:WorkspaceStateV2,specification:Specification):boolean {
 try {
  if(specification.stackId!=="tanstack-start-v1")return false;
  const files=workspace.nodes.flatMap(n=>n.kind==="file"&&!n.binary?[{path:pathOf(workspace.nodes,n.id),content:n.content}]:[]);
  const pkg=JSON.parse(files.find(f=>f.path==="package.json")?.content??"null");
  return !!pkg&&!projectRequiresDatabase(specification.requirements.database,files)&&
   !requiresCandidateCommerceVerification(files,specification.requirements.commerce)&&
   ![pkg.dependencies,pkg.devDependencies].some(d=>d&&("prisma" in d||"@prisma/client" in d))&&
   !hasUnpublishedZoeMediaReferences(workspace);
 }catch{return false;}
}

/** Actual durable resources are checked independently of feature flags. */
export async function hasSourceOnlyDatabaseResource(client:Pick<import("@zoeskoul/db").PrismaClient,"buildProject">,scope:{ownerId:string;projectId:string;sourceVersion:number}) {
 const row=await client.buildProject.findFirst({where:{id:scope.projectId,status:{not:"archived"},codeProject:{ownerId:scope.ownerId,archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true,resources:{where:{type:"database",status:{not:"deleted"}},select:{id:true},take:1}}});
 return !row||row.resources.length!==0;
}
