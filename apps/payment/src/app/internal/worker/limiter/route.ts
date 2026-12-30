import { randomUUID } from "node:crypto";
import { rateLimit } from "@zoeskoul/platform-server/security/ratelimit";
import { authorize, bounded, check, paymentWork, unavailable } from "../../../../security";

export const dynamic = "force-dynamic";

// Private, replay-protected diagnostic. No caller-selected key, limit or target.
// A single-use bucket verifies both remote writes and enforcement.
export async function POST(req: Request) {
  try {
    const raw = await bounded(req, 0);
    if (new URL(req.url).search || !(await authorize("worker", req, raw)))
      return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const key = randomUUID();
      const config = { bucket: "payment-readiness", limit: 1, window: "1 m" } as const;
      const allowed = await rateLimit(key, config);
      const blocked = await rateLimit(key, config);
      check(allowed.ok && !blocked.ok && allowed.remaining === 0 && blocked.remaining === 0);
      return Response.json({ limiter: "verified" }, { headers: { "cache-control": "no-store" } });
    });
  } catch {
    return unavailable();
  }
}
