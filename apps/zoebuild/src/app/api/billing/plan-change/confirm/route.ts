import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/zoebuild/billing/plan-change/confirm";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("zoebuild", "billing/plan-change/confirm", req, () => billing.POST(req));
}
