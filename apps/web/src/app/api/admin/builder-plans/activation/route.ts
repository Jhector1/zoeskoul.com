import { platformRoute } from "@zoeskoul/platform-server/payment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(req: Request) {
  return platformRoute("web", "admin/builder-plans/activation", req);
}
export async function POST(req: Request) {
  return platformRoute("web", "admin/builder-plans/activation", req);
}
export { appCorsPreflight as OPTIONS } from "@/lib/http/appCors";
