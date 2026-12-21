import {NextResponse,type NextRequest} from "next/server";
import {getProductionAppOrigin,getLocalAppOrigin} from "@zoeskoul/app-config";
import {enforceBuildMutationOrigin} from "@/lib/server/enforceBuildMutationOrigin";
import {isOpaque,sha256,websiteSupportPost} from "@/lib/auth/buildHandoff";
import {SUPPORT_COOKIE} from "@/lib/auth/supportPolicy";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function POST(req:NextRequest){
  if(!enforceBuildMutationOrigin(req))return new Response("Forbidden",{status:403});
  try{
    const token=req.cookies.get(SUPPORT_COOKIE)?.value;
    if(isOpaque(token)&&!(await websiteSupportPost({command:"revoke",sessionHash:sha256(token)})).ok)return new Response("Support revocation unavailable",{status:503});
    const response=NextResponse.redirect(new URL("/zoebuild",process.env.NODE_ENV==="development"?getLocalAppOrigin("admin"):getProductionAppOrigin("admin")),303);
    response.cookies.set(SUPPORT_COOKIE,"",{httpOnly:true,secure:true,sameSite:"lax",path:"/",maxAge:0});
    response.headers.set("Cache-Control","no-store");return response;
  }catch{return new Response("Support revocation unavailable",{status:503});}
}
