import {describe,it,expect,vi} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
vi.mock("server-only",()=>({}));

describe.runIf(process.env.ZOEBUILD_V1_FREE_CHECKOUT_ACCEPTANCE==="CREATE_ONE_TEST_CHECKOUT")("V1 controlled Free-to-paid Checkout",()=>{
 it("opens one canonical Basic test Checkout for the settled Free fixture",async()=>{
  vi.stubEnv("NODE_ENV","development");
  const userId=process.env.ZOEBUILD_V1_FREE_TEST_USER_ID??"";
  const {builderV1FreeCheckoutAcceptanceAllowed}=await import("./builderV1DraftCheckout");
  if(userId!=="zoebuild-free-v1-acceptance"||!builderV1FreeCheckoutAcceptanceAllowed(userId)||process.env.ZOEBUILD_V1_TEST_FREE_CHECKOUT!=="1"||process.env.ZOEBUILD_V1_TEST_CHECKOUT!=="1"||process.env.ZOEBUILD_V1_TEST_FULFILLMENT!=="1"||!process.env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_"))throw Error("FREE_CHECKOUT_PILOT_REQUIRED");
  const client=getPrismaClient();
  try{
   const [identity]=await client.$queryRaw<Array<{db:string;schema:string;port:number;replica:boolean}>>`SELECT current_database() AS db,current_schema() AS schema,inet_server_port() AS port,pg_is_in_recovery() AS replica`;
   expect(identity).toMatchObject({db:"learnoir_db",schema:"public",port:55432,replica:false});
   const owner=await client.user.findUniqueOrThrow({where:{id:userId}});
   if(owner.email!=="zoebuild-free-v1@example.invalid"||owner.stripeCustomerId||owner.billingCheckoutAttemptId||owner.billingCheckoutReservedAt)throw Error("FREE_CHECKOUT_ALREADY_ATTEMPTED_NO_RETRY");
   const before=await readBuilderFreeMonth({client,userId});
   expect(before).toMatchObject({kind:"active",monthlyUnits:"50000",availableUnits:"49995",storageBytes:"1073741824"});
   const {startBuilderPlatformCheckout}=await import("./platformStripeProvider");
   const result=await startBuilderPlatformCheckout({userId,priceId:"price_1UheMFQ7NgL1u0bJqXgdf2z7",checkoutAttemptId:"db867cca-18ae-4c44-b0c1-df3b2d8b033e",locale:"en"});
   expect(result.kind).toBe("created");
   const url=new URL(result.url??"");
   expect(url.protocol).toBe("https:");expect(url.hostname).toBe("checkout.stripe.com");
   expect(await client.aiCreditLot.count({where:{userId,kind:{not:"free_monthly"}}})).toBe(0);
   console.log("V1_FREE_CHECKOUT_CREATED=PASS");
   console.log("OPEN_TEST_CHECKOUT_LOCALLY="+url.href);
  }finally{await client.$disconnect();vi.unstubAllEnvs();}
 },60000);
});
