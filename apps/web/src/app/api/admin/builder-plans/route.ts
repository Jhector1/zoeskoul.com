import {delegateBilling} from "@zoeskoul/platform-server/payment";
import { createHash } from "node:crypto";
import { requireAdmin } from "@/lib/admin/requireAdmin";
import { appCorsJson, appCorsPreflight, applyAppCorsHeaders, isAppOriginAllowed } from "@/lib/http/appCors";
import { prisma } from "@/lib/prisma";
import { getStripe } from "@/lib/stripe";
import { resolvePlatformBillingCatalog, requirePlatformPriceForProduct } from "@zoeskoul/platform-server/billing/productCatalog";
import { parseBuilderPackageDrafts, reviewBuilderPackageDrafts } from "@zoeskoul/platform-server/billing/platformBuilderPlans";
import { registeredBuilderStripeProducts, stripePriceProductId, requireVerifiedBuilderStripePrice } from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
async function deny(req: Request) {
  if (!isAppOriginAllowed(req)) return appCorsJson(req,{error:"Forbidden."},{status:403});
  const denied = await requireAdmin(req);
  return denied ? applyAppCorsHeaders(req,denied) : null;
}
export function OPTIONS(req:Request) { return appCorsPreflight(req); }
export async function GET(req:Request) {
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("web","admin/builder-plans",req);
    if(delegated)return delegated;
  }
  const denied=await deny(req); if(denied)return denied;
  const revisions=await prisma.platformBuilderCatalogRevision.findMany({orderBy:[{createdAt:"desc"},{id:"desc"}],take:20});
  const priceIds=resolvePlatformBillingCatalog(process.env).filter(p=>p.product==="builder_ai").map(p=>p.priceId);
  return appCorsJson(req,{revisions,priceIds});
}
/** Review and persist only. Never create Stripe products, checkout or grants. */
export async function POST(req:Request) {
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("web","admin/builder-plans",req);
    if(delegated)return delegated;
  }
  const denied=await deny(req); if(denied)return denied;
  let drafts:ReturnType<typeof parseBuilderPackageDrafts>;
  try { drafts=parseBuilderPackageDrafts(await req.json()); }
  catch {return appCorsJson(req,{error:"Invalid three-plan draft."},{status:400});}
  const catalog=resolvePlatformBillingCatalog(process.env);
  const products=registeredBuilderStripeProducts(process.env);
  try {
    if(new Set(drafts.map(d=>d.key)).size!==3 || new Set(drafts.map(d=>d.priceId)).size!==3)throw Error("Duplicate plan");
    for(const draft of drafts)requirePlatformPriceForProduct({catalog,product:"builder_ai",priceId:draft.priceId});
  }catch{return appCorsJson(req,{error:"Use three distinct registered Builder prices."},{status:400});}
  let prices;
  try {
    const stripe=getStripe();
    prices=await Promise.all(drafts.map(async d=>{
      const price=await stripe.prices.retrieve(d.priceId);
      if(price.id!==d.priceId || price.livemode!==(process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_")??false))throw Error("Price identity mismatch");
      requireVerifiedBuilderStripePrice({catalog,priceId:price.id,stripeProductId:stripePriceProductId(price.product),builderProductIds:products});
      return price;
    }));
  }catch{return appCorsJson(req,{error:"Stripe price verification unavailable."},{status:503});}
  let plans;
  try{plans=reviewBuilderPackageDrafts({catalog,verifiedPrices:prices,drafts});}
  catch{return appCorsJson(req,{error:"Plan prices or allowances failed review."},{status:400});}
  // Stable ordering comes from the shared reviewer. Same reviewed content => same revision.
  const id=createHash("sha256").update(JSON.stringify(plans)).digest("hex");
  const json=plans.map(p=>({...p,features:[...p.features]}));
  await prisma.platformBuilderCatalogRevision.createMany({data:[{id,plans:json}],skipDuplicates:true});
  const revision=await prisma.platformBuilderCatalogRevision.findUniqueOrThrow({where:{id}});
  return appCorsJson(req,{revision},{status:200});
}
