import {readFileSync} from "node:fs";
import {describe,expect,it} from "vitest";
const source=readFileSync(new URL("./BuilderCreditTopUpManager.tsx",import.meta.url),"utf8");
const capability=readFileSync(new URL("./BuilderCapabilityManager.tsx",import.meta.url),"utf8");
describe("Admin catalog presentation and authority",()=>{
 it("keeps the existing catalog endpoint and integer API contract",()=>{
  expect(source).toContain('"/api/admin/builder-credit-topups"');
  expect(source).toContain("expectedRevisionId:data.active?.id??null");
  expect(source).toContain("conversionVersionId:data.conversionVersionId,packs");
  expect(source).toContain("scale={USD_CENTS}");
  expect(source).toContain("scale={USD_NANODOLLARS}");
  expect(source).toContain("whole scale={BigInt(data.creditUnitsPerCredit)}");
 });
 it("requires explicit publication and does not claim to enable funding",()=>{
  expect(source).toContain("!editable||!dirty||!confirm");
  expect(source).toContain("data.evidenceFields.map");
  expect(source).toContain("Publishing a reviewed catalog does not enable live payments.");
  expect(source).toContain("setUncertain(true)");
 });
 it("uses the existing capability publication rather than adding a domain policy",()=>{
  expect(capability).toContain('f==="custom_domain"');
  expect(capability).toContain('import "./builderBillingPlans.css"');
  expect(capability).toContain("expectedRevisionId:report.active.id");
 });
});
