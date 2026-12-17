import {describe,it,expect} from "vitest";
import {creditTopUpEconomics} from "./creditTopUpEconomics";
const conversion={creditValueUsdNano:"10000000",markupNumerator:"2",markupDenominator:"1",minimumRequiredMarginUsdNano:"250000000"};
describe("exact commercial display",()=>{
 it("uses server conversion and matches the owner-reviewed illustrative economics",()=>{expect(creditTopUpEconomics(500,"500000","750000000","1000",conversion)).toEqual({liability:2500000000n,contribution:1750000000n,minimum:250000000n,covered:true});});
 it("does not guess missing fees or conversion, and detects insufficient coverage",()=>{expect(creditTopUpEconomics(500,"500000","","1000",conversion)).toBeNull();expect(creditTopUpEconomics(500,"500000","1","1000",undefined)).toBeNull();expect(creditTopUpEconomics(500,"1000000","750000000","1000",conversion)?.covered).toBe(false);});
 it("rounds cost upward and rejects fractional wallet credits",()=>{expect(creditTopUpEconomics(500,"1000","1","1000",{...conversion,creditValueUsdNano:"1",markupNumerator:"3"})?.liability).toBe(1n);expect(creditTopUpEconomics(500,"1001","1","1000",conversion)).toBeNull();});
});
