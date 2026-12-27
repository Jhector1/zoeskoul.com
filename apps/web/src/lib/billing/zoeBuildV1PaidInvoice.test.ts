import {describe,expect,it,vi} from "vitest";
import type Stripe from "stripe";
import type {BuilderInvoiceProof} from "@zoeskoul/platform-server/billing/platformBuilderInvoiceEvidence";
vi.mock("server-only",()=>({}));
const db=vi.hoisted(()=>({query:vi.fn(),binding:vi.fn(),owner:vi.fn()}));
vi.mock("@/lib/prisma",()=>({prisma:{$queryRaw:db.query,platformBuilderCatalogPriceBinding:{findUnique:db.binding},subscription:{findUnique:db.owner}}}));
import {reconcileV1PaidInvoice,reconcileV1PaidInvoiceFromStripe} from "./zoeBuildV1PaidInvoice.server";

const env = {NODE_ENV:"development",ZOEBUILD_V1_TEST_FULFILLMENT:"1",ZOEBUILD_V1_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64), LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",
  DATABASE_URL:"postgresql://localhost:55432/learnoir_db?schema=public", ZOEBUILD_AI_STRIPE_PRICE_IDS:"price_fixture",ZOEBUILD_AI_STRIPE_PRODUCT_IDS:"prod_fixture"};
