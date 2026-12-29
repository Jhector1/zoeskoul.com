import { NextResponse, type NextRequest } from "next/server";
import { buildLogoutUrl } from "@zoeskoul/auth-client";
import { normalizeSupportedLocale } from "@zoeskoul/app-config";
import { ACCOUNTS_LOGOUT_PATH, accountsStagingOrigins, explicitLogoutPost, logoutOrigins } from "@zoeskoul/app-config/accounts";
import { HANDOFF_COOKIE, SESSION_COOKIE, isOpaque, requireHandoffOrigins, requestBuilderLogout } from "@/lib/auth/buildHandoff";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"};

export async function POST(request: NextRequest) {
  try {
    const {websiteOrigin, zoebuildOrigin} = requireHandoffOrigins();
    const builder = new URL(zoebuildOrigin);
    const forwarded = request.headers.get("x-forwarded-host");
    if (!explicitLogoutPost(request, zoebuildOrigin) || builder.protocol !== "https:" ||
        request.headers.get("host") !== builder.host || request.headers.get("x-forwarded-proto") !== "https" ||
        (forwarded !== null && forwarded !== builder.host))
      return new Response(null, {status: 403, headers});

    // A mixed staging/production pair must fail before sending even a
    // session digest or service credential to the configured Web host.
    if ((websiteOrigin === accountsStagingOrigins.website) !== (zoebuildOrigin === accountsStagingOrigins.builder))
      throw Error("Invalid staging logout origins");
    const session = request.cookies.get(SESSION_COOKIE)?.value;
    const locale = normalizeSupportedLocale(request.nextUrl.searchParams.get("locale") ?? "en");
    const result = isOpaque(session) ? await requestBuilderLogout(session, locale) : {kind: "expired"} as const;
    let target: URL;
    if (result.kind === "legacy") {
      target = new URL(buildLogoutUrl({websiteOrigin, locale}));
    } else if (result.kind === "expired") {
      target = new URL("/", zoebuildOrigin);
      target.searchParams.set("locale", locale);
    } else {
      const origins = logoutOrigins(websiteOrigin);
      if (origins.builder !== zoebuildOrigin) throw Error("Invalid logout deployment");
      target = new URL(ACCOUNTS_LOGOUT_PATH, origins.accounts);
      target.searchParams.set("ticket", result.ticket);
    }
    const response = NextResponse.redirect(target, {status: 303, headers});
    for (const name of [SESSION_COOKIE, HANDOFF_COOKIE])
      response.cookies.set(name, "", {httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0});
    return response;
  } catch {
    return new Response("Logout temporarily unavailable", {status: 503, headers});
  }
}
