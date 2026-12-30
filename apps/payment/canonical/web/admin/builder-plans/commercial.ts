import {requireAdmin} from "@/lib/admin/requireAdmin";
import { requestAuth as auth } from "@/lib/auth/requestAuth";
import {prisma} from "@/lib/prisma";
import {appCorsJson,appCorsPreflight,applyAppCorsHeaders,isAppOriginAllowed,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {builderPolicyPublicationConfigured,verifyBuilderPolicyPublicationDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {listBuilderCommercialHistory,parseBuilderCommercialPolicy,publishBuilderCommercialRevision,readBuilderCommercialRevision} from "@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function json(req:Request,body:Record<string,unknown>,status=200){return appCorsJson(req,body,{status});}
async function deny(req:Request){if(!isAppOriginAllowed(req))return json(req,{error:"Forbidden"},403);const denied=await requireAdmin(req);return denied?applyAppCorsHeaders(req,denied):null;}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function GET(req:Request){
 const denied=await deny(req);if(denied)return denied;
 try{const [active,history,publicationAllowed]=await Promise.all([readBuilderCommercialRevision(prisma),listBuilderCommercialHistory(prisma),verifyBuilderPolicyPublicationDatabase(prisma)]);return json(req,{active,history,publicationAllowed});}
 catch{return json(req,{error:"Commercial configuration unavailable"},503);}
}
export async function POST(req:Request){
 if(!isAppMutationOriginAllowed(req))return json(req,{error:"Forbidden"},403);
 const denied=await deny(req);if(denied)return denied;
 if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(req,{error:"JSON required"},415);
 if(!builderPolicyPublicationConfigured())return json(req,{error:"Verified platform database configuration required"},403);
 const actorId=(await auth())?.user?.id;
 if(typeof actorId!=="string"||!actorId.trim()||actorId.length>160)return json(req,{error:"Authenticated operator required"},403);
 let expectedRevisionId:string,configuration:ReturnType<typeof parseBuilderCommercialPolicy>;
 try{const body=await readLimitedHandoffJson(req,16384);if(!body||Object.keys(body).length!==2||typeof body.expectedRevisionId!=="string"||!body.expectedRevisionId.trim()||body.expectedRevisionId.length>64)throw Error();expectedRevisionId=body.expectedRevisionId;configuration=parseBuilderCommercialPolicy(body.configuration);}
 catch{return json(req,{error:"Invalid commercial policy"},400);}
 try{
  if(!await verifyBuilderPolicyPublicationDatabase(prisma))return json(req,{error:"Platform database identity could not be verified"},403);
  return json(req,{active:await publishBuilderCommercialRevision({client:prisma,actorId,expectedRevisionId,configuration})});
 }catch(e){if(e instanceof Error&&e.message==="BUILDER_CAPABILITY_REVISION_CONFLICT")return json(req,{error:"Policy changed. Reload before publishing.",code:"REVISION_CONFLICT"},409);return json(req,{error:"Commercial publication unavailable"},503);}
}
