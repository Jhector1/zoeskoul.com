import {type NextRequest} from "next/server";
import {enforceBuildMutationOrigin} from "@/lib/server/enforceBuildMutationOrigin";
import {isOpaque,sha256,websiteSupportPost} from "@/lib/auth/buildHandoff";
import {SUPPORT_COOKIE} from "@/lib/auth/supportPolicy";
export const runtime="nodejs";
export const dynamic="force-dynamic";
/** Extend the current administrator support session. Server-side authority
 * revalidates the administrator role; the cookie is not modified here. */
export async function POST(req:NextRequest){
  if(!enforceBuildMutationOrigin(req))return new Response("Forbidden",{status:403});
  try{
    const token=req.cookies.get(SUPPORT_COOKIE)?.value;
    if(!isOpaque(token))return new Response("No active support session",{status:401});
    const response=await websiteSupportPost({command:"extend",sessionHash:sha256(token)});
    if(!response.ok)return new Response("Support session could not be extended",{status:response.status===403?403:503});
    return new Response(null,{status:204,headers:{"Cache-Control":"no-store"}});
  }catch{return new Response("Support extension unavailable",{status:503});}
}
