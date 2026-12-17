import {describe,expect,it} from "vitest";
import {createWorkerProgressRegistry,verificationWorkersQuiescent} from "./tanstackWorkerProgress.js";
import {parseWorkerProgress,parseWorkerProgressScope} from "@zoeskoul/build-executor-contracts";
const scope={requestId:"12345678-1234-4234-8234-123456789abc",buildProjectId:"test-project",sourceVersion:4};
const actor="u:"+"a".repeat(64);
describe("admitted Worker observation",()=>{
  it("scopes progress and releases on success",async()=>{
    const registry=createWorkerProgressRegistry();
    expect(await registry.observe(scope,actor,async report=>{
      expect(registry.read(scope,actor)).toBeNull();
      report("vite-build");report("untrusted raw text");report("vite-build");
      expect(registry.read(scope,actor)).toEqual({sequence:1,stage:"vite-build"});
      expect(registry.read(scope,"u:"+"b".repeat(64))).toBeNull();
      expect(registry.read({...scope,sourceVersion:5},actor)).toBeNull();
      expect(registry.read({...scope,buildProjectId:"other"},actor)).toBeNull();
      report("browser");expect(registry.read(scope,actor)).toEqual({sequence:2,stage:"browser"});return 7;
    })).toBe(7);expect(registry.read(scope,actor)).toBeNull();
  });
  it("clears on failure and rejects malformed observations",async()=>{
    const registry=createWorkerProgressRegistry();
    await expect(registry.observe(scope,actor,async report=>{report("workspace");throw Error("test");})).rejects.toThrow("test");
    expect(registry.read(scope,actor)).toBeNull();
    expect(parseWorkerProgress({sequence:65,stage:"browser"})).toBeNull();
    expect(parseWorkerProgress({sequence:1,stage:"browser",secret:"x"})).toBeNull();
    expect(parseWorkerProgressScope({...scope,requestId:"bad"})).toBeNull();
  });
});

it("retains exact scoped browser events for a final poll without exposing values",async()=>{
  let clock=1000;const registry=createWorkerProgressRegistry(()=>clock);
  await registry.observe(scope,actor,async report=>{
    report("browser");report("browser",{index:0,operation:"fill",state:"running"});
    report("browser",{index:0,operation:"click",state:"completed"}); // mismatched action ignored
    report("browser",{index:0,operation:"fill",state:"completed"});
    report("browser",{index:2,operation:"click",state:"running"}); // skipped index ignored
    report("browser",{index:1,operation:"click",state:"running"});
    report("browser",{index:1,operation:"click",state:"failed"});
    report("browser",{index:2,operation:"click",state:"running"}); // cannot advance after failure
    report("cleanup");
  },true);
  const history=registry.readHistory(scope,actor)!;
  expect(history.map(e=>e.browserStep?.state??e.stage)).toEqual(["browser","running","completed","running","failed","cleanup"]);
  expect(history.map(e=>e.sequence)).toEqual([1,2,3,4,5,6]);
  expect(registry.readHistory(scope,"u:"+"b".repeat(64))).toBeNull();
  expect(registry.readHistory({...scope,sourceVersion:5},actor)).toBeNull();
  expect(parseWorkerProgress({...history[1],browserStep:{...history[1]!.browserStep,value:"private"}})).toBeNull();
  clock+=90_000;expect(registry.readHistory(scope,actor)).toBeNull();
});

it("proves quiescence only when no non-preview Runner container exists",()=>{
 const preview={Labels:{"com.zoeskoul.runner":"true","com.zoeskoul.runner.purpose":"tanstack-start-preview","com.zoeskoul.runner.tanstack-run":"01234567-89ab-4cde-8fab-0123456789ab"}};
 expect(verificationWorkersQuiescent([])).toBe(true);expect(verificationWorkersQuiescent([preview])).toBe(true);
 for(const purpose of ["production-build","project-thumbnail","unknown",""]){expect(verificationWorkersQuiescent([preview,{Labels:{...preview.Labels,"com.zoeskoul.runner.purpose":purpose}}])).toBe(false);}
 expect(verificationWorkersQuiescent([{}])).toBe(false);expect(verificationWorkersQuiescent([{Labels:{...preview.Labels,"com.zoeskoul.runner.tanstack-run":"wrong"}}])).toBe(false);
});
