import {createHash} from "node:crypto";
import {BROWSER_CHECK_MAX_STEPS} from "@zoeskoul/build-executor-contracts";
import type {TanstackCandidateBuildVerification} from "./zoeTanstackWorkerCandidate";

/** Historical authorized read evidence, not a live browser/network grant. */
export type ZoeCandidateCommerceEvidence=Readonly<{bindingSha256:string;productRequired:boolean}>;
export type ZoeCandidateCommitBinding=Readonly<{
  format:1; ownerId:string; projectId:string; requestSha256:string;
  policySha256:string; verifiedAt:number; originVerificationId:string;
  commerce?:ZoeCandidateCommerceEvidence;
}>;
const hex=/^[a-f0-9]{64}$/;
export function isCandidateCommerceEvidence(value:unknown):value is ZoeCandidateCommerceEvidence {
  if(!value||typeof value!=="object"||Array.isArray(value))return false;
  const v=value as Record<string,unknown>;
  return Object.keys(v).sort().join(",")==="bindingSha256,productRequired" && typeof v.bindingSha256==="string" && hex.test(v.bindingSha256) && typeof v.productRequired==="boolean";
}
const digest=(value:unknown)=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
// Bump the protocol epoch for changes to verification semantics. Operators can
// independently invalidate retained evidence on Runner or policy deployment.
export function candidateCommitPolicyDigest(native:boolean,requiredRuntime:boolean):string {
  return digest(["zoe-candidate-commit-v5",native,requiredRuntime,
    "canonical-worker-browser-functional-verification",
    process.env.ZOEBUILD_VERIFICATION_EPOCH??""]);
}
export function candidateCommitRequestDigest(request:unknown):string{return digest(request);}
export function hasRetainableCandidateEvidence(value:unknown):value is TanstackCandidateBuildVerification & {commitBinding:ZoeCandidateCommitBinding} {
  if(!value||typeof value!=="object")return false;
  const v=value as TanstackCandidateBuildVerification, b=v.commitBinding, smoke=v.runtimeSmoke;
  return v.state==="passed" && v.reason==="runner-passed" && v.browser==="smoke-passed" &&
    typeof v.verificationId==="string" && v.verificationId.length>0 && v.verificationId.length<=128 &&
    Number.isSafeInteger(v.sourceVersion) && v.sourceVersion>=0 &&
    typeof v.snapshotSha256==="string" && hex.test(v.snapshotSha256) &&
    typeof v.artifactSha256==="string" && hex.test(v.artifactSha256) &&
    smoke?.state==="passed" && smoke.artifactSha256===v.artifactSha256 &&
    smoke.homeStatus===200 && smoke.healthStatus===200 && smoke.verifiedClientAssets===2 && smoke.browserSmoke==="passed" &&
    (smoke.functionalVerification===undefined || (smoke.functionalVerification!==null &&
      typeof smoke.functionalVerification.planSha256==="string" && hex.test(smoke.functionalVerification.planSha256) &&
      Number.isSafeInteger(smoke.functionalVerification.stepsPassed) && smoke.functionalVerification.stepsPassed>=1 && smoke.functionalVerification.stepsPassed<=BROWSER_CHECK_MAX_STEPS)) &&
    !!b && b.format===1 && typeof b.ownerId==="string" && !!b.ownerId && typeof b.projectId==="string" && !!b.projectId &&
    typeof b.requestSha256==="string" && hex.test(b.requestSha256) && typeof b.policySha256==="string" && hex.test(b.policySha256) &&
    (b.commerce===undefined || isCandidateCommerceEvidence(b.commerce)) &&
    Number.isSafeInteger(b.verifiedAt) && b.verifiedAt>0 && typeof b.originVerificationId==="string" && b.originVerificationId.length>0 && b.originVerificationId.length<=128;
}
// Freshness is a verification cache bound, not a lifetime draft limit.
export const ZOE_COMMIT_EVIDENCE_MAX_AGE_MS=30*60*1000;
export function reuseCandidateEvidence(value:unknown,scope:Readonly<{ownerId:string;projectId:string;sourceVersion:number;requestSha256:string;policySha256:string;snapshotSha256:string;verificationId:string;now:number}>):TanstackCandidateBuildVerification|null {
  if(!hasRetainableCandidateEvidence(value))return null;
  const b=value.commitBinding, age=scope.now-b.verifiedAt;
  if(!Number.isSafeInteger(scope.now)||!scope.verificationId||scope.verificationId.length>128||b.ownerId!==scope.ownerId||b.projectId!==scope.projectId||value.sourceVersion!==scope.sourceVersion||
    b.requestSha256!==scope.requestSha256||b.policySha256!==scope.policySha256||value.snapshotSha256!==scope.snapshotSha256||
    age<0||age>ZOE_COMMIT_EVIDENCE_MAX_AGE_MS)return null;
  // Current request correlation only. Original verification ID/time are never renewed on reuse.
  return {...value,verificationId:scope.verificationId};
}
export function sameCheckpointCandidateEdits(left:readonly {path:string;content:string;create?:boolean}[],right:readonly {path:string;content:string;create?:boolean}[]):boolean {
  const key=(items:typeof left)=>JSON.stringify(items.map(e=>[e.path,e.content,e.create===true]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
  return left.length===right.length && key(left)===key(right);
}
