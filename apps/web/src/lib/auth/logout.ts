import {
  normalizeSupportedLocale,
  routePathSegments,
  supportedLocales,
} from "@zoeskoul/app-config";

import {
  resolveAuthRedirect,
} from "./resolveAuthRedirect";

const BLOCKED_LOGOUT_PATHS = [
  "/api/auth",
  "/authenticate",
  "/logout",
  "/auth/error",
] as const;

function withoutLocale(pathname: string): string {
  const segments = routePathSegments(
    pathname,
  );

  if (
    supportedLocales.includes(
      segments[0] as (typeof supportedLocales)[number],
    )
  ) {
    segments.shift();
  }

  return `/${segments.join("/")}`;
}

function isBlockedLogoutPath(pathname: string): boolean {
  const normalized = withoutLocale(pathname);

  return BLOCKED_LOGOUT_PATHS.some(
    (blocked) =>
      normalized === blocked ||
      normalized.startsWith(`${blocked}/`),
  );
}

export function resolveLogoutRedirect(args: {
  rawRedirect: string | null | undefined;
  baseUrl: string;
  locale: string | null | undefined;
  includeLocalApps: boolean;
}): string {
  const locale = normalizeSupportedLocale(
    args.locale ?? undefined,
  );
  const baseOrigin = new URL(args.baseUrl).origin;
  const fallback = new URL(
    `/${locale}`,
    baseOrigin,
  ).toString();
  const resolved = resolveAuthRedirect({
    url: String(args.rawRedirect ?? "").trim(),
    baseUrl: baseOrigin,
    includeLocalApps: args.includeLocalApps,
    fallbackPath: `/${locale}`,
  });
  const parsed = new URL(resolved);

  // Logout always lands on Web. Returning directly to a protected Vite page
  // would immediately start a new authentication flow.
  if (
    parsed.origin !== baseOrigin ||
    isBlockedLogoutPath(parsed.pathname)
  ) {
    return fallback;
  }

  return parsed.toString();
}

export {resolveLogoutProvider,readKeycloakIdToken,buildKeycloakEndSessionUrl,type LogoutProvider} from "@zoeskoul/platform-server/auth/providerLogout";

export function buildWebLogoutUrl(args: {
  websiteOrigin: string;
  locale: string;
  postLogoutRedirect?: string;
}): string {
  const locale = normalizeSupportedLocale(
    args.locale,
  );
  const websiteOrigin =
    new URL(args.websiteOrigin).origin;
  const url = new URL(
    "/api/auth/logout",
    websiteOrigin,
  );

  url.searchParams.set(
    "postLogoutRedirect",
    new URL(
      args.postLogoutRedirect ??
        `/${locale}`,
      websiteOrigin,
    ).toString(),
  );
  url.searchParams.set("locale", locale);

  return url.toString();
}
