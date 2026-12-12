import {describe,it,expect} from "vitest";
import {parseStandalonePrivateApiChecks,standalonePrivateApiPlanSha256} from "./standalonePrivateApiChecks.js";
const check={method:"POST",path:"/api/login",session:"a",bodyJson:'{"test":true}',status:200,expectJson:{keys:["ok"],value:true}};
describe("private standalone API plan",()=>{
 it("normalizes and freezes the exact bounded plan",()=>{
  const a=parseStandalonePrivateApiChecks([check]);expect(Object.isFrozen(a)).toBe(true);expect(Object.isFrozen(a[0]!.expectJson!.keys)).toBe(true);
  expect(standalonePrivateApiPlanSha256([check])).toBe(standalonePrivateApiPlanSha256(a));expect(standalonePrivateApiPlanSha256([{...check,session:"b"}])).not.toBe(standalonePrivateApiPlanSha256(a));
 });
 it("rejects host selection, cookies, traversal, arbitrary headers and unsafe bodies",()=>{
  for(const v of [{...check,path:"http://other.invalid/api/login"},{...check,path:"/api/../login"},{...check,path:"/api/%2fetc"},{...check,headers:{cookie:"secret"}},{...check,method:"GET"},{...check,bodyJson:'[]'},{...check,status:500},{...check,expectJson:{keys:["__proto__"],value:1}},{...check,session:"platform"}])expect(()=>parseStandalonePrivateApiChecks([v])).toThrow("APP_DATABASE_API_PLAN_DENIED");
 });
 it("requires mutation and a precise JSON assertion",()=>{
  expect(()=>parseStandalonePrivateApiChecks([{...check,expectJson:undefined}])).toThrow();expect(()=>parseStandalonePrivateApiChecks(Array(9).fill(check))).toThrow();
 });
});
