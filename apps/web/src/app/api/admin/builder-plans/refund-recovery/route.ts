import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/web/admin/builder-plans/refund-recovery";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(req: Request) {
  return platformRoute("web", "admin/builder-plans/refund-recovery", req, () => billing.POST(req));
}
export const OPTIONS = billing.OPTIONS;
