import { platformRoute } from "@/lib/billing/paymentRoute";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("web", "billing/checkout/resume", req);
}
