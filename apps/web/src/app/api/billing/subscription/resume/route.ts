import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/web/billing/subscription/resume";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("web", "billing/subscription/resume", req, () => billing.POST(req));
}
