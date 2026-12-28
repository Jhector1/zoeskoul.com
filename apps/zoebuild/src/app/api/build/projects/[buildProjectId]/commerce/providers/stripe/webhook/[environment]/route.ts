import {withAuthority} from "@zoeskoul/platform-server/payment/admission";
import {unavailable} from "@zoeskoul/platform-server/payment";
import {storeWebhook} from "@/lib/commerce/paymentService";
import * as store from "../../../../../../../../../../../../payment/canonical/zoebuild/store/webhook";
export const runtime="nodejs";
export const dynamic="force-dynamic";
type Context={params:Promise<{buildProjectId:string;environment:string}>};
export async function POST(req:Request,ctx:Context){
  try{
    const {buildProjectId,environment}=await ctx.params;
    return await withAuthority("merchant","product",owner=>owner==="delegate"?
      storeWebhook(req,buildProjectId,environment):store.POST(req,ctx),environment);
  }catch{return unavailable()}
}
export const PUT=store.PUT;
