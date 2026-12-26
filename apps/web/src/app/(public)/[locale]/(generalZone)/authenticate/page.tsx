import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { resolveRequestedAuthCallback } from "@/lib/auth/resolveAuthRedirect";
import { authenticationProductName } from "@zoeskoul/app-config/signup-product";
import AuthenticateClient from "./AuthenticateClient";
import {accountsExchangeConfig,accountsAuthHostConfigured,accountsExchangeRequested,accountsExchangeEnvironment} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import {resolveAccountsEntry} from "@zoeskoul/app-config/accounts-entry";

type AuthPageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    callbackUrl?: string | string[];
    error?: string | string[];
    reason?: string | string[];
    resource?: string | string[];
  }>;
};

/**
 * Web remains the production identity authority. The server validates the requested
 * destination before sending it to Auth.js or performing an existing-session
 * redirect. This avoids client/server allow-list drift and preserves deep links.
 */
export default async function AuthenticatePage({
  params,
  searchParams,
}: AuthPageProps) {
  const [{ locale }, query, session] = await Promise.all([
    params,
    searchParams,
    auth(),
  ]);
  const callbackUrl = resolveRequestedAuthCallback({
    rawCallbackUrl:
      typeof query.callbackUrl === "string" ? query.callbackUrl : null,
    locale,
    includeLocalApps: process.env.NODE_ENV !== "production",
  });

  const pilot=accountsExchangeConfig();
  if(accountsExchangeRequested()) {
    const environment=pilot && accountsExchangeEnvironment(pilot);
    if(!pilot || !environment || !accountsAuthHostConfigured(pilot,"website"))throw Error("ACCOUNTS_AUTHORITY_UNAVAILABLE");
    const entry=resolveAccountsEntry({locale,query:{callbackUrl,reason:query.reason,resource:query.resource},environment,websiteOrigin:pilot.website,accountsOrigin:pilot.accounts});
    if(entry.href) {
      const destination=new URL(entry.href).searchParams.get("callbackUrl");
      if(session?.user && destination)redirect(destination);
      const target=new URL(`/${entry.locale}/authenticate`,pilot.accounts);
      target.search=new URL(entry.href).search;
      if(typeof query.error==="string" && query.error.length<=80)target.searchParams.set("error",query.error);
      redirect(target.toString());
    }
    throw Error("ACCOUNTS_AUTHORITY_UNAVAILABLE");
  }

  if(session?.user)redirect(callbackUrl);
  return <AuthenticateClient callbackUrl={callbackUrl} appName={authenticationProductName(callbackUrl)} />;
}
