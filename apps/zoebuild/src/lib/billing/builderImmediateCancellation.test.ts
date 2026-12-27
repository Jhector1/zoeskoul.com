import {describe,it,expect,vi} from "vitest";
import type Stripe from "stripe";
import {builderImmediateCancellationBinding,dispatchBuilderImmediateCancellation} from "./builderImmediateCancellation";
function fixture(){
 const sub={id:"sub_builder",customer:"cus_owner",livemode:false,status:"active",metadata:{userId:"owner",billingProduct:"builder_ai"},
  items:{has_more:false,data:[{id:"si_builder",quantity:1,current_period_start:1798000000,current_period_end:1800000000,price:{id:"price_builder",livemode:false,recurring:{usage_type:"licensed"}}}]},
  latest_invoice:"in_builder",cancel_at_period_end:false,cancel_at:null,schedule:null,pending_update:null,pause_collection:null} as unknown as Stripe.Subscription;
 const binding=builderImmediateCancellationBinding(sub,"owner","cus_owner",false)!;
 const input={userId:"owner",customerId:"cus_owner",live:false,expectedBinding:binding,subscription:sub,
  assertVerifiedPrice:vi.fn(),hasOutstandingBilling:vi.fn(async()=>false),retrieveCurrent:vi.fn(async()=>sub),cancel:vi.fn(async()=>({...sub,status:"canceled" as const}))};
 return {sub,binding,input};
}
describe("Builder immediate cancellation",()=>{
 it("cancels only the reviewed subscription without a final invoice or proration, awaits canonical webhook",async()=>{
  const {input}=fixture();expect(await dispatchBuilderImmediateCancellation(input)).toEqual({kind:"awaiting_webhook"});
  expect(input.cancel).toHaveBeenCalledExactlyOnceWith("sub_builder",{invoice_now:false,prorate:false});
 });
 it("also allows cancellation of an already scheduled period-end subscription",async()=>{
  const {sub,input}=fixture();sub.cancel_at_period_end=true;
  await expect(dispatchBuilderImmediateCancellation({...input,expectedBinding:builderImmediateCancellationBinding(sub,"owner","cus_owner",false)!})).resolves.toEqual({kind:"awaiting_webhook"});
 });
 it.each(["owner","customer","mode","price","period","schedule","pending","other-product","status","multiple"])("rejects stale or unsafe %s",async field=>{
  const {sub,input}=fixture();
  switch(field){
   case "owner":sub.metadata.userId="other";break;
   case "customer":sub.customer="cus_other";break;
   case "mode":sub.livemode=true;break;
   case "price":sub.items.data[0]!.price.id="price_other";break;
   case "period":sub.items.data[0]!.current_period_end++;break;
   case "schedule":sub.schedule="sub_sched_fixture";break;
   case "pending":sub.pending_update={} as Stripe.Subscription["pending_update"];break;
   case "other-product":sub.metadata.billingProduct="learning";break;
   case "status":sub.status="canceled";break;
   case "multiple":sub.items.has_more=true;break;
  }
  await expect(dispatchBuilderImmediateCancellation(input)).rejects.toThrow("BUILDER_CANCEL_REVIEW_STALE");expect(input.cancel).not.toHaveBeenCalled();
 });
 it("does not cancel with unpaid invoices or pending plan change",async()=>{const {input}=fixture();input.hasOutstandingBilling.mockResolvedValue(true);await expect(dispatchBuilderImmediateCancellation(input)).rejects.toThrow("BUILDER_CANCEL_BILLING_PENDING");expect(input.cancel).not.toHaveBeenCalled();});
 it("requires catalog price verification before any cancellation",async()=>{const {input}=fixture();input.assertVerifiedPrice.mockImplementation(()=>{throw Error("FOREIGN_PRICE")});await expect(dispatchBuilderImmediateCancellation(input)).rejects.toThrow("FOREIGN_PRICE");expect(input.cancel).not.toHaveBeenCalled();});
 it("checks the exact Stripe state again after checking invoices",async()=>{const {input,sub}=fixture();input.retrieveCurrent.mockResolvedValue({...sub,cancel_at_period_end:true});await expect(dispatchBuilderImmediateCancellation(input)).rejects.toThrow("BUILDER_CANCEL_REVIEW_STALE");expect(input.cancel).not.toHaveBeenCalled();});
 it("does not claim success if Stripe returns an inconsistent response",async()=>{const {input,sub}=fixture();input.cancel.mockResolvedValue({...sub,status:"canceled",id:"sub_other"});await expect(dispatchBuilderImmediateCancellation(input)).rejects.toThrow("BUILDER_CANCEL_CHECK_STATUS_NO_RETRY");expect(input.cancel).toHaveBeenCalledTimes(1);});
});
