import {describe,it,expect} from "vitest";
import {originalMediaByteLengthFromDatabase as fromDb,originalMediaByteLengthToDatabase as toDb} from "./prismaBuildMediaCatalogCore";
describe("original media exact database byte length",()=>{
 it("round trips beyond PostgreSQL int and JSON safely",()=>{
  for(const bytes of [1,2147483647,2147483648,100*1024**3,5*1024**4,Number.MAX_SAFE_INTEGER]){
   expect(toDb(bytes)).toBe(BigInt(bytes));expect(fromDb(toDb(bytes))).toBe(bytes);
   expect(JSON.stringify({byteLength:fromDb(toDb(bytes))})).toBe(JSON.stringify({byteLength:bytes}));
  }
 });
 it("rejects fractional, nonpositive or unsafe byte lengths instead of truncating",()=>{
  for(const bytes of [0,-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])expect(()=>toDb(bytes)).toThrow("BUILD_MEDIA_SIZE_INVALID");
  for(const bytes of [0n,-1n,BigInt(Number.MAX_SAFE_INTEGER)+1n])expect(()=>fromDb(bytes)).toThrow("BUILD_MEDIA_SIZE_INVALID");
 });
});
