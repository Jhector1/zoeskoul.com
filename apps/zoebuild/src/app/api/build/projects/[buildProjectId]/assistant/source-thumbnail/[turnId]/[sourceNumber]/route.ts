import {getBuildProjectCommand} from "@zoeskoul/build-application";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {createPrismaBuildProjectReader} from "@/lib/build/readBuildProjects";
import {readZoeSearchSourceCards,ZOE_SOURCE_THUMBNAIL_LIMIT} from "@/lib/build/zoeSearchSourceCards";
import {fetchPublicSourceImage,ZOE_SOURCE_THUMBNAIL_TIMEOUT_MS} from "@/lib/build/zoeSearchSourceThumbnail";
import sharp from "sharp";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin","Content-Security-Policy":"default-src 'none'; sandbox"};
const empty=()=>new Response(null,{status:204,headers});
// Per-process admission also bounds concurrent DNS and image decoders.
let active=0;
export async function GET(req:Request,ctx:{params:Promise<{buildProjectId:string;turnId:string;sourceNumber:string}>}){
 if(req.headers.get("sec-fetch-site")&&!['same-origin','none'].includes(req.headers.get("sec-fetch-site")!))return empty();
 const {buildProjectId,turnId,sourceNumber}=await ctx.params;
 if(!/^[A-Za-z0-9_-]{4,128}$/.test(buildProjectId)||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(turnId)||!/^\d{1,2}$/.test(sourceNumber)||Number(sourceNumber)<1||Number(sourceNumber)>ZOE_SOURCE_THUMBNAIL_LIMIT||active>=4)return empty();
 active++;
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});if(!access.userId)return empty();
  const allowed=await rateLimit(`zoebuild-source-thumbnail:${access.userId}`,{bucket:"zoebuild-source-thumbnail",limit:120,window:"1 h"});if(!allowed.ok)return empty();
  const project=await getBuildProjectCommand({access,buildProjectId,reader:createPrismaBuildProjectReader(prisma,{allowUncommitted:true,metadataOnly:true})});
  if(!project||project.status==="archived")return empty();
  const row=await prisma.zoeBuildChatMessage.findUnique({where:{buildProjectId_clientTurnId:{buildProjectId,clientTurnId:turnId}},select:{role:true,text:true}});
  if(row?.role!=="assistant")return empty();
  const source=readZoeSearchSourceCards(row.text)?.sources[Number(sourceNumber)-1];if(!source)return empty();
  // Chat history is owner writable, so even stored URLs are untrusted. DNS,
  // TLS, redirects, MIME and byte limits are enforced for every outbound hop.
  const signal=AbortSignal.any([req.signal,AbortSignal.timeout(ZOE_SOURCE_THUMBNAIL_TIMEOUT_MS)]);
  const bytes=await fetchPublicSourceImage(source.url,signal);if(!bytes||signal.aborted)return empty();
  const jpeg=await sharp(bytes,{limitInputPixels:12_000_000,pages:1,failOn:"error"}).resize(160,112,{fit:"cover",position:"centre"}).flatten({background:"#e5e7eb"}).jpeg({quality:75}).timeout({seconds:2}).toBuffer();
  if(signal.aborted||jpeg.length>64*1024)return empty();
  return new Response(Uint8Array.from(jpeg),{headers:{...headers,"Content-Type":"image/jpeg"}});
 }catch{return empty();}finally{active--;}
}
