import { paymentWork, authorize, bounded } from "../../../security";
import { assertPollingAllowed } from "../../../merchant/applications";
import { dispatchCommerce } from "../../../merchant/dispatch";
export const dynamic = "force-dynamic";
// Only the trusted Commerce backend has this key. Browser and generated code must never sign.
export async function POST(req: Request) {
  try {
    const raw = await bounded(req, 8192);
    if (!(await authorize("commerce", req, raw))) return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const cmd = JSON.parse(raw.toString());
      if (cmd.action === "ack" || cmd.action === "events") assertPollingAllowed(cmd.target);
      return dispatchCommerce(cmd);
    });
  } catch {
    return Response.json({ code: "PAYMENT_REJECTED" }, { status: 409 });
  }
}
