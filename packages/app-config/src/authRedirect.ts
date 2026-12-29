import {
  getLocalAppOrigin,
  getProductionAppOrigin,
  isTrustedBrowserAppOrigin,
  normalizeSupportedLocale,
} from "./index";

import {accountsStagingRequested, accountsStagingOrigins, accountsStagingCallbackAllowed} from "./accounts";

import {
  isConfiguredBrowserOrigin,
} from "./configuredBrowserOrigins";

export function resolveAuthRedirect(args: {
  url: string;
  baseUrl: string;
  includeLocalApps: boolean;
  fallbackPath?: string;
}): string {
  const baseOrigin = new URL(args.baseUrl).origin;
  const fallbackUrl = new URL(
    args.fallbackPath ?? "/en",
    baseOrigin,
  ).toString();

  // WHATWG URL normalizes backslashes in special-scheme URLs. A raw
  // slash-prefix check alone can turn /\\evil.example into an external URL.
  if (/[\\\u0000-\u001f\u007f]/.test(args.url)) return fallbackUrl;
  if (args.url.startsWith("/")) {
    if (args.url.startsWith("//")) return fallbackUrl;
    const relative = new URL(args.url, baseOrigin);
    return relative.origin === baseOrigin ? relative.toString() : fallbackUrl;
  }

  try {
    const parsed = new URL(args.url);

    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      !parsed.username &&
      !parsed.password &&
      (
        parsed.origin === baseOrigin ||
        isTrustedBrowserAppOrigin(parsed.origin, {
          includeLocal: args.includeLocalApps,
        }) ||
        isConfiguredBrowserOrigin(parsed.origin)
      )
    ) {
      return parsed.toString();
    }
  } catch {
    // Invalid and untrusted callback values fall through to the website.
  }

  return fallbackUrl;
}

export function resolveRequestedAuthCallback(args: {
  rawCallbackUrl: string | null | undefined;
  locale: string;
  includeLocalApps: boolean;
}): string {
  const locale =
    normalizeSupportedLocale(args.locale);
  const staging=accountsStagingRequested();
  const baseUrl = staging ? accountsStagingOrigins.website : args.includeLocalApps
    ? getLocalAppOrigin("website")
    : getProductionAppOrigin("website");

  const resolved=resolveAuthRedirect({
    url: String(
      args.rawCallbackUrl ?? "",
    ).trim(),
    baseUrl,
    includeLocalApps:
      args.includeLocalApps,
    fallbackPath: `/${locale}`,
  });
  return staging && !accountsStagingCallbackAllowed(new URL(resolved)) ? new URL(`/${locale}`,baseUrl).toString() : resolved;
}
