import { paymentWork, bounded, unavailable } from "../../../../security";
import { routes } from "../../../../platform/handlers.mjs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    if (process.env.PAYMENT_DELEGATION) return unavailable();
    return await paymentWork("platform", async () => {
      const raw = await bounded(req, 1048576);
      const result = await routes["POST web/stripe/webhook"](
        new Request(req.url, { method: "POST", headers: req.headers, body: new Uint8Array(raw) }),
      );
      return result.ok ? result : new Response(null, { status: result.status });
    });
  } catch {
    return unavailable();
  }
}
