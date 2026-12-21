import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=readFileSync(new URL("./BuilderCreditTopUpManager.tsx",import.meta.url),"utf8");
const subscriptions=readFileSync(new URL("./BuilderLiveCatalogManager.tsx",import.meta.url),"utf8");
const capability=readFileSync(new URL("./BuilderCapabilityManager.tsx",import.meta.url),"utf8");
describe("Admin catalog presentation and authority",()=>{
 it("keeps the existing endpoint with integer terms and pinned review revision",()=>{
  expect(source).toContain('"/api/admin/builder-credit-topups"');
  expect(source).toContain("expectedRevisionId:data.active?.id??null");
  expect(source).toContain("expectedReviewRevisionId:offers.length?data.review.revision?.id??null:null");
  expect(source).toContain("whole scale={BigInt(data.creditUnitsPerCredit)}");
  expect(source).toContain('action:"publish"');
 });
 it("requires explicit review and catalog confirmation, handles uncertain writes",()=>{
  expect(source).toContain("editable&&dirty&&confirm");
  expect(source).toContain("data.evidenceFields.map");
  expect(source).toContain('action:"confirm-review"');
  expect(source).toContain("expectedMaximumAmountUsdMinor:maximumAmountUsdMinor");
  expect(source).toContain("reviewBlocked");
  expect(source).toContain("publishBlocked");
  expect(source).not.toContain("Actual review record reference");
  expect(source).not.toContain("onChange={e=>changeReview({evidenceRefs:");
  expect(source).toContain("reviewConfirm");
  expect(source).toContain("Publishing a reviewed catalog does not enable live payments.");
  expect(source).toContain("setUncertain(true)");
 });
 it("uses server-derived fee ceilings with automatic Stripe selection",()=>{
  expect(subscriptions).toContain("Paid subscription catalog activation");
  expect(subscriptions).toContain("This does not apply to one-time credit purchases.");
  expect(source).toContain("?view=prices");
  expect(source).toContain("Read from Stripe; checked again on publication");
  expect(source).toContain("creditTopUpEconomics(");
  expect(source).toContain("Calculated from reviewed terms");
  expect(source).not.toContain("Package ${i+1} reviewed fee ceiling");
 });
 it("uses the existing capability publication rather than adding a domain policy",()=>{
  expect(capability).toContain('report.featureRows.map');
  expect(capability).toContain('"/api/admin/builder-capabilities"');
  expect(capability).toContain('availabilityControlled');
  expect(capability).toContain('import "./builderBillingPlans.css"');
  expect(capability).toContain("expectedRevisionId:report.active.id");
 });
});
