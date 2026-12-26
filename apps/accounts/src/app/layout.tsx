import type { Metadata } from "next";
import type { ReactNode } from "react";
import {cookies} from "next/headers";
import {APP_PREFERENCES_COOKIE_NAME, DEFAULT_APP_PREFERENCES, parsePreferencesCookieValue, preferenceAppearanceScript} from "@zoeskoul/preferences";
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/playfair-display/latin-400.css";
import "@fontsource/playfair-display/latin-600.css";
import "@fontsource/playfair-display/latin-700.css";
import "@fontsource/great-vibes/latin-400.css";
import "./style.css";
export const metadata: Metadata = { title: "Zoe Accounts", description: "Your Zoe account", robots: { index: false, follow: false } };
export default async function Layout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const preferences = parsePreferencesCookieValue(cookieStore.get(APP_PREFERENCES_COOKIE_NAME)?.value) ?? DEFAULT_APP_PREFERENCES;
  const theme = preferences.theme === "dark" ? "dark" : "light";
  return <html lang="en" data-theme={theme} className={`${theme} h-full w-full overflow-x-hidden`} style={{colorScheme: theme}} suppressHydrationWarning><head><script dangerouslySetInnerHTML={{__html:preferenceAppearanceScript()}}/></head><body className="min-h-dvh w-full min-w-0 overflow-x-hidden bg-[var(--app-bg)] text-neutral-900 dark:text-white">{children}</body></html>;
}
