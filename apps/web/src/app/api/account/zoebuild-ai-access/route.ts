import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../payment/canonical/web/account/zoebuild-ai-access";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("web", "account/zoebuild-ai-access", req, () => billing.GET(req));
}
export async function POST(req: Request) {
  return platformRoute("web", "account/zoebuild-ai-access", req, () => billing.POST(req));
}
