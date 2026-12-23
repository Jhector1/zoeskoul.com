import "server-only";
import type {Prisma} from "@zoeskoul/db";
import type {OrganizationScope} from "./projectFileOrganization";
import {MediaHttpError} from "./privateMediaTransport";
import {projectAssetDefaultName,projectFilePathParts as segments} from "./projectFileOrganizationContract";
export const missingProjectFile=()=>new MediaHttpError(404,"BUILD_PROJECT_FILE_NOT_FOUND");
const ambiguous=()=>new MediaHttpError(409,"BUILD_PROJECT_FILE_NAME_AMBIGUOUS");
const folderSelect={id:true,parentId:true,name:true} as const;
export async function resolveOwnedProjectFileFolder(tx:Prisma.TransactionClient,scope:OrganizationScope,path:string){
 let parentId="";let result:{id:string;parentId:string;name:string}|null=null;
 if(path==="/")return null;
 for(const name of segments(path)){
  result=await tx.buildProjectFileFolder.findFirst({where:{...scope,parentId,name,trashRootId:null},select:folderSelect});
  if(!result)throw missingProjectFile();parentId=result.id;
 }
 return result;
}

/** Only a directly trashed folder root under an active parent is restorable.
 * Descendants in another trash group cannot be restored independently. */
export async function resolveOwnedTrashedProjectFileFolder(tx:Prisma.TransactionClient,scope:OrganizationScope,pathValue:string){
 const path=segments(pathValue),name=path.pop()!;
 const parent=path.length?await resolveOwnedProjectFileFolder(tx,scope,path.join("/")):null;
 const row=await tx.buildProjectFileFolder.findFirst({where:{...scope,parentId:parent?.id??"",name,trashedAt:{not:null}},select:{...folderSelect,trashRootId:true,trashedAt:true}});
 if(!row||row.trashRootId!==row.id||!row.trashedAt)throw missingProjectFile();
 return {expected:{id:row.id,parentId:row.parentId,name:row.name},trashedAt:row.trashedAt.toISOString()};
}

/** Exact active or trashed target selection, shared by read and mutation paths. */
export async function resolveOwnedProjectFile(tx:Prisma.TransactionClient,scope:OrganizationScope,pathValue:string,trash=false){
 const path=segments(pathValue),name=path.pop()!;
 const qualified=path.length>0||pathValue.startsWith("/");
 const parent=path.length?await resolveOwnedProjectFileFolder(tx,scope,path.join("/")):null;
 const candidateId=name.slice(0,name.lastIndexOf("."));
 const candidates=await tx.buildMediaAsset.findMany({where:{...scope,visibility:"private",state:"ready",kind:{in:["image","video","file"]},trashedAt:trash?{not:null}:null,...(trash?{folderTrashId:null}:{}),...(qualified?{folderId:parent?.id??null}:{}),OR:[{displayName:name},{displayName:null,originalFileName:name},{displayName:null,originalFileName:null,id:candidateId}]},select:{id:true,mimeType:true,originalFileName:true,displayName:true,folderId:true,trashedAt:true},take:3});
 const matches=candidates.filter(asset=>(asset.displayName??projectAssetDefaultName(asset))===name);
 if(!matches.length)throw missingProjectFile();if(matches.length!==1||candidates.length>=3)throw ambiguous();
 return matches[0]!;
}
