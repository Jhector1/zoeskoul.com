import {assertMonotonicRefundJournal} from "./provider-refund-journal-policy";
import type {RefundJournalEntry, RefundPaymentScope} from "./partial-refund-policy";
const payment: RefundPaymentScope = {organizationId:"org_001",paymentId:"pay_001",provider:"stripe",
  providerAccount:"acct_1234567",providerChargeId:"ch_1234567",currency:"USD",amountMinor:1000};
const one: RefundJournalEntry = {...payment,providerRefundId:"re_1234567",amountMinor:400,status:"PENDING"};
const two: RefundJournalEntry = {...payment,providerRefundId:"re_2345678",amountMinor:600,status:"SUCCEEDED"};
const check=(next:readonly RefundJournalEntry[],old:readonly RefundJournalEntry[]) =>
  assertMonotonicRefundJournal(payment,next,old);

test("new and unchanged provider snapshots are accepted",()=>{
  expect(check([one,two],[])).toMatchObject({succeededMinor:600,pendingMinor:400});
  expect(check([one,two],[one,two])).toMatchObject({succeededMinor:600});
});
test("pending may become succeeded, failed or canceled",()=>{
  for(const status of ["SUCCEEDED","FAILED","CANCELED"] as const){
    expect(()=>check([{...one,status}],[one])).not.toThrow();
  }
});
test("successful provider refunds never regress",()=>{
  expect(()=>check([one],[{...one,status:"SUCCEEDED"}])).toThrow();
});
test("failed/canceled refunds are terminal",()=>{
  expect(()=>check([{...one,status:"SUCCEEDED"}],[{...one,status:"FAILED"}])).toThrow();
  expect(()=>check([{...one,status:"PENDING"}],[{...one,status:"CANCELED"}])).toThrow();
});
test("authoritative snapshot cannot omit a previously persisted refund",()=>{
  expect(()=>check([two],[one])).toThrow();
  expect(()=>check([one],[one,two])).toThrow();
});
test("immutable amount, account, charge, currency and tenant cannot change",()=>{
  for(const row of [
    {...one, amountMinor:401}, {...one, providerAccount:"acct_7654321"},
    {...one,providerChargeId:"ch_other_123"}, {...one,currency:"EUR"},
    {...one,organizationId:"org_other"},
  ]) expect(()=>check([row],[one])).toThrow();
});
test("duplicates and impossible monetary totals fail closed",()=>{
  expect(()=>check([one,one],[])).toThrow();
  expect(()=>check([{...one,amountMinor:900},two],[])).toThrow();
  expect(()=>check([one],[one,one])).toThrow();
});
test("Square normalized snapshots obey identical replay and state rules",()=>{
  const sq:RefundPaymentScope={...payment,provider:"square",providerAccount:"merchant_12345",
    providerChargeId:"square_payment_12345"};
  const a:RefundJournalEntry={...sq,providerRefundId:"square_ref_12345",amountMinor:400,status:"PENDING"};
  const b:RefundJournalEntry={...a,status:"SUCCEEDED"};
  expect(assertMonotonicRefundJournal(sq,[b],[a])).toMatchObject({succeededMinor:400});
  expect(()=>assertMonotonicRefundJournal(sq,[a],[b])).toThrow();
  expect(()=>assertMonotonicRefundJournal(sq,[{...b,providerAccount:"merchant_other"}],[a])).toThrow();
});
