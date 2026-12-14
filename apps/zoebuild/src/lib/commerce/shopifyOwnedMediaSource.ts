import "server-only";
import {readPrivateBuildMedia} from "@zoeskoul/build-application";
import {requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {createZoeBuildPrivateR2ObjectStore} from "@/lib/build/cloudflareR2MediaServer";
import type {PublishSource} from "./shopifyFilePublish";
export async function readOwnedShopifyPublishSource(request:Request,buildProjectId:string,assetId:string,expectedOwner?:string):Promise<{userId:string;source:PublishSource}|null>{
 const {scope,bound,userId}=await requirePrivateMediaProject(request,buildProjectId);
 if(expectedOwner!==undefined&&userId!==expectedOwner)throw Error("SHOPIFY_CONTENT_TARGET_CHANGED");
 await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
 const asset=await readPrivateBuildMedia({actorUserId:userId,buildProjectId:scope.buildProjectId,ownership:bound.ownership,assetId,catalog:bound.catalog,store:createZoeBuildPrivateR2ObjectStore()});
 if(!asset||asset.asset.kind==="file")return null;
 return {userId,source:{assetId:asset.asset.id,kind:asset.asset.kind,mimeType:asset.asset.mimeType,sha256:asset.asset.sha256,altText:asset.asset.altText,bytes:asset.bytes}};
}
