"use client";
import {useState} from "react";

import {NextIntlClientProvider, useTranslations, type AbstractIntlMessages} from "next-intl";
import AuthenticateUI, {type AuthProviderId} from "@zoeskoul/auth-client/authenticate-ui";
import type {ReactNode} from "react";
import {websiteRoutingLocale} from "@zoeskoul/app-config";
import {ACCOUNTS_ENTRY_PATH, ACCOUNTS_START_PATH} from "@zoeskoul/app-config/accounts";

type Props = {mailFlow?: string; locale: string; messages: AbstractIntlMessages; website: string | null; callbackUrl: string; appName: string; error: string | null; reason: string | null; resource: string; enabled: boolean};
function Screen({mailFlow, locale, website, callbackUrl, appName, error, reason, resource, enabled}: Props) {
  const [switchAccount,setSwitchAccount] = useState(false);
  const t = useTranslations("auth");
  function LegalLink({href, className, children}: {href: string; className?: string; children: ReactNode}) {
    return website ? <a href={new URL(`/${websiteRoutingLocale(locale)}${href}`, website).toString()} className={className}>{children}</a> : <span className={className}>{children}</span>;
  }
  async function signInWithProvider(provider: AuthProviderId, destination: string) {
    if (!website || !enabled) throw Error("ACCOUNTS_ENTRY_UNAVAILABLE");
    const form = document.createElement("form");
    form.method = "POST";
    if (mailFlow) {
      const start = new URL(ACCOUNTS_START_PATH, location.origin);
      start.searchParams.set("flow", mailFlow);
      start.searchParams.set("provider", provider);
      if (switchAccount) start.searchParams.set("switchAccount", "1");
      form.action = start.href;
    } else {
      form.action = new URL(ACCOUNTS_ENTRY_PATH, website).toString();
      for (const [name, value] of Object.entries({provider, locale, ...(switchAccount?{switchAccount:"1"}:{}), callbackUrl: destination, reason: reason ?? "", resource})) {
        const input = document.createElement("input");
        input.type = "hidden"; input.name = name; input.value = value;
        form.appendChild(input);
      }
    }
    document.body.appendChild(form);
    form.submit();
  }
  return <><AuthenticateUI callbackUrl={callbackUrl} t={t} appName={appName} locale={locale} rawError={error} accessReason={reason} accessResource={resource} Link={LegalLink} signInWithProvider={signInWithProvider} disabled={!enabled || !website}/>
    {enabled && website && <label className="block text-center py-3">
      <input type="checkbox" checked={switchAccount} onChange={event=>setSwitchAccount(event.target.checked)}/> {locale==="fr"?"Changer de compte":locale==="ht"?"Chanje kont":"Use a different account"}
    </label>}</>;
}
export default function AccountsAuthenticateClient(props: Props) {
  return <NextIntlClientProvider locale={props.locale} messages={props.messages} timeZone="UTC"><Screen {...props}/></NextIntlClientProvider>;
}
