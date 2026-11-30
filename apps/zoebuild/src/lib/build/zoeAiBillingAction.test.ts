import {describe,expect,it} from "vitest";
import {AI_EDIT_ACCESS_MESSAGE, AI_INTENT_BILLING_MESSAGE, AI_EDIT_BILLING_MESSAGE, AI_ANSWER_BILLING_MESSAGE, zoeAiBillingAction, zoeBillingUrl} from "./zoeAiBillingAction";
describe("AI billing navigation only",()=>{
  it("routes entitlement denial to access, not credit purchases",()=>{
    expect(zoeAiBillingAction("assistant",AI_EDIT_ACCESS_MESSAGE,"en")).toMatchObject({label:"Manage AI access",href:"/en/billing#builder-plan-heading"});
  });
  it("recognizes the historical saved denial",()=>{
    expect(zoeAiBillingAction("assistant","AI editing permission is not active for this account. Open ZoeBuild Billing → AI credit balance to check your feature grant. No project source was changed.","fr")?.href).toBe("/fr/billing#builder-plan-heading");
  });
  it("routes setup failures to wallet status, not purchase",()=>{
    for(const text of [AI_INTENT_BILLING_MESSAGE,AI_EDIT_BILLING_MESSAGE,AI_ANSWER_BILLING_MESSAGE])expect(zoeAiBillingAction("assistant",text,"ht")?.href).toBe("/ht/billing#zoebuild-ai-credit-heading");
  });
  it("does not interpret user messages or arbitrary model text as a billing notice",()=>{
    expect(zoeAiBillingAction("user",AI_EDIT_ACCESS_MESSAGE,"en")).toBeNull();
    expect(zoeAiBillingAction("assistant",AI_EDIT_ACCESS_MESSAGE+" extra","en")).toBeNull();
  });
  it("only emits known same-origin localized destinations",()=>{
    expect(zoeBillingUrl("//evil.example","buy")).toBe("/en/billing#zoebuild-credit-buy-heading");
    expect(zoeBillingUrl("fr","billing")).toBe("/fr/billing");
  });
});
