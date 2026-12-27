import { describe, expect, it } from "vitest";
import { assertBuilderV1DraftCheckoutBlocked, authorizeBuilderV1TestCheckout } from "./builderV1DraftCheckout";

describe("Builder V1 draft checkout stop", () => {
  it.each(["basic", "intermediate", "advanced"])("blocks %s lookup key", key => {
    expect(() => assertBuilderV1DraftCheckoutBlocked({lookup_key:`zoebuild_v1_test_draft_${key}_usd_monthly`})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  });
  it("blocks draft metadata even when the lookup key is absent", () => {
    expect(() => assertBuilderV1DraftCheckoutBlocked({metadata:{zoebuild_release:"v1-test-draft"}})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  });
  it("preserves the existing non-draft price policy", () => {
    expect(() => assertBuilderV1DraftCheckoutBlocked({lookup_key:null,metadata:{}})).not.toThrow();
  });
});

const revisionId="a".repeat(64);
const pilot={userId:"tester",price:{id:"price_fixture",livemode:false,lookup_key:"zoebuild_v1_test_draft_basic",currency:"usd",unit_amount:1500,recurring:{interval:"month",interval_count:1}},
  binding:{priceId:"price_fixture",revisionId,packageKey:"basic"},plan:{priceId:"price_fixture",key:"basic",currency:"usd",unitAmountMinor:1500,interval:"month",intervalCount:1},
  env:{NODE_ENV:"development",ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_REVISION_ID:revisionId,LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",DATABASE_URL:"postgresql://localhost:55432/learnoir_db?schema=public"}};
describe("Bound V1 checkout local pilot",()=>{
  it("allows exactly the approved bound test price",()=>expect(()=>authorizeBuilderV1TestCheckout(pilot)).not.toThrow());
  it.each([{ZOEBUILD_V1_TEST_CHECKOUT:undefined},{ZOEBUILD_V1_TEST_FULFILLMENT:undefined},{NODE_ENV:"production"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{DATABASE_URL:"postgresql://remote:55432/learnoir_db"},{DATABASE_URL:"not a URL"},{ZOEBUILD_V1_TEST_REVISION_ID:"b".repeat(64)}])("denies unsafe configuration %j",override=>expect(()=>authorizeBuilderV1TestCheckout({...pilot,env:{...pilot.env,...override}})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED"));
  it("allows any authenticated account to reach the independently owned checkout lifecycle",()=>{
    const second={...pilot,userId:"second",env:{...pilot.env,ZOEBUILD_V1_TEST_USER_ID:undefined}};
    expect(()=>authorizeBuilderV1TestCheckout(second)).not.toThrow();
    expect(()=>authorizeBuilderV1TestCheckout({...second,userId:""})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
    expect(()=>authorizeBuilderV1TestCheckout({...second,env:{...second.env,NODE_ENV:"production"}})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  });
  it("requires a binding and matching reviewed amount",()=>{
    for(const change of [{binding:null},{plan:null},{price:{...pilot.price,unit_amount:1501}},{price:{...pilot.price,livemode:true}},{price:{...pilot.price,lookup_key:null}},{plan:{...pilot.plan,key:"advanced"}}])expect(()=>authorizeBuilderV1TestCheckout({...pilot,...change})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  });
  it("preserves non-V1 price policy",()=>expect(()=>authorizeBuilderV1TestCheckout({...pilot,price:{...pilot.price,lookup_key:null},binding:null,plan:null,env:{}})).not.toThrow());
});

it("does not require either designated identity or a separate Free checkout flag",()=>{
  const input={...pilot,env:{...pilot.env,ZOEBUILD_V1_TEST_USER_ID:undefined,ZOEBUILD_V1_FREE_TEST_USER_ID:undefined,ZOEBUILD_V1_TEST_FREE_CHECKOUT:"0"}};
  expect(()=>authorizeBuilderV1TestCheckout(input)).not.toThrow();
});

it("does not permit unbound production or live prices to bypass the release stop",()=>{
  const unbound={...pilot,price:{...pilot.price,lookup_key:null},binding:null,plan:null};
  expect(()=>authorizeBuilderV1TestCheckout({...unbound,env:{...pilot.env,NODE_ENV:"production"}})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  expect(()=>authorizeBuilderV1TestCheckout({...unbound,price:{...unbound.price,livemode:true}})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
});

const stageCheckoutEnv={...pilot.env,NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",
  DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",
  ZOEBUILD_STAGING_DB_SYSTEM_ID:"123456789",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123456789"};
it("admits only a bound staging price after actual database verification",()=>{
  expect(()=>authorizeBuilderV1TestCheckout({...pilot,env:stageCheckoutEnv})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  expect(()=>authorizeBuilderV1TestCheckout({...pilot,env:stageCheckoutEnv,stagingDatabaseVerified:true})).not.toThrow();
  for(const env of [{...stageCheckoutEnv,LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{...stageCheckoutEnv,ZOEBUILD_V1_LIVE_REVISION_ID:revisionId},{...stageCheckoutEnv,ZOEBUILD_STAGING_DB_SYSTEM_ID:"987654321"}])
    expect(()=>authorizeBuilderV1TestCheckout({...pilot,env,stagingDatabaseVerified:true})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
  expect(()=>authorizeBuilderV1TestCheckout({...pilot,env:stageCheckoutEnv,stagingDatabaseVerified:true,binding:null})).toThrow("BUILDER_V1_DRAFT_CHECKOUT_DISABLED");
});
