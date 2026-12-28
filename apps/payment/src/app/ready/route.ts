import { prisma } from "@zoeskoul/db";
import { mode, unavailable } from "../../security";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    const rows = await prisma.paymentAuthority.findMany({ where: { environment: mode() } });
    if (
      process.env.PAYMENT_DELEGATION ||
      process.env.PAYMENT_STORE_DELEGATION ||
      !rows.some((row) => row.domain === "platform")
    )
      return unavailable();
    return Response.json({ ready: true, active: rows.filter((r) => r.owner === "payment").map((r) => r.domain) });
  } catch {
    return unavailable();
  }
}
