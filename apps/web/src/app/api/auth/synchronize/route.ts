import { websiteSessionApplication } from "@zoeskoul/app-config/accounts";
import { NextRequest, NextResponse } from "next/server";
import { accountsExchangeConfig, accountsWebsiteRequestAllowed, accountsAuthHostConfigured,
  accountsExchangeCookieOptions, ACCOUNTS_START_PATH, flowUrl, WEB_EXCHANGE_COOKIE,
  ACCOUNTS_FLOW_SECONDS } from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import { getAccountsExchangeStore } from "@zoeskoul/platform-server/auth/accountsExchangeStore";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
export async function GET(req: NextRequest) {
  const config = accountsExchangeConfig();
  if (!config || !accountsWebsiteRequestAllowed(req,config) || !accountsAuthHostConfigured(config,"website") ||
    req.headers.has("authorization") || req.headers.get("sec-fetch-dest") !== "document")
    return new Response(null,{status:403,headers});
  try {
    const target = new URL(req.nextUrl.searchParams.get("callbackUrl") ?? "",config.website);
    const locale = req.nextUrl.searchParams.get("locale") ?? "en";
    const product = websiteSessionApplication(target, config.website);
    const website = target.origin === config.website && !target.hash &&
      (/^\/(en|fr|ht|es)\//.test(target.pathname) || target.pathname === "/api/auth/build-handoff/issue");
    if (target.username || target.password || (!product && !website))
      throw Error("Invalid target");
    const store = await getAccountsExchangeStore(config);
    // Silent flows never invoke a provider. Only the existing Accounts lease can select one.
    const flow = await store.begin({ silent: true, locale, callbackUrl:target.href, provider:"keycloak" });
    const response = NextResponse.redirect(flowUrl(config,ACCOUNTS_START_PATH,flow.flowId),{status:303,headers});
    response.cookies.set(WEB_EXCHANGE_COOKIE+"-"+flow.flowId,flow.browserState,
      {...accountsExchangeCookieOptions(config),maxAge:ACCOUNTS_FLOW_SECONDS});
    return response;
  } catch { return new Response(null,{status:503,headers}); }
}
