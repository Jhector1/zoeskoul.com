/** Sanitized preparation evidence. Classification never grants a retry of a
 * paid provider action; this module applies only to candidate preparation. */
export function classifyNativeMediaReadFailure(error:unknown):string {
  const v=error&&typeof error==="object"?error as {code?:unknown;status?:unknown;name?:unknown}:{};
  if(v.code==="RESOURCE_DATABASE_MEASUREMENT_UNAVAILABLE")return "RESOURCE_STORAGE_MEASUREMENT_REQUIRED";
  if(v.code==="RESOURCE_STORAGE_MEASUREMENT_REQUIRED"||v.code==="RESOURCE_STORAGE_CAPACITY_REQUIRED"||v.code==="RESOURCE_STALE_MEASUREMENT")return v.code;
  if(v.code==="BUILD_MEDIA_RATE_LIMITED")return "MANAGED_NATIVE_READ_RATE_LIMITED";
  if(v.code==="BUILD_MEDIA_RATE_LIMIT_UNAVAILABLE"||v.code==="BUILD_MEDIA_R2_NETWORK_UNAVAILABLE"||
    (v.code==="BUILD_MEDIA_R2_READ_FAILED"&&typeof v.status==="number"&&(v.status===408||v.status===429||v.status>=500))||
    (v.name==="PrismaClientKnownRequestError"&&["P1001","P1002","P1017","P2024"].includes(String(v.code))))
    return "MANAGED_NATIVE_READ_TEMPORARY";
  if(v.code==="BUILD_MEDIA_ACCESS_DENIED")return "MANAGED_NATIVE_SCOPE_REFUSED";
  if(["BUILD_MEDIA_VARIANT_OBJECT_INTEGRITY","BUILD_MEDIA_VARIANT_METADATA_INVALID","BUILD_MEDIA_VARIANT_SOURCE_MISMATCH"].includes(String(v.code)))return "MANAGED_NATIVE_REFERENCE_INTEGRITY";
  return "MANAGED_NATIVE_REFERENCE_UNAVAILABLE";
}
export function isPreparationDiagnosticCode(code:unknown):code is string {
  return typeof code==="string"&&/^(?:RESOURCE_(?:STORAGE_(?:MEASUREMENT|CAPACITY)_REQUIRED|STALE_MEASUREMENT)|MANAGED_(?:NATIVE|BINARY)_[A-Z0-9_]{1,70}|BUILD_PREPARATION_INVALID|BUILD_WORKSPACE_INVALID|BUILD_DEPENDENCY_MANIFEST_UNSUPPORTED|BUILD_DEPENDENCY_LOCK_INVALID|BUILD_BROWSER_PLAN_INVALID|BUILD_COMMERCE_TRANSPORT_MISSING|BUILD_INITIAL_PREPARATION_REFUSED)$/.test(code);
}
export function preparationRetryClassification(code:unknown):"recoverable-infrastructure"|"temporary-capacity"|null {
  return code==="MANAGED_NATIVE_READ_TEMPORARY"||code==="RESOURCE_STORAGE_MEASUREMENT_REQUIRED"||code==="RESOURCE_STALE_MEASUREMENT"?"recoverable-infrastructure":code==="MANAGED_NATIVE_READ_RATE_LIMITED"?"temporary-capacity":null;
}
