/** Safe, provider-neutral terminal video failure codes. No raw provider text. */
export const VIDEO_FAILURE_CODES=["provider_failed","provider_cancelled","resource_exhausted","invalid_request","permission_denied","provider_unavailable"] as const;
export type VideoFailureCode=typeof VIDEO_FAILURE_CODES[number];
export function isVideoFailureCode(value:unknown):value is VideoFailureCode {
  return typeof value==="string" && (VIDEO_FAILURE_CODES as readonly string[]).includes(value);
}
export function videoFailureMessage(code:VideoFailureCode|undefined):string {
  switch(code){
    case "resource_exhausted":return "The video provider could not complete generation because of a resource or usage limitation. Check provider credits, quota or availability before submitting a new request.";
    case "provider_cancelled":return "The video provider cancelled generation.";
    case "invalid_request":return "The video provider rejected the generation parameters. Review the request before submitting again.";
    case "permission_denied":return "The video provider denied access. Check the provider configuration and permissions.";
    case "provider_unavailable":return "The video provider was unavailable. Check provider availability before submitting again.";
    default:return "The video provider reported failure.";
  }
}
