import { paymentWork, authorize, bounded, check, id, mode, unavailable } from "../../../../../security";
import { webhook } from "../../../../../platform/store.mjs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    check(!process.env.PAYMENT_STORE_DELEGATION);
    const raw = await bounded(req, 1048576);
    if (!(await authorize("zoebuild", req, raw))) return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const q = new URL(req.url).searchParams;
      check(q.get("environment") === mode());
      return await webhook(
        new Request(req.url, {
          method: "POST",
          headers: { "stripe-signature": req.headers.get("stripe-signature") ?? "" },
          body: new Uint8Array(raw),
        }),
        { params: Promise.resolve({ buildProjectId: id(q.get("projectId")), environment: mode() }) },
      );
    });
  } catch {
    return unavailable();
  }
}
