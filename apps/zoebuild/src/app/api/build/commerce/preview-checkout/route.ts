import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";
import {requireOwnedReactPreviewHead} from "@/lib/build/reactPreviewServer";
import {checkDurablePreviewGrant} from "@/lib/build/reactPreviewDevelopmentDurableGrant";
import {nativePreviewApplicationOrigin,resolveNativePreviewOriginConfig} from "@/lib/build/reactPreviewApplicationOrigin";
import {readBoundedNativeBody} from "@/lib/build/reactPreviewNativeHttpPolicy";
import {readNativeCheckoutReceipt} from "@/lib/commerce/nativePreviewCheckoutReceipt";
import {nativeCommerceResponse} from "@/lib/commerce/nativePreviewCommerce";
export const runtime="nodejs";
export const dynamic="force-dynamic";
/** Navigation only. Never executes or retries a provider operation. A receipt is short-lived and
 * bound to the authenticated owner, current saved revision, grant, origin and reserved tab intent. */
export async function POST(request:Request):Promise<Response>{
 const fail=(status:number)=>nativeCommerceResponse(status,{ok:false,code:"COMMERCE_CHECKOUT_NAVIGATION_UNAVAILABLE"});
 try{
  const config=resolveNativePreviewOriginConfig();
  if(request.headers.get("origin")!==config.editorOrigin||request.headers.get("sec-fetch-site")!=="same-origin")return fail(403);
  if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return fail(415);
  const body=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await readBoundedNativeBody(request,12288)));
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).sort().join(",")!=="applicationOrigin,intent,ticket")return fail(400);
  const claims=readNativeCheckoutReceipt(body.ticket);
  if(claims.intent!==body.intent||claims.applicationOrigin!==body.applicationOrigin||nativePreviewApplicationOrigin(claims.buildProjectId,config)!==claims.applicationOrigin)return fail(403);
  const access=await loadCurrentBuildAccessSnapshot(request,{requireAuthority:true});
  if(!access.userId||access.userId!==claims.userId)return fail(403);
  const head=await requireOwnedReactPreviewHead({access,buildProjectId:claims.buildProjectId,shopifyPreview:true});
  if(!head.commerceEnabled||head.sourceVersion!==claims.sourceVersion)return fail(409);
  await checkDurablePreviewGrant(claims.grantToken,claims);
  if(request.signal.aborted||Date.now()>=claims.expiresAt)return fail(409);
  return nativeCommerceResponse(200,{ok:true,url:claims.url});
 }catch{return fail(403);}
}
