import {describe,it,expect} from "vitest";
import {unchangedCompatibilityRejection,canRetryVerificationOnly,prepareStandaloneVerificationRecovery,verificationRetryCheckpointCurrent,verificationRetryDraftDigest,recoverableGatewayCheckpoint,recoverableGatewayStartCheckpoint} from "./zoeVerificationRetryPolicy";
import {readStandaloneDraftVerificationPlan} from "./standaloneDraftVerificationPlan";
import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";
const ordinary:ZoeAgentCheckpointState={phase:"verification-pending",nextStep:14,stagedEdits:[{path:"src/styles.css",content:".row { display: grid; }",create:false}],fullyReadPaths:["src/styles.css"],inspected:[["src/styles.css",[{start:0,end:23}]]],observations:[{action:"candidate-build-rejected",arguments:{draftSha256:"a".repeat(64)},response:{reason:"ISOLATED_COMPILER_ERRORS"}}],responseCorrections:0,proposalSummary:"Align the table",mediaReuse:true,mediaGeneration:true,publicProgress:true};
describe("canonical model-free standalone candidate recovery",()=>{
 it("preserves exact source, paid ordinal, inspection coverage and old evidence",()=>{
  const next=prepareStandaloneVerificationRecovery(ordinary)!;
  expect(next).not.toBeNull();expect(next.sourceScope).toBe("standalone-draft");expect(next.phase).toBe("working");expect(next.nextStep).toBe(14);
  expect(next.stagedEdits).toEqual(ordinary.stagedEdits);expect(next.inspected).toEqual(ordinary.inspected);expect(next.fullyReadPaths).toEqual(ordinary.fullyReadPaths);
  expect(next.observations.slice(0,ordinary.observations.length)).toEqual(ordinary.observations);expect(next.mediaGeneration).toBeUndefined();expect(next.proposalSummary).toBeUndefined();
  expect(readStandaloneDraftVerificationPlan(next)?.format).toBe(2);expect(verificationRetryDraftDigest(next)).toBe(verificationRetryDraftDigest(ordinary));
  expect(canRetryVerificationOnly(next)).toBe(true);expect(verificationRetryCheckpointCurrent(next,verificationRetryDraftDigest(ordinary))).toBe(true);
  expect(verificationRetryCheckpointCurrent(next,"0".repeat(64))).toBe(false);expect(prepareStandaloneVerificationRecovery(next)).toBeNull();
 });
 it("refuses incomplete, intermediate, functional and paid media/connector states",()=>{
  for(const state of [{...ordinary,phase:"working" as const},{...ordinary,verificationPurpose:"intermediate" as const},{...ordinary,functionalVerification:true as const},{...ordinary,shopifyDiscoveryBinding:"a".repeat(64)},{...ordinary,observations:[{action:"media_generate",arguments:{},response:{assetId:"existing"}}]},{...ordinary,observations:[{action:"media_select",arguments:{},response:{}}]},{...ordinary,stagedEdits:[]}])expect(prepareStandaloneVerificationRecovery(state)).toBeNull();
  // Retain the previously supported ordinary intermediate retry contract.
  expect(canRetryVerificationOnly({...ordinary,verificationPurpose:"intermediate"})).toBe(true);
 });
 it("rejects altered standalone source, missing plan, and repair states",()=>{
  const next=prepareStandaloneVerificationRecovery(ordinary)!;
  expect(canRetryVerificationOnly({...next,stagedEdits:[{...next.stagedEdits[0]!,content:"changed"}]})).toBe(false);
  expect(canRetryVerificationOnly({...next,observations:[]})).toBe(false);
  expect(canRetryVerificationOnly({...next,observations:[...next.observations,{action:"standalone-compiler-preflight-rejected",arguments:{},response:{}}]})).toBe(false);
 });
});


import {candidateCommitPolicyDigest} from "./zoeVerifiedCandidateEvidence";
it("stops an unchanged confirmed resource failure without exhausting transport or old-policy recovery",()=>{
  const pending={...ordinary,verificationPause:"BROWSER_RESOURCE_UNAVAILABLE",verificationInterruption:{
    verificationId:"11111111-1111-4111-8111-111111111111",reason:"runner-runtime-unverified",verifierState:"not-run",
    failureKind:"browser-resource",policySha256:candidateCommitPolicyDigest(false,true)}} as const;
  expect(unchangedCompatibilityRejection(pending)).toBe("resource");
  expect(unchangedCompatibilityRejection({...pending,verificationInterruption:{...pending.verificationInterruption,policySha256:undefined}})).toBeNull();
  expect(unchangedCompatibilityRejection({...pending,verificationInterruption:{...pending.verificationInterruption,reason:"runner-transport"}})).toBeNull();
});

describe("acknowledged remote checkpoint recovery",()=>{
 const ready:ZoeAgentCheckpointState={...ordinary,phase:"proposal-ready"};
 it("accepts the exact working ordinal and completed source proposal",()=>{
  expect(recoverableGatewayCheckpoint({...ordinary,phase:"working"},"working",14)).toBe(true);
  expect(recoverableGatewayCheckpoint(ready,"proposal-ready",14)).toBe(true);
  expect(verificationRetryCheckpointCurrent(ready,verificationRetryDraftDigest(ready))).toBe(true);
 });
 it("refuses a changed ordinal, phase or unacknowledged checkpoint",()=>{
  expect(recoverableGatewayCheckpoint(ready,"proposal-ready",13)).toBe(false);
  expect(recoverableGatewayCheckpoint(ready,"working",14)).toBe(false);
  expect(recoverableGatewayCheckpoint(ready,undefined,14)).toBe(false);
  expect(recoverableGatewayCheckpoint(ordinary,"verification-pending",14)).toBe(false);
  expect(recoverableGatewayCheckpoint({...ordinary,phase:"media-pending"},"media-pending",14)).toBe(false);
 });
 it("does not recover an incomplete, standalone or approval-pending ready proposal",()=>{
  for(const state of [{...ready,stagedEdits:[]},{...ready,proposalSummary:undefined},
    {...ready,sourceScope:"standalone-draft" as const},
    {...ready,observations:[{action:"shopify_content_approval",arguments:{},response:{}}]},
    {...ready,pendingImage:{} as NonNullable<ZoeAgentCheckpointState["pendingImage"]>}])
   expect(recoverableGatewayCheckpoint(state,"proposal-ready",14)).toBe(false);
 });
});

 it("retains only an unchanged ordinary working checkpoint after loss of an initial gateway response",()=>{
  const working:ZoeAgentCheckpointState={...ordinary,phase:"working"};
  expect(recoverableGatewayStartCheckpoint(working,structuredClone(working))).toBe(true);
  for(const changed of [{...working,nextStep:15},{...working,stagedEdits:[]},{...working,observations:[]}])
   expect(recoverableGatewayStartCheckpoint(changed,working)).toBe(false);
  for(const excluded of [ordinary,{...working,phase:"proposal-ready" as const},{...working,sourceScope:"standalone-draft" as const},
    {...working,pendingImage:{} as NonNullable<ZoeAgentCheckpointState["pendingImage"]>},
    {...working,observations:[{action:"shopify_content_approval",arguments:{},response:{}}]}])
   expect(recoverableGatewayStartCheckpoint(excluded,excluded)).toBe(false);
 });
