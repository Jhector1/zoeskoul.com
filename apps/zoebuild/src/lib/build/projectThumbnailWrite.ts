import "server-only";
import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@zoeskoul/db";
import {acquireZoeGenerationOwnership} from "@zoeskoul/db/zoe-generation-ownership";
import {thumbnailKey,thumbnailJournalId,type ProjectThumbnailScope} from "./projectThumbnailIdentity";
const PROVIDER="zoebuild-project-thumbnail-v1";
/** Record a durable in-flight write before R2. The same project exclusion
 * authority is held by deletion. An ambiguous write is not absence evidence. */
export async function withOwnedThumbnailWrite(client:PrismaClient,scope:ProjectThumbnailScope,sha256:string,write:(operationId:string)=>Promise<void>,ownership=acquireZoeGenerationOwnership,replace=false){
 const objectKey=thumbnailKey(scope);
 if(!/^[a-f0-9]{64}$/.test(sha256))throw Error("BUILD_THUMBNAIL_WRITE_INVALID");
 const id=thumbnailJournalId(objectKey);
 const lock=await ownership(scope.buildProjectId);if(!lock)throw Error("BUILD_THUMBNAIL_BUSY");
 const identity={id,buildProjectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,operation:"build" as const,provider:PROVIDER};
 const meta={kind:PROVIDER,ownerId:scope.userId,buildProjectId:scope.buildProjectId,sourceVersion:scope.sourceVersion,objectKey,sha256,replace,operationId:randomUUID()};
 try{
  await lock.check();
  await client.$transaction(async tx=>{
   const active=await tx.buildProject.findFirst({where:{id:scope.buildProjectId,status:{not:"archived"},codeProject:{ownerId:scope.userId,archivedAt:null,currentVersion:scope.sourceVersion}},select:{id:true}});
   if(!active)throw Error("BUILD_THUMBNAIL_WRITE_DENIED");
   const prior=await tx.buildRun.findUnique({where:{id}});
   if(prior){
    const old=prior.meta as {ownerId?:unknown;objectKey?:unknown;kind?:unknown}|null;
    if(prior.buildProjectId!==scope.buildProjectId||prior.sourceVersion!==scope.sourceVersion||prior.provider!==PROVIDER||prior.operation!=="build"||prior.status!=="succeeded"||!prior.completedAt||!old||old.ownerId!==scope.userId||old.objectKey!==objectKey||old.kind!==PROVIDER)throw Error("BUILD_THUMBNAIL_WRITE_UNCERTAIN");
    const reset=await tx.buildRun.updateMany({where:{...identity,status:"succeeded",updatedAt:prior.updatedAt},data:{status:"running",startedAt:new Date(),completedAt:null,errorCode:null,meta}});
    if(reset.count!==1)throw Error("BUILD_THUMBNAIL_WRITE_UNCERTAIN");
   }else await tx.buildRun.create({data:{...identity,meta,status:"running",startedAt:new Date(),summary:"Private thumbnail write"}});
   await lock.check();
  },{isolationLevel:"Serializable"});
  // On lost PUT or completion acknowledgement, retain the running journal;
  // do not retry an ambiguous replacement or let project deletion cascade it.
  await lock.check();await write(meta.operationId);await lock.check();
  const done=await client.buildRun.updateMany({where:{...identity,status:"running",completedAt:null,meta:{equals:meta}},data:{status:"succeeded",completedAt:new Date()}});
  if(done.count!==1)throw Error("BUILD_THUMBNAIL_WRITE_UNCERTAIN");
 }finally{await lock.close();}
}
