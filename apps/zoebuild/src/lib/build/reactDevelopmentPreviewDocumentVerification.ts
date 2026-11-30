/** Verify delivery only, never application rendering or HMR readiness.
 * One bounded retry for transient transport failures; authorization failures
 * and non-HTML responses remain terminal. Each request uses the real read gate.
 */
export async function verifyDevelopmentPreviewDocument(input: Readonly<{
  url: string;
  signal: AbortSignal;
  fetchImpl?: typeof fetch;
}>): Promise<boolean> {
  const request = input.fetchImpl ?? fetch;
  for (const timeoutMs of [20_000, 8_000]) {
    if (input.signal.aborted) return false;
    try {
      const response = await request(input.url, {
        method: "HEAD", credentials: "omit", cache: "no-store",
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (input.signal.aborted) return false;
      if (response.status === 200)
        return /^text\/html(?:;|$)/i.test(response.headers.get("content-type") ?? "");
      if (![502, 503, 504].includes(response.status)) return false;
    } catch {
      if (input.signal.aborted) return false;
    }
  }
  return false;
}
