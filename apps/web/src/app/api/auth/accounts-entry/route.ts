import {NextResponse} from "next/server";
import {auth, signIn} from "@/lib/auth";
import {parseAccountsEntry} from "@/lib/auth/accountsEntryBridge";
import {accountsExchangeRequested, accountsWebsiteRequestAllowed, accountsExchangeCookieOptions, accountsExchangeConfig, accountsAuthHostConfigured, flowUrl, ACCOUNTS_START_PATH, ACCOUNTS_FLOW_SECONDS, ACCOUNTS_TICKET_SECONDS, WEB_EXCHANGE_COOKIE} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"};
function redirectTo(url: string | URL) { return NextResponse.redirect(url, {status: 303, headers}); }

/** Compatibility remains the default. An admitted central runtime creates
 * a browser-bound flow for Accounts to own OAuth. */
export async function POST(request: Request) {
  const entry = await parseAccountsEntry(request);
  if (!entry) return new Response("Invalid accounts sign-in request", {status: 403, headers});
  const requested=accountsExchangeRequested();
  const config=requested ? accountsExchangeConfig():null;
  if(requested && (!config || !accountsAuthHostConfigured(config,"website") || !accountsWebsiteRequestAllowed(request,config) || request.headers.has("authorization")))return new Response("Accounts exchange configuration invalid",{status:503,headers});
  try {
    const session = await auth();
    if (!config && session?.user) return redirectTo(entry.callbackUrl);
    if (config) {
      const {getAccountsExchangeStore} = await import("@zoeskoul/platform-server/auth/accountsExchangeStore");
      const store = await getAccountsExchangeStore(config);
      const flow = await store.begin({...(entry.switchAccount?{switchAccount:true}:{}),provider:entry.provider,locale:entry.locale,callbackUrl:entry.callbackUrl});
      const response = redirectTo(flowUrl(config,ACCOUNTS_START_PATH,flow.flowId));
      response.cookies.set(WEB_EXCHANGE_COOKIE,flow.browserState,{...accountsExchangeCookieOptions(config),maxAge:ACCOUNTS_FLOW_SECONDS+ACCOUNTS_TICKET_SECONDS});
      return response;
    }
    // Auth.js owns the provider URL, state, PKCE and session cookies. Use a 303
    // so the browser never forwards the sign-in form body to the provider.
    const destination: unknown = await signIn(entry.provider, {redirect: false, redirectTo: entry.callbackUrl});
    if (typeof destination !== "string") throw Error("AUTH_ENTRY_NO_REDIRECT");
    const url = new URL(destination);
    if (url.username || url.password || (url.protocol !== "https:" && !(process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw Error("AUTH_ENTRY_INVALID_REDIRECT");
    return redirectTo(url);
  } catch {
    // Existing Web sign-in page is the safe compatibility error/retry surface.
    entry.legacyEntry.searchParams.set("error", "OAuthSignin");
    return redirectTo(entry.legacyEntry);
  }
}
