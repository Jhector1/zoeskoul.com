import "server-only";
import {rateLimit} from "@zoeskoul/platform-server/security/ratelimit";
import type {ZoeBuildRequestBudget} from "../build/zoebuildRequestBudget";
import {readBoundedNativeBody} from "@/lib/build/reactPreviewNativeHttpPolicy";
import {trustedCommerceBuyerIpFromRequest} from "./trustedCommerceBuyerIp";
import {executePreviewCommerce} from "./commercePreviewOperations";
import {NAVIGATION_INTENT,CHECKOUT_INTENT_HEADER} from "../build/reactPreviewExternalNavigationProtocol";
import {NATIVE_PREVIEW_COMMERCE_PATH,parseNativePreviewCommerce,requiresNativeCommerceBuyer} from "./nativePreviewCommerceContract";
export function nativeCommerceResponse(status:number,body:Record<string,unknown>,retryAfter?:number):Response{
 const headers=new Headers({"Cache-Control":"private, no-store","Content-Type":"application/json; charset=utf-8","X-Content-Type-Options":"nosniff","Cross-Origin-Resource-Policy":"same-origin","Referrer-Policy":"no-referrer"});
 if(retryAfter!==undefined)headers.set("Retry-After",String(retryAfter));
 return new Response(JSON.stringify(body),{status,headers});
}
const fail=(status:number,code:string,retryAfter?:number)=>nativeCommerceResponse(status,{ok:false,code},retryAfter);
const commerceFailureCodes=new Set([
 "SHOPIFY_STOREFRONT_CONFIG_INVALID","SHOPIFY_STOREFRONT_INPUT_INVALID","SHOPIFY_STOREFRONT_AUTH_FAILED",
 "SHOPIFY_STOREFRONT_RATE_LIMITED","SHOPIFY_STOREFRONT_UNAVAILABLE","SHOPIFY_STOREFRONT_RESPONSE_INVALID",
 "SHOPIFY_STOREFRONT_GRAPHQL_FAILED","SHOPIFY_STOREFRONT_DOMAIN_INVALID","SHOPIFY_STOREFRONT_OPERATION_REJECTED",
 "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE","SHOPIFY_OPAQUE_CART_SCOPE_INVALID",
 "EXTERNAL_COMMERCE_CART_SCOPE_INVALID","EXTERNAL_COMMERCE_CART_NOT_FOUND","EXTERNAL_COMMERCE_CART_SECRET_INVALID","EXTERNAL_COMMERCE_CART_SAVE_FAILED",
 "COMMERCE_STORE_NOT_FOUND","COMMERCE_PROVIDER_ROUTE_NOT_FOUND","COMMERCE_PROVIDER_CONNECTION_INVALID","COMMERCE_PROVIDER_EXECUTION_UNAVAILABLE",
 "COMMERCE_MERCHANDISE_INVALID","COMMERCE_BUYER_INGRESS_UNAVAILABLE",
]);
function safeFailureCode(error:unknown):string{
 const code=error instanceof Error?(error as Error&{code?:unknown}).code:undefined;
 return typeof code==="string"&&commerceFailureCodes.has(code)?code:"UNCLASSIFIED";
}
export async function serveNativePreviewCommerce(input:Readonly<{request:Request;buildProjectId:string;userId:string;applicationOrigin:string;admissionBudget?:ZoeBuildRequestBudget;verify:()=>Promise<void>;complete:()=>Promise<void>;prepareCheckoutNavigation?:(intent:string)=>(result:unknown)=>string}>):Promise<Response>{
 const {request,buildProjectId,userId,applicationOrigin}=input;
 if(request.method!=="POST")return fail(405,"COMMERCE_METHOD_DENIED");
 if(request.headers.get("origin")!==applicationOrigin||request.headers.get("sec-fetch-site")!=="same-origin")return fail(403,"COMMERCE_ORIGIN_DENIED");
 if(request.headers.get("content-type")?.split(";",1)[0].trim().toLowerCase()!=="application/json")return fail(415,"COMMERCE_CONTENT_TYPE_INVALID");
 let parsed:ReturnType<typeof parseNativePreviewCommerce>;
 try{parsed=parseNativePreviewCommerce(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await readBoundedNativeBody(request,16384,input.admissionBudget?.signal??request.signal))));}catch{return input.admissionBudget?.signal.aborted?fail(503,"COMMERCE_PREVIEW_UNAVAILABLE"):fail(400,"COMMERCE_REQUEST_INVALID");}
 if(!parsed)return fail(400,"COMMERCE_REQUEST_INVALID");
 const intent=request.headers.get(CHECKOUT_INTENT_HEADER);
 if(parsed.method==="checkout.begin"?(intent===null||!NAVIGATION_INTENT.test(intent)||!input.prepareCheckoutNavigation):intent!==null)return fail(400,"COMMERCE_REQUEST_INVALID");
 const buyerIp=trustedCommerceBuyerIpFromRequest(request,{trustedOriginalPathname:NATIVE_PREVIEW_COMMERCE_PATH});
 if(requiresNativeCommerceBuyer(parsed.method)&&!buyerIp){
  console.warn("[ZOE-NATIVE-COMMERCE-FAILURE]",JSON.stringify({method:parsed.method,stage:"buyer-ingress",code:"COMMERCE_BUYER_INGRESS_UNAVAILABLE"}));
  return fail(503,"COMMERCE_BUYER_INGRESS_UNAVAILABLE");
 }
 let stage="rate-limit";
 try{
  // Same per-owner/project bucket as the existing editor commerce surface.
  const checkLimit=()=>rateLimit(`zoebuild-commerce-preview:${userId}:${buildProjectId}`,{bucket:"zoebuild-commerce-preview",limit:1200,window:"1 h"});
  const limited=input.admissionBudget?await input.admissionBudget.wait(checkLimit):await checkLimit();
  if(!limited.ok)return fail(429,"BUILD_RATE_LIMITED",Math.max(1,Math.ceil((limited.resetMs-Date.now())/1000)));
  stage="verify";
  await input.verify();
  input.admissionBudget?.assert();
  if(request.signal.aborted)return fail(503,"COMMERCE_PREVIEW_UNAVAILABLE");
  stage="checkout-navigation-prepare";
  const seal=intent===null?null:input.prepareCheckoutNavigation!(intent);
  stage="execute";
  const result=await executePreviewCommerce(buildProjectId,parsed.method,parsed.input,buyerIp);
  stage="complete";
  await input.complete();
  if(seal){stage="checkout-navigation-receipt";return nativeCommerceResponse(200,{ok:true,navigationTicket:seal(result)});}
  return nativeCommerceResponse(200,{ok:true,result});
 }catch(error){
  console.warn("[ZOE-NATIVE-COMMERCE-FAILURE]",JSON.stringify({method:parsed.method,stage,code:safeFailureCode(error)}));
  // A provider mutation may already have completed. Do not retry it or log its body/checkout URL.
  return fail(503,"COMMERCE_PREVIEW_UNAVAILABLE");
 }
}
