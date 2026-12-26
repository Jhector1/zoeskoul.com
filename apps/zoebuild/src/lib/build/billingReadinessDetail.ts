import { changedControls, verificationWindow } from "./billingVerification";
import { deriveZoeBuildAttemptReservation } from "./verifiedAiCreditReservationPolicy";
import { textExposureCeiling,textExposureUsed } from "@zoeskoul/platform-server/ai-credits/ledger";
import { getPrismaClient } from "@zoeskoul/db";
import { readProductionAiBillingRegistry, textOperations, type ProductionAiBillingRegistry } from "./productionAiBillingRegistry";
import { assertZoeProductionBillingReady, conversationRoute, resolveProductionTextOperation } from "./zoeProductionBillingGate";
import { validateProductionZoeBuildBillingRegistry } from "./reviewedAiBillingRegistry";
import { billingFailureReason } from "./zoeBillingDiagnostic";
import { summarizeBillingApprovalHealth, type BillingApprovalHealth } from "./billingApprovalHealth";

function refusal(check:()=>unknown) {
  try { check(); return null; } catch (error) { return billingFailureReason(error); }
}

/** Read-only. Query the ledger only while continuity is in use. */
async function readUsed(price:string,since:Date){return textExposureUsed(getPrismaClient(),price,since);}
export async function billingReadinessDetail(at=new Date(), snapshot?:ProductionAiBillingRegistry,used=readUsed) {
  const now=at.getTime();
  let registry=snapshot;
  let publicationError:string|null=null;
  if (!registry) try { registry=readProductionAiBillingRegistry(); }
  catch (error) { publicationError=billingFailureReason(error); }
  const operations=textOperations.map(operation=>{
    const legacyChat=operation==="conversation" && !process.env.ZOEBUILD_CONVERSATION_ROUTE;
    const reason=legacyChat ? refusal(()=>conversationRoute(undefined,at)) : publicationError ??
      refusal(()=>operation==="conversation" ? conversationRoute(registry,at) : resolveProductionTextOperation(operation,{registry,at}));
    const model=legacyChat || registry?.schemaVersion===1 ? "openai/gpt-6-luna" : registry?.routes?.[operation]??null;
    return {operation,model,ready:reason===null,reason};
  });
  const models=await Promise.all((registry?.profiles??[]).map(async profile=>{
    const {provider,model,verifiedAt}=profile.evidence;
    const key=provider+"/"+model;
    const candidate={provider,model,tier:"economy",reason:"operator inspection"} as const;
    const review=registry!.priceReviews.find(r=>r.provider===provider&&r.model===model)!;
    const ops=registry!.operationalReviews.find(r=>r.provider===provider&&r.model===model)!;
    const approvalError=refusal(()=>validateProductionZoeBuildBillingRegistry(registry!,candidate,at));
    let reason=approvalError??refusal(()=>assertZoeProductionBillingReady(candidate,at,registry!));
    const price=profile.pricingCatalog[0]!;
    const v=ops.verification;
    const window=v&&verificationWindow(v,at);
    const time=(ms?:number)=>ms?new Date(ms).toISOString():null;
    const affectedRoutes=operations.filter(item=>item.model===key&&
      (item.operation!=="conversation"||process.env.ZOEBUILD_CONVERSATION_ROUTE));
    let remainingUsdNano:string|null=null;
    if(window?.mode==="degraded"&&v&&!reason){
      try{
        const left=BigInt(v.policy.exposureUsdNano)-await used(profile.pricingVersionId,new Date(window.start));
        remainingUsdNano=(left>0n?left:0n).toString();
        for(const route of affectedRoutes){
          if(!route.ready||route.operation==="conversation")continue;
          const {policy}=resolveProductionTextOperation(route.operation,{registry,at});
          const {maximumUnits}=deriveZoeBuildAttemptReservation({policy,candidate,occurredAt:at});
          if(textExposureCeiling(BigInt(maximumUnits),policy.conversion)>left){
            route.ready=false;
            route.reason="AI_BILLING_EXPOSURE_EXHAUSTED";
          }
        }
        if(left<=0n||affectedRoutes.length&&affectedRoutes.every(item=>item.reason==="AI_BILLING_EXPOSURE_EXHAUSTED"))
          reason="AI_BILLING_EXPOSURE_EXHAUSTED";
      }catch{
        reason="AI_BILLING_EXPOSURE_UNAVAILABLE";
        for(const route of affectedRoutes)if(route.ready){route.ready=false;route.reason=reason;}
      }
    }
    const warning=!!window&&(window.mode==="degraded"||window.warning);
    const health=summarizeBillingApprovalHealth([verifiedAt,review.observedAt,ops.reviewedAt],now,!reason,price.effectiveUntil,warning);
    return {key,pricingVersion:profile.pricingVersionId,approvalError,reason,health,
      effectiveFrom:price.effectiveFrom,effectiveUntil:price.effectiveUntil??null,
      priceInEffect:Date.parse(price.effectiveFrom)<=now&&(!price.effectiveUntil||now<Date.parse(price.effectiveUntil)),
      reviewDue:now-Date.parse(ops.reviewedAt)>=7*86400000,
      controlsRequiringReview:v?changedControls(v.policy,provider):null,
      verification:{source:v?.policy.sourceUrl??null,lastSuccess:v?.lastSuccess?.observedAt??null,
        nextScheduled:reason==="AI_BILLING_PRICE_EXPIRED"?null:time(window?.next),lastAttempt:v?.attemptedAt??null,outcome:v?.outcome??"unconfigured"},
      continuity:{state:reason?"blocked":window?.mode??"blocked",deadline:time(window?.end),
        limitUsdNano:v?.policy.exposureUsdNano??null,remainingUsdNano},
      affected:affectedRoutes.filter(item=>!item.ready).map(item=>item.operation)};
  }));
  const invalidModels=registry?.invalidModels??[];
  const deadline=models.map(m=>m.health.expiresAt).filter((date):date is string=>!!date).sort()[0]??null;
  const summary:BillingApprovalHealth={observedAt:now,expiresAt:deadline,state:
    models.some(m=>m.health.state==="expired")?"expired":
    publicationError||invalidModels.length||operations.some(item=>!item.ready)||models.some(m=>m.reason)?"unavailable":
    models.some(m=>m.health.state==="renewal_due")?"renewal_due":"ready"};
  return {schema:"zoebuild.billing-detail.v2",summary,publicationError,invalidModels,changedModels:registry?.changedModels??[],models,operations};
}
