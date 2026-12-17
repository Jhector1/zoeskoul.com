import { NextRequest,NextResponse } from "next/server";
import {
  enforceSameOriginPost,
  readJsonSafe,
} from "@zoeskoul/platform-server/http";
import { prisma } from "@zoeskoul/platform-server/prisma";
import {readWaitingShopify} from "@/lib/commerce/shopifyConnectorAuthorization";
import {shopifyPermissionFlags} from "@/lib/commerce/shopifyPermissionPlan";
import {generationSessionHash} from "@/lib/build/zoeDurableGenerationGrant";
import {configuredShopifyInstallationUrl,sealShopifyInstallContext,openShopifyInstallContext,SHOPIFY_INSTALL_COOKIE,shopifyInstallCookieOptions} from "@/lib/commerce/shopifyInstallationContext";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { resolveZoeBuildOrigins } from "@/lib/appOrigins";
import { requireShopifyOAuthOwnedProject, ShopifyOAuthRouteAccessError } from "@/lib/commerce/shopifyOAuthRouteAccess";
import {
  canonicalShopifyOAuthRequestUrl,
  trustedShopifyOAuthOrigin,
} from "@/lib/commerce/shopifyOAuthRouteFlow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = Readonly<{ params: Promise<{ buildProjectId: string; environment: string }> }>;
function json(code: string, status: number) {
  const response = NextResponse.json({ ok: false, code }, { status });
  response.headers.set("Cache-Control", "no-store, max-age=0");
  return response;
}

export async function POST(request: Request, context: Context) {
  if (!enforceSameOriginPost(request)) return json("BUILD_FORBIDDEN", 403);
  const { buildProjectId, environment } = await context.params;
  if (environment !== "test" && environment !== "live") {
    return json("SHOPIFY_OAUTH_ENVIRONMENT_INVALID", 400);
  }
  try {
    const origin = trustedShopifyOAuthOrigin(resolveZoeBuildOrigins().zoebuildOrigin);
    const installationUrl=configuredShopifyInstallationUrl(origin,environment);
    if(!installationUrl)return json("SHOPIFY_OAUTH_NOT_CONFIGURED",503);
    if (request.headers.get("origin") !== origin) return json("BUILD_FORBIDDEN", 403);
    try { canonicalShopifyOAuthRequestUrl(request,origin); } catch { return json("BUILD_FORBIDDEN",403); }
    const {userId,project} = await requireShopifyOAuthOwnedProject(prisma, request, buildProjectId, environment);
    const limited = await rateLimit(
      `zoebuild-shopify-oauth:${userId}:${buildProjectId}:${environment}`,
      { bucket: "zoebuild-shopify-oauth", limit: 10, window: "1 h" },
    ).catch(() => null);
    if (!limited) return json("SHOPIFY_OAUTH_UNAVAILABLE", 503);
    if (!limited.ok) return json("SHOPIFY_OAUTH_RATE_LIMITED", 429);
    const body = await readJsonSafe(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return json("SHOPIFY_OAUTH_INPUT_INVALID", 400);
    }
    const flags=body as Record<string,unknown>;
    if(Object.keys(flags).some(k=>!["contentAccess","metaobjectWriteAccess","productMetadataAccess","filePublishAccess"].includes(k))||Object.values(flags).some(v=>typeof v!=="boolean"))return json("SHOPIFY_OAUTH_INPUT_INVALID",400);
    const sessionHash=generationSessionHash(request);
    if(!sessionHash)return json("SHOPIFY_INSTALL_NOT_CONFIGURED",503);
    const existing=new NextRequest(request.url,{headers:{cookie:request.headers.get("cookie")??""}}).cookies.get(SHOPIFY_INSTALL_COOKIE)?.value;
    if(existing){let prior;try{prior=openShopifyInstallContext(existing,process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET!,sessionHash);}catch{/* expired or invalid cookie is not an installation authority */}
      if(prior&&(prior.projectId!==buildProjectId||prior.environment!==environment))return json("SHOPIFY_INSTALL_ALREADY_PENDING",409);
    }
    const expectedExecutionId=new URL(request.url).searchParams.get("executionId");
    const waiting=environment==="test"?await readWaitingShopify(prisma,{buildProjectId,ownerId:userId,sourceVersion:project.sourceVersion,...(expectedExecutionId?{executionId:expectedExecutionId}:{})}):null;
    if(expectedExecutionId&&(!waiting||waiting.id!==expectedExecutionId))return json("CONNECTOR_AUTHORIZATION_SCOPE_CHANGED",409);
    const permissions=waiting?shopifyPermissionFlags(waiting.plan.permissions):{contentAccess:flags.contentAccess===true,metaobjectWriteAccess:flags.metaobjectWriteAccess===true,productMetadataAccess:flags.productMetadataAccess===true,filePublishAccess:flags.filePublishAccess===true};
    const context=sealShopifyInstallContext({projectId:buildProjectId,sessionHash,environment,executionId:waiting?.id??null,...permissions},process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET!);
    const response=NextResponse.json({ok:true,authorization:{kind:"redirect",url:installationUrl},environment});
    response.cookies.set(SHOPIFY_INSTALL_COOKIE,context,shopifyInstallCookieOptions);
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    if (error instanceof ShopifyOAuthRouteAccessError) {
      return json(error.status === 401 ? "BUILD_AUTH_REQUIRED" : error.status===409?"SHOPIFY_LIVE_REQUIRES_COMMERCE_PROJECT":"BUILD_PROJECT_NOT_FOUND", error.status);
    }
    return json("SHOPIFY_OAUTH_START_FAILED", 503);
  }
}
