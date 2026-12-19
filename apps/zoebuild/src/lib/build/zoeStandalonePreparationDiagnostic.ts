/** Closed diagnostic vocabulary for the private candidate preparation boundary.
 * Never send arbitrary exception messages, paths, source or credentials to logs.
 * The phase observer reports progress only; it grants no dispatch or retry. */
export type StandalonePreparationStage="scope"|"draft-assembly"|"dependency-bootstrap"|"dependency-validation"|"checkpoint-retention"|"migration-plan"|"candidate-recheck";
export type StandalonePreparationObserver=(stage:StandalonePreparationStage)=>void;

const codes=[
 "BUILD_PREPARATION_INVALID","BUILD_WORKSPACE_INVALID","BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED","BUILD_DEPENDENCY_LOCK_INVALID",
 "BUILD_DEPENDENCY_LOCK_EXECUTION_FAILED","BUILD_DEPENDENCY_DRAFT_INVALID","BUILD_INITIAL_PREPARATION_REFUSED",
 "BUILD_COMMERCE_TRANSPORT_MISSING","BUILD_BROWSER_PLAN_INVALID","AGENT_CHECKPOINT_CONFLICT","AGENT_CHECKPOINT_INVALID",
 "APP_DATABASE_VERIFICATION_DISPATCH_DENIED","APP_DATABASE_COMMERCE_PLAN_DENIED","APP_DATABASE_MIGRATION_SOURCE_DENIED",
 "APP_DATABASE_NATIVE_TOOL_VERSION_UNSUPPORTED","APP_DATABASE_DEVELOPMENT_SCHEMA_DENIED","APP_DATABASE_DEVELOPMENT_HISTORY_RECONCILIATION_REQUIRED",
 "APP_DATABASE_RUNTIME_PLAN_DENIED","APP_DATABASE_MIGRATION_HISTORY_INVALID",
 "ZOEBUILD_BUILD_CAPACITY_EXHAUSTED","PREVIEW_MAINTENANCE",
 "P1001","P1002","P1017","P2024","P2002","P2025",
] as const;
export function standalonePreparationDiagnostic(error:unknown,dependencyCause?:unknown){
 const actual=dependencyCause??error;
 const label=(v:unknown)=>{
   if(!(v instanceof Error))return undefined;
   const code="code" in v?v.code:undefined;
   return codes.find(c=>c===code||c===v.message);
 };
 const code=label(actual)??label(error)??"UNCLASSIFIED";
 const status=actual instanceof Error&&"status" in actual&&typeof actual.status==="number"&&Number.isInteger(actual.status)&&actual.status>=400&&actual.status<=599?actual.status:undefined;
 return {code,...(status===undefined?{}:{status})};
}
/** Caller supplies cause only after checking the concrete bootstrap wrapper.
 * Replay of the privately signed lock result or lock resolution is safe; do
 * not extend transport recovery to migration dispatch or arbitrary wrappers. */
export function standaloneDependencyTransportRetry(cause:unknown,classify:(error:unknown)=>"recoverable-infrastructure"|"temporary-capacity"|null){
 if(cause instanceof Error&&cause.message==="Runner fetch failed for /build/jobs/dependency-lock-bootstrap")return "recoverable-infrastructure" as const;
 return classify(cause);
}
