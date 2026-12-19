import {describe,it,expect,vi} from "vitest";
import Stripe from "stripe";
import {getPrismaClient} from "@zoeskoul/db";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
import {releasePlatformBillingCheckoutReservation,type PlatformBillingCheckoutReservationClient} from "@zoeskoul/platform-server/billing/platformCheckoutReservation";
import {collectPlatformSubscriptionPages} from "@zoeskoul/platform-server/billing/platformSubscriptionLifecycle";
vi.mock("server-only",()=>({}));

const OLD_ATTEMPT="db867cca-18ae-4c44-b0c1-df3b2d8b033e";
// One distinct, stable idempotency identity for this explicitly approved recovery.
const REPLACEMENT_ATTEMPT="f7ac908e-cb77-4bb8-9dd6-f09ee4b7fa66";
const PRICE="price_1UheMFQ7NgL1u0bJqXgdf2z7";
const fixture="zoebuild-free-v1-acceptance";
const email="zoebuild-free-v1@example.invalid";
const idOf=(value:string|{id:string}|null|undefined)=>typeof value==="string"?value:value?.id??null;

describe.runIf(process.env.ZOEBUILD_V1_FREE_CHECKOUT_ACCEPTANCE==="RECOVER_ONE_EXPIRED_TEST_CHECKOUT")("V1 controlled expired Free Checkout recovery",()=>{
 it("replaces exactly the verified unpaid expired Basic session, preserving the customer and Free funding",async()=>{
  vi.stubEnv("NODE_ENV","development");
  const client=getPrismaClient();
  try{
   const userId=process.env.ZOEBUILD_V1_FREE_TEST_USER_ID??"";
   const secret=process.env.LEARNOIR_STRIPE_SECRET_KEY??"";
   const oldSessionId=process.env.ZOEBUILD_V1_EXPIRED_CHECKOUT_SESSION_ID??"";
   const {builderV1FreeCheckoutAcceptanceAllowed}=await import("./builderV1DraftCheckout");
   if(userId!==fixture||!builderV1FreeCheckoutAcceptanceAllowed(userId)||!secret.startsWith("sk_test_")||!/^cs_test_[A-Za-z0-9]+$/.test(oldSessionId)||["ZOEBUILD_V1_TEST_FREE_CHECKOUT","ZOEBUILD_V1_TEST_CHECKOUT","ZOEBUILD_V1_TEST_FULFILLMENT"].some(key=>process.env[key]!=="1"))throw Error("FREE_CHECKOUT_RECOVERY_PILOT_REQUIRED");
   const [identity]=await client.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});
   const owner=await client.user.findUniqueOrThrow({where:{id:userId}});
   if(owner.email!==email||!owner.emailVerified||!owner.stripeCustomerId||Boolean(owner.billingCheckoutAttemptId)!==Boolean(owner.billingCheckoutReservedAt)||(owner.billingCheckoutAttemptId&&owner.billingCheckoutAttemptId!==OLD_ATTEMPT))throw Error("FREE_CHECKOUT_RECOVERY_OWNER_UNVERIFIED");
   const customerId=owner.stripeCustomerId;
   const stripe=new Stripe(secret);
   const customer=await stripe.customers.retrieve(customerId);
   if(customer.deleted||customer.livemode!==false||customer.metadata.userId!==userId||customer.email!==email)throw Error("FREE_CHECKOUT_RECOVERY_CUSTOMER_UNVERIFIED");
   const old=await stripe.checkout.sessions.retrieve(oldSessionId,{expand:["line_items"]});
   if(old.id!==oldSessionId||old.livemode!==false||old.mode!=="subscription"||old.status!=="expired"||old.payment_status!=="unpaid"||old.subscription||idOf(old.customer)!==customerId||old.client_reference_id!==userId||old.metadata?.userId!==userId||old.metadata?.checkoutAttemptId!==OLD_ATTEMPT||old.metadata?.billingProduct!=="builder_ai"||old.metadata?.priceId!==PRICE||old.metadata?.useTrial!=="false"||old.line_items?.has_more!==false||old.line_items.data.length!==1||old.line_items.data[0]?.price?.id!==PRICE||old.line_items.data[0]?.quantity!==1)throw Error("FREE_CHECKOUT_RECOVERY_SESSION_UNVERIFIED");
   const sessions=await collectPlatformSubscriptionPages({listPage:cursor=>stripe.checkout.sessions.list({customer:customerId,limit:100,...(cursor?{starting_after:cursor}:{})})});
   const subscriptions=await collectPlatformSubscriptionPages({listPage:cursor=>stripe.subscriptions.list({customer:customerId,status:"all",limit:100,...(cursor?{starting_after:cursor}:{})})});
   if(sessions.length!==1||sessions[0]?.id!==oldSessionId||sessions[0]?.status!=="expired"||subscriptions.length!==0||await client.subscription.count({where:{userId}})!==0)throw Error("FREE_CHECKOUT_RECOVERY_OTHER_BILLING_HISTORY_NO_RETRY");
   expect(await client.aiCreditLot.count({where:{userId,kind:{not:"free_monthly"}}})).toBe(0);
   const ledgerCount=await client.aiCreditLedgerEntry.count({where:{userId}});
   const storage=await client.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:{userId,resource:"build_managed_binary_bytes"}}});
   // Release only the exact provider-confirmed terminal attempt, using the same
   // compare-and-release helper as the signed webhook. Never reset the customer.
   if(owner.billingCheckoutAttemptId===OLD_ATTEMPT){
    await releasePlatformBillingCheckoutReservation(userId,OLD_ATTEMPT,{client:client as unknown as PlatformBillingCheckoutReservationClient});
   }
   const current=await client.user.findUniqueOrThrow({where:{id:userId}});
   if(current.stripeCustomerId!==customerId||current.billingCheckoutAttemptId||current.billingCheckoutReservedAt)throw Error("FREE_CHECKOUT_RECOVERY_CONCURRENT_CHANGE_NO_RETRY");
   const before=await readBuilderFreeMonth({client,userId});
   expect(before).toMatchObject({kind:"active",monthlyUnits:"30000",availableUnits:"29995",storageBytes:"1073741824"});
   const {startBuilderPlatformCheckout}=await import("./platformStripeProvider");
   const result=await startBuilderPlatformCheckout({userId,priceId:PRICE,checkoutAttemptId:REPLACEMENT_ATTEMPT,locale:"en"});
   expect(result.kind).toBe("created");
   const url=new URL(result.url??"");
   expect(url.protocol).toBe("https:");expect(url.hostname).toBe("checkout.stripe.com");
   const after=await client.user.findUniqueOrThrow({where:{id:userId}});
   expect(after.stripeCustomerId).toBe(customerId);
   expect(after.billingCheckoutAttemptId).toBeNull();
   expect(await client.platformProductCheckoutReservation.findUnique({where:{userId_product_livemode:{userId,product:"builder_ai",livemode:false}}})).toMatchObject({attemptId:REPLACEMENT_ATTEMPT});
   expect(await client.aiCreditLedgerEntry.count({where:{userId}})).toBe(ledgerCount);
   expect(await client.aiCreditLot.count({where:{userId,kind:{not:"free_monthly"}}})).toBe(0);
   expect(await client.platformResourceAccount.findUniqueOrThrow({where:{userId_resource:{userId,resource:"build_managed_binary_bytes"}}})).toEqual(storage);
   const replacements=await collectPlatformSubscriptionPages({listPage:cursor=>stripe.checkout.sessions.list({customer:customerId,limit:100,...(cursor?{starting_after:cursor}:{})})});
   const replacement=replacements.find(s=>s.metadata?.checkoutAttemptId===REPLACEMENT_ATTEMPT);
   if(replacements.length!==2||!replacement||replacement.livemode!==false||replacement.status!=="open"||replacement.payment_status!=="unpaid"||replacement.url!==url.href||replacement.metadata?.priceId!==PRICE||idOf(replacement.customer)!==customerId)throw Error("FREE_CHECKOUT_RECOVERY_RESULT_UNVERIFIED_NO_RETRY");
   console.log("V1_FREE_CHECKOUT_RECOVERY_CREATED=PASS");
   console.log("EXISTING_CUSTOMER_PRESERVED=YES");
   console.log("FREE_LEDGER_AND_STORAGE_UNCHANGED=YES");
   console.log("OPEN_TEST_CHECKOUT_LOCALLY="+url.href);
  }finally{await client.$disconnect();vi.unstubAllEnvs();}
 },60000);
});
