import { platformRoute } from "@zoeskoul/platform-server/payment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("web", "account/zoebuild-ai-access", req);
}
export async function POST(req: Request) {
  return platformRoute("web", "account/zoebuild-ai-access", req);
}
