import { publicationOrigin, recipientImage } from "../../../publication";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  try {
    const origin = publicationOrigin(), tenantId = process.env.ZOEMAIL_BUSINESS;
    if (!origin || !tenantId || req.headers.get("host") !== new URL(origin).host ||
        req.headers.has("range") || req.headers.has("authorization")) throw Error();
    const requested = new URL(req.url);
    if (requested.search || requested.hash) throw Error();
    const bytes = await recipientImage(tenantId, origin + requested.pathname);
    return new Response(Uint8Array.from(bytes), { headers: {
      "Content-Type": "image/png", "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer",
    } });
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
}
