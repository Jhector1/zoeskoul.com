import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {originalMediaByteLengthFromDatabase} from "@zoeskoul/build-application";
import {requireWritableMediaProject} from "./prismaBuildMediaCatalog";
import {MediaHttpError} from "./privateMediaTransport";
import {projectAssetDefaultName,isProjectAssetNameForMime} from "./projectFileOrganizationContract";
import {archiveEntryName,validateArchiveEntries,PROJECT_ARCHIVE_MAX_ITEMS,type ArchiveEntry,parseArchiveSelection} from "./projectFileArchive";
import type {OrganizationScope} from "./projectFileOrganization";
const missing=()=>new MediaHttpError(404,"BUILD_PROJECT_FILE_NOT_FOUND");
const tooLarge=()=>new MediaHttpError(413,"BUILD_PROJECT_ARCHIVE_TOO_LARGE");
const assetsWhere={visibility:"private",state:"ready",kind:{in:["image","video","file"]},trashedAt:null};
const fileSelect={id:true,folderId:true,displayName:true,mimeType:true,originalFileName:true,byteLength:true} as const;
const folderSelect={id:true,parentId:true,name:true} as const;
export async function planOwnedProjectArchive(scope:OrganizationScope,value:unknown,client:PrismaClient=prisma){
 const selection=parseArchiveSelection(value);if(!selection)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
 return client.$transaction(async tx=>{
  await requireWritableMediaProject(tx,scope);
  const roots=selection.folderIds.length?await tx.buildProjectFileFolder.findMany({where:{...scope,trashRootId:null,id:{in:selection.folderIds}},select:folderSelect,orderBy:{id:"asc"}}):[];
  const files=selection.assetIds.length?await tx.buildMediaAsset.findMany({where:{...scope,...assetsWhere,id:{in:selection.assetIds}},select:fileSelect,orderBy:{id:"asc"}}):[];
  if(roots.length!==selection.folderIds.length||files.length!==selection.assetIds.length)throw missing();
  if(new Set([...roots.map(x=>x.parentId),...files.map(x=>x.folderId??"")]).size!==1)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  const entries:ArchiveEntry[]=[],used=new Map<string,Set<string>>(),visited=new Set<string>();
  const add=(entry:ArchiveEntry)=>{if(entries.length>=PROJECT_ARCHIVE_MAX_ITEMS)throw tooLarge();entries.push(entry);};
  const name=(parent:string,label:string,file:boolean)=>{let set=used.get(parent);if(!set){set=new Set();used.set(parent,set);}const segment=archiveEntryName(label,set,file);return parent?`${parent}/${segment}`:segment;};
  const addFile=(row:typeof files[number],parent:string)=>{const label=isProjectAssetNameForMime(row.displayName,row.mimeType)?row.displayName:projectAssetDefaultName(row);add({path:name(parent,label,true),assetId:row.id,byteLength:originalMediaByteLengthFromDatabase(row.byteLength)});};
  const locations=new Map<string,string>();
  function addFolder(folder:typeof roots[number],parent:string){if(visited.has(folder.id))throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");visited.add(folder.id);const path=name(parent,folder.name,false);locations.set(folder.id,path);add({path,assetId:null,byteLength:0});}
  for(const folder of roots)addFolder(folder,"");for(const file of files)addFile(file,"");
  let level=roots.map(x=>x.id),depth=1;
  while(level.length){
   if(depth++>64)throw tooLarge();
   const remaining=PROJECT_ARCHIVE_MAX_ITEMS-entries.length;
   const children=await tx.buildProjectFileFolder.findMany({where:{...scope,trashRootId:null,parentId:{in:level}},select:folderSelect,orderBy:{id:"asc"},take:remaining+1});
   if(children.length>remaining)throw tooLarge();
   const childFiles=await tx.buildMediaAsset.findMany({where:{...scope,...assetsWhere,folderId:{in:level}},select:fileSelect,orderBy:{id:"asc"},take:remaining-children.length+1});
   if(children.length+childFiles.length>remaining)throw tooLarge();
   for(const child of children)addFolder(child,locations.get(child.parentId)!);
   for(const file of childFiles)addFile(file,locations.get(file.folderId!)!);
   level=children.map(x=>x.id);
  }
  try{validateArchiveEntries(entries);}catch{throw tooLarge();}
  return entries;
 },{isolationLevel:"Serializable",timeout:15_000});
}
