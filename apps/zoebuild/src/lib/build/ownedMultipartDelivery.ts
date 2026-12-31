import "server-only";
import {remoteOriginalDelivery} from "@zoeskoul/storage-client/client";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {originalMediaByteLengthFromDatabase,parseBuildMediaAsset} from "@zoeskoul/build-application";
import {createZoeBuildOriginalMultipartStore} from "./cloudflareR2MediaServer";
import {privateMultipartBytesResponse,readVerifiedMultipartPrefix} from "./privateMultipartDelivery";
import {MediaHttpError,type PrivateMediaResponseInput} from "./privateMediaTransport";

/** Called after the canonical catalog has re-authorized owner and ready asset.
 * No client controls object key, write identity, part receipts or scope. */
async function loadOwnedMultipartDelivery(asset:ReturnType<typeof parseBuildMediaAsset>){
 const row=await prisma.buildMediaMultipartUpload.findFirst({where:{assetId:asset.id,asset:{ownerId:asset.scope.ownerId,buildProjectId:asset.scope.buildProjectId,origin:"uploaded",visibility:"private",state:"ready"}},include:{asset:true,parts:{orderBy:{partNumber:"asc"}}}});
 if(!row)return null;
 if(row.phase!=="ready"||!row.uploadId||row.asset.objectKey!==asset.objectKey||row.asset.sha256!==asset.sha256||row.asset.mimeType!==asset.mimeType||originalMediaByteLengthFromDatabase(row.asset.byteLength)!==asset.byteLength)throw new MediaHttpError(409,"BUILD_MEDIA_MULTIPART_CONFLICT");
 const identity={key:asset.objectKey,writeId:row.writeId,uploadId:row.uploadId,byteLength:asset.byteLength};
 const store=process.env.ZOESTORAGE_INTERNAL_URL===undefined?createZoeBuildOriginalMultipartStore():
   remoteOriginalDelivery({...asset.scope,assetId:asset.id,sha256:asset.sha256,writeId:identity.writeId,uploadId:identity.uploadId,byteLength:identity.byteLength});
 return {identity,parts:row.parts,store};
}

export async function readOwnedMultipartResponse(req:Request,asset:ReturnType<typeof parseBuildMediaAsset>,input:Omit<PrivateMediaResponseInput,"byteLength">){
 const delivery=await loadOwnedMultipartDelivery(asset);if(!delivery)return null;
 return privateMultipartBytesResponse(req,{...input,byteLength:asset.byteLength},delivery.identity,delivery.parts,delivery.store);
}
/** Owner and canonical ready asset must be established by the caller. */
export async function readOwnedMultipartPrefix(asset:ReturnType<typeof parseBuildMediaAsset>,maximumBytes:number){
 const delivery=await loadOwnedMultipartDelivery(asset);if(!delivery)return null;
 return readVerifiedMultipartPrefix(delivery.identity,delivery.parts,delivery.store,maximumBytes);
}
