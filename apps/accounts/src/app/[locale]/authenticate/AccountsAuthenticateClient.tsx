"use client";

import {NextIntlClientProvider, useTranslations, type AbstractIntlMessages} from "next-intl";
import AuthenticateUI, {type AuthProviderId} from "@zoeskoul/auth-client/authenticate-ui";
import type {ReactNode} from "react";
import {websiteRoutingLocale} from "@zoeskoul/app-config";
import {ACCOUNTS_ENTRY_PATH} from "@zoeskoul/app-config/accounts";

type Props = {locale: string; messages: AbstractIntlMessages; website: string | null; callbackUrl: string; appName: string; error: string | null; reason: string | null; resource: string; enabled: boolean};
function Screen({locale, website, callbackUrl, appName, error, reason, resource, enabled}: Props) {
  const t = useTranslations("auth");
  function LegalLink({href, className, children}: {href: string; className?: string; children: ReactNode}) {
    return website ? <a href={new URL(`/${websiteRoutingLocale(locale)}${href}`, website).toString()} className={className}>{children}</a> : <span className={className}>{children}</span>;
  }
  async function signInWithProvider(provider: AuthProviderId, destination: string) {
    if (!website || !enabled) throw Error("ACCOUNTS_ENTRY_UNAVAILABLE");
    const form = document.createElement("form");
    form.method = "POST";
    form.action = new URL(ACCOUNTS_ENTRY_PATH, website).toString();
    for (const [name, value] of Object.entries({provider, locale, callbackUrl: destination, reason: reason ?? "", resource})) {
      const input = document.createElement("input");
      input.type = "hidden"; input.name = name; input.value = value;
      form.appendChild(input);
    }
    document.body.appendChild(form);
    form.submit();
  }
  return <AuthenticateUI callbackUrl={callbackUrl} t={t} appName={appName} locale={locale} rawError={error} accessReason={reason} accessResource={resource} Link={LegalLink} signInWithProvider={signInWithProvider} disabled={!enabled || !website}/>;
}
export default function AccountsAuthenticateClient(props: Props) {
  return <NextIntlClientProvider locale={props.locale} messages={props.messages} timeZone="UTC"><Screen {...props}/></NextIntlClientProvider>;
}
