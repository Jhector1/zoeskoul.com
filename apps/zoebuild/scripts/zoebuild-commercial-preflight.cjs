'use strict';
// Non-spending candidate-image check. Reuse the actual production admission
// policy, never supply a substitute registry or pretend to approve evidence.
function checkCommercialConfiguration({load,env,occurredAt,mark}) {
  const deny=code=>{throw Object.assign(new Error(code),{code});};
  if(env.NODE_ENV!=="production")deny("RELEASE_CHECK_PRODUCTION_REQUIRED");
  const base="src/lib/build/";
  const {resolveProductionTextOperation,conversationRoute}=load(base+"zoeProductionBillingGate.ts");
  const {deriveZoeBuildAttemptReservation}=load(base+"verifiedAiCreditReservationPolicy.ts");
  for(const operation of ["freePlan","paidPlan","freeEdit","paidEdit"]){
    const {candidate,policy}=resolveProductionTextOperation(operation,{at:occurredAt});
    const ceiling=deriveZoeBuildAttemptReservation({candidate,policy,occurredAt});
    if(!/^[1-9][0-9]*$/.test(ceiling.maximumUnits))deny("RELEASE_CHECK_RESERVATION_INVALID");
  }
  conversationRoute(undefined,occurredAt);
  mark("WORKER_PRODUCTION_TEXT_POLICY");
  mark("WORKER_PRODUCTION_TEXT_SECRET_CONFIGURATION");
  const {selectedLiveBuilderRevision}=load("src/lib/billing/productionBuilderCheckoutPolicy.ts");
  if(!selectedLiveBuilderRevision(env))deny("RELEASE_CHECK_LIVE_CATALOG_NOT_SELECTED");
  // Selection is configuration, NOT proof of live Stripe price/portal checks,
  // signed payment fulfillment, refunds, or an end-to-end production checkout.
  mark("WORKER_LIVE_CATALOG_SELECTION");
}
module.exports={checkCommercialConfiguration};
