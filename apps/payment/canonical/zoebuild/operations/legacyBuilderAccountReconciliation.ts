import "server-only";
import Stripe from "stripe";
import {prisma} from "@zoeskoul/platform-server/prisma";
import {resolvePlatformBillingCatalog} from "@zoeskoul/platform-server/billing/productCatalog";
import {registeredBuilderStripeProducts,stripePriceProductId,verifiedStripePlatformProduct} from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";
import {readBuilderProductCheckout} from "@/lib/billing/platformStripeProvider";
import {createHash} from "node:crypto";

const missing=(e:unknown)=>e!==null&&typeof e==="object"&&"code" in e&&e.code==="resource_missing";
const customerID=(c:Stripe.Subscription["customer"])=>typeof c==="string"?c:c.id;
const validCustomer=(v:string)=>/^cus_[A-Za-z0-9_]+$/.test(v);
/** Automatic account-entry repair of historical learning projections.
 * Unknown Builder/payment history is never reclassified or deleted. */
export async function reconcileLegacyBuilderAccount(userId:string):Promise<void>{
 const owner=await prisma.user.findUnique({where:{id:userId},select:{stripeCustomerId:true,billingCheckoutAttemptId:true,billingCheckoutReservedAt:true}});
 if(!owner)return;
 if(owner.billingCheckoutAttemptId||owner.billingCheckoutReservedAt)await readBuilderProductCheckout(userId);
 const rows=await prisma.subscription.findMany({where:{userId,billingProduct:null},
  select:{id:true,stripeSubscriptionId:true,stripeCustomerId:true,priceId:true,updatedAt:true,status:true,currentPeriodEnd:true,trialEnd:true,cancelAtPeriodEnd:true},take:25});
 if(!rows.length)return;
 const key=process.env.LEARNOIR_STRIPE_SECRET_KEY?.trim();
 if(!key?.startsWith("sk_live_")||!owner.stripeCustomerId||!validCustomer(owner.stripeCustomerId))return;
 const stripe=new Stripe(key);
 const current=await stripe.customers.retrieve(owner.stripeCustomerId);
 if(current.deleted||current.id!==owner.stripeCustomerId||!("livemode" in current)||current.livemode!==true)return;
 const account=await stripe.accounts.retrieve();
 if(!/^acct_[A-Za-z0-9_]+$/.test(account.id))return;
 const catalog=resolvePlatformBillingCatalog(process.env),products=registeredBuilderStripeProducts(process.env);
 for(const row of rows){
  if(!/^sub_[A-Za-z0-9_]+$/.test(row.stripeSubscriptionId)||!validCustomer(row.stripeCustomerId))continue;
  let remote:Stripe.Subscription|null=null;
  try{remote=await stripe.subscriptions.retrieve(row.stripeSubscriptionId,{expand:["items.data.price"]});}
  catch(e){if(!missing(e))throw e;}
  if(remote){
   const price=remote.items.data[0]?.price;
   if(remote.id!==row.stripeSubscriptionId||remote.livemode!==true||customerID(remote.customer)!==owner.stripeCustomerId||
      row.stripeCustomerId!==owner.stripeCustomerId||remote.items.has_more||remote.items.data.length!==1||
      (remote.metadata.userId&&remote.metadata.userId!==userId)||
      (row.priceId&&row.priceId!==price?.id)||verifiedStripePlatformProduct({
       priceId:price?.id??null,stripeProductId:stripePriceProductId(price?.product),
       subscriptionProductHint:remote.metadata.billingProduct??null,catalog,builderProductIds:products})!=="learning")continue;
   await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    const fresh=await tx.user.findUnique({where:{id:userId},select:{stripeCustomerId:true}});
    if(fresh?.stripeCustomerId!==owner.stripeCustomerId)return;
    await tx.subscription.updateMany({where:{id:row.id,userId,billingProduct:null,updatedAt:row.updatedAt,
      stripeCustomerId:row.stripeCustomerId,priceId:row.priceId},data:{billingProduct:"learning"}});
   });
   continue;
  }
  // Existing receipt predicate excludes any linked events, Builder catalog
  // price/payment, nonterminal state, reassigned customer or drift. Require
  // independently missing remote subscription AND historical customer.
  if(row.stripeCustomerId===owner.stripeCustomerId||row.status!=="canceled"||
     row.currentPeriodEnd||row.trialEnd||row.cancelAtPeriodEnd)continue;
  try{const old=await stripe.customers.retrieve(row.stripeCustomerId);if(!old.deleted)continue;}
  catch(e){if(!missing(e))throw e;}
  const evidence=createHash("sha256").update(JSON.stringify([account.id,row.stripeSubscriptionId,row.stripeCustomerId,
    owner.stripeCustomerId,row.updatedAt.toISOString(),"live-subscription-missing","historic-customer-missing-or-deleted"])).digest("hex");
  const rejected=new Error("LEGACY_HISTORY_PREDICATE_REJECTED");
  try{
   await prisma.$transaction(async tx=>{
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
    if(await tx.platformSubscriptionHistoryReview.findUnique({where:{subscriptionId:row.id}}))return;
    await tx.platformSubscriptionHistoryReview.create({data:{subscriptionId:row.id,ownerId:userId,
      historicalCustomerId:row.stripeCustomerId,reviewedCurrentCustomerId:owner.stripeCustomerId!,
      reviewedPriceId:row.priceId,subscriptionUpdatedAt:row.updatedAt,reviewedBy:"zoebuild-verified-live-legacy-reconciliation",
      evidenceReference:"sha256:"+evidence}});
    const result=await tx.$queryRaw<Array<{valid:boolean}>>`SELECT public.zoebuild_reviewed_legacy_subscription(${row.id}) AS valid`;
    if(result.length!==1||result[0]?.valid!==true)throw rejected;
   });
  }catch(e){if(e!==rejected)throw e;}
 }
}
