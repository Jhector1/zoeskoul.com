import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/zoebuild/billing/plan-change/schedule";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("zoebuild", "billing/plan-change/schedule", req, () => billing.GET(req));
}
export async function POST(req: Request) {
  return platformRoute("zoebuild", "billing/plan-change/schedule", req, () => billing.POST(req));
}
