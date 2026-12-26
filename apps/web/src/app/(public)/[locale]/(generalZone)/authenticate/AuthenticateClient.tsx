"use client";

import {useSearchParams} from "next/navigation";
import {useLocale, useTranslations} from "next-intl";
import {Link} from "@/i18n/navigation";
import AuthenticateUI from "@zoeskoul/auth-client/authenticate-ui";
import {signInWithProvider} from "@/lib/auth/signInWithProvider";

/** Legacy Web entry and Accounts render the same canonical authentication UI. */
export default function AuthenticateClient({callbackUrl, appName}: {callbackUrl: string; appName: string}) {
    const t = useTranslations("auth");
    const locale = useLocale();
    const sp = useSearchParams();
    return <AuthenticateUI
        callbackUrl={callbackUrl} t={t} locale={locale}
        appName={appName}
        rawError={sp.get("error")} accessReason={sp.get("reason")}
        accessResource={sp.get("resource") ?? ""}
        Link={Link} signInWithProvider={signInWithProvider}
    />;
}
