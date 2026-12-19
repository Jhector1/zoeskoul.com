import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {reservePlatformBillingCheckout,type PlatformBillingCheckoutReservationClient,isPlatformCheckoutAttemptId} from "./platformCheckoutReservation";
import type {PlatformBillingProduct} from "./productCatalog";
import {resolvePlatformBillingCatalog} from "./productCatalog";
import {registeredBuilderStripeProducts,stripePriceProductId,verifiedStripePlatformProduct} from "./platformStripeProductIdentity";

type Scope={product:PlatformBillingProduct;providerAccountId:string;livemode:boolean};
type Reservation={billingCheckoutAttemptId:string|null;billingCheckoutReservedAt:Date|null};
type Owner=Reservation&{stripeCustomerId:string|null;email:string|null};
type Session={mode?:string|null;status?:string|null;livemode:boolean;customer:unknown;client_reference_id?:string|null;metadata?:Record<string,string>|null;line_items?:{has_more:boolean;data:readonly {price?:{id:string;product:unknown}|null;quantity?:number|null}[]}|null};
type StripeReader={account:()=>Promise<{id:string}>;sessions:(customer:string)=>Promise<readonly Session[]>};
type Tx=Prisma.TransactionClient;
const accountPattern=/^acct_[A-Za-z0-9_]+$/;
const customerPattern=/^cus_[A-Za-z0-9_]+$/;
const empty:Reservation={billingCheckoutAttemptId:null,billingCheckoutReservedAt:null};

function customerId(value:unknown):string|null{
 return typeof value==="string"?value:value&&typeof value==="object"&&"id" in value&&typeof value.id==="string"?value.id:null;
}
/** Only an exact Stripe-returned subscription session with independently registered
 * price/product and matching user/customer/attempt can classify an old global hold. */
export function classifyLegacyCheckout(input:{sessions:readonly Session[];userId:string;customer:string;attemptId:string;livemode:boolean;env:Readonly<Record<string,string|undefined>>}):PlatformBillingProduct|null{
 const matches=input.sessions.filter(s=>s.metadata?.checkoutAttemptId===input.attemptId);
 if(matches.length!==1)return null;
 const s=matches[0],line=s.line_items?.data[0];
 if(s.mode!=="subscription"||s.livemode!==input.livemode||customerId(s.customer)!==input.customer||
    s.metadata?.userId!==input.userId||s.client_reference_id!==input.userId||
    !["open","complete","expired"].includes(s.status??"")||s.line_items?.has_more!==false||s.line_items.data.length!==1||
    line?.quantity!==1||!line.price||s.metadata.priceId!==line.price.id)return null;
 return verifiedStripePlatformProduct({priceId:line.price.id,stripeProductId:stripePriceProductId(line.price.product),
   subscriptionProductHint:s.metadata.billingProduct??null,catalog:resolvePlatformBillingCatalog(input.env),builderProductIds:registeredBuilderStripeProducts(input.env)});
}
async function lockOwner(tx:Tx,userId:string){
 const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
 return rows.length===1;
}
function key(userId:string,scope:Scope){return {userId_product_livemode:{userId,product:scope.product,livemode:scope.livemode}};}
async function readScoped(tx:Tx,userId:string,scope:Scope):Promise<Reservation>{
 const row=await tx.platformProductCheckoutReservation.findUnique({where:key(userId,scope)});
 if(!row)return empty;
 if(row.provider!=="stripe"||row.providerAccountId!==scope.providerAccountId)throw Error("PRODUCT_CHECKOUT_PROVIDER_SCOPE_CHANGED");
 return {billingCheckoutAttemptId:row.attemptId,billingCheckoutReservedAt:row.reservedAt};
}
/** Same verified platform customer may serve both products; the binding is an
 * independent product/account/mode assertion, never an override of old payment evidence. */
