import "server-only";
import {readPrivateBuildMediaVariant, type BuildMediaOptimizationProfileId} from "@zoeskoul/build-application";
import {createPrismaBuildMediaCatalog} from "./prismaBuildMediaCatalog";
import {createPrismaBuildMediaVariantCatalog} from "./prismaBuildMediaVariantCatalog";
import {createZoeBuildCatalogReadStore} from "./catalogReadStore";
import {requirePrivateMediaReadBudget} from "./privateBuildMediaHttp";
import {privateMediaBytesResponse} from "./privateMediaTransport";
import type {ZoeMediaPreviewReference} from "./zoeMediaPreviewReference";

/** Internal only: caller must first validate grant, saved reference and Runner revision.
 * Reuses scoped catalog validation, full object integrity and the media read budget. */
export async function readZoeMediaPreviewVariant(input:Readonly<{
  userId:string;buildProjectId:string;ref:ZoeMediaPreviewReference;method:"GET"|"HEAD";range?:string;
}>):Promise<Response> {
  const {userId,buildProjectId,ref}=input;
  await requirePrivateMediaReadBudget(userId,buildProjectId);
  const bound=createPrismaBuildMediaCatalog();
  const result=await readPrivateBuildMediaVariant({actorUserId:userId,buildProjectId,assetId:ref.assetId,
    ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildCatalogReadStore({ownerId:userId,buildProjectId}),
    variants:createPrismaBuildMediaVariantCatalog(),variantStore:createZoeBuildCatalogReadStore({ownerId:userId,buildProjectId},"variant"),
    profileId:ref.profileId as BuildMediaOptimizationProfileId});
  if(!result||result.variant.sha256!==ref.sha256)throw Error("PREVIEW_MEDIA_NOT_FOUND");
  const request=new Request("https://zoebuild.invalid/media",{method:input.method,headers:input.range===undefined?{}:{Range:input.range}});
  const response=privateMediaBytesResponse(request,{bytes:result.bytes,mimeType:result.variant.mimeType,
    filenameStem:`${ref.assetId}-${ref.profileId}`,requestId:crypto.randomUUID()});
  // The opaque-origin iframe cannot use editor credentials. These headers apply
  // only to the existing bearer-grant read boundary, never the editor API.
  response.headers.set("Access-Control-Allow-Origin","*");
  response.headers.set("Cross-Origin-Resource-Policy","cross-origin");
  response.headers.set("Referrer-Policy","no-referrer");
  return response;
}
