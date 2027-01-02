import { mailProductionRuntimeConfigured } from "@zoeskoul/app-config/accounts";
import { NextResponse, type NextRequest } from "next/server";
import { configuration, origin, headers, directoryShell } from "../../../../session";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {
  ACCOUNTS_START_PATH,
  ACCOUNTS_FLOW_SECONDS,
  exchangeStateCookie,
  exchangeHash,
  accountsExchangeCookieOptions,
  flowUrl,
  isAccountsProvider,
} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export async function POST(req: NextRequest) {
  let phase = "origin";
  try {
    const config = configuration(req);
    const query = req.nextUrl.searchParams;
    const production = mailProductionRuntimeConfigured() || directoryShell();
    // As on Web, the placeholder never selects an OAuth provider for silent
    // entry. Only Accounts may resume a verified identity or ask the user.
    const provider = production ? "keycloak" : query.get("provider");
    if (!isAccountsProvider(provider) || (production && (query.size !== 1 || query.get("silent") !== "1")))
      return new Response(null, { status: 400, headers });
    phase = "issue";
    const { flowId, browserState } = await (
      await getAccountsExchangeStore(config)
    ).begin({
      provider,
      locale: "en",
      audience: "zoemail",
      silent: production,
      callbackUrl: origin() + "/",
    });
    const res = NextResponse.redirect(flowUrl(config, ACCOUNTS_START_PATH, flowId), {
      status: 303,
      headers,
    });
    res.cookies.set(exchangeStateCookie(exchangeHash(browserState)), browserState, {
      ...accountsExchangeCookieOptions(config),
      maxAge: ACCOUNTS_FLOW_SECONDS,
    });
    return res;
  } catch {
    console.warn("ZoeMail login unavailable", phase);
    return new Response("Sign-in unavailable", { status: 503, headers });
  }
}
