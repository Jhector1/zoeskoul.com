import {describe,it,expect} from "vitest";
import {createStandaloneBrowserDebugExchange} from "./standaloneBrowserDebugExchange.js";
import {parseBrowserFunctionalChecks,type BrowserDebugObservation} from "@zoeskoul/build-executor-contracts";
const scope={requestId:"8e113822-8d72-4d62-a3af-000000000000",buildProjectId:"project-1",sourceVersion:3};
const actor="u:"+"a".repeat(64),other="u:"+"b".repeat(64);
const checks=parseBrowserFunctionalChecks([{op:"navigate",path:"/purchasing"},{op:"click",role:"button",name:"Save"},{op:"assert-text",text:"Saved"}]);
const observation=(sequence:number,outcome:BrowserDebugObservation["outcome"]):BrowserDebugObservation=>({kind:"debug-observation",sequence,outcome,state:{route:"/",cookieCount:0,pendingRpc:0,rpcResponses:0,postSuccess:0,postFailure:0,lastRpcStatus:0},diagnostics:[],text:"Synthetic fixture",accessibility:"button Save",jpeg:null,viewport:{width:1280,height:720}});
describe("canonical synthetic browser command exchange",()=>{
 it("keeps owner and source identity, sequence, and command admission exact",async()=>{
  const x=createStandaloneBrowserDebugExchange();
  let secondReady!:()=>void;const second=new Promise<void>(r=>{secondReady=r;});
  const running=x.run(scope,actor,checks,async next=>{
   expect(await next(observation(0,"ready"))).toEqual({op:"navigate",path:"/purchasing"});
   const pending=next(observation(1,"ok"));secondReady();expect(await pending).toEqual({op:"close"});return "closed";
  });
  expect(x.read(scope,other)).toBeNull();expect(x.read({...scope,sourceVersion:4},actor)).toBeNull();
  expect(x.submit(scope,actor,1,{op:"close"})).toBe(false);
  expect(x.submit(scope,actor,0,{op:"screenshot"})).toBe(false);
  expect(x.submit(scope,actor,0,{op:"navigate",path:"/unadmitted"})).toBe(false);
  expect(x.submit(scope,actor,0,{op:"navigate",path:"/purchasing"})).toBe(true);
  expect(x.submit(scope,actor,0,{op:"navigate",path:"/purchasing"})).toBe(false);
  await second;expect(x.read(scope,actor)?.sequence).toBe(1);expect(x.submit(scope,actor,1,{op:"close"})).toBe(true);
  expect(await running).toBe("closed");expect(x.read(scope,actor)).toBeNull();
 });
 it("cancels only an owned command and releases the same session slot",async()=>{
  const x=createStandaloneBrowserDebugExchange();const pending=x.run(scope,actor,checks,next=>next(observation(0,"ready")));
  const rejected=expect(pending).rejects.toThrow("APP_DATABASE_BROWSER_DEBUG_RECONCILIATION_REQUIRED");
  expect(x.cancel(scope,other)).toBe(false);expect(x.cancel(scope,actor)).toBe(true);await rejected;expect(x.read(scope,actor)).toBeNull();
  const again=x.run(scope,actor,checks,next=>next(observation(0,"ready")));expect(x.submit(scope,actor,0,{op:"close"})).toBe(true);expect(await again).toEqual({op:"close"});
 });
});
