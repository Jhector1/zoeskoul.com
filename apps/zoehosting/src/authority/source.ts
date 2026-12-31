import type {PrismaClient} from "@zoeskoul/db";
import {streamRevision} from "@zoeskoul/storage-client/client";
import {objectScope} from "@zoeskoul/storage-client/protocol";
import {createPrismaBuildProjectReader} from "../../../zoebuild/src/lib/build/readBuildProjects";

// The existing source hydrator validates revision markers, pins and digests.
// The dedicated reader can access retained revision bindings only.
export function projectReader(client:PrismaClient,ownerId:string,projectId:string,signal?:AbortSignal){
 if(!process.env.ZOEHOSTING_PROCESS)return createPrismaBuildProjectReader(client);
 return createPrismaBuildProjectReader(client,{async readObject(key){
  const bound=objectScope(key);
  if(bound.ownerId!==ownerId||bound.buildProjectId!==projectId)throw Error("HOSTING_SOURCE_SCOPE");
  const chunks:Uint8Array[]=[];
  for await(const chunk of streamRevision(key,signal,"source"))chunks.push(chunk);
  return Buffer.concat(chunks);
 }});
}
