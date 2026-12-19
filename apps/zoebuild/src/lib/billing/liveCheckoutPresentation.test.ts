import {describe,it,expect,vi} from "vitest";
import {readLiveCheckoutPresentation} from "./liveCheckoutPresentation";
import {readFileSync} from "node:fs";
describe("live billing presentation readiness",()=>{
  it.each(["AI_BILLING_EVIDENCE_STALE","AI_BILLING_OPERATIONS_REVIEW_STALE","AI_BILLING_PROVIDER_KEY_MISSING","unexpected secret diagnostic"])("hides every offer without hiding catalog on %s",async code=>{
    const offers=vi.fn(async()=>[{key:"basic"}]);
    const result=await readLiveCheckoutPresentation(()=>{throw Error(code)},offers);
    expect(result).toEqual({checkoutAvailability:"temporarily_unavailable",freeCheckoutOffers:[]});
    expect(offers).not.toHaveBeenCalled();
  });
  it("uses the existing account-scoped offer projection only when ready",async()=>{
    const offers=vi.fn(async()=>[{key:"basic"}]);
    expect(await readLiveCheckoutPresentation(()=>{},offers)).toEqual({checkoutAvailability:"ready",freeCheckoutOffers:[{key:"basic"}]});
    expect(offers).toHaveBeenCalledOnce();
  });
  it("does not misclassify other failures as AI review unavailability",async()=>{
    await expect(readLiveCheckoutPresentation(()=>{},async()=>{throw Error("provider unavailable")})).rejects.toThrow("provider unavailable");
  });
  it("retains the strict gate for checkout and plan-change mutations",()=>{
    const source=readFileSync(new URL("./platformStripeProvider.ts",import.meta.url),"utf8");
    expect(source).toContain("assertLiveBuilderCatalog({revisionId,plans,bindings,prices})");
    expect(source).toContain("async function readLiveBuilderCheckoutCatalog() {\n  assertZoeProductionBillingReady(PROJECT_TEXT_CANDIDATE);\n  return readLiveBuilderCatalog();");
    expect(source).toContain("const liveCatalog=live?await readLiveBuilderCheckoutCatalog():null");
    expect(source).toContain("const live=await readLiveBuilderCheckoutCatalog();\n    const binding=");
    expect(source).toContain("export async function readBuilderLiveBillingPlans(userId:string,canChoose:boolean){\n  const live=await readLiveBuilderCatalog();");
  });
});
