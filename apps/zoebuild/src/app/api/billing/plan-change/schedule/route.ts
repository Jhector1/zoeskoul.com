import { platformRoute } from "@zoeskoul/platform-server/payment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("zoebuild", "billing/plan-change/schedule", req);
}
export async function POST(req: Request) {
  return platformRoute("zoebuild", "billing/plan-change/schedule", req);
}
