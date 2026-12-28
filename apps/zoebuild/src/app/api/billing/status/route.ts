import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../payment/canonical/zoebuild/billing/status";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("zoebuild", "billing/status", req, () => billing.GET(req));
}
