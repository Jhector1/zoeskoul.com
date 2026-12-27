import type {ZoeAgentCheckpointState} from "./zoeAgentCheckpointState";

// This is diagnostic metadata, never build evidence or authority to publish.
const reasons=["verification-not-run","runner-build-rejected","runner-runtime-rejected","runner-runtime-unverified","capacity","unavailable","runner-timeout","runner-service-error","runner-transport"] as const;
export type ZoeSourceSaveWarning=Readonly<{code:"SOURCE_SAVED_UNVERIFIED";reason:typeof reasons[number]}>;
export function isSourceSaveWarning(value:unknown):value is ZoeSourceSaveWarning {
 if(!value||typeof value!=="object"||Array.isArray(value))return false;
 const v=value as ZoeSourceSaveWarning;
 return Object.keys(v).sort().join(",")==="code,reason"&&v.code==="SOURCE_SAVED_UNVERIFIED"&&reasons.includes(v.reason);
}
/** Keep special-purpose tasks, explicit verification and unresolved media out of this lane. */
export function sourceOnlyCheckpointAllowed(s:ZoeAgentCheckpointState):boolean {
 return !s.sourceScope&&!s.pendingImage&&!s.functionalVerification&&!s.browserChecks&&!s.browserPlanCorrections&&
  !s.databaseSchemaBinding&&!s.shopifyDiscoveryBinding&&!s.shopifyApproval&&!s.shopifyMediaApproval&&!s.mediaOptimization&&!s.verifiedCandidate&&
  !s.observations.some(o=>o.action.startsWith("media_")||o.action==="media-integration-recovery"||o.action.startsWith("shopify_")||o.action.startsWith("database_"));
}
export function sourceWarningForCheckpoint(s:ZoeAgentCheckpointState):ZoeSourceSaveWarning|null {
 if(!sourceOnlyCheckpointAllowed(s))return null;
 const prior=s.verificationInterruption;
 // Known authority, integrity, configuration and receipt mismatches remain blocking.
 if(prior?.failureKind&&["storage","media-integrity","platform-contract","user-configuration"].includes(prior.failureKind))return null;
 const candidate={code:"SOURCE_SAVED_UNVERIFIED",reason:prior?.reason??"verification-not-run"};
 return isSourceSaveWarning(candidate)?candidate:null;
}

/** Presentation only. Do not turn a skipped optional check into a failed check,
 * and never claim a preview or build succeeded based on a source receipt. */
export function describeSourceSaveWarning(sourceVersion:number,warning:ZoeSourceSaveWarning):string {
 return warning.reason==="verification-not-run"
  ? `Version ${sourceVersion} saved successfully. Preview updates separately. Review it before publishing.`
  : `Version ${sourceVersion} saved with warnings. Build and runtime verification not confirmed (${warning.reason}). Review the preview before publishing. Your published site is unchanged.`;
}
