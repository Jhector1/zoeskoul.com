import {describe,it,expect} from "vitest";
import {verifyBuilderInvoiceEvidence,verifyBuilderUpgradeInvoiceEvidence,verifyBuilderPendingUpgradeRecovery} from "./platformBuilderInvoiceEvidence";
import {projectBuilderUpgradeSettlement} from "./platformBuilderUpgradeSettlement";
import type {ReviewedBuilderPackage} from "./platformBuilderPlans";
const start=1796083200,end=start+30*86400,at=start+15*86400;
function plan(key:ReviewedBuilderPackage["key"],amount:number,units:string,bytes:string):ReviewedBuilderPackage {
 return {key,priceId:`price_${key}`,label:key,interval:"month",intervalCount:1,currency:"usd",unitAmountMinor:amount,monthlyCredits:(BigInt(units)/1000n).toString(),monthlyCreditUnits:units,nativeStorageBytes:bytes,features:[],state:"draft"};
}
function fixture(){
 const current=plan("basic",1500,"500000","10737418240"),target=plan("intermediate",3500,"2000000","26843545600");
 const expected={userId:"user_1",customerId:"cus_1",subscriptionId:"sub_1",itemId:"si_1",originalInvoiceId:"in_original",productId:"prod_1",current,target,periodStart:start,periodEnd:end,prorationDate:at,expectedAmountMinor:1000};
 const mode={livemode:false},identity={customer:"cus_1",currency:"usd"};
 const invoice={...mode,...identity,object:"invoice",id:"in_upgrade",status:"paid",billing_reason:"subscription_update",collection_method:"charge_automatically",starting_balance:0,amount_due:1000,amount_paid:1000,amount_remaining:0,total:1000,automatic_tax:{enabled:false},total_taxes:[] as unknown[],total_discount_amounts:[] as unknown[],parent:{type:"subscription_details",subscription_details:{subscription:"sub_1"}}};
 const line=(price:string,amount:number)=>({...mode,object:"line_item",currency:"usd",amount,quantity:1,discount_amounts:[] as unknown[],taxes:[] as unknown[],parent:{type:"subscription_item_details",subscription_item_details:{subscription:"sub_1",subscription_item:"si_1",proration:true,proration_details:{credited_items:{invoice:"in_original"}}}},pricing:{type:"price_details",price_details:{price,product:"prod_1"}},period:{start:at,end}});
 const lines={has_more:false,data:[line(current.priceId,-750),line(target.priceId,1750)]};
 const payment={...mode,object:"invoice_payment",id:"inpay_upgrade",invoice:invoice.id,status:"paid",currency:"usd",amount_paid:1000,amount_requested:1000,payment:{type:"payment_intent",payment_intent:"pi_upgrade"}};
 const payments={has_more:false,data:[payment]};
 const charge={...mode,...identity,object:"charge",id:"ch_upgrade",payment_intent:"pi_upgrade",amount:1000,amount_captured:1000,status:"succeeded",paid:true,captured:true,refunded:false,disputed:false,amount_refunded:0};
 const intent={...mode,...identity,object:"payment_intent",id:"pi_upgrade",status:"succeeded",amount:1000,amount_received:1000,latest_charge:charge};
 const item={id:"si_1",quantity:1,current_period_start:start,current_period_end:end,price:{...mode,id:target.priceId,product:"prod_1",currency:"usd",unit_amount:3500,recurring:{interval:"month",interval_count:1}}};
 const sub={...mode,...identity,object:"subscription",id:"sub_1",status:"active",metadata:{userId:"user_1",billingProduct:"builder_ai"},items:{has_more:false,data:[item]},pending_update:null as unknown,schedule:null as unknown,cancel_at_period_end:false,cancel_at:null,pause_collection:null};
 const reader={retrieveInvoice:async()=>invoice,listInvoiceLines:async()=>lines,listInvoicePayments:async()=>payments,retrieveSubscription:async()=>sub,retrievePaymentIntent:async()=>intent};
 const input={invoiceId:invoice.id,secretKey:"sk_test_fixture",expected,catalog:[current,target].map(p=>({product:"builder_ai" as const,tier:"subscription" as const,priceId:p.priceId})),builderProductIds:new Set(["prod_1"]),reader};
 return {input,expected,invoice,lines,payment,payments,charge,intent,sub,item};
}
type Fixture=ReturnType<typeof fixture>;
describe("verified Builder upgrade evidence and differential settlement",()=>{
 it("verifies paid upgrade and projects only the remaining allowance difference",async()=>{
  const f=fixture(),proof=await verifyBuilderUpgradeInvoiceEvidence(f.input);
  expect(proof).toMatchObject({invoiceId:"in_upgrade",paymentIntentId:"pi_upgrade",amountMinor:1000,originalInvoiceId:"in_original",targetPriceId:"price_intermediate"});
  const result=projectBuilderUpgradeSettlement({proof,expected:f.expected,now:new Date(at*1000)});
  expect(result).toEqual({additionalCreditUnits:750000n,targetStorageBytes:26843545600n,expiresAt:new Date(end*1000),sourceKey:"builder-upgrade:in_upgrade"});
 });
 it("does not let an upgrade into the ordinary monthly grant path",async()=>{const f=fixture();await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");});
 const invalid:[string,(f:Fixture)=>void][]=[
  ["unpaid",f=>{f.invoice.status="open";}],["unexpected amount",f=>{f.expected.expectedAmountMinor=999;}],
  ["wrong original invoice",f=>{f.lines.data[0]!.parent.subscription_item_details.proration_details.credited_items.invoice="in_other";}],
  ["wrong item",f=>{f.lines.data[1]!.parent.subscription_item_details.subscription_item="si_other";}],
  ["wrong period",f=>{f.lines.data[1]!.period.start++;}],["renewal line",f=>{f.lines.data[1]!.parent.subscription_item_details.proration=false;}],
  ["extra line",f=>{f.lines.data.push(f.lines.data[1]!);}],["extra payment",f=>{f.payments.data.push(f.payment);}],
  ["foreign owner",f=>{f.sub.metadata.userId="user_other";}],["pending update",f=>{f.sub.pending_update={};}],
  ["wrong price",f=>{f.item.price.id="price_other";}],["refunded",f=>{f.charge.refunded=true;}],
  ["disputed",f=>{f.charge.disputed=true;}],["partial payment",f=>{f.payment.amount_paid=999;}],
  ["live mode",f=>{f.input.secretKey="sk_live_fixture";}],["tax",f=>{f.invoice.automatic_tax.enabled=true;}],
  ["foreign product",f=>{f.lines.data[0]!.pricing.price_details.product="prod_other";}],
  ["discount",f=>{f.invoice.total_discount_amounts.push({});}],["credit balance",f=>{f.invoice.starting_balance=-100;}],
  ["wrong charge",f=>{f.charge.amount_captured=999;}],
 ];
 for(const [name,mutate] of invalid)it(`rejects ${name}`,async()=>{const f=fixture();mutate(f);await expect(verifyBuilderUpgradeInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");});
 it("rejects mismatched and expired settlement",async()=>{const f=fixture(),proof=await verifyBuilderUpgradeInvoiceEvidence(f.input);expect(()=>projectBuilderUpgradeSettlement({proof,expected:f.expected,now:new Date(end*1000)})).toThrow();expect(()=>projectBuilderUpgradeSettlement({proof:{...proof,amountMinor:999},expected:f.expected,now:new Date(at*1000)})).toThrow();});
});

function liveUpgrade(){
 const f=fixture();f.input.secretKey="sk_live_fixture";
 for(const row of [f.invoice,...f.lines.data,f.payment,f.charge,f.intent,f.sub,f.item.price])row.livemode=true;
 return f;
}
it("verifies a live paid upgrade using the same strict settlement",async()=>{
 const f=liveUpgrade(),proof=await verifyBuilderUpgradeInvoiceEvidence(f.input);
 expect(projectBuilderUpgradeSettlement({proof,expected:f.expected,now:new Date(at*1000)}).additionalCreditUnits).toBe(750000n);
});
it.each(["invoice","line","payment","charge","intent","subscription","price"] as const)("rejects mixed mode live upgrade %s",async field=>{
 const f=liveUpgrade();const rows={invoice:f.invoice,line:f.lines.data[0]!,payment:f.payment,charge:f.charge,intent:f.intent,subscription:f.sub,price:f.item.price};rows[field].livemode=false;
 await expect(verifyBuilderUpgradeInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
});

function recoveryFixture(live=false){
 const f=live?liveUpgrade():fixture();
 f.invoice.status="open";f.invoice.amount_paid=0;f.invoice.amount_remaining=1000;
 f.item.price.id=f.expected.current.priceId;f.item.price.unit_amount=f.expected.current.unitAmountMinor;
 const pending={expires_at:at+3600,subscription_items:[{id:f.item.id,quantity:1,price:{id:f.expected.target.priceId}}]};
 const sub={...f.sub,latest_invoice:f.invoice.id,pending_update:pending};
 const invoice={...f.invoice,hosted_invoice_url:"https://invoice.stripe.com/i/acct_fixture/invoice_fixture?s=ap"};
 const reader={retrieveInvoice:async()=>invoice,listInvoiceLines:async()=>f.lines};
 const recovery={...f.input,reader,subscription:sub,now:new Date((at+1)*1000)};
 return {...f,recovery,invoice,sub,pending};
}
type RecoveryFixture=ReturnType<typeof recoveryFixture>;
describe("owner-bound pending upgrade recovery (never a payment proof)",()=>{
 it.each([false,true])("recovers the same unpaid invoice without any mutation (live=%s)",async live=>{
  const f=recoveryFixture(live);
  const first=await verifyBuilderPendingUpgradeRecovery(f.recovery);
  expect(first).toEqual({kind:"pending_payment",current:"basic",target:"intermediate",amountMinor:1000,currency:"usd",expiresAt:new Date((at+3600)*1000).toISOString(),paymentUrl:f.invoice.hosted_invoice_url});
  expect(await verifyBuilderPendingUpgradeRecovery(f.recovery)).toEqual(first);
  await expect(verifyBuilderUpgradeInvoiceEvidence({...f.input,reader:{...f.input.reader,...f.recovery.reader}})).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
 });
 const invalid:[string,(f:RecoveryFixture)=>void][]=[
  ["foreign invoice customer",f=>{f.invoice.customer="cus_other";}],
  ["foreign subscription customer",f=>{f.sub.customer="cus_other";}],
  ["foreign owner",f=>{f.sub.metadata.userId="user_other";}],
  ["foreign subscription",f=>{f.invoice.parent.subscription_details.subscription="sub_other";}],
  ["different latest invoice",f=>{f.sub.latest_invoice="in_other";}],
  ["different pending target",f=>{f.pending.subscription_items[0]!.price.id="price_other";}],
  ["different pending item",f=>{f.pending.subscription_items[0]!.id="si_other";}],
  ["extra pending item",f=>{f.pending.subscription_items.push({...f.pending.subscription_items[0]!});}],
  ["expired update",f=>{f.pending.expires_at=at;}],
  ["expired period",f=>{f.recovery.now=new Date(end*1000);}],
  ["partial payment",f=>{f.invoice.amount_paid=1;f.invoice.amount_remaining=999;}],
  ["paid invoice",f=>{f.invoice.status="paid";f.invoice.amount_paid=1000;f.invoice.amount_remaining=0;}],
  ["void invoice",f=>{f.invoice.status="void";}],
  ["wrong amount",f=>{f.invoice.amount_due=999;}],
  ["wrong original credit",f=>{f.lines.data[0]!.parent.subscription_item_details.proration_details.credited_items.invoice="in_other";}],
  ["extra line",f=>{f.lines.data.push(f.lines.data[1]!);}],
  ["foreign environment",f=>{f.invoice.livemode=true;}],
  ["schedule attached",f=>{f.sub.schedule="sub_sched_other";}],
  ["cancellation",f=>{f.sub.cancel_at_period_end=true;}],
  ["unsafe payment URL",f=>{f.invoice.hosted_invoice_url="https://invoice.stripe.com.evil.invalid/i/fixture";}],
 ];
 it.each(invalid)("rejects %s",async(_name,mutate)=>{const f=recoveryFixture();mutate(f);await expect(verifyBuilderPendingUpgradeRecovery(f.recovery)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");});
 it("fails closed on provider read failure",async()=>{const f=recoveryFixture();const reader={...f.recovery.reader,retrieveInvoice:async()=>{throw Error("provider unavailable");}};await expect(verifyBuilderPendingUpgradeRecovery({...f.recovery,reader})).rejects.toThrow("provider unavailable");});
});
