import { CommerceInvariantError } from "./commerce-invariants";
import {
  assertProviderPaymentMatchesCheckout,
  assertProviderEnforcedSessionExpiry,
  HOSTED_INTERACTION_LIFECYCLE,
} from "./provider-payment-contract";

const persisted = {
  id:"attempt_001",organizationId:"organization_001",storeId:"store_001",
  orderId:"order_001",connectionId:"connection_001",
  providerSessionId:"cs_test_123456",
  connection:{id:"connection_001",organizationId:"organization_001",
    provider:"stripe",accountRef:"acct_1234567"},
  order:{id:"order_001",organizationId:"organization_001",storeId:"store_001",
    totalMinor:1299,currency:"USD"},
};
const paid = {provider:"stripe" as const,providerAccount:"acct_1234567",
  providerPaymentId:"pi_1234567",sessionId:"cs_test_123456",
  attemptId:"attempt_001",orderId:"order_001",amountMinor:1299,currency:"USD"};

function rejectMatch(a:unknown,e:unknown) {
  expect(() => assertProviderPaymentMatchesCheckout(a as typeof persisted,e as typeof paid))
    .toThrow(new CommerceInvariantError("PAYMENT_MERCHANT_MISMATCH",
      "Payment does not match checkout merchant, amount or order"));
}

test("shared matcher accepts an independently verified Stripe payment identity",()=>{
  expect(() => assertProviderPaymentMatchesCheckout(persisted,paid)).not.toThrow();
});

test("provider comparison recognizes stored uppercase provider but never switches provider",()=>{
  expect(() => assertProviderPaymentMatchesCheckout({
    ...persisted,connection:{...persisted.connection,provider:"STRIPE"},
  },paid)).not.toThrow();
  rejectMatch(persisted,{...paid,provider:"square"});
  rejectMatch(persisted,{...paid,provider:"paypal"});
});

test("shared matcher refuses other tenant/store, connection, order and session",()=>{
  rejectMatch({...persisted,organizationId:"organization_002"},paid);
  rejectMatch({...persisted,storeId:"store_002"},paid);
  rejectMatch({...persisted,connection:{...persisted.connection,organizationId:"organization_002"}},paid);
  rejectMatch({...persisted,connection:{...persisted.connection,id:"connection_002"}},paid);
  rejectMatch({...persisted,order:{...persisted.order,storeId:"store_002"}},paid);
  rejectMatch({...persisted,providerSessionId:"cs_test_other"},paid);
  rejectMatch(persisted,{...paid,attemptId:"attempt_other"});
  rejectMatch(persisted,{...paid,orderId:"order_other"});
  rejectMatch(persisted,{...paid,providerAccount:"acct_other"});
  rejectMatch(persisted,{...paid,sessionId:"cs_test_other"});
});

test("shared matcher fails closed for amount, currency and payment ID changes",()=>{
  for(const bad of [
    {...paid,amountMinor:1300},
    {...paid,amountMinor:0},
    {...paid,amountMinor:1.5},
    {...paid,amountMinor:2147483648},
    {...paid,currency:"EUR"},
    {...paid,currency:"usd"},
    {...paid,providerPaymentId:""},
    {...paid,providerPaymentId:"  "},
    {...paid,providerAccount:""},
  ]) rejectMatch(persisted,bad);
});

test("recovery tenant identity cannot be spoofed or omitted silently",()=>{
  const recovered={...paid,organizationId:"organization_001",
    storeId:"store_001",connectionId:"connection_001"};
  expect(() => assertProviderPaymentMatchesCheckout(persisted,recovered)).not.toThrow();
  rejectMatch(persisted,{...recovered,organizationId:"organization_002"});
  rejectMatch(persisted,{...recovered,storeId:"store_002"});
  rejectMatch(persisted,{...recovered,connectionId:"connection_002"});
});

test("no supported payment interaction can invent an expiry for Square hosted links",()=>{
  expect(HOSTED_INTERACTION_LIFECYCLE.stripe.providerExpiryEnforced).toBe(true);
  expect(HOSTED_INTERACTION_LIFECYCLE.square.providerExpiryEnforced).toBe(false);
  const now=new Date("2026-11-12T16:00:00.000Z");
  const expiry=new Date("2026-11-12T16:35:00.000Z");
  const hold=new Date("2026-11-12T16:45:00.000Z");
  const args={expiresAt:expiry,stockHoldExpiresAt:hold,now};
  expect(() => assertProviderEnforcedSessionExpiry({provider:"stripe",...args})).not.toThrow();
  for(const provider of ["square","paypal","STRIPE",""]){
    expect(() => assertProviderEnforcedSessionExpiry({provider,...args}))
      .toThrow("receipt does not match");
  }
  for(const invalid of [
    {...args,expiresAt:now},
    {...args,expiresAt:new Date("2026-11-12T17:00:00.000Z")},
    {...args,expiresAt:new Date("invalid")},
    {...args,stockHoldExpiresAt:new Date("invalid")},
    {...args,now:new Date("invalid")},
  ]) {
    expect(() => assertProviderEnforcedSessionExpiry({provider:"stripe",...invalid}))
      .toThrow("receipt does not match");
  }
});
