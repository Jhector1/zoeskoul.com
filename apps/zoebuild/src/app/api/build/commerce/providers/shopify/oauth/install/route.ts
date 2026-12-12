import {NextRequest,NextResponse} from "next/server";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {resolveZoeBuildOrigins} from "@/lib/appOrigins";
import {readWaitingShopify} from "@/lib/commerce/shopifyConnectorAuthorization";
import {shopifyPermissionFlags} from "@/lib/commerce/shopifyPermissionPlan";
import {generationSessionHash} from "@/lib/build/zoeDurableGenerationGrant";
import {canonicalShopifyOAuthRequestUrl,shopifyOAuthCallbackUri,startShopifyOAuthFlow,trustedShopifyOAuthOrigin} from "@/lib/commerce/shopifyOAuthRouteFlow";
import {verifyShopifyInstallationRequest,shopifyOAuthBrowserCookie} from "@/lib/commerce/shopifyOAuthCallbackBoundary";
import {ensureShopifyOAuthOwnedStore,requireShopifyOAuthOwnedProject} from "@/lib/commerce/shopifyOAuthRouteAccess";
import {configuredShopifyInstallationUrl,openShopifyInstallContext,SHOPIFY_INSTALL_COOKIE,shopifyInstallCookieOptions} from "@/lib/commerce/shopifyInstallationContext";
export const runtime="nodejs";export const dynamic="force-dynamic";
export async function GET(request:NextRequest){
 try{
  const origin=trustedShopifyOAuthOrigin(resolveZoeBuildOrigins().zoebuildOrigin),url=canonicalShopifyOAuthRequestUrl(request,origin);
  if(url.pathname!=="/api/build/commerce/providers/shopify/oauth/install")throw Error();
  const secret=process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET,clientId=process.env.ZOEBUILD_SHOPIFY_CLIENT_ID;if(!secret||!clientId)throw Error();
  const shop=verifyShopifyInstallationRequest(url.href,secret);
  const context=openShopifyInstallContext(request.cookies.get(SHOPIFY_INSTALL_COOKIE)?.value,secret,generationSessionHash(request));
  if(!configuredShopifyInstallationUrl(origin,context.environment))throw Error();
  const {userId,project}=await requireShopifyOAuthOwnedProject(prisma,request,context.projectId,context.environment);
  const waiting=context.environment==="test"?await readWaitingShopify(prisma,{buildProjectId:context.projectId,ownerId:userId,sourceVersion:project.sourceVersion,...(context.executionId?{executionId:context.executionId}:{})}):null;
  if(context.executionId&&(!waiting||waiting.id!==context.executionId))throw Error();
  if(waiting&&(waiting.plan.expectedHostname&&waiting.plan.expectedHostname!==shop||Object.entries(shopifyPermissionFlags(waiting.plan.permissions)).some(([key,value])=>context[key as keyof typeof context]!==value)))throw Error();
  const storeId=await ensureShopifyOAuthOwnedStore(prisma,{userId,buildProjectId:context.projectId,environment:context.environment});
  const flow=await startShopifyOAuthFlow({client:prisma,scope:{ownerId:userId,buildProjectId:context.projectId,storeId,environment:context.environment,shopHostname:shop,redirectUri:shopifyOAuthCallbackUri({zoebuildOrigin:origin})},clientId,clientSecret:secret,contentAccess:context.contentAccess,metaobjectWriteAccess:context.metaobjectWriteAccess,productMetadataAccess:context.productMetadataAccess,filePublishAccess:context.filePublishAccess});
  const res=NextResponse.redirect(flow.authorizationUrl,303),cookie=shopifyOAuthBrowserCookie(flow.browserBinding);res.cookies.set(cookie.name,cookie.value,cookie.options);res.cookies.set(SHOPIFY_INSTALL_COOKIE,"",{...shopifyInstallCookieOptions,maxAge:0});res.headers.set("Cache-Control","no-store");res.headers.set("Referrer-Policy","no-referrer");return res;
 }catch{const res=NextResponse.json({ok:false,code:"SHOPIFY_INSTALL_CONTEXT_REQUIRED",message:"Return to your ZoeBuild project and select Connect Shopify again."},{status:403});res.headers.set("Cache-Control","no-store");res.headers.set("Referrer-Policy","no-referrer");return res;}
}
