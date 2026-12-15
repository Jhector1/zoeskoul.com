import {describe,expect,it} from "vitest";
import {formatCustomerCredits,formatPackCreditValue,customerUsageUnits,customerPlanAccess} from "./customerCreditDisplay";
describe("V12J.28E exact customer-facing credit display",()=>{
 it("shows customer credits, not a misleading raw ledger unit balance",()=>{
  expect(formatCustomerCredits("500000","en-US")).toBe("500");
  expect(formatCustomerCredits("1725000","en-US")).toBe("1,725");
  expect(formatCustomerCredits("0","en-US")).toBe("0");
 });
 it("does not silently round or discard a fraction of a credit",()=>{
  expect(formatCustomerCredits("1","en-US")).toBe("0.001");
  expect(formatCustomerCredits("500501","en-US")).toBe("500.501");
  expect(formatCustomerCredits("-1250","en-US")).toBe("-1.25");
 });
 it("localizes the fractional decimal separator",()=>{
  expect(formatCustomerCredits("1250","fr-FR")).toBe("1,25");
 });
 it("never mislabels a non-divisible fixed Stripe pack as whole credits",()=>{
  expect(formatPackCreditValue("500000","en-US")).toBe("500 credits");
  expect(formatPackCreditValue("500001","en-US")).toBe("500,001 ledger units");
  expect(formatPackCreditValue("bad","en-US")).toBe("Unavailable");
 });
});

describe("customer credit usage and plan access",()=>{
 it("shows the settled charge even when the available balance delta is zero",()=>{
  const row={kind:"consume",availableDeltaUnits:"0",reservedDeltaUnits:"-399",consumedDeltaUnits:"399"};
  expect(formatCustomerCredits(customerUsageUnits(row)!,"en-US")).toBe("-0.399");
 });
 it("never presents holds, releases, empty or malformed charges as consumption",()=>{
  for(const row of [{kind:"reserve",consumedDeltaUnits:"400"},{kind:"release",consumedDeltaUnits:"400"},{kind:"consume",consumedDeltaUnits:"0"},{kind:"consume",consumedDeltaUnits:"-1"},{kind:"consume",consumedDeltaUnits:"bad"},{kind:"consume"}])expect(customerUsageUnits(row)).toBeNull();
 });
 it("uses independent Free eligibility without fabricating paid grants",()=>{
  const aiAccess={canGenerateWithAi:false,canEditWithAi:false};
  expect(customerPlanAccess({aiAccess,freeTextAccess:{chat:true,website:true,edit:false}})).toEqual({generate:true,edit:false});
  expect(customerPlanAccess({aiAccess,freeTextAccess:{chat:true,website:false,edit:true}})).toEqual({generate:false,edit:true});
  expect(customerPlanAccess({aiAccess,freeTextAccess:{chat:true,website:false,edit:false}})).toEqual({generate:false,edit:false});
 });
 it("preserves independent paid plan permissions and rejects absent eligibility",()=>{
  expect(customerPlanAccess({aiAccess:{canGenerateWithAi:true,canEditWithAi:false}})).toEqual({generate:true,edit:false});
  expect(customerPlanAccess({aiAccess:{canGenerateWithAi:false,canEditWithAi:true},freeTextAccess:null})).toEqual({generate:false,edit:true});
 });
});
