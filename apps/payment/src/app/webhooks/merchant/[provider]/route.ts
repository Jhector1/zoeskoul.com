import { ingest } from "../../../../merchant/events";
export const dynamic = "force-dynamic";
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  return ingest(req, (await ctx.params).provider);
}
