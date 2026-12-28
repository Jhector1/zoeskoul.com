import {NextResponse, type NextRequest} from "next/server";
import {getToken} from "next-auth/jwt";
import {explicitLogoutPost, logoutHome} from "@zoeskoul/app-config/accounts";
import {accountsTokenSecureCookie, isExchangeOpaque, type AccountsExchangeConfig, type AccountsIdentity} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {logoutCookieClaims, readActiveAccountsIdentity} from "@zoeskoul/platform-server/auth/accountsSessionAuthority";
import {getBuildHandoffRedisReady} from "@zoeskoul/platform-server/auth/handoffRedis";
import {revokeAccountSessions} from "@zoeskoul/platform-server/auth/revokeAccountSessions";
import {builderEpochBinding, completionCookie, completionSeconds, consumeLogout, logoutBinding,
  logoutHeaders as headers, providerLogout, type LogoutDestination} from "@zoeskoul/platform-server/auth/globalLogout";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {centralAuth} from "../../../../../lib/centralAuth";
import {configuredAccountsRequest} from "../../../../../lib/accountsRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const reject = (status: number) => new Response(null, {status, headers});
function cookie(request: NextRequest, config: AccountsExchangeConfig) {
  return getToken({req: request, secret: process.env.AUTH_SECRET ?? process.env.NEXTAUTH_SECRET,
    secureCookie: accountsTokenSecureCookie(config)});
}

async function finish(config: AccountsExchangeConfig, identity: AccountsIdentity | null, destination: LogoutDestination) {
  await (await centralAuth(config)).signOut({redirect: false, redirectTo: config.accounts});
  const next = identity ? await providerLogout(config, identity, destination) :
    {url: logoutHome(config.website, destination.product, destination.locale)};
  const response = NextResponse.redirect(next.url, {status: 303, headers});
  const secure = accountsTokenSecureCookie(config);
  if (next.browser) response.cookies.set(completionCookie(config), next.browser, {
    maxAge: completionSeconds, httpOnly: true, secure, sameSite: "lax", path: "/",
  });
  // Auth.js expires the session including all JWT chunks. Discard the
  // transient callback and CSRF cookies it may also write during sign-out.
  for (const name of [secure ? "__Secure-authjs.callback-url" : "authjs.callback-url",
    secure ? "__Host-authjs.csrf-token" : "authjs.csrf-token"]) {
    response.cookies.set(name, "", {maxAge: 0, path: "/", secure, httpOnly: true, sameSite: "lax"});
  }
  return response;
}

export async function POST(request: NextRequest) {
  const config = configuredAccountsRequest(request);
  if (!config) return reject(404);
  if (!explicitLogoutPost(request, config.accounts)) return reject(403);
  try {
    const identity = await readActiveAccountsIdentity(await cookie(request, config), "accounts");
    if (identity && !await revokeAccountSessions(prisma, identity.userId, getBuildHandoffRedisReady, identity.authority.epoch))
      return reject(409);
    return await finish(config, identity, {product: "website", locale: request.nextUrl.searchParams.get("locale") ?? "en"});
  } catch { return reject(503); }
}

// This cross-site navigation can ONLY finish a successful product POST.
// Never revoke here, including when the browser has since signed in again.
export async function GET(request: NextRequest) {
  const config = configuredAccountsRequest(request);
  if (!config) return reject(404);
  const query = request.nextUrl.searchParams;
  const ticket = query.get("ticket");
  if (request.method !== "GET" || request.headers.has("authorization") || query.size !== 1 || !isExchangeOpaque(ticket))
    return reject(403);
  try {
    const identity = logoutCookieClaims(await cookie(request, config));
    if (!identity) return reject(403);
    const destination = await consumeLogout(config, "logout", ticket, logoutBinding(identity),
      builderEpochBinding(identity.userId, identity.authority.epoch));
    if (!destination) return reject(403);
    return await finish(config, identity, destination);
  } catch { return reject(503); }
}
