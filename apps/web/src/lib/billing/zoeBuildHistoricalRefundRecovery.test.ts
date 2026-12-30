import {beforeEach,describe,expect,it,vi} from "vitest";
const m=vi.hoisted(()=>({receipt:vi.fn(),risk:vi.fn(),wallet:vi.fn(),period:vi.fn(),barrier:vi.fn(),lot:vi.fn(),upgrade:vi.fn(),refund:vi.fn(),charge:vi.fn(),refunds:vi.fn(),freeze:vi.fn(),record:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@/lib/prisma",()=>({prisma:{stripeEvent:{findUnique:m.receipt},aiCreditPaymentRiskEvent:{findUnique:m.risk},aiCreditWallet:{findUnique:m.wallet},platformBuilderPeriodPayment:{findUnique:m.period},platformBuilderPaymentRiskBarrier:{findUnique:m.barrier},aiCreditLot:{findUnique:m.lot},platformBuilderUpgradePayment:{findUnique:m.upgrade}}}));
vi.mock("@/lib/stripe",()=>({getStripe:()=>({refunds:{retrieve:m.refund,list:m.refunds},charges:{retrieve:m.charge}})}));
vi.mock("@zoeskoul/platform-server/ai-credits/ledger",()=>({freezeAiCreditWalletForVerifiedStripeRisk:m.freeze}));
vi.mock("@zoeskoul/platform-server/billing/platformBuilderPaymentRiskBarrier",()=>({recordVerifiedBuilderPaymentRisk:m.record}));
import type Stripe from "stripe";
import {reconcileProcessedBuilderRefund,reconcileHistoricalBuilderRefund} from "./zoeBuildAiCreditStripeRisk.server";
const input={userId:"owner",eventId:"evt_historical"};
const frozenAt=new Date("2026-12-27T06:39:32Z");
const receipt={id:input.eventId,status:"processed",processedAt:frozenAt,objectId:"re_original",type:"refund.updated",livemode:true};
const risk={userId:input.userId,lotId:"original-lot",kind:"refund",providerObjectId:receipt.objectId,paymentIntentId:"pi_original",chargeId:"ch_original"};
const payment={lotId:risk.lotId,lot:{userId:input.userId,kind:"subscription"},chargeId:risk.chargeId,amountMinor:3500n,upgrade:null,upgradeCommand:null};
const charge={id:risk.chargeId,livemode:true,payment_intent:risk.paymentIntentId,paid:true,captured:true,currency:"usd",amount:3500,amount_refunded:3500,disputed:false};
const refund={id:receipt.objectId,charge:risk.chargeId,currency:"usd",status:"succeeded",amount:3500};
beforeEach(()=>{vi.resetAllMocks();m.receipt.mockResolvedValue(receipt);m.risk.mockResolvedValue(risk);m.wallet.mockResolvedValue({riskFrozenAt:frozenAt});m.period.mockResolvedValue(payment);m.barrier.mockResolvedValue({kind:"refund",chargeId:risk.chargeId});m.lot.mockResolvedValue(null);m.upgrade.mockResolvedValue(null);m.refund.mockResolvedValue(refund);m.charge.mockResolvedValue(charge);m.refunds.mockResolvedValue({has_more:false,data:[refund]});m.freeze.mockResolvedValue({kind:"reconciled",created:false});});
describe("historical Builder refund recovery",()=>{
 it("uses the persisted processed receipt and original lot with fresh Stripe evidence",async()=>{
  await expect(reconcileHistoricalBuilderRefund(input)).resolves.toEqual({kind:"reconciled"});
  expect(m.freeze).toHaveBeenCalledWith(expect.objectContaining({stripeEventId:input.eventId,sourceKey:`stripe:zoebuild:pi:${risk.paymentIntentId}`,confirmedFullRefund:true,historicalRefundReplay:{userId:input.userId,lotId:risk.lotId,frozenAt}}));
  expect(m.record).not.toHaveBeenCalled();
 });
 it("refuses missing, unprocessed, mismatched owner or object receipts before provider access",async()=>{
  for(const invalid of [null,{...receipt,status:"processing"},{...receipt,objectId:"re_other"},{...receipt,type:"charge.dispute.created"}]){
   m.receipt.mockResolvedValueOnce(invalid);await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow("BUILDER_REFUND_REPLAY_CONFLICT");
  }
  m.risk.mockResolvedValueOnce({...risk,userId:"other"});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow("BUILDER_REFUND_REPLAY_CONFLICT");
  expect(m.refund).not.toHaveBeenCalled();expect(m.freeze).not.toHaveBeenCalled();
 });
 it("refuses a dependent upgrade or absent risk barrier",async()=>{
  m.period.mockResolvedValueOnce({...payment,upgrade:{lotId:"upgrade"}});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  m.barrier.mockResolvedValueOnce(null);await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  expect(m.refund).not.toHaveBeenCalled();expect(m.freeze).not.toHaveBeenCalled();
 });
 it("refuses changed charge linkage, mode, amount and payment identity without a write",async()=>{
  m.refund.mockResolvedValueOnce({...refund,charge:"ch_other"});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  for(const patch of [{livemode:false},{amount:3600},{payment_intent:"pi_other"}]){
   m.charge.mockResolvedValueOnce({...charge,...patch});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  }
  expect(m.freeze).not.toHaveBeenCalled();expect(m.record).not.toHaveBeenCalled();
 });
 it("does not replay partial, disputed, pending or unavailable refund evidence",async()=>{
  for(const patch of [{amount_refunded:1500},{disputed:true}]){
   m.charge.mockResolvedValueOnce({...charge,...patch});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  }
  m.refunds.mockResolvedValueOnce({has_more:false,data:[{...refund,status:"pending"}]});await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  m.refunds.mockRejectedValueOnce(Error("provider unavailable"));await expect(reconcileHistoricalBuilderRefund(input)).rejects.toThrow();
  expect(m.freeze).not.toHaveBeenCalled();expect(m.record).not.toHaveBeenCalled();
 });
 it("does not re-freeze an unrestricted wallet and reports unresolved holds",async()=>{
  m.wallet.mockResolvedValueOnce({riskFrozenAt:null});await expect(reconcileHistoricalBuilderRefund(input)).resolves.toEqual({kind:"not_restricted"});
  expect(m.refund).not.toHaveBeenCalled();expect(m.freeze).not.toHaveBeenCalled();
  m.freeze.mockResolvedValueOnce({kind:"frozen",created:false});await expect(reconcileHistoricalBuilderRefund(input)).resolves.toEqual({kind:"frozen"});
 });
});

describe("processed verified refund redelivery",()=>{
 const event={id:input.eventId,type:"refund.updated",livemode:true} as Stripe.Event;
 it("reuses the exact existing refund recovery, not a new payment or receipt",async()=>{
  await reconcileProcessedBuilderRefund(event);
  expect(m.freeze).toHaveBeenCalledOnce();expect(m.record).not.toHaveBeenCalled();
 });
 it("does not sweep unrelated, unowned or unrestricted payments",async()=>{
  await reconcileProcessedBuilderRefund({...event,type:"invoice.paid"} as Stripe.Event);
  expect(m.risk).not.toHaveBeenCalled();
  m.risk.mockResolvedValueOnce(null);await reconcileProcessedBuilderRefund(event);
  m.wallet.mockResolvedValueOnce({riskFrozenAt:null});await reconcileProcessedBuilderRefund(event);
  expect(m.freeze).not.toHaveBeenCalled();
 });
 it("retains partial refund restrictions and surfaces temporary provider failures",async()=>{
  m.charge.mockResolvedValueOnce({...charge,amount_refunded:1500});await reconcileProcessedBuilderRefund(event);
  expect(m.freeze).not.toHaveBeenCalled();
  m.charge.mockRejectedValueOnce(Error("temporary"));await expect(reconcileProcessedBuilderRefund(event)).rejects.toThrow("temporary");
 });
});
