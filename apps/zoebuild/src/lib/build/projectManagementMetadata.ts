import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";

export type ProjectMetadata = Readonly<{title:string;description:string|null}>;
export function parseProjectMetadataChange(value:unknown):{expected:ProjectMetadata;next:ProjectMetadata}|null {
  if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).sort().join(",")!=="expected,next")return null;
  const decode=(v:unknown,normalize:boolean):ProjectMetadata|null=>{
    if(!v||typeof v!=="object"||Array.isArray(v)||Object.keys(v).sort().join(",")!=="description,title")return null;
    const {title,description}=v as Record<string,unknown>;
    if(typeof title!=="string"||(description!==null&&typeof description!=="string"))return null;
    const t=normalize?title.trim():title;
    const d=normalize&&typeof description==="string"?description.trim()||null:description;
    if(!t||t.length> (normalize?100:1024)|| (typeof d==="string"&&d.length>(normalize?2000:8192)))return null;
    if(normalize&&(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(t)||(typeof d==="string"&&/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(d))))return null;
    return {title:t,description:d};
  };
  const {expected,next}=value as Record<string,unknown>;
  const old=decode(expected,false),updated=decode(next,true);
  return old&&updated?{expected:old,next:updated}:null;
}

/** Metadata only: use existing CodeProject identity and project generation exclusion. */
export async function updateOwnedProjectMetadata(client:PrismaClient,input:{ownerId:string;buildProjectId:string;expected:ProjectMetadata;next:ProjectMetadata},ownership=acquireZoeGenerationOwnership){
  const where={id:input.buildProjectId,status:{not:"archived" as const},codeProject:{ownerId:input.ownerId,archivedAt:null}};
  if(!input.ownerId||!await client.buildProject.findFirst({where,select:{id:true}}))return "not-found" as const;
  const lock=await ownership(input.buildProjectId);
  if(!lock)return "busy" as const;
  try{
    await lock.check();
    return await client.$transaction(async tx=>{
      const project=await tx.buildProject.findFirst({where,select:{codeProjectId:true,codeProject:{select:{title:true,description:true}}}});
      if(!project)return "not-found" as const;
      if(project.codeProject.title!==input.expected.title||project.codeProject.description!==input.expected.description)return "conflict" as const;
      const updated=await tx.codeProject.updateMany({where:{id:project.codeProjectId,ownerId:input.ownerId,archivedAt:null,title:input.expected.title,description:input.expected.description},data:{title:input.next.title,description:input.next.description}});
      await lock.check();
      return updated.count===1?"updated" as const:"conflict" as const;
    },{isolationLevel:"Serializable",timeout:15000});
  }finally{await lock.close();}
}
