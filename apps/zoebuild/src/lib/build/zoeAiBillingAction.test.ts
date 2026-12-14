import {describe,expect,it} from "vitest";
import {AI_PLAN_ACCESS_MESSAGE,AI_IMAGE_PLAN_MESSAGE,AI_VIDEO_PLAN_MESSAGE,AI_CREDIT_SHORTAGE_MESSAGE,AI_VIDEO_CREDIT_SHORTAGE_MESSAGE,AI_REPAIR_CREDIT_SHORTAGE_MESSAGE,aiCreditShortageMessage,zoeCreditShortageBillingAction,AI_EDIT_ACCESS_MESSAGE, AI_INTENT_BILLING_MESSAGE, AI_EDIT_BILLING_MESSAGE, AI_ANSWER_BILLING_MESSAGE, zoeAiBillingAction, zoeBillingUrl} from "./zoeAiBillingAction";
describe("AI billing navigation only",()=>{
  it("routes entitlement denial to access, not credit purchases",()=>{
    expect(zoeAiBillingAction("assistant",AI_EDIT_ACCESS_MESSAGE,"en")).toMatchObject({label:"Manage AI access",href:"/en/billing#subscription-plans"});
  });
  it("links confirmed plan denials to Billing, not credit checkout",()=>{
    for(const message of [AI_PLAN_ACCESS_MESSAGE,AI_IMAGE_PLAN_MESSAGE,AI_VIDEO_PLAN_MESSAGE]){
      expect(zoeAiBillingAction("assistant",message,"fr")).toMatchObject({label:"View plans",href:"/fr/billing"});
      expect(zoeAiBillingAction("user",message,"fr")).toBeNull();
    }
  });
  it("recognizes the historical saved denial",()=>{
    expect(zoeAiBillingAction("assistant","AI editing permission is not active for this account. Open ZoeBuild Billing → AI credit balance to check your feature grant. No project source was changed.","fr")?.href).toBe("/fr/billing#subscription-plans");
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

describe("insufficient-credit navigation",()=>{
  it("uses identical localized actions for the composer and restored worker replies",()=>{
    for(const locale of ["en","fr","ht"]){
      for(const text of [AI_CREDIT_SHORTAGE_MESSAGE,aiCreditShortageMessage(1),aiCreditShortageMessage(14),AI_VIDEO_CREDIT_SHORTAGE_MESSAGE,AI_REPAIR_CREDIT_SHORTAGE_MESSAGE]){
        expect(zoeAiBillingAction("assistant",text,locale)).toEqual(zoeCreditShortageBillingAction(locale));
        expect(zoeAiBillingAction("assistant",text,locale)).toMatchObject({label:"Add credits",href:`/${locale}/billing#zoebuild-credit-buy-heading`,secondary:{label:"Billing",href:`/${locale}/billing`}});
      }
    }
  });
  it("keeps historical shortage notices navigable without changing stored history",()=>{
    for(const text of ["Insufficient AI credits. Earlier completed steps may have consumed credits. No verified source was saved.","Insufficient AI credits. 14 generated file(s) are preserved in a private working checkpoint. The last verified source is unchanged.","Insufficient AI credits for this request."]){
      expect(zoeAiBillingAction("assistant",text,"en")?.label).toBe("Add credits");
    }
  });
  it("distinguishes no-file and retained-file cases without promising a refund",()=>{
    expect(aiCreditShortageMessage(0)).toContain("Any saved work is preserved");
    expect(aiCreditShortageMessage(1)).toContain("1 generated file is preserved");
    expect(aiCreditShortageMessage(14)).toContain("14 generated files are preserved");
    expect(aiCreditShortageMessage(14)).toContain("Earlier completed steps may have used credits");
    expect(aiCreditShortageMessage(NaN)).toBe(AI_CREDIT_SHORTAGE_MESSAGE);
  });
  it("does not turn ambiguous outcomes, storage or arbitrary text into purchase notices",()=>{
    for(const text of ["Insufficient credits",AI_CREDIT_SHORTAGE_MESSAGE+"\n",aiCreditShortageMessage(1).replace("file is","files are"),"AI_METERING_PROVIDER_OUTCOME_UNKNOWN","MEDIA_STORAGE_CAPACITY_REQUIRED","Image generation or preparation is unresolved."]){
      expect(zoeAiBillingAction("assistant",text,"en")).toBeNull();
    }
    expect(zoeAiBillingAction("user",AI_CREDIT_SHORTAGE_MESSAGE,"en")).toBeNull();
    expect(zoeCreditShortageBillingAction("//evil.example").href).toBe("/en/billing#zoebuild-credit-buy-heading");
  });
});
