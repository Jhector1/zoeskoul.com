import {describe,it,expect,vi} from "vitest";
import {verifyBuilderInvoiceEvidence} from "./platformBuilderInvoiceEvidence";
const start=1795996800,end=start+30*86400;
function fixture() {
  const mode={livemode:false};
  const invoice={...mode,object:"invoice",id:"in_1",status:"paid",collection_method:"charge_automatically",billing_reason:"subscription_cycle",amount_due:1500,amount_paid:1500,amount_remaining:0,total:1500,currency:"usd",customer:"cus_1",parent:{type:"subscription_details",subscription_details:{subscription:"sub_1"}}};
  const line={...mode,object:"line_item",amount:1500,currency:"usd",quantity:1,parent:{type:"subscription_item_details",subscription_item_details:{proration:false,subscription:"sub_1",subscription_item:"si_1"}},pricing:{type:"price_details",price_details:{price:"price_1",product:"prod_1"}},period:{start,end}};
  const payment={...mode,object:"invoice_payment",id:"inpay_1",invoice:"in_1",status:"paid",amount_paid:1500,amount_requested:1500,currency:"usd",payment:{type:"payment_intent",payment_intent:"pi_1"}};
  const item={id:"si_1",quantity:1,current_period_start:start,current_period_end:end,price:{...mode,id:"price_1",product:"prod_1",currency:"usd",unit_amount:1500,recurring:{interval:"month",interval_count:1}}};
  const sub={...mode,object:"subscription",id:"sub_1",status:"active",customer:"cus_1",metadata:{billingProduct:"builder_ai"},items:{has_more:false,data:[item]}};
  const charge={...mode,object:"charge",id:"ch_1",payment_intent:"pi_1",customer:"cus_1",currency:"usd",amount:1500,amount_captured:1500,status:"succeeded",paid:true,captured:true,refunded:false,disputed:false,amount_refunded:0};
  const intent={...mode,object:"payment_intent",id:"pi_1",customer:"cus_1",status:"succeeded",currency:"usd",amount:1500,amount_received:1500,latest_charge:charge};
  const lines={has_more:false,data:[line]}, payments={has_more:false,data:[payment]};
  const reader={retrieveInvoice:vi.fn(async()=>invoice),listInvoiceLines:vi.fn(async()=>lines),listInvoicePayments:vi.fn(async()=>payments),retrieveSubscription:vi.fn(async()=>sub),retrievePaymentIntent:vi.fn(async()=>intent)};
  const input={invoiceId:"in_1",secretKey:"sk_test_fixture",catalog:[{product:"builder_ai" as const,tier:"subscription" as const,priceId:"price_1"}],builderProductIds:new Set(["prod_1"]),reader};
  return {input,invoice,line,payment,item,sub,charge,intent,lines,payments,reader};
}
type Fixture=ReturnType<typeof fixture>;
describe("Builder paid invoice evidence",()=>{
  it("joins current invoice, item, payment and charge identities",async()=>{
    const f=fixture();const proof=await verifyBuilderInvoiceEvidence(f.input);
    expect(proof).toMatchObject({invoicePaymentId:"inpay_1",paymentIntentId:"pi_1",chargeId:"ch_1",evidence:{invoiceId:"in_1",customerId:"cus_1",subscriptionId:"sub_1",priceId:"price_1",amountPaidMinor:1500,periodStart:new Date(start*1000),periodEnd:new Date(end*1000)}});
    expect(f.reader.retrieveInvoice).toHaveBeenCalledWith("in_1");expect(f.reader.retrievePaymentIntent).toHaveBeenCalledWith("pi_1");
  });
  const invalid: [string,(f:Fixture)=>void][]=[
    ["unpaid",f=>{f.invoice.status="open";}],
    ["wrong environment",f=>{f.payment.livemode=true;}],
    ["out of band",f=>{f.payment.payment.type="payment_record";}],
    ["partial",f=>{f.payment.amount_paid=100;}],
    ["extra line",f=>{f.lines.has_more=true;}],
    ["extra payment",f=>{f.payments.data.push({...f.payment});}],
    ["proration",f=>{f.line.parent.subscription_item_details.proration=true;}],
    ["different owner",f=>{f.sub.customer="cus_other";}],
    ["wrong period",f=>{f.item.current_period_end+=60;}],
    ["wrong product",f=>{f.item.price.product="prod_other";}],
    ["unregistered product",f=>{f.input.builderProductIds.clear();}],
    ["non-Builder subscription",f=>{f.sub.metadata.billingProduct="learning";}],
    ["wrong payment identity",f=>{f.intent.id="pi_other";}],
    ["refund",f=>{f.charge.amount_refunded=1;}],
    ["dispute",f=>{f.charge.disputed=true;}],
    ["uncaptured",f=>{f.charge.captured=false;}],
    ["partially captured",f=>{f.charge.amount_captured=1000;}],
    ["discount",f=>{f.item.price.unit_amount=2000;}],
    ["stale subscription",f=>{f.sub.status="canceled";}],
    ["invalid configuration",f=>{f.input.secretKey="";}],
  ];
  it.each(invalid)("rejects %s",async(_name,mutate)=>{const f=fixture();mutate(f);await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");});
  it("does not swallow a provider read failure",async()=>{const f=fixture();f.reader.retrieveInvoice.mockRejectedValueOnce(Error("provider unavailable"));await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("provider unavailable");});
});

function liveFixture(){
  const f=fixture();f.input.secretKey="sk_live_fixture";
  for(const row of [f.invoice,f.line,f.payment,f.item.price,f.sub,f.charge,f.intent])row.livemode=true;
  return f;
}
describe("Live monthly payment proof",()=>{
  it("uses the same independent invoice, payment and charge verifier in live mode",async()=>{
    const f=liveFixture();expect(await verifyBuilderInvoiceEvidence(f.input)).toMatchObject({invoicePaymentId:"inpay_1",paymentIntentId:"pi_1",chargeId:"ch_1",evidence:{invoiceId:"in_1",priceId:"price_1",amountPaidMinor:1500}});
  });
  it.each(["invoice","line","payment","sub","charge","intent"] as const)("rejects mixed live/test %s",async field=>{
    const f=liveFixture();f[field].livemode=false;
    await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
  });
  it("rejects live proration and refunded or disputed charges",async()=>{
    const f=liveFixture();f.invoice.billing_reason="subscription_update";
    await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
    f.invoice.billing_reason="subscription_cycle";f.charge.disputed=true;
    await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
    f.charge.disputed=false;f.charge.refunded=true;
    await expect(verifyBuilderInvoiceEvidence(f.input)).rejects.toThrow("BUILDER_INVOICE_EVIDENCE_INVALID");
  });
});
