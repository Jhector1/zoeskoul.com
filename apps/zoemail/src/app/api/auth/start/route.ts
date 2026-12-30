import { mailProductionRuntimeConfigured } from "@zoeskoul/app-config/accounts";
import { NextResponse, type NextRequest } from "next/server";
import { configuration, origin, headers } from "../../../../session";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {
  ACCOUNTS_START_PATH,
  ACCOUNTS_FLOW_SECONDS,
  WEB_EXCHANGE_COOKIE,
  accountsExchangeCookieOptions,
  flowUrl,
  isAccountsProvider,
} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
export async function POST(req: NextRequest) {
  let phase = "origin";
  try {
    const config = configuration(req);
    const provider = req.nextUrl.searchParams.get("provider");
    if (!isAccountsProvider(provider) || (mailProductionRuntimeConfigured() && provider !== "keycloak")) return new Response(null, { status: 400, headers });
    phase = "issue";
    const { flowId, browserState } = await (
      await getAccountsExchangeStore(config)
    ).begin({
      provider,
      locale: "en",
      audience: "zoemail",
      silent: mailProductionRuntimeConfigured() && req.nextUrl.searchParams.get("silent")==="1",
      callbackUrl: origin() + "/",
    });
    const res = NextResponse.redirect(flowUrl(config, ACCOUNTS_START_PATH, flowId), {
      status: 303,
      headers,
    });
    res.cookies.set(WEB_EXCHANGE_COOKIE, browserState, {
      ...accountsExchangeCookieOptions(config),
      maxAge: ACCOUNTS_FLOW_SECONDS,
    });
    return res;
  } catch {
    console.warn("ZoeMail login unavailable", phase);
    return new Response("Sign-in unavailable", { status: 503, headers });
  }
}
