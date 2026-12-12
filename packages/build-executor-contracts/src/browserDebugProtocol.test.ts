import {describe,expect,it} from "vitest";
import {parseBrowserDebugCommand,parseBrowserDebugMessage,type BrowserFunctionalChecks} from "./index";
const plan:BrowserFunctionalChecks=[{op:"navigate",path:"/purchasing"},{op:"assert-text",text:"Purchasing"}];
const observation={kind:"debug-observation",sequence:0,outcome:"ready",state:{route:"/",cookieCount:0,pendingRpc:0,rpcResponses:0,postSuccess:0,postFailure:0,lastRpcStatus:0},diagnostics:[],text:"Synthetic page",accessibility:"button Create",jpeg:null,viewport:{width:1280,height:720}};
describe("shared interactive browser protocol",()=>{
 it("accepts bounded commands with exact route admission",()=>{
  expect(parseBrowserDebugCommand({op:"navigate",path:"/purchasing"},plan)).toEqual({op:"navigate",path:"/purchasing"});
  expect(parseBrowserDebugCommand({op:"resize",width:390,height:844},plan)).toEqual({op:"resize",width:390,height:844});
  for(const bad of [{op:"navigate",path:"/private"},{op:"navigate",path:"https://example.com"},{op:"navigate",path:"/_serverfn"},{op:"evaluate",code:"1"},{op:"wait",ms:2001},{op:"close",extra:true}]) expect(()=>parseBrowserDebugCommand(bad,plan)).toThrow();
 });
 it("rejects invalid and noncanonical observations",()=>{
  expect(parseBrowserDebugMessage(observation)).toEqual(observation);
  for(const bad of [{...observation,sequence:192},{...observation,jpeg:"not a jpeg"},{...observation,token:"private"},{...observation,text:"x".repeat(3201)},{...observation,viewport:{width:1,height:720}}]) expect(()=>parseBrowserDebugMessage(bad)).toThrow();
 });
 it("never treats debug closure as a verification receipt",()=>{
  expect(parseBrowserDebugMessage({kind:"debug-closed",sequence:1})).toEqual({kind:"debug-closed",sequence:1});
  expect(()=>parseBrowserDebugMessage({kind:"verified",sequence:1})).toThrow();
  expect(()=>parseBrowserDebugMessage({kind:"debug-closed",sequence:1,stepsPassed:10})).toThrow();
 });
});
