import { authenticationProductName } from "@zoeskoul/app-config/signup-product";
import {getAccountsExchangeStore} from "@zoeskoul/platform-server/auth/accountsExchangeStore";
import {isExchangeOpaque,accountsMailExchangeOrigin,accountsExchangeConfig,accountsExchangeRequested,accountsAuthHostConfigured} from "@zoeskoul/platform-server/auth/accountsExchangeProtocol";
import { accountsEntryEnabled, accountsEnvironment, resolveAccountsEntry } from "@zoeskoul/app-config/accounts-entry";
import {loadAuthenticateMessages} from "@zoeskoul/auth-client/authenticate-messages";
import AccountsAuthenticateClient from "./AccountsAuthenticateClient";
export const dynamic = "force-dynamic";
export default async function Page({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const environment = accountsEnvironment();
  const entry = resolveAccountsEntry({ locale, query, environment, websiteOrigin: process.env.ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN, accountsOrigin: process.env.ZOESKOUL_ACCOUNTS_ORIGIN });
  const target = entry.href ? new URL(entry.href) : null;
  const central=accountsExchangeConfig();
  const ready=!accountsExchangeRequested() || (!!central && accountsAuthHostConfigured(central,"accounts"));
  const callbackUrl=target?.searchParams.get("callbackUrl") ?? "";
  const mail=environment==="production" && central && accountsMailExchangeOrigin(central);
  const mailReturn=!!mail && callbackUrl===mail+"/";
  let mailFlow:string|undefined;
  if(ready && central && mailReturn && isExchangeOpaque(query.flow)) {
    const flow=await (await getAccountsExchangeStore(central)).read(query.flow);
    if(flow?.audience==="zoemail" && flow.callbackUrl===callbackUrl)mailFlow=query.flow;
  }
  return <AccountsAuthenticateClient mailFlow={mailFlow} locale={entry.locale} messages={loadAuthenticateMessages(entry.locale)} website={target?.origin ?? null}
    callbackUrl={callbackUrl} appName={authenticationProductName(callbackUrl)}
    error={typeof query.error === "string" ? query.error : null} reason={target?.searchParams.get("reason") ?? null}
    resource={target?.searchParams.get("resource") ?? ""} enabled={ready && accountsEntryEnabled(environment) && !!target && (!mailReturn || !!mailFlow)}/>;
}
