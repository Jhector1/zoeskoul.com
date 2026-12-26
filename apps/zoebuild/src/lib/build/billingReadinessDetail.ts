import { readProductionAiBillingRegistry, textOperations, type ProductionAiBillingRegistry } from "./productionAiBillingRegistry";
import { assertZoeProductionBillingReady, conversationRoute, resolveProductionTextOperation } from "./zoeProductionBillingGate";
import { validateProductionZoeBuildBillingRegistry } from "./reviewedAiBillingRegistry";
import { billingFailureReason } from "./zoeBillingDiagnostic";
import { summarizeBillingApprovalHealth, type BillingApprovalHealth } from "./billingApprovalHealth";

function refusal(check:()=>unknown) {
  try { check(); return null; } catch (error) { return billingFailureReason(error); }
}

/** Protected, read-only observation of this process. No provider, account or ledger calls. */
export function billingReadinessDetail(at=new Date(), snapshot?:ProductionAiBillingRegistry) {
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
  const models=(registry?.profiles??[]).map(profile=>{
    const {provider,model,verifiedAt}=profile.evidence;
    const key=provider+"/"+model;
    const candidate={provider,model,tier:"economy",reason:"operator inspection"} as const;
    const review=registry!.priceReviews.find(r=>r.provider===provider&&r.model===model)!;
    const ops=registry!.operationalReviews.find(r=>r.provider===provider&&r.model===model)!;
    const approvalError=refusal(()=>validateProductionZoeBuildBillingRegistry(registry!,candidate,at));
    const reason=approvalError??refusal(()=>assertZoeProductionBillingReady(candidate,at,registry!));
    const health=summarizeBillingApprovalHealth([verifiedAt,review.observedAt,ops.reviewedAt],now,!reason,profile.pricingCatalog[0]?.effectiveUntil);
    return {key,pricingVersion:profile.pricingVersionId,approvalError,reason,health,
      reviewDue:now-Date.parse(ops.reviewedAt)>=7*86400000,
      affected:operations.filter(item=>item.model===key&&!item.ready).map(item=>item.operation)};
  });
  const invalidModels=registry?.invalidModels??[];
  const deadline=models.map(m=>m.health.expiresAt).filter((date):date is string=>!!date).sort()[0]??null;
  const summary:BillingApprovalHealth={observedAt:now,expiresAt:deadline,state:
    models.some(m=>m.health.state==="expired")?"expired":
    publicationError||invalidModels.length||operations.some(item=>!item.ready)||models.some(m=>m.reason)?"unavailable":
    models.some(m=>m.health.state==="renewal_due")?"renewal_due":"ready"};
  return {schema:"zoebuild.billing-detail.v2",summary,publicationError,invalidModels,changedModels:registry?.changedModels??[],models,operations};
}
