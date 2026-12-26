import {isHealthHttpEvidence} from "@zoeskoul/build-executor-contracts";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";

export const failureKinds=["infrastructure","storage","transport","platform-contract",
  "application-source","dependency-resolution","runtime-contract","user-configuration","unsupported-structure","browser-resource","browser-relay","media-integrity","capacity","unclassified"] as const;
export type VerificationFailureKind=typeof failureKinds[number];

// Diagnostic only. Retry rights, source edit permissions and acceptance are
// checked separately. Never classify by matching provider prose or response bodies.
export function verificationFailure(v:TanstackCandidateBuildVerification):VerificationFailureKind{
  const code=v.preparationCode??v.operatorDiagnostic?.code;
  if(code==="BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED"||code==="BUILD_DEPENDENCY_LOCK_INVALID"||
    v.buildDiagnostic?.category==="package-resolution")return "dependency-resolution";
  if(code==="BUILD_COMMERCE_TRANSPORT_MISSING")return "user-configuration";
  if(code==="BUILD_INITIAL_PREPARATION_REFUSED")return "unsupported-structure";
  if(code==="MANAGED_BINARY_OBJECT_INTEGRITY_FAILURE"||code==="MANAGED_NATIVE_REFERENCE_UNAVAILABLE")return "storage";
  if(code==="RESOURCE_STORAGE_MEASUREMENT_REQUIRED"||code==="RESOURCE_STALE_MEASUREMENT")return "storage";
  if(code==="MANAGED_NATIVE_REFERENCE_INTEGRITY"||code==="MANAGED_BINARY_INTEGRITY"||
    code==="MANAGED_BINARY_CHECKSUM_MISMATCH")return "media-integrity";
  if(v.reason==="capacity"||v.operatorDiagnostic?.classification==="temporary-capacity"||
    code==="MANAGED_NATIVE_READ_RATE_LIMITED"||code==="RESOURCE_STORAGE_CAPACITY_REQUIRED")return "capacity";
  if(v.reason==="runner-transport"||v.reason==="runner-timeout")return "transport";
  if(v.reason==="runner-response-mismatch"||v.reason==="runner-configuration")return "platform-contract";
  if(v.operatorDiagnostic?.classification==="recoverable-infrastructure"||v.reason==="runner-service-error"||
     code==="MANAGED_NATIVE_READ_TEMPORARY")return "infrastructure";
  if(!v.snapshotSha256||!/^([a-f0-9]{64})$/.test(v.snapshotSha256))return "unclassified";
  const d=v.buildDiagnostic;
  if(v.reason==="runner-build-rejected"&&d?.stage==="build"&&d.category==="nonzero-exit"&&
    !d.timedOut&&!d.oomKilled&&d.logProbe==="available"&&d.compilerDiagnostics?.some(x=>x.path&&/^TS\d{4,5}$/.test(x.code)))
    return "application-source";
  const s=v.runtimeSmoke;
  if(s?.state!=="failed"||!v.artifactSha256||!/^[a-f0-9]{64}$/.test(v.artifactSha256)||
    s.artifactSha256!==v.artifactSha256)return "unclassified";
  if(s.stage==="browser"&&s.browserDiagnostic==="BROWSER_RESOURCE_UNAVAILABLE")return "browser-resource";
  if(s.stage==="browser"&&s.browserDiagnostic==="BROWSER_RELAY_FAILURE")return "browser-relay";
  if(s.stage==="health"){
    if(s.healthDiagnostic?.startsWith("HEALTH_TRANSPORT_"))return "transport";
    if(s.healthHttp&&isHealthHttpEvidence(s.healthHttp,s.healthDiagnostic)){
      // Middleware or the SSR fallback may answer. A negotiation failure
      // alone never justifies paying for a source rewrite.
      if(s.healthHttp.status>=300&&s.healthHttp.status<400)return "runtime-contract";
      if(s.healthHttp.status===406)return "platform-contract";
      if([200,404,405].includes(s.healthHttp.status))return "application-source";
    }
  }
  if(s.stage==="ssr"&&s.homeStatus===500&&v.reason==="runner-runtime-rejected")return "application-source";
  return "unclassified";
}
