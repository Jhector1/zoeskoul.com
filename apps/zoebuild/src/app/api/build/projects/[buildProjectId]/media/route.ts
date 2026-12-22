import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
/** Owner-scoped private asset listing and bounded image/document uploads. */
import {PROJECT_FILE_MIMES,projectFileMimeForName} from "@zoeskoul/build-application";
import {enforceSameOriginPost,exceedsContentLength} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {handleMediaError,mediaJson,MediaHttpError,publicMediaMetadata,
  readPrivateMediaUpload,requirePrivateMediaProject,requirePrivateMediaReadBudget} from "@/lib/build/privateBuildMediaHttp";

import {createPrismaBuildMediaCatalog} from "@/lib/build/prismaBuildMediaCatalog";
import {requireOwnedProjectFolder,readOwnedFileOrganization} from "@/lib/build/projectFileOrganization";
import {isProjectFolderParent,isProjectFolderId} from "@/lib/build/projectFileOrganizationContract";
import {uploadOwnedProjectFile,uploadOwnedProjectImage,uploadOwnedProjectVideo} from "@/lib/build/zoeUploadedProjectFile";
import {listOwnedProjectFilePage,organizedProjectAssetMetadata} from "@/lib/build/projectFileInventory";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const MAX_UPLOAD_BYTES=ZOEBUILD_PROJECT_LIMITS.maxBinaryFileBytes;
type Params={params:Promise<{buildProjectId:string}>};

async function limited(userId:string,buildProjectId:string) {
  const result=await rateLimit(`zoebuild-media-upload:${userId}:${buildProjectId}`,{
    bucket:"zoebuild-media-upload",limit:30,window:"1 h",
  }).catch(()=>null);
  if(!result)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");
  if(!result.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
}

export async function GET(req:Request,ctx:Params) {
  const requestId=crypto.randomUUID();
  try {
    const {buildProjectId}=await ctx.params;
    const {scope,bound,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await requirePrivateMediaReadBudget(userId,scope.buildProjectId);
    const url=new URL(req.url);
    if([...url.searchParams.keys()].some(k=>k!=="cursor"&&k!=="kind"&&k!=="folder"&&k!=="trash") || (url.searchParams.has("kind")&&url.searchParams.get("kind")!=="all") || ["cursor","kind","folder","trash"].some(k=>url.searchParams.getAll(k).length>1))
      throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
    const cursor=url.searchParams.get("cursor");
    const trash=url.searchParams.has("trash");
    if(trash&&(url.searchParams.get("trash")!=="1"||url.searchParams.has("folder")||url.searchParams.get("kind")!=="all"))throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
    if(url.searchParams.has("folder")||trash){
      const folder=url.searchParams.get("folder");
      if(!trash&&(url.searchParams.get("kind")!=="all"||!isProjectFolderParent(folder)))throw new MediaHttpError(400,"BUILD_MEDIA_QUERY_INVALID");
      const page=await listOwnedProjectFilePage(scope,{cursor,...(trash?{trash:true}:{folderId:folder||null})});
      return mediaJson(requestId,{ok:true,...page});
    }
    const page=await (url.searchParams.get("kind")==="all"?createPrismaBuildMediaCatalog("all"):bound).list(scope,cursor);
    return mediaJson(requestId,{ok:true,
      items:page.items.map(asset=>publicMediaMetadata(asset,scope.buildProjectId)),
      nextCursor:page.nextCursor});
  } catch(error){return handleMediaError(requestId,error);}
}

async function uploadMetadata(asset:Parameters<typeof publicMediaMetadata>[0],scope:Parameters<typeof readOwnedFileOrganization>[0],folderId:string|null,includeOrganization=false){
  const metadata=publicMediaMetadata(asset,scope.buildProjectId);
  if(!folderId&&!includeOrganization)return metadata;
  // Replay may retain a file which has since been moved or trashed. Return its real location,
  // never claim that it was moved back or silently change a user's organization.
  const [row]=await readOwnedFileOrganization(scope,[asset.id]);
  if(!row)throw new MediaHttpError(409,"BUILD_PROJECT_FILE_CONFLICT");
  return organizedProjectAssetMetadata(asset,scope,row);
}

export async function POST(req:Request,ctx:Params) {
  const requestId=crypto.randomUUID();
  try {
    if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
    if(exceedsContentLength(req,MAX_UPLOAD_BYTES))
      throw new MediaHttpError(413,"BUILD_MEDIA_REQUEST_TOO_LARGE");
    const mimeType=req.headers.get("content-type")??"";
    const videoKind=mimeType==="video/mp4";
    const fileKind=PROJECT_FILE_MIMES.some(type=>type===mimeType);
    if(!fileKind&&!videoKind&&!["image/png","image/jpeg","image/webp"].includes(mimeType))
      throw new MediaHttpError(415,"BUILD_MEDIA_UPLOAD_TYPE_UNSUPPORTED");
    const {buildProjectId}=await ctx.params;
    const {scope,userId}=await requirePrivateMediaProject(req,buildProjectId);
    await limited(userId,scope.buildProjectId);
    const folderId=req.headers.get("x-zoe-upload-folder");
    if(folderId!==null){if(!isProjectFolderId(folderId))throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");await requireOwnedProjectFolder(scope,folderId);}
    const bytes=await readPrivateMediaUpload(req);
    let originalFileName:string|undefined;
    if(fileKind||videoKind||folderId||req.headers.has("x-zoe-file-name")){
      try{originalFileName=decodeURIComponent(req.headers.get("x-zoe-file-name")??"");}
      catch{throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");}
    }
    if(fileKind&&projectFileMimeForName(originalFileName)!==mimeType)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
    const input={userId,buildProjectId:scope.buildProjectId,bytes,mimeType,...(folderId?{folderId}:{})};
    const asset=videoKind?await uploadOwnedProjectVideo({...input,originalFileName:originalFileName??""}):fileKind?await uploadOwnedProjectFile({...input,originalFileName:originalFileName??""}):await uploadOwnedProjectImage({...input,...(originalFileName!==undefined?{originalFileName}:{})});
    return mediaJson(requestId,{ok:true,asset:await uploadMetadata(asset,scope,folderId,originalFileName!==undefined&&!fileKind&&!videoKind)},201);
  } catch(error){return handleMediaError(requestId,error);}
}
