import {it,expect} from "vitest";
import {healthHttpEvidence} from "@zoeskoul/build-executor-contracts";
import {verificationFailure} from "./verificationFailure";
import {isZoeAgentVerificationInterruption} from "./zoeAgentCheckpointState";
import type {TanstackCandidateBuildVerification as Verification} from "./zoeTanstackWorkerCandidate";

const artifactSha256="b".repeat(64);
const base:Verification={state:"not-run",reason:"runner-runtime-unverified",sourceVersion:4,verificationId:"11111111-1111-4111-8111-111111111111",
  artifactSha256,snapshotSha256:"a".repeat(64),capacitySource:null,browser:"not-run"};
const health=(status:number):Verification["runtimeSmoke"]=>({state:"failed",stage:"health",artifactSha256,
  healthDiagnostic:status===404?"HEALTH_ENDPOINT_NOT_FOUND":"HEALTH_ENDPOINT_STATUS",healthHttp:healthHttpEvidence(status,"application/json",null)});
it.each<[Partial<Verification>,string]>([
  [{reason:"runner-service-error"},"infrastructure"],
  [{preparationCode:"RESOURCE_STORAGE_MEASUREMENT_REQUIRED"},"storage"],
  [{reason:"runner-transport"},"transport"],
  [{runtimeSmoke:health(406)},"platform-contract"],
  [{runtimeSmoke:health(404)},"application-source"],
  [{preparationCode:"MANAGED_NATIVE_REFERENCE_INTEGRITY"},"media-integrity"],
  [{reason:"capacity"},"capacity"],
  [{runtimeSmoke:health(406),artifactSha256:"f".repeat(64)},"unclassified"],
])("classifies only scoped evidence %j as %s",(delta,kind)=>{
  expect(verificationFailure({...base,...delta})).toBe(kind);
  const state={verificationId:base.verificationId,verifierState:base.state,reason:base.reason};
  expect(isZoeAgentVerificationInterruption({...state,failureKind:kind})).toBe(true);
  expect(isZoeAgentVerificationInterruption({...state,failureKind:"model-selected"})).toBe(false);
});
