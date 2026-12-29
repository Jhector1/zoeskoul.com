/** Explicit CSRF origin protection for billing mutations in all deployments.
 * Reverse proxies may rewrite request.url to an internal server address. In
 * that case accept ONLY the exact canonical app origin from server config.
 * Never derive an allowed origin from a browser-controlled header.
 */
export function isTrustedBillingMutation(request: Request, configuredOrigin?: string | null): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const source = new URL(origin);
    if (source.href !== source.origin + "/" || source.username || source.password) return false;
    const target = new URL(request.url);
    if (source.origin === target.origin) return true;

    // The caller MUST supply a server-owned app URL, never Origin, Host,
    // x-forwarded-host, Referer, or anything from the request headers.
    if (!configuredOrigin) return false;
    const configured = new URL(configuredOrigin);
    const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(configured.hostname);
    if (configured.username || configured.password || configured.search || configured.hash ||
        configured.pathname !== "/" ||
        !(configured.protocol === "https:" || (isLoopback && configured.protocol === "http:"))) {
      return false;
    }
    return source.origin === configured.origin;
  } catch { return false; }
}

export function billingLocale(value: unknown): "en" | "fr" | "es" | "ht" {
  return value === "fr" || value === "es" || value === "ht" ? value : "en";
}

/** Provider-issued invoice links are bearer-like. Never accept arbitrary redirects. */
export function verifiedHostedStripeInvoiceUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.origin !== "https://invoice.stripe.com" || url.username || url.password ||
        !url.pathname.startsWith("/i/") || url.pathname.length <= 3) return null;
    return url.href;
  } catch { return null; }
}
