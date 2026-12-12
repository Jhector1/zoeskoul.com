import { createHash } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@zoeskoul/platform-server/prisma";
import { resolveZoeBuildOrigins } from "@/lib/appOrigins";
import { ShopifyOAuthCallbackError, SHOPIFY_OAUTH_BINDING_COOKIE } from "@/lib/commerce/shopifyOAuthCallbackBoundary";
import {configuredShopifyInstallationUrl} from "@/lib/commerce/shopifyInstallationContext";
import { ShopifyOAuthTransportError } from "@/lib/commerce/shopifyOAuthTransport";
import { ShopifyOAuthRouteAccessError, requireShopifyOAuthOwnedStore, requireShopifyOAuthOwnedProject } from "@/lib/commerce/shopifyOAuthRouteAccess";
import {
  canonicalShopifyOAuthRequestUrl,
  completeShopifyOAuthFlow,
  shopifyOAuthCallbackUri,
  trustedShopifyOAuthOrigin,
  type ShopifyOAuthCompletionStage,
} from "@/lib/commerce/shopifyOAuthRouteFlow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NONCE = /^[A-Za-z0-9_-]{43}$/;

function noStore(response: NextResponse) {
  response.headers.set("Cache-Control", "no-store, max-age=0");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.cookies.set(SHOPIFY_OAUTH_BINDING_COOKIE, "", {
    httpOnly: true, secure: true, sameSite: "lax", maxAge: 0, path: "/",
  });
  return response;
}

function fail(status = 400) {
  // No callback query, token, shop name or OAuth state is ever reflected.
  return noStore(NextResponse.json({ ok: false, code: "SHOPIFY_OAUTH_CALLBACK_REJECTED" }, { status }));
}

/** The state is only a lookup key. Project ownership, browser binding and HMAC
 * are validated before the authorization code is exchanged. */
export async function GET(request: NextRequest) {
  let stage: ShopifyOAuthCompletionStage | "configuration" | "ingress" | "callback-state" | "pending-state" | "ownership" | "browser-binding" | "storefront-provisioning" = "configuration";
  // Only constant stage/reason labels; never log query strings, cookies, IDs,
  // exception messages, provider response bodies, credentials or request headers.
  function denied(reason: string, status = 400) {
    console.warn(`[ZOE-SHOPIFY-OAUTH] stage=${stage} reason=${reason} status=${status}`);
    return fail(status);
  }
  try {
    stage = "ingress";
    const origin = trustedShopifyOAuthOrigin(resolveZoeBuildOrigins().zoebuildOrigin);
    const redirectUri = shopifyOAuthCallbackUri({ zoebuildOrigin: origin });
    const callback = canonicalShopifyOAuthRequestUrl(request,origin);
    if (`${callback.origin}${callback.pathname}` !== redirectUri || request.url.length > 8192) return denied("callback-url");
    stage = "callback-state";
    const stateValues = callback.searchParams.getAll("state");
    if (stateValues.length !== 1 || !NONCE.test(stateValues[0])) return denied("missing-or-invalid-state");

    stage = "pending-state";
    const pending = await prisma.commerceProviderOAuthState.findUnique({
      where: { stateHash: createHash("sha256").update(stateValues[0]).digest("hex") },
      select: {
        provider: true, buildProjectId: true, storeId: true, environment: true, shopHostname: true,
        redirectUri: true, expiresAt: true, consumedAt: true,
      },
    });
    if (!pending) return denied("not-found");
    if (pending.consumedAt) return denied("already-consumed");
    if (pending.expiresAt <= new Date()) return denied("expired");
    if (pending.provider !== "shopify" || pending.redirectUri !== redirectUri ||
        (pending.environment !== "test" && pending.environment !== "live")) return denied("scope-mismatch");

    if(!configuredShopifyInstallationUrl(origin,pending.environment))return denied("not-configured",503);
    // Never trust a project ID, environment or redirect destination from the URL.
    stage = "ownership";
    const storeId = await requireShopifyOAuthOwnedStore(prisma, request, pending.buildProjectId, pending.environment);
    if (storeId !== pending.storeId) return denied("store-mismatch",403);

    stage = "browser-binding";
    const browserBinding = request.cookies.get(SHOPIFY_OAUTH_BINDING_COOKIE)?.value ?? null;
    if (!browserBinding || !NONCE.test(browserBinding)) return denied("missing-or-invalid-cookie");
    const {userId}=await requireShopifyOAuthOwnedProject(prisma,request,pending.buildProjectId,pending.environment);
    await completeShopifyOAuthFlow({
      client: prisma,
      ownerId:userId,
      buildProjectId: pending.buildProjectId,
      storeId,
      environment: pending.environment,
      redirectUri,
      callbackUrl: callback.href,
      browserBinding,
      onStage: (next) => { stage = next; },
      clientId: process.env.ZOEBUILD_SHOPIFY_CLIENT_ID!,
      clientSecret: process.env.ZOEBUILD_SHOPIFY_CLIENT_SECRET!,
    });
    const destination = new URL(`/en/projects/${encodeURIComponent(pending.buildProjectId)}?shopify=connected`, `${origin}/`);
    return noStore(NextResponse.redirect(destination, 303));
  } catch (error) {
    if (error instanceof ShopifyOAuthRouteAccessError) return denied("access-denied",error.status);
    if (error instanceof ShopifyOAuthCallbackError) return denied(error.reason);
    if (error instanceof ShopifyOAuthTransportError) return denied(error.code);
    return denied("rejected");
  }
}
