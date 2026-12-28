import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/zoebuild/billing/subscription/cancel";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("zoebuild", "billing/subscription/cancel", req, () => billing.POST(req));
}
