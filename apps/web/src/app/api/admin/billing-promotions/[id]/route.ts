import { platformRoute } from "@zoeskoul/platform-server/payment";
import * as billing from "../../../../../../../payment/canonical/web/admin/billing-promotions/edit";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function PATCH(req: Request, context: {params:Promise<{id:string}>}) {
  const url=new URL(req.url);
  url.searchParams.set("campaign",(await context.params).id);
  return platformRoute("web","admin/billing-promotions/edit",req,()=>billing.PATCH(req,context),url);
}
export const OPTIONS = billing.OPTIONS;
