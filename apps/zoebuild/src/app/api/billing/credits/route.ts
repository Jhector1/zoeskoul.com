import {readLocalTextStatus} from "@/lib/billing/v1LocalTextStatus";
import {NextResponse} from "next/server";
import {resolveBuildAccess} from "@zoeskoul/build-application";
import {resolveProductionZoeBuildBillingProfile} from "@/lib/build/reviewedAiBillingRegistry";
import {PROJECT_TEXT_CANDIDATE} from "@/lib/build/projectTextPolicyBounds";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {getAiCreditBalance} from "@zoeskoul/platform-server/ai-credits/ledger";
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
    const [balance,activity,wallet,localTextAcceptance]=await Promise.all([
      getAiCreditBalance({client:prisma,userId:access.userId}),
      prisma.aiCreditLedgerEntry.findMany({where:{userId:access.userId},
        select:{kind:true,availableDelta:true,reservedDelta:true,createdAt:true},
        orderBy:{createdAt:"desc"},take:12}),
      prisma.aiCreditWallet.findUnique({where:{userId:access.userId},select:{riskFrozenAt:true}}),
      readLocalTextStatus(access),
    ]);
    let productionReviewed=false;
    try { resolveProductionZoeBuildBillingProfile(PROJECT_TEXT_CANDIDATE); productionReviewed=true; }
    catch { /* No valid current approval. Keep the ledger view available. */ }
    return json({
      unit:"ledger_unit",creditDomain:CREDIT_DOMAINS.builder,subscriptionAvailableUnits:balance.subscriptionAvailableUnits,
      purchasedAvailableUnits:balance.purchasedAvailableUnits,reservedUnits:balance.reservedUnits,
      walletFrozen:Boolean(wallet?.riskFrozenAt),
      aiAccess:{canGenerateWithAi:decision.canGenerateWithAi,canEditWithAi:decision.canEditWithAi},
      ...(localTextAcceptance?{localTextAcceptance}:{}),
      billingReviews:{
        modelProfilesRegistered:productionReviewed,
        operationalApprovalsRegistered:productionReviewed,
      },
      meteringStatus:"required",
      creditTopUpsAvailable:false,
      activity:activity.map(item=>({kind:item.kind,availableDeltaUnits:item.availableDelta.toString(),
        reservedDeltaUnits:item.reservedDelta.toString(),at:item.createdAt.toISOString()})),
    });
  }catch{return json({error:"Credit ledger temporarily unavailable"},503);}
}
