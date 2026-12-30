import { platformRoute } from "@/lib/billing/paymentRoute";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("web", "tutoring/credits/saved-card", req);
}
export { appCorsPreflight as OPTIONS } from "@/lib/http/appCors";
