import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../payment/canonical/web/admin/builder-plans";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("web", "admin/builder-plans", req, () => billing.GET(req));
}
export async function POST(req: Request) {
  return platformRoute("web", "admin/builder-plans", req, () => billing.POST(req));
}
export const OPTIONS = billing.OPTIONS;
