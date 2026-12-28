import { prisma } from "@zoeskoul/db";
import { paymentWork, id, mode } from "../../../security";
export const dynamic = "force-dynamic";
export async function GET(_req: Request, ctx: { params: Promise<{ paymentId: string }> }) {
  // This is a hint only. A customer-controlled navigation can never settle a payment.
  try {
    return await paymentWork("merchant", async () => {
      const paymentId = id((await ctx.params).paymentId);
      await prisma.merchantPayment.updateMany({
        where: {
          id: paymentId,
          environment: mode(),
          state: "pending",
          dueAt: { gt: new Date(Date.now() + 5000) },
          retries: { lt: 10 },
        },
        data: { dueAt: new Date() },
      });
    });
  } catch {
    /* do not disclose whether an attempt exists */
  }
  return new Response("Return to your store to check payment status.", {
    headers: { "content-type": "text/plain" },
  });
}
