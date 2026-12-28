import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../payment/canonical/web/billing/status";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req?: Request) {
  return platformRoute("web", "billing/status", req, () => billing.GET(req));
}
