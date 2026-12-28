import { paymentWork, check, publicOrigin } from "../../../security";
import { continuation } from "../../../merchant/connections";
export const dynamic = "force-dynamic";
export async function GET(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  try {
    const { provider } = await ctx.params;
    const url = new URL(req.url),
      q = url.searchParams;
    check(req.headers.get("host") === new URL(publicOrigin()).host && url.pathname === "/connect/" + provider);
    check(!q.has("error") && q.getAll("state").length === 1 && q.getAll("code").length === 1);
    return await paymentWork("merchant", async () => {
      const location = await continuation(provider, q.get("state")!, q.get("code")!);
      return new Response(null, {
        status: 303,
        headers: { location, "referrer-policy": "no-referrer", "cache-control": "no-store" },
      });
    });
  } catch {
    return new Response(null, { status: 400 });
  }
}
