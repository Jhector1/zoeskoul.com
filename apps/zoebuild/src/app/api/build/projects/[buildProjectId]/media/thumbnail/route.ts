/** Owner-scoped editor derivative. Never serves or persists an original. */
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMedia} from "@zoeskoul/build-application";
import {requirePrivateMediaProject,requirePrivateMediaReadBudget,handleMediaError,MediaHttpError} from "@/lib/build/privateBuildMediaHttp";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import {readManagedBinaryRevisionInTransaction} from "@/lib/build/readManagedBinaryRevisionInTransaction";
import {readVerifiedManagedBinary} from "@/lib/build/managedBinaryRevision";
import {readManagedBinaryR2Object} from "@/lib/build/managedBinaryR2Read";
import {readEditorMediaThumbnail} from "@/lib/build/editorMediaThumbnail";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
  const requestId=crypto.randomUUID();
  try{
    const {buildProjectId}=await ctx.params;
    const {scope,userId,bound}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const query=new URL(req.url).searchParams;
    const assetId=query.get("assetId"),nodeId=query.get("nodeId"),version=query.get("sourceVersion");
    const id=/^[A-Za-z0-9_-]{4,128}$/;
    const missing=()=>new MediaHttpError(404,"BUILD_MEDIA_THUMBNAIL_UNAVAILABLE");
    let bytes:Uint8Array;
    if(assetId&&id.test(assetId)&&query.size===1){
      const asset=await bound.catalog.find(scope,assetId);
      if(!asset||asset.visibility!=="private"||asset.kind!=="image")throw missing();
      bytes=await readEditorMediaThumbnail({...scope,sha256:asset.sha256,mimeType:asset.mimeType,byteLength:asset.byteLength,readVerified:async()=>{
        const original=await readPrivateBuildMedia({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()});
        if(!original||original.asset.sha256!==asset.sha256)throw missing();return original.bytes;
      }});
    }else if(nodeId&&id.test(nodeId)&&version&&/^[1-9][0-9]*$/.test(version)&&Number.isSafeInteger(Number(version))&&query.size===2){
      const head=await prisma.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:Number(version)}),{isolationLevel:"RepeatableRead"});
      if(head?.kind!=="managed")throw missing();
      const binding=head.revision.bindings.find(b=>b.nodeId===nodeId);
      if(!binding)throw missing();
      bytes=await readEditorMediaThumbnail({...scope,sha256:binding.sha256,mimeType:binding.mimeType,byteLength:binding.byteLength,
        readVerified:()=>readVerifiedManagedBinary({scope,revision:head.revision,sourceVersion:Number(version),nodeId,readObject:readManagedBinaryR2Object})});
    }else throw missing();
    return privateMediaBytesResponse(req,{bytes,mimeType:"image/webp",filenameStem:"editor-thumbnail",requestId});
  }catch(error){return handleMediaError(requestId,error);}
}
