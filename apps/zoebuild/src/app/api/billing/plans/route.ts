import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {isBuilderStagingBilling} from "@zoeskoul/platform-server/billing/platformBuilderFreePolicy";
import { NextResponse } from "next/server";
import { loadCurrentBuildAccessSnapshot } from "@/lib/build/currentBuildAccess";
import { listBuilderPlatformPlans,readBuilderV1FreeCheckoutOffers,readBuilderLiveBillingPlans } from "@/lib/billing/platformStripeProvider";
import { prisma } from "@zoeskoul/platform-server/prisma";
import {builderFreeStorageBytes,builderMonthlyCreditUnits,readBuilderCommercialRevision} from "@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy";
import { readBuilderCapabilityRevision } from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import { readReviewedBuilderCatalog } from "@zoeskoul/platform-server/billing/platformBuilderPaidPeriod";
export const runtime="nodejs";
export const dynamic="force-dynamic";
function json(body:Record<string,unknown>,status=200){return NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});}
/** Builder SaaS plans; this endpoint never reads merchant commerce providers. */
export async function GET(request:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("zoebuild","billing/plans",request);
    if(delegated)return delegated;
  }
 let access: Awaited<ReturnType<typeof loadCurrentBuildAccessSnapshot>>;
 try { access = await loadCurrentBuildAccessSnapshot(request, {requireAuthority:true}); }
 catch { return json({code:"SESSION_AUTHORITY_UNAVAILABLE"},503); }
 if(!access.userId)return json({error:"Unauthorized"},401);
 try {
  const commercial=await readBuilderCommercialRevision(prisma).catch(()=>null);
  const freeOffer=commercial?{monthlyUnits:builderMonthlyCreditUnits(commercial.configuration.freeMonthlyCredits).toString(),storageBytes:builderFreeStorageBytes(commercial.configuration).toString()}:null;
  const staging=isBuilderStagingBilling(process.env);
  if(!staging&&process.env.NODE_ENV==="production"&&process.env.ZOEBUILD_V1_LIVE_REVISION_ID){
   return json({...await readBuilderLiveBillingPlans(access.userId,access.entitlements?.length===0),freeOffer});
  }
  const catalog=await listBuilderPlatformPlans();
  // Drafts are not public sale offers. Only development may preview a reviewed
  // revision, and its amounts must still match the current provider catalog.
  if(!staging&&process.env.NODE_ENV!=="development")return json({...catalog,freeOffer,packagePreview:null});
  const capabilityPolicy=await readBuilderCapabilityRevision(prisma).catch(()=>null);
  const unavailable = (status:string) => json({...catalog,freeOffer,capabilityPolicy,packagePreview:null,packagePreviewStatus:status});
  try {
   const revision=staging?await prisma.platformBuilderCatalogRevision.findUnique({where:{id:process.env.ZOEBUILD_V1_TEST_REVISION_ID!}}):await prisma.platformBuilderCatalogRevision.findFirst({orderBy:[{createdAt:"desc"},{id:"desc"}]});
   if(!revision)return unavailable("NO_REVIEWED_REVISION");
   let reviewed:ReturnType<typeof readReviewedBuilderCatalog>;
   try { reviewed=readReviewedBuilderCatalog(revision); }
   catch { return unavailable("CATALOG_INTEGRITY_INVALID"); }
   if(!reviewed.every(p=>catalog.plans.some(q=>q.priceId===p.priceId&&q.currency===p.currency&&q.unitAmountMinor===p.unitAmountMinor&&q.interval===p.interval&&q.intervalCount===p.intervalCount)))
    return unavailable("PROVIDER_PRICE_MISMATCH");
   const freeCheckoutOffers=access.entitlements?.length===0
    ?await readBuilderV1FreeCheckoutOffers(access.userId,revision.id,reviewed).catch(()=>[])
    :[];
   // The published configuration is independent of immutable reviewed pricing.
   return json({...catalog,freeOffer,capabilityPolicy,checkoutMode:"test",freeCheckoutOffers,packagePreviewStatus:"READY",packagePreview:reviewed.map(({key,monthlyCredits,nativeStorageBytes,currency,unitAmountMinor,features})=>({key,monthlyCredits,nativeStorageBytes,currency,unitAmountMinor,features:[...features],state:"draft" as const}))});
  }catch{return unavailable("CATALOG_READ_FAILED");}
 }
 catch{return json({error:"Builder plans unavailable"},503);}
}
