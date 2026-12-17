import {describe,expect,it} from "vitest";
import {formatDisplayUnits,parseDisplayUnits,USD_CENTS,USD_NANODOLLARS,GIB_BYTES} from "./billingDisplayUnits";
describe("exact billing display units",()=>{
 it("converts dollars to cents without floating point rounding",()=>{
  expect(parseDisplayUnits("5.00",USD_CENTS,500n,50000n)).toBe("500");
  expect(parseDisplayUnits("15.99",USD_CENTS)).toBe("1599");
  expect(formatDisplayUnits("1599",USD_CENTS)).toBe("15.99");
  expect(parseDisplayUnits("4.99",USD_CENTS,500n,50000n)).toBe("");
  expect(parseDisplayUnits("500.01",USD_CENTS,500n,50000n)).toBe("");
  expect(parseDisplayUnits("5.001",USD_CENTS)).toBe("");
 });
 it("preserves exact fee ceiling nanodollars",()=>{
  expect(parseDisplayUnits("0.75",USD_NANODOLLARS)).toBe("750000000");
  expect(formatDisplayUnits("1",USD_NANODOLLARS)).toBe("0.000000001");
  expect(parseDisplayUnits("0.0000000001",USD_NANODOLLARS)).toBe("");
 });
 it("preserves storage bytes exactly including non-GiB allowances",()=>{
  expect(parseDisplayUnits("10",GIB_BYTES)).toBe("10737418240");
  expect(formatDisplayUnits("10737418240",GIB_BYTES)).toBe("10");
  expect(parseDisplayUnits("1.5",GIB_BYTES)).toBe("1610612736");
  expect(parseDisplayUnits(formatDisplayUnits("1",GIB_BYTES),GIB_BYTES)).toBe("1");
  expect(parseDisplayUnits(formatDisplayUnits("9223372036854775807",GIB_BYTES),GIB_BYTES)).toBe("9223372036854775807");
  expect(parseDisplayUnits("0.1",GIB_BYTES)).toBe("");
 });
 it("rejects invalid, negative, zero and overflowing units",()=>{
  for(const invalid of ["","-5","1e3","1,000","5.","NaN","Infinity","0","9223372036854775808"]){expect(parseDisplayUnits(invalid,1n)).toBe("");}
 });
});