function fixture(){
  const subscription={id:"sub_fixture",customer:"cus_fixture",status:"active",livemode:false,metadata:{billingProduct:"builder_ai",userId:"tester"},items:{has_more:false,data:[{price:{id:"price_fixture",product:"prod_fixture",livemode:false,lookup_key:"zoebuild_v1_test_draft_basic"}}]}} as unknown as Stripe.Subscription;
  const proof={evidence:{invoiceId:"in_fixture",subscriptionId:"sub_fixture",customerId:"cus_fixture",priceId:"price_fixture"}} as BuilderInvoiceProof;
  return {input:{invoiceId:"in_fixture",subscription,ownerSaved:true,livemode:false},proof,
    deps:{isBound:vi.fn(async():Promise<boolean|string>=>true),verify:vi.fn(async()=>proof),fulfill:vi.fn(async()=>({kind:"fulfilled" as const}))}};
}
describe("V1 test-only paid invoice bridge",()=>{
  it("does nothing by default and leaves other products untouched",async()=>{
    const f=fixture(); expect(await reconcileV1PaidInvoice(f.input,{...env,ZOEBUILD_V1_TEST_FULFILLMENT:undefined},f.deps)).toBe(false);
    f.input.subscription.items.data[0].price.lookup_key=null;
    expect(await reconcileV1PaidInvoice(f.input,env,f.deps)).toBe(false); expect(f.deps.isBound).not.toHaveBeenCalled();
  });
  it.each([{NODE_ENV:"production"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{DATABASE_URL:"postgresql://remote:55432/learnoir_db"}])("refuses environment %j",async override=>{
    const f=fixture(); await expect(reconcileV1PaidInvoice(f.input,{...env,...override},f.deps)).rejects.toThrow("TEST_ENVIRONMENT_REQUIRED"); expect(f.deps.isBound).not.toHaveBeenCalled();
  });
  it("requires the invoice's owner identity and pinned catalog",async()=>{
    const f=fixture();await expect(reconcileV1PaidInvoice(f.input,{...env,ZOEBUILD_V1_TEST_REVISION_ID:undefined},f.deps)).rejects.toThrow("TEST_ACCOUNT_REQUIRED");
    f.input.subscription.metadata.userId="";await expect(reconcileV1PaidInvoice(f.input,env,f.deps)).rejects.toThrow("TEST_ACCOUNT_REQUIRED");
    expect(f.deps.isBound).not.toHaveBeenCalled();
  });
  it("uses actual owner binding rather than environment account IDs",async()=>{
    const f=fixture();f.input.subscription.metadata.userId="second";
    const testEnv={...env,ZOEBUILD_V1_TEST_USER_ID:undefined};
    f.deps.isBound.mockResolvedValueOnce(false);
    await expect(reconcileV1PaidInvoice(f.input,testEnv,f.deps)).rejects.toThrow("PRICE_NOT_BOUND");
    expect(f.deps.verify).not.toHaveBeenCalled();
    expect(await reconcileV1PaidInvoice(f.input,testEnv,f.deps)).toBe(true);
    expect(f.deps.isBound).toHaveBeenCalledWith("price_fixture",env.ZOEBUILD_V1_TEST_REVISION_ID,"sub_fixture","second");
  });
  it("requires saved ownership and immutable binding before verifying payment",async()=>{
    const f=fixture(); await expect(reconcileV1PaidInvoice({...f.input,ownerSaved:false},env,f.deps)).rejects.toThrow("SUBSCRIPTION_INVALID");
    f.deps.isBound.mockResolvedValue(false); await expect(reconcileV1PaidInvoice(f.input,env,f.deps)).rejects.toThrow("PRICE_NOT_BOUND"); expect(f.deps.verify).not.toHaveBeenCalled();
  });
  it("rejects mismatched proof and propagates provider or ledger errors",async()=>{
    const f=fixture(); f.deps.verify.mockResolvedValueOnce({...f.proof,evidence:{...f.proof.evidence,subscriptionId:"sub_other"}});
    await expect(reconcileV1PaidInvoice(f.input,env,f.deps)).rejects.toThrow("INVOICE_REFERENCE_MISMATCH"); expect(f.deps.fulfill).not.toHaveBeenCalled();
    f.deps.verify.mockRejectedValueOnce(Error("provider unavailable")); await expect(reconcileV1PaidInvoice(f.input,env,f.deps)).rejects.toThrow("provider unavailable");
    f.deps.fulfill.mockRejectedValueOnce(Error("BUILDER_PAYMENT_RISK_RECORDED")); await expect(reconcileV1PaidInvoice(f.input,env,f.deps)).rejects.toThrow("BUILDER_PAYMENT_RISK_RECORDED");
  });
  it("routes verified upgrade commands before monthly grants and never falls through on errors",async()=>{
    const f=fixture();const reconcileUpgrade=vi.fn(async()=>true);
    const deps={...f.deps,reconcileUpgrade};
    expect(await reconcileV1PaidInvoice(f.input,env,deps)).toBe(true);
    expect(reconcileUpgrade).toHaveBeenCalledWith(f.input,"tester",env.ZOEBUILD_V1_TEST_REVISION_ID);
    expect(f.deps.verify).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
    reconcileUpgrade.mockRejectedValueOnce(Error("BUILDER_UPGRADE_COMMAND_REQUIRED"));
    await expect(reconcileV1PaidInvoice(f.input,env,deps)).rejects.toThrow("BUILDER_UPGRADE_COMMAND_REQUIRED");
    expect(f.deps.fulfill).not.toHaveBeenCalled();
    reconcileUpgrade.mockResolvedValueOnce(false);
    expect(await reconcileV1PaidInvoice({...f.input,upgradeOnly:true},env,deps)).toBe(false);
    expect(f.deps.verify).not.toHaveBeenCalled();
    reconcileUpgrade.mockResolvedValueOnce(false);
    expect(await reconcileV1PaidInvoice(f.input,env,deps)).toBe(true);
    expect(f.deps.fulfill).toHaveBeenCalledTimes(1);
  });
  it("passes verified proof only to the atomic ledger",async()=>{
    const f=fixture(); expect(await reconcileV1PaidInvoice(f.input,env,f.deps)).toBe(true); expect(f.deps.verify).toHaveBeenCalledWith("in_fixture"); expect(f.deps.fulfill).toHaveBeenCalledExactlyOnceWith(f.proof);
  });
});

it("fulfills the same scoped Free-only test account after verified checkout",async()=>{
  const f=fixture();
  const freeOnly={...env,ZOEBUILD_V1_TEST_USER_ID:undefined,ZOEBUILD_V1_FREE_TEST_USER_ID:"tester",ZOEBUILD_V1_TEST_FREE_CHECKOUT:"1"};
  expect(await reconcileV1PaidInvoice(f.input,freeOnly,f.deps)).toBe(true);
  expect(f.deps.fulfill).toHaveBeenCalledOnce();
});

const liveEnv={...env,NODE_ENV:"production",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture",
  ZOEBUILD_V1_TEST_FULFILLMENT:undefined,ZOEBUILD_V1_TEST_REVISION_ID:undefined};
function liveFixture(){
  const f=fixture();f.input.livemode=true;f.input.subscription.livemode=true;
  const price=f.input.subscription.items.data[0].price;price.livemode=true;price.lookup_key=null;
  f.deps.isBound.mockResolvedValue("b".repeat(64));
  return f;
}
describe("V1 verified live monthly invoice bridge",()=>{
  it("uses the immutable live price binding and the same verified ledger without test flags",async()=>{
    const f=liveFixture();const reconcileUpgrade=vi.fn(async()=>false);
    expect(await reconcileV1PaidInvoice(f.input,liveEnv,{...f.deps,reconcileUpgrade})).toBe(true);
    expect(f.deps.isBound).toHaveBeenCalledExactlyOnceWith("price_fixture",null,"sub_fixture","tester");
    expect(f.deps.verify).toHaveBeenCalledExactlyOnceWith("in_fixture");
    expect(f.deps.fulfill).toHaveBeenCalledExactlyOnceWith(f.proof);
    expect(reconcileUpgrade).toHaveBeenCalledExactlyOnceWith(f.input,"tester","b".repeat(64));
  });
  it.each([{NODE_ENV:"development"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture"},{LEARNOIR_STRIPE_SECRET_KEY:undefined}])("denies unsafe live configuration %j",async override=>{
    const f=liveFixture();await expect(reconcileV1PaidInvoice(f.input,{...liveEnv,...override},f.deps)).rejects.toThrow("LIVE_ENVIRONMENT_REQUIRED");
    expect(f.deps.isBound).not.toHaveBeenCalled();
  });
  it("denies mixed event modes and test draft prices",async()=>{
    const f=liveFixture();await expect(reconcileV1PaidInvoice({...f.input,livemode:false},liveEnv,f.deps)).rejects.toThrow("LIVE_ENVIRONMENT_REQUIRED");
    f.input.subscription.items.data[0].price.lookup_key="zoebuild_v1_test_draft_basic";
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("LIVE_ENVIRONMENT_REQUIRED");
    expect(f.deps.isBound).not.toHaveBeenCalled();
  });
  it("rejects missing owner, wrong product, wrong price mode and missing binding",async()=>{
    const f=liveFixture();await expect(reconcileV1PaidInvoice({...f.input,ownerSaved:false},liveEnv,f.deps)).rejects.toThrow("LIVE_SUBSCRIPTION_INVALID");
    const price=f.input.subscription.items.data[0].price;price.product="prod_other";
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("LIVE_SUBSCRIPTION_INVALID");
    price.product="prod_fixture";price.livemode=false;
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("LIVE_SUBSCRIPTION_INVALID");
    price.livemode=true;f.deps.isBound.mockResolvedValueOnce(false);
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("PRICE_NOT_BOUND");
    expect(f.deps.verify).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
  });
  it("settles live upgrades using the stored binding, never the selected sale revision",async()=>{
    const f=liveFixture();const reconcileUpgrade=vi.fn(async()=>true);const input={...f.input,upgradeOnly:true as const};
    expect(await reconcileV1PaidInvoice(input,{...liveEnv,ZOEBUILD_V1_LIVE_REVISION_ID:"c".repeat(64)},{...f.deps,reconcileUpgrade})).toBe(true);
    expect(reconcileUpgrade).toHaveBeenCalledExactlyOnceWith(input,"tester","b".repeat(64));
    expect(f.deps.verify).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
    reconcileUpgrade.mockResolvedValueOnce(false);
    await expect(reconcileV1PaidInvoice(input,liveEnv,{...f.deps,reconcileUpgrade})).rejects.toThrow("UPGRADE_COMMAND_REQUIRED");
    f.deps.isBound.mockResolvedValueOnce(true);
    await expect(reconcileV1PaidInvoice(input,liveEnv,{...f.deps,reconcileUpgrade})).rejects.toThrow("PRICE_NOT_BOUND");
  });
  it("rejects mismatched proof and propagates risk and provider errors for webhook retry",async()=>{
    const f=liveFixture();f.deps.verify.mockResolvedValueOnce({...f.proof,evidence:{...f.proof.evidence,customerId:"cus_other"}});
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("INVOICE_REFERENCE_MISMATCH");
    expect(f.deps.fulfill).not.toHaveBeenCalled();
    f.deps.verify.mockRejectedValueOnce(Error("provider unavailable"));
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("provider unavailable");
    f.deps.fulfill.mockRejectedValueOnce(Error("BUILDER_PAYMENT_RISK_RECORDED"));
    await expect(reconcileV1PaidInvoice(f.input,liveEnv,f.deps)).rejects.toThrow("BUILDER_PAYMENT_RISK_RECORDED");
  });
  it("leaves unrelated live learning invoices untouched",async()=>{
    const f=liveFixture();f.input.subscription.metadata.billingProduct="learning";
    f.input.subscription.items.data[0].price.id="price_learning";
    f.input.subscription.items.data[0].price.product="prod_learning";
    expect(await reconcileV1PaidInvoice(f.input,{...liveEnv,STRIPE_PRICE_MONTHLY_ID:"price_learning"},f.deps)).toBe(false);
    expect(f.deps.isBound).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
  });
});

it("fences live fulfillment to the configured production DB17 cluster before provider access",async()=>{
  const f=liveFixture();db.query.mockReset();db.binding.mockReset();db.owner.mockReset();
  try{
    for(const [key,value] of Object.entries(liveEnv))vi.stubEnv(key,value);
    vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID",undefined);
    await expect(reconcileV1PaidInvoiceFromStripe(f.input)).rejects.toThrow("LIVE_DATABASE_IDENTITY_REQUIRED");
    expect(db.query).not.toHaveBeenCalled();
    vi.stubEnv("ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID","123456789");db.query.mockResolvedValueOnce([{ok:false}]);
    await expect(reconcileV1PaidInvoiceFromStripe(f.input)).rejects.toThrow("LIVE_DATABASE_IDENTITY_REQUIRED");
    expect(db.query).toHaveBeenCalledTimes(1);expect(db.query.mock.calls[0]![1]).toBe("123456789");
    expect(db.binding).not.toHaveBeenCalled();expect(db.owner).not.toHaveBeenCalled();
  }finally{vi.unstubAllEnvs();}
});

const stageInvoiceEnv={...env,NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",ZOEBUILD_V1_TEST_CHECKOUT:"1",
  DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",
  ZOEBUILD_STAGING_DB_SYSTEM_ID:"123456789",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123456789"};
it("requires staging database proof before any binding or payment fulfillment",async()=>{
  const f=fixture();
  await expect(reconcileV1PaidInvoice(f.input,stageInvoiceEnv,f.deps)).rejects.toThrow("BUILDER_STAGING_DATABASE_IDENTITY_REQUIRED");
  const verifyStagingDatabase=vi.fn(async()=>false);
  const deps={...f.deps,verifyStagingDatabase};
  await expect(reconcileV1PaidInvoice(f.input,stageInvoiceEnv,deps)).rejects.toThrow("BUILDER_STAGING_DATABASE_IDENTITY_REQUIRED");
  expect(f.deps.isBound).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
  verifyStagingDatabase.mockResolvedValue(true);
  expect(await reconcileV1PaidInvoice(f.input,stageInvoiceEnv,deps)).toBe(true);
  expect(f.deps.fulfill).toHaveBeenCalledOnce();
});
it("rejects live invoice evidence even with a valid staging database",async()=>{
  const f=liveFixture();
  const verifyStagingDatabase=vi.fn(async()=>true);
  await expect(reconcileV1PaidInvoice(f.input,stageInvoiceEnv,{...f.deps,verifyStagingDatabase})).rejects.toThrow("BUILDER_V1_TEST_ENVIRONMENT_REQUIRED");
  expect(f.deps.isBound).not.toHaveBeenCalled();expect(f.deps.fulfill).not.toHaveBeenCalled();
});
