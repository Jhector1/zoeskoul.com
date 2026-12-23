/** Owner- and revision-scoped delivery of one application media node. */
import {prisma} from "@zoeskoul/platform-server/prisma";
import {requirePrivateMediaProject,requirePrivateMediaReadBudget,handleMediaError,MediaHttpError} from "@/lib/build/privateBuildMediaHttp";
import {readManagedBinaryRevisionInTransaction} from "@/lib/build/readManagedBinaryRevisionInTransaction";
import {readManagedBinaryR2Object} from "@/lib/build/managedBinaryR2Read";
import {parseSourceMediaSelection} from "@/lib/build/sourceMediaDelivery";
import {readSourceMediaAsset,resolveSourceMediaAsset} from "@/lib/build/readSourceMediaAsset";
import {createZoeBuildManagedBinaryChunkReader} from "@/lib/build/cloudflareR2MediaServer";
import {verifiedSourceMediaResponse} from "@/lib/build/verifiedSourceMediaStream";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  const requestId=crypto.randomUUID();
  try{
    const {buildProjectId}=await ctx.params;
    const selection=parseSourceMediaSelection(req.url);
    if(!selection)throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
    const {scope,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const record=await prisma.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:selection.sourceVersion}),{isolationLevel:"RepeatableRead"});
    const missing=()=>new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
    if(!record)throw missing();
    const input={scope,record,sourceVersion:selection.sourceVersion,nodeId:selection.nodeId};
    const selected=resolveSourceMediaAsset(input);
    if(!selected)throw missing();
    if(selected.kind==="managed"){
      const {binding,mimeType,fileName}=selected;
      return await verifiedSourceMediaResponse(req,{byteLength:binding.byteLength,mimeType,filenameStem:"source-media",requestId,sourceFile:{name:fileName,download:selection.download}},scope,binding,
        (key,signal)=>createZoeBuildManagedBinaryChunkReader().readChunks(key,signal));
    }
    const asset=await readSourceMediaAsset({...input,readObject:readManagedBinaryR2Object});
    if(!asset)throw missing();
    return privateMediaBytesResponse(req,{bytes:asset.bytes,mimeType:asset.mimeType,filenameStem:"source-media",requestId,sourceFile:{name:asset.fileName,download:selection.download}});
  }catch(error){return handleMediaError(requestId,error);}
}
export const HEAD=GET;
