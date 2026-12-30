import {NextRequest} from "next/server";
import {GET as creditOffers} from "../credit-packs/route";
async function purchaseReady(request:Request) {
  try {
    const result=await creditOffers(new NextRequest(request));
    if(!result.ok)return false;
    const catalog=await result.json();
    return catalog.available===true && Array.isArray(catalog.packs) && catalog.packs.length>0;
  } catch { return false; }
}
import {admitV1FreeTextOperation} from "@/lib/billing/v1FreeWebsitePlanningAdmission";
import {readLocalTextStatus} from "@/lib/billing/v1LocalTextStatus";
import {mediaCreditReservationGuide} from "@/lib/build/mediaCreditReservationGuide";
import {NextResponse} from "next/server";
import {resolveBuildAccess} from "@zoeskoul/build-application";
import {textReadinessCheck} from "@/lib/build/billingReadinessDetail";
import {conversationRoute} from "@/lib/build/zoeProductionBillingGate";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {getAiCreditBalance,readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {CREDIT_DOMAINS} from "@zoeskoul/platform-server/credits/core";
import {loadCurrentBuildAccessSnapshot} from "@/lib/build/currentBuildAccess";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store"};
const json=(payload:unknown,status=200)=>NextResponse.json(payload,{status,headers});

/** User-scoped ledger read. No synthetic credits, Stripe calls, or billing mutations. */
export async function GET(request:Request){
  let access: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
  try { access = await loadCurrentBuildAccessSnapshot(request, {requireAuthority:true}); }
  catch { return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }
  if(!access.userId)return json({error:"Unauthorized"},401);
  try{
    const decision=resolveBuildAccess(access);
    const ready=(check:()=>unknown)=>{try{check();return true;}catch{return false;}};
    const chat=ready(()=>conversationRoute());
    const free=access.entitlements.length===0;
    const check=textReadinessCheck();
    const [planReason,editReason]=await Promise.all([
      check.reason(free?"freePlan":"paidPlan"),check.reason(free?"freeEdit":"paidEdit"),
    ]);
    const textReadiness={chat,website:!planReason,edit:!editReason};
    const [balance,activity,wallet,localTextAcceptance]=await Promise.all([
      getAiCreditBalance({client:prisma,userId:access.userId}),
      // Recent customer usage is settled consumption, not reservation churn.
      prisma.aiCreditLedgerEntry.findMany({where:{userId:access.userId,kind:"consume",consumedDelta:{gt:0n}},
        select:{kind:true,availableDelta:true,reservedDelta:true,consumedDelta:true,createdAt:true},
        orderBy:[{createdAt:"desc"},{id:"desc"}],take:12}),
      prisma.aiCreditWallet.findUnique({where:{userId:access.userId},select:{riskFrozenAt:true}}),
      readLocalTextStatus(access),
    ]);
    let freeAccountIssue:"eligibility"|"funding"|"storage"|null=null;
    let freeAccount:Awaited<ReturnType<typeof readBuilderFreeMonth>>|null=null;
    let freeTextAccess:{chat:boolean;website:boolean;edit:boolean}|null=null;
    if(access.entitlements.length===0){
      try{freeAccount=await readBuilderFreeMonth({client:prisma,userId:access.userId});}
      catch(error){
        const code=error instanceof Error&&"code" in error?error.code:null;
        if(code!=="V1_FREE_ELIGIBILITY_REQUIRED"&&code!=="V1_FREE_FUNDING_CONFLICT"&&code!=="V1_FREE_STORAGE_CONFLICT")throw error;
        freeAccountIssue=code==="V1_FREE_ELIGIBILITY_REQUIRED"?"eligibility":code==="V1_FREE_FUNDING_CONFLICT"?"funding":"storage";
      }
      if(freeAccount){
        const [website,edit]=freeAccount.kind==="active"?await Promise.all([
          admitV1FreeTextOperation(access,"plan"),admitV1FreeTextOperation(access,"edit")
        ]):[{kind:"denied"},{kind:"denied"}];
        freeTextAccess={chat,website:website.kind==="metered",edit:edit.kind==="metered"};
      }
    }
    return json({
      unit:"ledger_unit",creditDomain:CREDIT_DOMAINS.builder,subscriptionAvailableUnits:balance.subscriptionAvailableUnits,
      purchasedAvailableUnits:balance.purchasedAvailableUnits,reservedUnits:balance.reservedUnits,
      walletFrozen:Boolean(wallet?.riskFrozenAt),
      aiAccess:{canGenerateWithAi:decision.canGenerateWithAi,canEditWithAi:decision.canEditWithAi},
      ...(freeAccount?{freeAccount,freeTextAccess}:{}),
      ...(freeAccountIssue?{freeAccountIssue}:{}),
      ...(localTextAcceptance?{localTextAcceptance}:{}),
      // Compatibility summary only. Current clients use the operation-specific flags.
      billingReviews:{modelProfilesRegistered:textReadiness.website||textReadiness.edit,
        operationalApprovalsRegistered:textReadiness.website||textReadiness.edit},
      textReadiness,
      conversationAccess:{included:true,metered:false,ready:chat},
      meteringStatus:"required",
      creditTopUpsAvailable:!access.supportActor && !wallet?.riskFrozenAt && await purchaseReady(request),
      mediaCreditGuide:mediaCreditReservationGuide(),
      activity:activity.map(item=>({kind:item.kind,availableDeltaUnits:item.availableDelta.toString(),
        reservedDeltaUnits:item.reservedDelta.toString(),consumedDeltaUnits:item.consumedDelta.toString(),at:item.createdAt.toISOString()})),
    });
  }catch{return json({error:"Credit ledger temporarily unavailable"},503);}
}
