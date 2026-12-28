import {NextResponse, type NextRequest} from "next/server";
import {logoutHome} from "@zoeskoul/app-config/accounts";
import {accountsTokenSecureCookie, exchangeHash, isExchangeOpaque} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {completionCookie, consumeLogout, logoutHeaders as headers} from "@zoeskoul/platform-server/auth/globalLogout";
import {configuredAccountsRequest} from "../../../../../../lib/accountsRequest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const config = configuredAccountsRequest(request);
  if (!config) return new Response(null, {status: 404, headers});
  const query = request.nextUrl.searchParams;
  const state = query.get("state");
  const browser = request.cookies.get(completionCookie(config))?.value;
  if (request.method !== "GET" || request.headers.has("authorization") || query.size !== 1 ||
      !isExchangeOpaque(state) || !isExchangeOpaque(browser)) return new Response(null, {status: 403, headers});
  try {
    const destination = await consumeLogout(config, "complete", state, exchangeHash(browser));
    if (!destination) return new Response(null, {status: 403, headers});
    const response = NextResponse.redirect(logoutHome(config.website, destination.product, destination.locale), {status: 303, headers});
    response.cookies.set(completionCookie(config), "", {maxAge: 0, path: "/", httpOnly: true, secure: accountsTokenSecureCookie(config), sameSite: "lax"});
    return response;
  } catch { return new Response(null, {status: 503, headers}); }
}
