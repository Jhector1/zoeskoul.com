import type {
  Metadata,
} from "next";
import type {
  ReactNode,
} from "react";
import {
  cookies,
} from "next/headers";

import {
  APP_PREFERENCES_COOKIE_NAME,
  DEFAULT_APP_PREFERENCES,
  parsePreferencesCookieValue,
  preferenceAppearanceScript,
} from "@zoeskoul/preferences";

import {
  ZoeBuildHeader,
} from "@/components/chrome/ZoeBuildHeader";
import {
  ZoeBuildAuthenticatedPreviewShell,
} from "@/components/builder/ZoeBuildAuthenticatedPreviewShell";
import {
  resolveZoeBuildOrigins,
} from "@/lib/appOrigins";

import {ZOE_BUILD_LOGO_PATH} from "@/components/chrome/zoeBuildBrand";
import Providers from "./providers";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "ZoeBuild",
    template: "%s | ZoeBuild",
  },
  description:
    "Build websites and web applications with Zoé.",
  icons: {icon: [{url: ZOE_BUILD_LOGO_PATH, type: "image/png", sizes: "202x202"}], apple: [{url: ZOE_BUILD_LOGO_PATH, type: "image/png", sizes: "202x202"}]},
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const cookieStore =
    await cookies();

  const initialPreferences =
    parsePreferencesCookieValue(
      cookieStore.get(
        APP_PREFERENCES_COOKIE_NAME,
      )?.value,
    ) ?? {
      ...DEFAULT_APP_PREFERENCES,
    };

  const {
    websiteOrigin,
    zoebuildOrigin,
  } = resolveZoeBuildOrigins();

  return (
    <html
      lang={initialPreferences.locale}
      className={initialPreferences.theme === "dark" ? "dark" : "light"}
      data-theme={initialPreferences.theme}
      style={{colorScheme:initialPreferences.theme === "dark" ? "dark" : "light"}}
      suppressHydrationWarning
    >
      <head><script dangerouslySetInnerHTML={{__html:preferenceAppearanceScript()}} /></head>
      <body>
        <Providers
          apiOrigin={websiteOrigin}
          authApiOrigin={zoebuildOrigin}
          initialPreferences={
            initialPreferences
          }
        >
          <ZoeBuildHeader
            websiteOrigin={websiteOrigin}
            zoebuildOrigin={zoebuildOrigin}
          />
          <ZoeBuildAuthenticatedPreviewShell
            apiOrigin={zoebuildOrigin}
          >
            {children}
          </ZoeBuildAuthenticatedPreviewShell>
        </Providers>
      </body>
    </html>
  );
}
