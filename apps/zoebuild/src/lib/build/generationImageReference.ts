import "server-only";
import {readPrivateBuildMediaImage} from "@zoeskoul/build-application";
import {authorizePrivateAsset} from "@zoeskoul/storage-core/projectMediaStorage";
import {imageGrant,type Grant} from "@zoeskoul/storage-client/protocol";
import type {ZoeMediaReference} from "./zoeMediaGenerationProvider";
import {MediaGenerationError} from "./zoeMediaGeneration";

type Access=Parameters<typeof readPrivateBuildMediaImage>[0];
type Result={reference?:ZoeMediaReference;grant?:Grant};

/** Product checks precede delegation. No second object read in the delegated path. */
export async function generationImageReference(access:Access,jobId:string,kind:"image"|"video"):Promise<Result>{
  const delegated=process.env.ZOESTORAGE_INTERNAL_URL!==undefined;
  const local=delegated?null:await readPrivateBuildMediaImage(access);
  const asset=delegated?await authorizePrivateAsset(access,"image"):local?.asset;
  const mimeType=asset?.mimeType;
  const length=local?.bytes.length??asset?.byteLength;
  if(!asset||(mimeType!=="image/png"&&mimeType!=="image/jpeg"&&mimeType!=="image/webp")||
     (kind==="video"&&(!length||length>5*1024*1024||length<12)))
    throw new MediaGenerationError("MEDIA_REFERENCE_INVALID",400);
  if(kind==="image"&&asset.origin==="uploaded"){
    const {hasSettledUploadedImage}=await import("./zoeUploadedImage");
    if(!await hasSettledUploadedImage(access.actorUserId,access.buildProjectId,access.assetId))
      throw new MediaGenerationError("MEDIA_REFERENCE_INVALID",409);
  }
  if(local)return {reference:{mimeType,bytes:local.bytes}};
  return {grant:imageGrant({ownerId:access.actorUserId,buildProjectId:access.buildProjectId,
    assetId:access.assetId,jobId,sha256:asset.sha256,byteLength:asset.byteLength,mimeType})};
}
