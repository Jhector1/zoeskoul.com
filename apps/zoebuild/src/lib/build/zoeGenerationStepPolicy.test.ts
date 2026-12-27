import {describe,it,expect} from "vitest";
import {readFileSync} from "node:fs";
import {defineZoeGenerationStepPolicy,zoeGenerationStepPolicy} from "./zoeGenerationStepPolicy";
import {functionalVerificationEnabled} from "./zoeAgentFunctionalVerification";
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
const route=read("./zoeAssistantEditService.ts");
describe("GEN12F configurable browser admission",()=>{
 it("defaults to ordinary smoke and defers standalone autonomous debugging and repair",()=>{
  expect(zoeGenerationStepPolicy).toEqual({ordinaryFunctionalTesting:false,standaloneFunctionalTesting:false,standaloneAiBrowserDebugging:false,standaloneAutonomousFunctionalRepair:false});
  expect(functionalVerificationEnabled()).toBe(false);
  expect(Object.isFrozen(zoeGenerationStepPolicy)).toBe(true);
 });
 it("accepts explicit true/false values and rejects malformed or inconsistent policies",()=>{
  for(const functional of [true,false])for(const ordinary of [true,false])for(const repair of [true,false])for(const debug of [true,false]){
   const p={ordinaryFunctionalTesting:ordinary,standaloneFunctionalTesting:functional,standaloneAutonomousFunctionalRepair:repair,standaloneAiBrowserDebugging:debug};
   if(!functional&&(debug||repair))expect(()=>defineZoeGenerationStepPolicy(p)).toThrow("BROWSER_REPAIR_REQUIRES_FUNCTIONAL_TESTING");
   else if(debug&&!repair)expect(()=>defineZoeGenerationStepPolicy(p)).toThrow("BROWSER_DEBUG_REQUIRES_FUNCTIONAL_REPAIR");
   else expect(defineZoeGenerationStepPolicy(p)).toEqual(p);
  }
  expect(()=>defineZoeGenerationStepPolicy({...zoeGenerationStepPolicy,ordinaryFunctionalTesting:"false"} as never)).toThrow("INVALID_GENERATION_STEP_POLICY");
  expect(()=>defineZoeGenerationStepPolicy({...zoeGenerationStepPolicy,unknown:true} as never)).toThrow("INVALID_GENERATION_STEP_POLICY");
 });
 it("checks both policy gates before allocating a debug browser and dispatching AI",()=>{
  const a=route.indexOf("if(!zoeGenerationStepPolicy.standaloneAutonomousFunctionalRepair)");
  const b=route.indexOf("if(zoeGenerationStepPolicy.standaloneAiBrowserDebugging)",a);
  const c=route.indexOf("syntheticDebug=await candidate.executeScopedBrowserDebug",b);
  const d=route.indexOf("createRequiredZoeBuildAssistantTransport",c);
  const e=route.indexOf("pendingRepair={",d);
  expect(a).toBeGreaterThan(-1);expect(b).toBeGreaterThan(a);expect(c).toBeGreaterThan(b);expect(d).toBeGreaterThan(c);expect(e).toBeGreaterThan(d);
  expect(route.slice(a,b)).toContain("return pause(");
  expect(route.slice(c,e)).toContain("AI browser debugging skipped by deployment policy");
 });
 it("preserves frozen old ordinary plans and never removes the full-stack evidence gate",()=>{
  expect(route).toContain("if(functionalVerification && !functionalVerificationEnabled())");
  expect(route).toContain("if(task?.draft.state.functionalVerification===true&&!functionalVerificationEnabled())");
  expect(route).toContain("requireRuntimeReceipt:true,sourceOnlyWarning:async proposal=>");
  expect(route).toContain("standaloneDraft||existingStandaloneApplication||placement||placementReceipt||savedRepair||functionalVerification");
  expect(route).toContain("},verifyBuild:async (proposal,browserChecks)=>");
  expect(route).toContain("candidate.applyScopedInitialDevelopment(attemptId,browserChecks");
  expect(route).toContain("reconcileExpiredSyntheticBrowserDebug");
  expect(route).toContain("requireStandaloneVerificationPlan:automaticRepairAllowed");
 });
});
