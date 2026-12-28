import { NextRequest } from "next/server";
import { merchantRequest } from "@/lib/billing/merchantPayment";
export const dynamic = "force-dynamic";
export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  const registered = process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN;
  const url = new URL(req.url);
  if (
    !registered ||
    url.origin !== registered ||
    !["stripe", "square"].includes(provider) ||
    url.searchParams.has("error") ||
    url.searchParams.getAll("state").length !== 1
  )
    return new Response(null, { status: 400 });
  const result = await merchantRequest(req, { action: "finish", provider, state: url.searchParams.get("state") });
  if (!result.ok) return result;
  return new Response(null, {
    status: 303,
    headers: {
      location: registered + "/en/projects",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
