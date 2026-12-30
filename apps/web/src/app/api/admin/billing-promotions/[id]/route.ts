import { platformRoute } from "@zoeskoul/platform-server/payment";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(req: Request, context: {params:Promise<{id:string}>}) {
  const url=new URL(req.url);
  url.searchParams.set("campaign",(await context.params).id);
  return platformRoute("web","admin/billing-promotions/edit",req,url);
}
export { appCorsPreflight as OPTIONS } from "@/lib/http/appCors";
