import {accountsProductionRequested} from "@zoeskoul/app-config/accounts";
import { NextResponse, type NextRequest } from "next/server";
import { HANDOFF_COOKIE, randomOpaque, requireHandoffOrigins, safeReturnPath, sha256 } from "@/lib/auth/buildHandoff";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: NextRequest) {
  try {
    const { websiteOrigin, zoebuildOrigin } = requireHandoffOrigins();
    // Fixed Web login authority; client never supplies a website redirect origin.
    const returnTo = safeReturnPath(request.nextUrl.searchParams.get("returnTo"));
    const locale = request.nextUrl.searchParams.get("locale");
    const lang = locale === "fr" || locale === "ht" || locale === "es" ? locale : "en";
    // Both development and production use the canonical HTTPS editor ingress.
    // Next may construct nextUrl using its internal listener; do not redirect
    // based on that origin. The ingress preserves Host and sets the protocol.
    // Never derive the redirect destination from incoming headers.
    const canonicalBuilder = new URL(zoebuildOrigin);
    const forwardedHost = request.headers.get("x-forwarded-host");
    if (canonicalBuilder.protocol !== "https:" ||
        request.headers.get("host") !== canonicalBuilder.host ||
        request.headers.get("x-forwarded-proto") !== "https" ||
        (forwardedHost !== null && forwardedHost !== canonicalBuilder.host)) {
      return new Response("Invalid handoff origin", {
        status: 400,
        headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
      });
    }
    const verifier = randomOpaque();
    const state = sha256(verifier);
    const issuer = new URL("/api/auth/build-handoff/issue", websiteOrigin);
    issuer.searchParams.set("state", state);
    issuer.searchParams.set("returnTo", returnTo);
    const auto=accountsProductionRequested() && request.headers.get("sec-fetch-dest")==="document";
    const login = new URL(auto?"/api/auth/synchronize":`/${lang}/authenticate`, websiteOrigin);
    if(auto)login.searchParams.set("locale",lang);
    login.searchParams.set("callbackUrl", issuer.toString());
    const response = NextResponse.redirect(login, 303);
    response.cookies.set(auto?HANDOFF_COOKIE+"-"+state:HANDOFF_COOKIE, verifier, {
      httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 300,
    });
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  } catch { return new Response("Authentication handoff unavailable", { status: 503 }); }
}
