import {describe,it,expect,vi} from "vitest";
import {readLiveCheckoutPresentation} from "./liveCheckoutPresentation";
import {readFileSync} from "node:fs";
describe("live billing presentation readiness",()=>{
  it("preserves catalog presentation while account offers are paused",async()=>{
    expect(await readLiveCheckoutPresentation(async()=>{throw Error("private account error")})).toEqual({
      checkoutAvailability:"temporarily_unavailable",freeCheckoutOffers:[]});
  });
  it("uses the existing account-scoped offer projection only when ready",async()=>{
    const offers=vi.fn(async()=>[{key:"basic"}]);
    expect(await readLiveCheckoutPresentation(offers)).toEqual({checkoutAvailability:"ready",freeCheckoutOffers:[{key:"basic"}]});
    expect(offers).toHaveBeenCalledOnce();
  });
  it("requires the live catalog for checkout and changes independently of AI approval",()=>{
    const source=readFileSync(new URL("../../../../payment/canonical/zoebuild/operations/platformStripeProvider.ts",import.meta.url),"utf8");
    expect(source).toContain("assertLiveBuilderCatalog({revisionId,plans,bindings,prices})");
    expect(source).not.toContain("assertZoeProductionBillingReady");
    expect(source).toContain("async function readLiveBuilderCheckoutCatalog() {\n  return readLiveBuilderCatalog();");
    expect(source).toContain("const liveCatalog=live?await readLiveBuilderCheckoutCatalog():null");
    expect(source).toContain("const live=await readLiveBuilderCheckoutCatalog();\n    const binding=");
    expect(source).toContain("export async function readBuilderLiveBillingPlans(userId:string,canChoose:boolean){\n  const live=await readLiveBuilderCatalog();");
  });
});
