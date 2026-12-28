import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/web/tutoring/credits/refund";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("web", "tutoring/credits/refund", req, () => billing.POST(req));
}
export const OPTIONS = billing.OPTIONS;
