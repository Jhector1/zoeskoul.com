import {describe,expect,it} from "vitest";
import {runInitialDevelopmentApply,runVerifiedDevelopmentPromotionRecovery,shouldAutomaticallyApplyInitialDevelopment} from "./standaloneInitialDevelopmentApplyOrder";
import {approvedStandaloneDevelopmentApplyAttempt,approvedStandaloneMigrationAttempt} from "./zoeStandaloneDraftAuthority";
const scope={ownerId:"owner-fixture",projectId:"project-fixture",sourceVersion:2,snapshotSha256:"a".repeat(64),requested:true,resume:true};
const env={ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40)};
const verificationAttemptId=approvedStandaloneMigrationAttempt(scope,env)!;
const input={...scope,verificationAttemptId};
describe("canonical initial development attempt",()=>{
 it("derives a stable distinct attempt without rollout configuration",()=>{const attempt=approvedStandaloneDevelopmentApplyAttempt(input,env);expect(attempt).toMatch(/^[0-9a-f-]{36}$/);expect(attempt).not.toBe(verificationAttemptId);expect(approvedStandaloneDevelopmentApplyAttempt(input,env)).toBe(attempt);});
 it("rejects changed owner, source, attempt, snapshot, non-resume and absent authority secret",()=>{for(const delta of [{ownerId:"other"},{projectId:"other"},{sourceVersion:3},{snapshotSha256:"f".repeat(64)},{verificationAttemptId:"wrong"},{requested:false},{resume:false}])expect(approvedStandaloneDevelopmentApplyAttempt({...input,...delta},env)).toBeNull();expect(approvedStandaloneDevelopmentApplyAttempt(input,{})).toBeNull();});
});

function ordered(failAt=-1){const calls:string[]=[];const step=async(name:string)=>{calls.push(name);if(calls.length-1===failAt)throw Error("rejected");};const port={verify:()=>step("verify"),admit:()=>step("admit"),allocate:async()=>{await step("allocate");return "resource-1";},issue:async()=>{await step("issue");return "ticket-1";},dispatch:async(t:string)=>{expect(t).toBe("ticket-1");await step("dispatch");},confirm:async(r:string)=>{expect(r).toBe("resource-1");await step("confirm");},beforePromotion:()=>step("beforePromotion"),promote:async()=>{await step("promote");return {sourceVersion:3};}};return {calls,port};}
const order=["verify","admit","verify","allocate","verify","issue","dispatch","verify","confirm","beforePromotion","promote"];
it("commits only after verification and durable exact resource readiness",async()=>{const f=ordered();expect(await runInitialDevelopmentApply(f.port)).toEqual({sourceVersion:3});expect(f.calls).toEqual(order);});
it("stops on every rejected stage, never retries or promotes on earlier failure",async()=>{for(let i=0;i<order.length;i++){const f=ordered(i);await expect(runInitialDevelopmentApply(f.port)).rejects.toThrow("rejected");expect(f.calls).toEqual(order.slice(0,i+1));}});
it("GEN11 exact succeeded-journal recovery has no DDL port and never promotes on failed revalidation",async()=>{
 const order=["verify","confirm","verify","beforePromotion","promote"];
 for(let fail=-1;fail<order.length;fail++){
  const calls:string[]=[];const step=async(name:string)=>{calls.push(name);if(calls.length-1===fail)throw Error("rejected");};
  const result=runVerifiedDevelopmentPromotionRecovery({verify:()=>step("verify"),confirm:()=>step("confirm"),beforePromotion:()=>step("beforePromotion"),promote:async()=>{await step("promote");return 3;}});
  if(fail<0){expect(await result).toBe(3);expect(calls).toEqual(order);}
  else {await expect(result).rejects.toThrow("rejected");expect(calls).toEqual(order.slice(0,fail+1));}
 }
});

it("automatically applies only eligible development history after verified admission and explicit auto-apply",()=>{
 for(const automaticVerification of [false,true])for(const autoApplyRequested of [false,true])for(const initialDevelopmentEligible of [false,true])expect(shouldAutomaticallyApplyInitialDevelopment({automaticVerification,autoApplyRequested,initialDevelopmentEligible})).toBe(automaticVerification&&autoApplyRequested&&initialDevelopmentEligible);
});
