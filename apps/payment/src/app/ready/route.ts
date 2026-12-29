import { paymentWork, unavailable } from "../../security";
export const dynamic = "force-dynamic";
export async function GET() {
  try {
    for (const domain of ["platform", "merchant"] as const) {
      await paymentWork(domain, async () => true);
    }
    return Response.json({ ready: true, active: ["platform", "merchant"] });
  } catch {
    return unavailable();
  }
}
