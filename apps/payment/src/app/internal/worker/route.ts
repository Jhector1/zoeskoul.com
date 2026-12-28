import { prisma } from "@zoeskoul/db";
import { authorize, bounded, mode, unavailable } from "../../../security";
import { sweep } from "../../../merchant/events";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  try {
    if (!(await authorize("worker", req, await bounded(req, 128)))) return new Response(null, { status: 403 });
    const now = new Date();
    await prisma.paymentNonce.deleteMany({ where: { expiresAt: { lt: now } } });
    await prisma.paymentThrottle.deleteMany({ where: { expiresAt: { lt: now } } });
    await prisma.paymentAuthorization.deleteMany({ where: { expiresAt: { lt: now } } });
    const row = await prisma.paymentAuthority.findUnique({ where: { domain: "merchant" } });
    return Response.json(row?.owner === "payment" ? await sweep() : { paused: true });
  } catch {
    return unavailable();
  }
}
export async function GET(req: Request) {
  try {
    if (!(await authorize("worker", req, new Uint8Array()))) return new Response(null, { status: 403 });
    const environment = mode();
    const [queued, dead, review, connections, refunds, backlog] = await Promise.all([
      prisma.paymentReceipt.count({ where: { environment, status: "queued" } }),
      prisma.paymentReceipt.count({ where: { environment, status: "dead" } }),
      prisma.merchantPayment.count({ where: { environment, state: { in: ["review", "disputed"] } } }),
      prisma.paymentConnection.count({ where: { environment, status: { in: ["reauthorize", "revoking"] } } }),
      prisma.merchantRefund.count({ where: { payment: { environment }, status: { in: ["REVIEW", "PENDING"] } } }),
      prisma.paymentOutbox.count({ where: { acknowledgedAt: null } }),
    ]);
    return Response.json({ queued, dead, review, connections, refunds, backlog });
  } catch {
    return unavailable();
  }
}
