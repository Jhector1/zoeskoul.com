import {describe,it,expect} from "vitest";
import {parseBrowserFunctionalChecks} from "./browserFunctionalChecks";
describe("standalone runtime verification boundary",()=>{
 it("accepts ordinary browser behavior and rejects the retired private data protocol",()=>{
  expect(parseBrowserFunctionalChecks([{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}])).toHaveLength(2);
  expect(()=>parseBrowserFunctionalChecks([{op:"assert-data",collection:"items",recordId:"a",revision:1,payload:{value:1}}])).toThrow();
 });
});
