import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../payment/canonical/zoebuild/billing/portal";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("zoebuild", "billing/portal", req, () => billing.POST(req));
}