export async function confirmProductBillingIdentity(client:PrismaClient,userId:string,scope:Scope,verifiedCustomerId:string){
 if(!accountPattern.test(scope.providerAccountId)||!customerPattern.test(verifiedCustomerId))throw Error("PRODUCT_BILLING_IDENTITY_INVALID");
 await client.$transaction(async tx=>{
  if(!await lockOwner(tx,userId))throw Error("PLATFORM_BILLING_OWNER_MISSING");
  const owner=await tx.user.findUnique({where:{id:userId},select:{stripeCustomerId:true}});
  if(owner?.stripeCustomerId!==verifiedCustomerId)throw Error("PLATFORM_BILLING_CUSTOMER_CHANGED");
  const identityKey={userId,product:scope.product,provider:"stripe",providerAccountId:scope.providerAccountId,livemode:scope.livemode};
  const existing=await tx.platformBillingIdentity.findUnique({where:{userId_product_provider_providerAccountId_livemode:identityKey}});
  if(existing&&existing.providerCustomerId!==verifiedCustomerId)throw Error("PRODUCT_BILLING_CUSTOMER_REVIEW_REQUIRED");
  if(!existing)await tx.platformBillingIdentity.create({data:{...identityKey,providerCustomerId:verifiedCustomerId}});
 });
}
export function createProductCheckoutAdapter(input:{client:PrismaClient;product:PlatformBillingProduct;stripe:StripeReader;env?:Readonly<Record<string,string|undefined>>}){
 const env=input.env??process.env;
 const livemode=env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_live_")??false;
 const {client}=input;
 let account:Promise<Scope>|null=null;
 function scope(){
  if(!account)account=input.stripe.account().then(a=>{
   if(!accountPattern.test(a.id))throw Error("PLATFORM_STRIPE_ACCOUNT_INVALID");
   return {product:input.product,providerAccountId:a.id,livemode};
  }).catch(e=>{account=null;throw e;});
  return account;
 }
 async function readOwner(userId:string):Promise<Owner|null>{
  return client.user.findUnique({where:{id:userId},select:{stripeCustomerId:true,email:true,billingCheckoutAttemptId:true,billingCheckoutReservedAt:true}});
 }
 /** Migrate only independently classified legacy holds. No missing/unknown session
  * is assumed expired. Owner CAS + scoped insert happen under the same DB lock. */
 async function reconcileLegacy(userId:string,owner:Owner){
  if(!owner.billingCheckoutAttemptId&&!owner.billingCheckoutReservedAt)return;
  if(!owner.billingCheckoutAttemptId||!isPlatformCheckoutAttemptId(owner.billingCheckoutAttemptId)||!owner.billingCheckoutReservedAt||!owner.stripeCustomerId)throw Error("LEGACY_CHECKOUT_REVIEW_REQUIRED");
  const verified=await scope();
  const attempt=owner.billingCheckoutAttemptId;
  const product=classifyLegacyCheckout({sessions:await input.stripe.sessions(owner.stripeCustomerId),userId,customer:owner.stripeCustomerId,attemptId:attempt,livemode,env});
  if(!product)throw Error("LEGACY_CHECKOUT_REVIEW_REQUIRED");
  await client.$transaction(async tx=>{
   if(!await lockOwner(tx,userId))throw Error("PLATFORM_BILLING_OWNER_MISSING");
   const current=await tx.user.findUnique({where:{id:userId},select:{stripeCustomerId:true,billingCheckoutAttemptId:true,billingCheckoutReservedAt:true}});
   if(!current)throw Error("PLATFORM_BILLING_OWNER_MISSING");
   if(!current.billingCheckoutAttemptId&&!current.billingCheckoutReservedAt)return;
   if(current?.stripeCustomerId!==owner.stripeCustomerId||current.billingCheckoutAttemptId!==attempt||current.billingCheckoutReservedAt?.getTime()!==owner.billingCheckoutReservedAt?.getTime())throw Error("LEGACY_CHECKOUT_CHANGED");
   const legacyScope={...verified,product};
   const prior=await readScoped(tx,userId,legacyScope);
   if(prior.billingCheckoutAttemptId&&prior.billingCheckoutAttemptId!==attempt)throw Error("LEGACY_CHECKOUT_SCOPE_CONFLICT");
   if(!prior.billingCheckoutAttemptId)await tx.platformProductCheckoutReservation.create({data:{userId,product,provider:"stripe",providerAccountId:verified.providerAccountId,livemode,attemptId:attempt,reservedAt:owner.billingCheckoutReservedAt!}});
   await tx.user.update({where:{id:userId},data:{billingCheckoutAttemptId:null,billingCheckoutReservedAt:null}});
  });
 }
 async function read(userId:string):Promise<Owner|null>{
  const owner=await readOwner(userId);
  if(!owner)return null;
  await reconcileLegacy(userId,owner);
  const row=await client.platformProductCheckoutReservation.findUnique({where:{userId_product_livemode:{userId,product:input.product,livemode}}});
  if(!row)return {...owner,...empty};
  const verified=await scope();
  if(row.provider!=="stripe"||row.providerAccountId!==verified.providerAccountId)throw Error("PRODUCT_CHECKOUT_PROVIDER_SCOPE_CHANGED");
  return {...owner,billingCheckoutAttemptId:row.attemptId,billingCheckoutReservedAt:row.reservedAt};
 }
 async function reserve(userId:string,attemptId:string,requireVerifiedRetirement=true){
  const owner=await readOwner(userId);
  if(!owner)return {kind:"missing_user" as const};
  await reconcileLegacy(userId,owner);
  const verified=await scope();
  return client.$transaction(async tx=>{
   if(!await lockOwner(tx,userId))return {kind:"missing_user" as const};
   const fresh=await tx.user.findUnique({where:{id:userId},select:{billingCheckoutAttemptId:true,billingCheckoutReservedAt:true}});
   if(fresh?.billingCheckoutAttemptId||fresh?.billingCheckoutReservedAt)throw Error("LEGACY_CHECKOUT_CHANGED");
   // Reuse the canonical retry and retirement rules with a product-scoped port.
   const port:PlatformBillingCheckoutReservationClient={user:{
    findUnique:()=>readScoped(tx,userId,verified),
    updateMany:async({where,data})=>{
     const current=await readScoped(tx,userId,verified);
     if(current.billingCheckoutAttemptId!==where.billingCheckoutAttemptId||
       current.billingCheckoutReservedAt?.getTime()!==(where.billingCheckoutReservedAt as Date|null)?.getTime())return {count:0};
     const next={attemptId:String(data.billingCheckoutAttemptId),reservedAt:data.billingCheckoutReservedAt as Date};
     await tx.platformProductCheckoutReservation.upsert({where:key(userId,verified),create:{userId,product:verified.product,provider:"stripe",providerAccountId:verified.providerAccountId,livemode,...next},update:next});
     return {count:1};
    },
   }};
   return reservePlatformBillingCheckout(userId,attemptId,{client:port,requireVerifiedRetirement});
  });
 }
 async function release(userId:string,attemptId:string):Promise<boolean>{
  if(!isPlatformCheckoutAttemptId(attemptId))return false;
  const verified=await scope();
  return (await client.platformProductCheckoutReservation.deleteMany({where:{userId,product:input.product,provider:"stripe",providerAccountId:verified.providerAccountId,livemode,attemptId}})).count===1;
 }
 return {read,reserve,release,confirmIdentity:async(userId:string,customer:string)=>confirmProductBillingIdentity(client,userId,await scope(),customer)};
}
