import {getPrismaClient} from "@zoeskoul/db";
import {dailyTextSpend,textReservationCeiling} from "@zoeskoul/platform-server/ai-credits/ledger";
import {deriveZoeBuildAttemptReservation} from "./verifiedAiCreditReservationPolicy";
import {readProductionAiBillingRegistry,textOperations,type ProductionAiBillingRegistry} from "./productionAiBillingRegistry";
import {assertZoeProductionBillingReady,conversationRoute,resolveProductionTextOperation} from "./zoeProductionBillingGate";
import {billingFailureReason} from "./zoeBillingDiagnostic";
import {PROJECT_TEXT_CANDIDATE} from "./projectTextPolicyBounds";

function refusal(check:()=>void) {
  try { check(); return null; } catch (error) { return billingFailureReason(error); }
}

/** Share one optional, read-only daily usage query across the requested
 * operations. No budget data leaves the protected diagnostic. */
export function textReadinessCheck(at=new Date(),readUsed=(date:Date)=>dailyTextSpend(getPrismaClient(),date)){
  let used:Promise<bigint>|undefined;
  async function remaining(limit?:string){
    if(!limit)return null;
    try{
      const left=BigInt(limit)-await (used??=readUsed(at));
      return left>0n?left:0n;
    }catch{return null;}
  }
  async function reason(operation:Exclude<typeof textOperations[number],"conversation">,registry?:ProductionAiBillingRegistry){
    try{
      const {candidate,policy,dailyTextBudgetUsdNano:limit}=resolveProductionTextOperation(operation,{registry,at});
      if(!limit)return null;
      const left=await remaining(limit);
      if(left===null)return "AI_BILLING_BUDGET_UNAVAILABLE";
      const {maximumUnits}=deriveZoeBuildAttemptReservation({policy,candidate,occurredAt:at});
      return textReservationCeiling(BigInt(maximumUnits),policy.conversion)>left?"AI_BILLING_BUDGET_EXHAUSTED":null;
    }catch(error){return billingFailureReason(error);}
  }
  return {reason,remaining};
}

/** Report local runtime state only. A diagnostic never authorizes spending. */
export async function billingReadinessDetail(at=new Date(),snapshot?:ProductionAiBillingRegistry,
  readUsed?:(date:Date)=>Promise<bigint>) {
  let registry=snapshot;
  let publicationError:string|null=null;
  if(!registry)try { registry=readProductionAiBillingRegistry(); }
  catch(error){ publicationError=billingFailureReason(error); }

  const limit=registry?.dailyTextBudgetUsdNano;
  const check=textReadinessCheck(at,readUsed);
  const remaining=await check.remaining(limit);
  const operations=await Promise.all(textOperations.map(async operation=>{
    const legacyChat=operation==="conversation"&&!process.env.ZOEBUILD_CONVERSATION_ROUTE;
    const model=legacyChat||registry?.schemaVersion===1
      ?PROJECT_TEXT_CANDIDATE.provider+"/"+PROJECT_TEXT_CANDIDATE.model:registry?.routes?.[operation]??null;
    const reason=legacyChat?refusal(()=>conversationRoute(undefined,at)):publicationError??
      (operation==="conversation"?refusal(()=>conversationRoute(registry,at)):await check.reason(operation,registry));
    return {operation,model,ready:!reason,reason};
  }));
  const models=(registry?.profiles??[]).map(profile=>{
    const {provider,model}=profile.evidence;
    const key=provider+"/"+model;
    const {effectiveFrom,effectiveUntil}=profile.pricingCatalog[0]!;
    const reason=refusal(()=>assertZoeProductionBillingReady({provider,model,tier:"economy",reason:"diagnostic"},at,registry!));
    return {key,pricingVersion:profile.pricingVersionId,effectiveFrom,effectiveUntil:effectiveUntil??null,reason,
      affected:operations.filter(item=>item.model===key&&!item.ready&&
        (item.operation!=="conversation"||process.env.ZOEBUILD_CONVERSATION_ROUTE)).map(item=>item.operation)};
  });
  const invalidModels=registry?.invalidModels??[];
  const expiresAt=models.map(m=>m.effectiveUntil).filter((date):date is string=>!!date).sort()[0]??null;
  const observedAt=at.getTime();
  const state=expiresAt&&Date.parse(expiresAt)<=observedAt?"expired":
    publicationError||invalidModels.length||operations.some(o=>!o.ready)||models.some(m=>m.reason)?"unavailable":"ready";
  return {schema:"zoebuild.billing-detail.v2",summary:{observedAt,expiresAt,state},publicationError,
    budget:limit?{dailyTextBudgetUsdNano:limit,remainingUsdNano:remaining?.toString()??null}:null,
    invalidModels,changedModels:registry?.changedModels??[],models,operations};
}
