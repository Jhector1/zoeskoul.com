import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/web/tutoring/credits/saved-card";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("web", "tutoring/credits/saved-card", req, () => billing.POST(req));
}
export const OPTIONS = billing.OPTIONS;
