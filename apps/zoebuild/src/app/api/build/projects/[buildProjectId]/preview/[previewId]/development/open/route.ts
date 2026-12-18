import {randomBytes} from "node:crypto";
import {enforceSameOriginPost} from "@zoeskoul/platform-server/http";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {parseReactPreviewId} from "@/lib/build/reactPreviewServer";
import {issueOwnedDevelopmentPreviewBrowserRead} from "@/lib/build/reactPreviewDevelopmentBrowserRead";
import {nativePreviewApplicationOrigin} from "@/lib/build/reactPreviewApplicationOrigin";
import {readBoundedNativeBody} from "@/lib/build/reactPreviewNativeHttpPolicy";
import {externalPreviewAdmissionDocument,externalPreviewOpenAction,parseExternalPreviewOpenForm} from "@/lib/build/reactPreviewExternalTab";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const denied=(status:number)=>new Response("Preview could not be opened. Return to the editor and retry the saved preview.",{status,headers:{"Content-Type":"text/plain; charset=utf-8","Cache-Control":"no-store"}});
/** New-tab launch, using the same owner/revision/runtime verification as the embedded preview. */
export async function POST(req:Request,ctx:{params:Promise<{buildProjectId:string;previewId:string}>}) {
 if(!enforceSameOriginPost(req))return denied(403);
 if(req.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/x-www-form-urlencoded")return denied(400);
 let selection:ReturnType<typeof parseExternalPreviewOpenForm>;
 try{selection=parseExternalPreviewOpenForm(new TextDecoder("utf-8",{fatal:true}).decode(await readBoundedNativeBody(req,2048)));}catch{return denied(400);}
 if(!selection)return denied(400);
 try{
  const access=await loadCurrentBuildAccessSnapshot(req,{requireAuthority:true});
  if(!access.userId)return denied(401);
  const {buildProjectId,previewId:untrusted}=await ctx.params;
  const previewId=parseReactPreviewId(untrusted);
  if(!externalPreviewOpenAction(buildProjectId,previewId))return denied(400);
  const expectedRoot=nativePreviewApplicationOrigin(buildProjectId)+"/";
  const issued=await issueOwnedDevelopmentPreviewBrowserRead({access,buildProjectId,previewId,...selection,requestId:crypto.randomUUID()});
  return externalPreviewAdmissionDocument({...issued,expectedRoot,nonce:randomBytes(16).toString("hex")});
 }catch{return denied(503);}
}
