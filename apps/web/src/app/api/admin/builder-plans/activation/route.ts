import {delegateBilling} from "@zoeskoul/platform-server/payment";
import {requireAdmin} from "@/lib/admin/requireAdmin";
import {auth} from "@/lib/auth";
import {prisma} from "@/lib/prisma";
import {getStripe} from "@/lib/stripe";
import {appCorsJson,appCorsPreflight,applyAppCorsHeaders,isAppOriginAllowed,isAppMutationOriginAllowed} from "@/lib/http/appCors";
import {readLimitedHandoffJson} from "@/lib/auth/buildHandoffBody";
import {verifyBuilderLivePlatformDatabase} from "@/lib/billing/builderPlatformDatabaseIdentity";
import {readBuilderCommercialRevision} from "@zoeskoul/platform-server/billing/platformBuilderCommercialPolicy";
import {readBuilderLiveCatalogSelection,publishBuilderLiveCatalog} from "@zoeskoul/platform-server/billing/platformBuilderLiveCatalog";
import {readReviewedBuilderCatalog} from "@zoeskoul/platform-server/billing/platformBuilderPaidPeriod";
import {resolvePlatformBillingCatalog} from "@zoeskoul/platform-server/billing/productCatalog";
import {registeredBuilderStripeProducts,requireVerifiedBuilderStripePrice,stripePriceProductId} from "@zoeskoul/platform-server/billing/platformStripeProductIdentity";
import {requireRestrictedLivePortalConfiguration} from "@zoeskoul/platform-server/billing/platformPortalLifecycle";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(req:Request,body:Record<string,unknown>,status=200)=>appCorsJson(req,body,{status});
async function deny(req:Request){if(!isAppOriginAllowed(req))return json(req,{error:"Forbidden"},403);const denied=await requireAdmin(req);return denied?applyAppCorsHeaders(req,denied):null;}
function configured(){return process.env.NODE_ENV==="production"&&/^sk_live_[A-Za-z0-9_]+$/.test(process.env.LEARNOIR_STRIPE_SECRET_KEY??"")&&/^[a-f0-9]{64}$/.test(process.env.ZOEBUILD_V1_LIVE_REVISION_ID??"");}
export function OPTIONS(req:Request){return appCorsPreflight(req);}
export async function GET(req:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("web","admin/builder-plans/activation",req);
    if(delegated)return delegated;
  }
 const denied=await deny(req);if(denied)return denied;
 try{
  if(!configured()||!await verifyBuilderLivePlatformDatabase(prisma))return json(req,{publicationAllowed:false,selection:null,commercialRevisionId:null,activeCatalogRevisionId:null});
  const [selection,commercial]=await Promise.all([readBuilderLiveCatalogSelection(prisma),readBuilderCommercialRevision(prisma)]);
  return json(req,{publicationAllowed:true,selection,commercialRevisionId:commercial.id,activeCatalogRevisionId:selection?.configuration.catalogRevisionId??process.env.ZOEBUILD_V1_LIVE_REVISION_ID});
 }catch{return json(req,{error:"Catalog activation unavailable"},503);}
}
export async function POST(req:Request){
  if(process.env.PAYMENT_DELEGATION){
    const delegated=await delegateBilling("web","admin/builder-plans/activation",req);
    if(delegated)return delegated;
  }
 if(!isAppMutationOriginAllowed(req))return json(req,{error:"Forbidden"},403);
 const denied=await deny(req);if(denied)return denied;
 if(req.headers.get("Content-Type")?.split(";")[0]?.trim().toLowerCase()!=="application/json")return json(req,{error:"JSON required"},415);
 if(!configured())return json(req,{error:"Live release configuration required"},403);
 const actorId=(await auth())?.user?.id;
 if(typeof actorId!=="string"||!actorId.trim()||actorId.length>160)return json(req,{error:"Authenticated operator required"},403);
 let expectedRevisionId:string|null,commercialRevisionId:string,catalogRevisionId:string;
 try{
  const body=await readLimitedHandoffJson(req,4096);
  if(!body||Object.keys(body).sort().join(",")!=="catalogRevisionId,commercialRevisionId,expectedRevisionId"||!(body.expectedRevisionId===null||(typeof body.expectedRevisionId==="string"&&body.expectedRevisionId.trim()&&body.expectedRevisionId.length<=64))||typeof body.commercialRevisionId!=="string"||!body.commercialRevisionId.trim()||body.commercialRevisionId.length>64||typeof body.catalogRevisionId!=="string"||! /^[a-f0-9]{64}$/.test(body.catalogRevisionId))throw Error();
  expectedRevisionId=body.expectedRevisionId;commercialRevisionId=body.commercialRevisionId;catalogRevisionId=body.catalogRevisionId;
 }catch{return json(req,{error:"Invalid catalog activation request"},400);}
 try{
  if(!await verifyBuilderLivePlatformDatabase(prisma))return json(req,{error:"Platform database identity could not be verified"},403);
  const current=await readBuilderLiveCatalogSelection(prisma);
  if((current?.id??null)!==expectedRevisionId)throw Error("BUILDER_CAPABILITY_REVISION_CONFLICT");
  const revision=await prisma.platformBuilderCatalogRevision.findUnique({where:{id:catalogRevisionId}});
  if(!revision)return json(req,{error:"Reviewed catalog not found"},404);
  const plans=readReviewedBuilderCatalog(revision),stripe=getStripe(),catalog=resolvePlatformBillingCatalog(process.env),products=registeredBuilderStripeProducts(process.env);
  await requireRestrictedLivePortalConfiguration({configurationId:process.env.ZOESKOUL_STRIPE_LIVE_PORTAL_CONFIGURATION_ID,retrieveConfiguration:id=>stripe.billingPortal.configurations.retrieve(id)});
  const prices=await Promise.all(plans.map(async plan=>{
   const price=await stripe.prices.retrieve(plan.priceId);
   if(price.id!==plan.priceId)throw Error("BUILDER_PRICE_IDENTITY_MISMATCH");
   requireVerifiedBuilderStripePrice({catalog,priceId:price.id,stripeProductId:stripePriceProductId(price.product),builderProductIds:products});
   return price;
  }));
  const selection=await publishBuilderLiveCatalog({client:prisma,expectedRevisionId,commercialRevisionId,catalogRevisionId,actorId,prices});
  return json(req,{selection,activeCatalogRevisionId:selection.configuration.catalogRevisionId,commercialRevisionId,publicationAllowed:true});
 }catch(e){
  if(e instanceof Error&&["BUILDER_CAPABILITY_REVISION_CONFLICT","BUILDER_PRICE_BINDING_CONFLICT","BUILDER_COMMERCIAL_OFFER_PRICE_MISMATCH"].includes(e.message))return json(req,{error:"Catalog or commercial proposal changed, or a price already belongs to a different revision. Reload and review distinct registered prices.",code:e.message},409);
  return json(req,{error:"Live catalog verification or publication unavailable"},503);
 }
}
