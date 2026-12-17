'use strict';
// Non-spending candidate-image check. Reuse the actual production admission
// policy, never supply a substitute registry or pretend to approve evidence.
function checkCommercialConfiguration({load,env,occurredAt,mark}) {
  const deny=code=>{throw Object.assign(new Error(code),{code});};
  if(env.NODE_ENV!=="production")deny("RELEASE_CHECK_PRODUCTION_REQUIRED");
  const base="src/lib/build/";
  const {PROJECT_TEXT_CANDIDATE:candidate,boundReviewedProjectTextPolicy}=load(base+"projectTextPolicyBounds.ts");
  const {resolveProductionZoeBuildBillingProfile}=load(base+"reviewedAiBillingRegistry.ts");
  const {deriveZoeBuildAttemptReservation}=load(base+"verifiedAiCreditReservationPolicy.ts");
  const {inspectZoeProductionSecrets}=load(base+"zoeProductionBillingGate.ts");
  const policy=resolveProductionZoeBuildBillingProfile(candidate,occurredAt);
  for(const purpose of ["short_text","agent_step"]){
    const bounded=boundReviewedProjectTextPolicy(policy,purpose);
    const ceiling=deriveZoeBuildAttemptReservation({candidate,policy:bounded,occurredAt});
    if(!/^[1-9][0-9]*$/.test(ceiling.maximumUnits))deny("RELEASE_CHECK_RESERVATION_INVALID");
  }
  mark("WORKER_PRODUCTION_TEXT_POLICY");
  inspectZoeProductionSecrets({providerId:candidate.provider,providerKey:env.OPENAI_API_KEY,
    keys:{v1:env.ZOEBUILD_AI_RESULT_KEY_V1,v2:env.ZOEBUILD_AI_RESULT_KEY_V2,v3:env.ZOEBUILD_AI_RESULT_KEY_V3,activeKeyId:env.ZOEBUILD_AI_RESULT_ACTIVE_KEY_ID}});
  mark("WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION");
  const {selectedLiveBuilderRevision}=load("src/lib/billing/productionBuilderCheckoutPolicy.ts");
  if(!selectedLiveBuilderRevision(env))deny("RELEASE_CHECK_LIVE_CATALOG_NOT_SELECTED");
  // Selection is configuration, NOT proof of live Stripe price/portal checks,
  // signed payment fulfillment, refunds, or an end-to-end production checkout.
  mark("WORKER_LIVE_CATALOG_SELECTION");
}
module.exports={checkCommercialConfiguration};
