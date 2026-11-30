/** Canonical local-development capability profile. No secrets or origins,
 * AI/media pilots, managed write policies, or production settings here.
 * These compatibility names are owned by the launcher until server/Runner
 * rollout switches are physically retired. Explicit values cannot select an
 * obsolete preview path in the canonical local launcher. */
export const nativeDevelopmentProfile=Object.freeze({
  ZOEBUILD_MANAGED_R2_READS:"1",
  ZOEBUILD_PREVIEW_AUTHORITY_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_WEB_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_START_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_UPDATE_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_BROWSER_READ_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_DURABLE_GRANT_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_READ_ENABLED:"true",
  ZOEBUILD_DEVELOPMENT_PREVIEW_HMR_TICKET_ENABLED:"true",
  ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED:"true",
  NEXT_PUBLIC_ZOEBUILD_NATIVE_IFRAME_HMR_ENABLED:"true",
  NEXT_PUBLIC_ZOEBUILD_DEVELOPMENT_PREVIEW_STABLE_URL_ENABLED:"true",
  ZOEBUILD_DETACHED_MEDIA_AUTHORITY_ENABLED:"true",
  ZOEBUILD_DETACHED_MEDIA_PREVIEW_START_ENABLED:"true",
  ZOEBUILD_DETACHED_MEDIA_PREVIEW_UPDATE_ENABLED:"true",
  ZOEBUILD_DETACHED_MEDIA_WORKER_ENABLED:"true",
  ZOEBUILD_GENERAL_WORKER_VERIFICATION:"1",
});
export function applyNativeDevelopmentProfile(env){
  Object.assign(env,nativeDevelopmentProfile);
  // A scheduling preference, not a rollout gate.
  env.ZOEBUILD_DEV_WATCH_INTERVAL_MS ||= "30000";
  return env;
}
