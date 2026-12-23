import {prisma} from "@zoeskoul/platform-server/prisma";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {requirePrivateMediaProject,handleMediaError,MediaHttpError} from "@/lib/build/privateBuildMediaHttp";
import {readManagedBinaryRevisionInTransaction} from "@/lib/build/readManagedBinaryRevisionInTransaction";
import {readManagedBinaryR2Object} from "@/lib/build/managedBinaryR2Read";
import {readProjectArchiveSelection} from "@/lib/build/projectArchiveRequest";
import {parseSavedSourceArchiveRequest,planSavedSourceArchive} from "@/lib/build/savedSourceArchive";
import {ZOEBUILD_PROJECT_LIMITS} from "@zoeskoul/build-executor-contracts";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string}>}){
 const requestId=crypto.randomUUID();try{
  if(!enforceSameOriginPost(req))throw new MediaHttpError(403,"BUILD_FORBIDDEN");
  const {buildProjectId}=await ctx.params,{scope,userId}=await requirePrivateMediaProject(req,buildProjectId);
  const budget=await rateLimit(`zoebuild-file-archive:${userId}:${scope.buildProjectId}`,{bucket:"zoebuild-file-archive",limit:20,window:"1 h"}).catch(()=>null);
  if(!budget)throw new MediaHttpError(503,"BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE");if(!budget.ok)throw new MediaHttpError(429,"BUILD_MEDIA_RATE_LIMITED");
  const input=parseSavedSourceArchiveRequest(await readProjectArchiveSelection(req,Math.min(ZOEBUILD_PROJECT_LIMITS.maxTransportBodyBytes,ZOEBUILD_PROJECT_LIMITS.maxManagedBinaryFiles*128*3+4096)));
  if(!input)throw new MediaHttpError(400,"BUILD_PROJECT_FILE_INVALID");
  const record=await prisma.$transaction(tx=>readManagedBinaryRevisionInTransaction(tx,{scope,sourceVersion:input.sourceVersion}),{isolationLevel:"RepeatableRead"});
  if(!record)throw new MediaHttpError(404,"BUILD_MEDIA_NOT_FOUND");
  const plan=planSavedSourceArchive({scope,record,...input,readObject:readManagedBinaryR2Object});
  const single=input.selection.kind==="file"||input.selection.kind==="assets"&&plan.entries.length===1;
  const filename=single?plan.entries[0]!.path.split("/").at(-1)!:input.selection.kind==="folder"?`${input.selection.path.split("/").at(-1)}.zip`:"project-source.zip";
  const headers={"Content-Type":single?"application/octet-stream":"application/zip","Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g,c=>`%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`,"Cache-Control":"private, no-store, max-age=0","X-Content-Type-Options":"nosniff","Content-Security-Policy":"default-src 'none'; sandbox","X-Request-Id":requestId};
  if(single){const bytes=await plan.read(plan.entries[0]!);return new Response(Buffer.from(bytes),{headers:{...headers,"Content-Length":String(bytes.length)}});}
  return new Response(plan.stream(req.signal),{headers});
 }catch(error){return handleMediaError(requestId,error);}
}
