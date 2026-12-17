import {describe, expect, it} from "vitest";
import {projectBuilderBillingPlan, reviewBuilderPackageDrafts, type BuilderPackageDraft} from "./platformBuilderPlans";
const catalog = [{product:"builder_ai" as const, tier:"subscription" as const, priceId:"price_builder"},
  {product:"learning" as const, tier:"monthly" as const, priceId:"price_learn"}];
const provider = {id:"price_builder",active:true,currency:"usd",unit_amount:1900,recurring:{interval:"month",interval_count:1},nickname:"Builder"};
describe("platform Builder billing plan projection",()=>{
 it("renders only an allowed paid Builder price",()=>expect(projectBuilderBillingPlan(catalog,provider)).toMatchObject({priceId:"price_builder",unitAmountMinor:1900,interval:"month"}));
 it("rejects learning prices even if Stripe reports them active",()=>expect(()=>projectBuilderBillingPlan(catalog,{...provider,id:"price_learn"})).toThrow());
 it("rejects inactive, one-time, or broken prices",()=>{
  expect(()=>projectBuilderBillingPlan(catalog,{...provider,active:false})).toThrow();
  expect(()=>projectBuilderBillingPlan(catalog,{...provider,recurring:null})).toThrow();
  expect(()=>projectBuilderBillingPlan(catalog,{...provider,unit_amount:null})).toThrow();
 });
});

const draftKeys = ["basic", "intermediate", "advanced"] as const;
const drafts: readonly BuilderPackageDraft[] = draftKeys.map((key, index) => ({
 key, priceId:`price_${key}`, monthlyCredits:String((index + 1) * 500),
 nativeStorageBytes:String(BigInt(index + 1) * 1073741824n),
}));
const draftCatalog = drafts.map(d => ({product:"builder_ai" as const, tier:"subscription" as const, priceId:d.priceId}));
const verifiedPrices = drafts.map((d, index) => ({...provider, id:d.priceId, unit_amount:(index + 1)*1000}));
const draftInput = {catalog:draftCatalog, verifiedPrices, drafts};
describe("three-package commercial draft review", () => {
 it("projects canonical names, exact ledger units and independent native storage", () => {
  const result = reviewBuilderPackageDrafts({...draftInput, drafts:[...drafts].reverse()});
  expect(result.map(p => p.label)).toEqual(["Basic","Intermediate","Advanced"]);
  expect(result[0]).toMatchObject({monthlyCredits:"500",monthlyCreditUnits:"500000",nativeStorageBytes:"1073741824",state:"draft"});
  expect(result.every(p => p.state === "draft")).toBe(true);
 });
 it("rejects missing or duplicated tiers or prices", () => {
  expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:drafts.slice(0,2)})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:[drafts[0],drafts[0],drafts[2]]})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:[drafts[0],{...drafts[1],priceId:drafts[0].priceId},drafts[2]]})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,verifiedPrices:[...verifiedPrices,verifiedPrices[0]]})).toThrow();
 });
 it("rejects unverified, cross-product, and inactive provider prices", () => {
  expect(() => reviewBuilderPackageDrafts({...draftInput,verifiedPrices:verifiedPrices.slice(1)})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,catalog:[{...draftCatalog[0],product:"learning"},...draftCatalog.slice(1)]})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,verifiedPrices:[{...verifiedPrices[0],active:false},...verifiedPrices.slice(1)]})).toThrow();
 });
 it("requires one paid monthly period per package", () => {
  for (const recurring of [null,{interval:"year",interval_count:1},{interval:"month",interval_count:2}]) {
   expect(() => reviewBuilderPackageDrafts({...draftInput,verifiedPrices:[{...verifiedPrices[0],recurring},...verifiedPrices.slice(1)]})).toThrow();
  }
  expect(() => reviewBuilderPackageDrafts({...draftInput,verifiedPrices:[{...verifiedPrices[0],unit_amount:0},...verifiedPrices.slice(1)]})).toThrow();
 });
 it("requires increasing allowances and refuses imprecise or overflowing quantities", () => {
  for (const change of [{monthlyCredits:"0"},{monthlyCredits:"1.5"},{monthlyCredits:"9223372036854775807"},{nativeStorageBytes:"9223372036854775808"}]) {
   expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:[{...drafts[0],...change},...drafts.slice(1)]})).toThrow();
  }
  expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:[drafts[0],{...drafts[1],monthlyCredits:drafts[0].monthlyCredits},drafts[2]]})).toThrow();
  expect(() => reviewBuilderPackageDrafts({...draftInput,drafts:[drafts[0],{...drafts[1],nativeStorageBytes:drafts[0].nativeStorageBytes},drafts[2]]})).toThrow();
 });
});

import {parseBuilderPackageDrafts} from "./platformBuilderPlans";
describe("catalog input and proposed feature projection",()=>{
 it("accepts only exact draft fields and bounded decimal values",()=>{
  expect(parseBuilderPackageDrafts(drafts)).toEqual(drafts);
  for(const bad of [null,[],[{...drafts[0],state:"active"},...drafts.slice(1)],[{...drafts[0],monthlyCredits:500},...drafts.slice(1)]])
    expect(()=>parseBuilderPackageDrafts(bad)).toThrow();
 });
 it("projects increasing features without activating sales",()=>{
  const result=reviewBuilderPackageDrafts(draftInput);
  expect(result[0].features).not.toContain("video");
  expect(result[1].features).toContain("video");
  expect(result[2].features).toContain("team");
  expect(result.every(p=>p.state==="draft")).toBe(true);
 });
 it("rejects mixed currencies or descending prices",()=>{
  for(const change of [{currency:"eur"},{unit_amount:900}])
    expect(()=>reviewBuilderPackageDrafts({...draftInput,verifiedPrices:[verifiedPrices[0],{...verifiedPrices[1],...change},verifiedPrices[2]]})).toThrow();
 });
});
