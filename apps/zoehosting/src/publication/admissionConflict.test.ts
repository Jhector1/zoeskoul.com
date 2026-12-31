import {it,expect} from "vitest";
import {admissionConflict} from "./admissionConflict";
it("recognizes a confirmed transaction abort from the raw publication gate",()=>{
 for(const meta of [{code:"40001"},{driverAdapterError:{cause:{originalCode:"40001"}}}])
  expect(admissionConflict({code:"P2010",meta})).toBe(true);
});
it("never retries a message, a lost acknowledgement or an arbitrary raw query error",()=>{
 for(const error of [new Error("40001"),{code:"P2010"},{code:"P2010",meta:{code:"08007"}},
   {code:"P2010",meta:{code:"42501"}},{code:"P2028"},null])
  expect(admissionConflict(error)).toBe(false);
});
