/** Owner-scoped editor derivative. Never serves or persists an original. */
import {prisma} from "@zoeskoul/platform-server/prisma";
import {readPrivateBuildMedia,readPrivateBuildMediaVariant,ZOEBUILD_MEDIA_LIMITS} from "@zoeskoul/build-application";
import {requirePrivateMediaProject,requirePrivateMediaReadBudget,handleMediaError,MediaHttpError} from "@/lib/build/privateBuildMediaHttp";
import {privateMediaBytesResponse} from "@/lib/build/privateMediaTransport";
import {createZoeBuildPrivateR2ObjectStore,createZoeBuildPrivateR2VariantStore} from "@/lib/build/cloudflareR2MediaServer";
import {readManagedBinaryRevisionInTransaction} from "@/lib/build/readManagedBinaryRevisionInTransaction";
import {readVerifiedManagedBinary} from "@/lib/build/managedBinaryRevision";
import {readManagedBinaryR2Object} from "@/lib/build/managedBinaryR2Read";
import {createPrismaBuildMediaVariantCatalog} from "@/lib/build/prismaBuildMediaVariantCatalog";
import {readEditorMediaThumbnail,EDITOR_THUMBNAIL_PROFILE} from "@/lib/build/editorMediaThumbnail";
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
    // The canonical durable variant catalog is optional: native source assets
    // without library catalog rows continue through the bounded local codec.
    // Never use an existing derivative unless its source matches the pinned digest.
    async function readExisting(assetId:string,sha256:string){
      const asset=await bound.catalog.find(scope,assetId);
      if(!asset||asset.sha256!==sha256||asset.kind!=="image"||asset.visibility!=="private")return null;
      try{
        const catalog=createPrismaBuildMediaVariantCatalog();
        const result=await readPrivateBuildMediaVariant({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore(),variants:{...catalog,async find(identity){const row=await catalog.find(identity);return row&&row.byteLength<=ZOEBUILD_MEDIA_LIMITS.thumbnailOutputBytes?row:null;}},variantStore:createZoeBuildPrivateR2VariantStore(),profileId:EDITOR_THUMBNAIL_PROFILE});
        return result&&result.variant.sourceSha256===sha256?result.bytes:null;
      }catch{
        // An unavailable/invalid derivative is never sent. Original fallback
        // still has independent scoped authorization and byte verification.
        return null;
      }
    }
    let bytes:Uint8Array;
    if(assetId&&id.test(assetId)&&query.size===1){
      const asset=await bound.catalog.find(scope,assetId);
      if(!asset||asset.visibility!=="private"||asset.kind!=="image")throw missing();
      bytes=await readEditorMediaThumbnail({...scope,sha256:asset.sha256,mimeType:asset.mimeType,byteLength:asset.byteLength,readExisting:()=>readExisting(assetId,asset.sha256),readVerified:async()=>{
        const original=await readPrivateBuildMedia({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()});
        if(!original||original.asset.sha256!==asset.sha256)throw missing();return original.bytes;
      }});
    }else if(nodeId&&id.test(nodeId)&&version&&/^[1-9][0-9]*$/.test(version)&&Number.isSafeInteger(Number(version))&&query.size===2){
      const head=await prisma.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:Number(version)}),{isolationLevel:"RepeatableRead"});
      if(head?.kind!=="managed")throw missing();
      const binding=head.revision.bindings.find(b=>b.nodeId===nodeId);
      if(!binding)throw missing();
      bytes=await readEditorMediaThumbnail({...scope,sha256:binding.sha256,mimeType:binding.mimeType,byteLength:binding.byteLength,
        ...(!binding.variant?{readExisting:()=>readExisting(binding.assetId,binding.sha256)}:{}),
        readVerified:()=>readVerifiedManagedBinary({scope,revision:head.revision,sourceVersion:Number(version),nodeId,readObject:readManagedBinaryR2Object})});
    }else throw missing();
    return privateMediaBytesResponse(req,{bytes,mimeType:"image/webp",filenameStem:"editor-thumbnail",requestId});
  }catch(error){return handleMediaError(requestId,error);}
}
