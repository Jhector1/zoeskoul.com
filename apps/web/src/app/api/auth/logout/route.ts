import {
  signOut,
} from "@/lib/auth";
import { revokeUserBuildSessions } from "@/lib/auth/buildHandoffStore";
import { resolveLogoutWebsiteOrigin } from "./logoutWebsiteOrigin";
import {
  buildKeycloakEndSessionUrl,
  readKeycloakIdToken,
  resolveLogoutProvider,
  resolveLogoutRedirect,
} from "@/lib/auth/logout";
import { getToken } from "next-auth/jwt";
import {ACCOUNTS_LOGOUT_PATH, accountsExchangeRequested, explicitLogoutPost, logoutHome} from "@zoeskoul/app-config/accounts";
import {accountsExchangeConfig, accountsAuthHostConfigured, accountsWebsiteRequestAllowed, accountsTokenSecureCookie} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {beginLogout, logoutBinding, logoutHeaders as headers} from "@zoeskoul/platform-server/auth/globalLogout";
import {
  type NextRequest,
  NextResponse,
} from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (accountsExchangeRequested() || req.headers.get("sec-fetch-site") === "cross-site" || req.headers.has("authorization"))
    return new Response(null, {status: 403, headers});
  return legacyLogout(req);
}

export async function POST(req: NextRequest) {
  if (!accountsExchangeRequested()) {
    const origin = resolveLogoutWebsiteOrigin({requestOrigin: req.nextUrl.origin, nodeEnv: process.env.NODE_ENV, vercelEnv: process.env.VERCEL_ENV});
    if (!explicitLogoutPost(req, origin)) return new Response(null, {status: 403, headers});
    return legacyLogout(req);
  }
  const config = accountsExchangeConfig();
  if (!config || !accountsAuthHostConfigured(config, "website") || !accountsWebsiteRequestAllowed(req, config))
    return new Response("Session revocation unavailable", {status: 503, headers});
  if (!explicitLogoutPost(req, config.website)) return new Response(null, {status: 403, headers});
  try {
    const {readActiveAccountsIdentity} = await import("@zoeskoul/platform-server/auth/accountsSessionAuthority");
    const token = await getToken({req, secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
      secureCookie: accountsTokenSecureCookie(config)});
    const identity = await readActiveAccountsIdentity(token, "website");
    const locale = req.nextUrl.searchParams.get("locale") ?? "en";
    const home = logoutHome(config.website, "website", locale);
    const ticket = identity && await beginLogout(config, {product: "website", locale},
      identity.userId, identity.authority.epoch, logoutBinding(identity), identity.authority);
    if (identity && !ticket) return new Response(null, {status: 409, headers});
    await signOut({redirect: false, redirectTo: home.href});
    if (!ticket) return NextResponse.redirect(home, {status: 303, headers});
    const next = new URL(ACCOUNTS_LOGOUT_PATH, config.accounts);
    next.searchParams.set("ticket", ticket);
    return NextResponse.redirect(next, {status: 303, headers});
  } catch {
    return new Response("Session revocation unavailable", {status: 503, headers});
  }
}

async function legacyLogout(req: NextRequest) {
  const websiteOrigin =
    resolveLogoutWebsiteOrigin({
      requestOrigin: req.nextUrl.origin,
      nodeEnv: process.env.NODE_ENV,
      vercelEnv: process.env.VERCEL_ENV,
    });
  const postLogoutRedirect =
    resolveLogoutRedirect({
      rawRedirect:
        req.nextUrl.searchParams.get(
          "postLogoutRedirect",
        ),
      baseUrl: websiteOrigin,
      locale:
        req.nextUrl.searchParams.get("locale"),
      includeLocalApps:
        process.env.NODE_ENV !== "production",
    });
  const secret =
    process.env.AUTH_SECRET ??
    process.env.NEXTAUTH_SECRET;
  let token: unknown = null;

  if (secret) {
    try {
      token = await getToken({
        req,
        secret,
      });
    } catch {
      // A malformed or stale JWT must not prevent local session cleanup.
    }
  }

  const provider =
    resolveLogoutProvider(token);
  const idToken =
    readKeycloakIdToken(token);

  // Logout must revoke all outstanding builder sessions before clearing the Web cookie.
  const userId = token && typeof token === "object"
    ? ("uid" in token && typeof token.uid === "string" ? token.uid
      : "sub" in token && typeof token.sub === "string" ? token.sub : null)
    : null;
  const pilotToken = !!token && typeof token === "object" && "accounts_authority" in token;
  if (userId && !pilotToken && process.env.ZOESKOUL_BUILD_HANDOFF_SECRET) {
    try { await revokeUserBuildSessions(userId); }
    catch { return new Response("Session revocation unavailable", { status: 503 }); }
  }

  // Auth.js owns its cookie names and attributes. Its server action expires
  // the exact session cookie before any optional provider redirect occurs.
  await signOut({
    redirect: false,
    redirectTo: postLogoutRedirect,
  });

  const keycloakLogout =
    !pilotToken && provider === "keycloak"
      ? buildKeycloakEndSessionUrl({
          issuer:
            process.env.KEYCLOAK_ISSUER,
          clientId:
            process.env.KEYCLOAK_CLIENT_ID,
          postLogoutRedirect,
          idToken,
        })
      : null;
  const response = NextResponse.redirect(
    keycloakLogout ??
      postLogoutRedirect,
    {status: 303, headers},
  );

  response.headers.set(
    "Cache-Control",
    "no-store",
  );

  return response;
}
