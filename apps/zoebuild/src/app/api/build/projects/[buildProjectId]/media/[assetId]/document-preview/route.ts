import {readPrivateBuildMedia,buildMediaObjectKey} from "@zoeskoul/build-application";
import {createZoeBuildCatalogReadStore} from "@/lib/build/catalogReadStore";
import {handleMediaError,mediaJson,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";
import {extractProjectDocument,renderProjectPdfPage,PROJECT_DOCUMENT_INPUT_BUDGET} from "@/lib/build/projectDocumentExtraction";
import {PROJECT_FILE_TEXT_BUDGET} from "@/lib/build/projectFileTextEvidence";
import {ZOE_DOCUMENT_MIME} from "@/lib/build/zoeDocumentFormat";

export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string;assetId:string}>}){
  const requestId=crypto.randomUUID();
  try{
    const {buildProjectId,assetId}=await ctx.params;
    const {scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,buildProjectId);
    buildMediaObjectKey(scope,assetId,"0".repeat(64));
    const asset=await bound.catalog.find(scope,assetId);
    if(!asset||asset.visibility!=="private"||asset.kind!=="file")return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    if(asset.mimeType!==ZOE_DOCUMENT_MIME.pdf&&asset.mimeType!==ZOE_DOCUMENT_MIME.docx)return mediaJson(requestId,{ok:false,code:"BUILD_DOCUMENT_PREVIEW_UNSUPPORTED"},415);
    if(asset.byteLength>PROJECT_DOCUMENT_INPUT_BUDGET)return mediaJson(requestId,{ok:true,state:"extraction-unavailable"});
    const data=await readPrivateBuildMedia({actorUserId:userId,buildProjectId,assetId,ownership:bound.ownership,catalog:bound.catalog,store:createZoeBuildCatalogReadStore({ownerId:userId,buildProjectId})},"file");
    if(!data)return mediaJson(requestId,{ok:false,code:"BUILD_MEDIA_NOT_FOUND"},404);
    const page=new URL(req.url).searchParams.get("page");
    if(page!==null){
      if(asset.mimeType!==ZOE_DOCUMENT_MIME.pdf||!/^([1-9]|[1-3][0-9]|40)$/.test(page))return mediaJson(requestId,{ok:false,code:"BUILD_DOCUMENT_PAGE_INVALID"},400);
      const png=await renderProjectPdfPage(data.bytes,Number(page));
      if(!png)return mediaJson(requestId,{ok:false,code:"BUILD_DOCUMENT_PAGE_UNAVAILABLE"},404);
      return new Response(new Uint8Array(png),{headers:{"Content-Type":"image/png","Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","X-Request-Id":requestId}});
    }
    const preview=await extractProjectDocument(data.bytes,asset.mimeType,PROJECT_FILE_TEXT_BUDGET);
    return mediaJson(requestId,{ok:true,...preview});
  }catch(error){return handleMediaError(requestId,error);}
}
