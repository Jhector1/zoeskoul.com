import "../../../../packages/ui-styles/colors.css";
import {cookies} from "next/headers";
import {APP_PREFERENCES_COOKIE_NAME,DEFAULT_APP_PREFERENCES,parsePreferencesCookieValue,preferenceAppearanceScript} from "@zoeskoul/preferences";

export const metadata = { title: "ZoeMail · Business email", robots: { index: false, follow: false } };
export default async function Layout({ children }: { children: React.ReactNode }) {
  const prefs=parsePreferencesCookieValue((await cookies()).get(APP_PREFERENCES_COOKIE_NAME)?.value)??DEFAULT_APP_PREFERENCES;
  return (
    <html lang={prefs.locale} className={prefs.theme==="dark"?"dark":"light"} data-theme={prefs.theme} style={{colorScheme:prefs.theme==="dark"?"dark":"light"}} suppressHydrationWarning>
      <head><meta name="referrer" content="same-origin"/><script dangerouslySetInnerHTML={{__html:preferenceAppearanceScript()}} /></head>
      <body style={{margin:0}}>{children}</body>
    </html>
  );
}
