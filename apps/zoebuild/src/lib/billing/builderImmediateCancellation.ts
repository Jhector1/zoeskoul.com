import {createHash} from "node:crypto";
import type Stripe from "stripe";

/** An opaque review binding for the exact current subscription. It is not an
 * authorization token: the mutation also rechecks session, ownership, product,
 * provider mode and current Stripe state. Never bind a competing schedule. */
export function builderImmediateCancellationBinding(sub:Stripe.Subscription,userId:string,customerId:string,live:boolean):string|null{
 const item=sub.items.data[0];
 const owner=typeof sub.customer==="string"?sub.customer:sub.customer.id;
 const invoice=typeof sub.latest_invoice==="string"?sub.latest_invoice:sub.latest_invoice?.id;
 if(!userId||!/^cus_[A-Za-z0-9_]+$/.test(customerId)||owner!==customerId||sub.livemode!==live||
    sub.metadata?.userId!==userId||sub.metadata?.billingProduct!=="builder_ai"||
    !["active","trialing","past_due"].includes(sub.status)||sub.schedule||sub.pending_update||sub.pause_collection||
    sub.items.has_more!==false||sub.items.data.length!==1||!item||item.quantity!==1||
    item.price.livemode!==live||item.price.recurring?.usage_type!=="licensed"||
    !Number.isSafeInteger(item.current_period_start)||!Number.isSafeInteger(item.current_period_end)||
    item.current_period_end<=item.current_period_start||!invoice)return null;
 return createHash("sha256").update(JSON.stringify(["builder-immediate-cancellation-v1",userId,customerId,live,
    sub.id,sub.status,item.id,item.price.id,item.current_period_start,item.current_period_end,
    invoice,sub.cancel_at_period_end,sub.cancel_at])).digest("hex");
}

/** Stripe cancellation may pause collection of finalized invoices for the
 * shared customer. Refuse outstanding invoice/line-item work, rather than
 * modifying another product's invoices or creating a final invoice here. */
export async function dispatchBuilderImmediateCancellation(input:Readonly<{
 userId:string;customerId:string;live:boolean;expectedBinding:string;subscription:Stripe.Subscription;
 assertVerifiedPrice:(price:Stripe.Price)=>void;
 hasOutstandingBilling:()=>Promise<boolean>;
 retrieveCurrent:(id:string)=>Promise<Stripe.Subscription>;
 cancel:(id:string,params:{invoice_now:false;prorate:false})=>Promise<Stripe.Subscription>;
}>):Promise<{kind:"awaiting_webhook"}>{
 const {subscription:sub}=input;
 const binding=builderImmediateCancellationBinding(sub,input.userId,input.customerId,input.live);
 if(!binding||binding!==input.expectedBinding)throw Error("BUILDER_CANCEL_REVIEW_STALE");
 input.assertVerifiedPrice(sub.items.data[0]!.price);
 if(await input.hasOutstandingBilling())throw Error("BUILDER_CANCEL_BILLING_PENDING");
 const fresh=await input.retrieveCurrent(sub.id);
 if(fresh.id!==sub.id||builderImmediateCancellationBinding(fresh,input.userId,input.customerId,input.live)!==binding)throw Error("BUILDER_CANCEL_REVIEW_STALE");
 input.assertVerifiedPrice(fresh.items.data[0]!.price);
 const ended=await input.cancel(sub.id,{invoice_now:false,prorate:false});
 const owner=typeof ended.customer==="string"?ended.customer:ended.customer.id;
 if(ended.id!==sub.id||owner!==input.customerId||ended.livemode!==input.live||ended.status!=="canceled"||
    ended.metadata?.billingProduct!=="builder_ai"||ended.metadata?.userId!==input.userId)throw Error("BUILDER_CANCEL_CHECK_STATUS_NO_RETRY");
 // The canonical Web webhook owns the terminal subscription projection, ledger
 // retirement and Free funding. A provider response is not local entitlement.
 return {kind:"awaiting_webhook"};
}
