import {describe,expect,it,vi} from "vitest";
import {assertBuilderStripeEnvironment,isBuilderStagingBillingConfigured,verifyBuilderStagingBillingDatabase,assertBuilderStagingBillingDatabase} from "./platformBuilderFreePolicy";
const env={NODE_ENV:"production",ZOEBUILD_BILLING_ENVIRONMENT:"staging",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture",
  ZOEBUILD_V1_TEST_CHECKOUT:"1",ZOEBUILD_V1_TEST_FULFILLMENT:"1",ZOEBUILD_V1_TEST_REVISION_ID:"a".repeat(64),
  ZOEBUILD_STAGING_DB_SYSTEM_ID:"123456789",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"123456789",
  DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public"};
describe("Explicit production-built staging billing",()=>{
 it("admits only the configured staging environment",()=>{expect(isBuilderStagingBillingConfigured(env)).toBe(true);expect(()=>assertBuilderStripeEnvironment(env)).not.toThrow();});
 it.each([{ZOEBUILD_BILLING_ENVIRONMENT:undefined},{ZOEBUILD_BILLING_ENVIRONMENT:"unknown"},{NODE_ENV:"development"},{LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"},{ZOEBUILD_V1_TEST_CHECKOUT:"0"},{ZOEBUILD_V1_TEST_FULFILLMENT:"0"},{ZOEBUILD_V1_TEST_REVISION_ID:"bad"},{ZOEBUILD_V1_LIVE_REVISION_ID:"a".repeat(64)},{ZOEBUILD_STAGING_DB_SYSTEM_ID:"987654321"},{DATABASE_URL:"postgresql://zoeskoul_app:fixture@remote:5432/zoeskoul"},{DATABASE_URL:env.DATABASE_URL+"&options=-cfoo"},{DATABASE_URL:env.DATABASE_URL+"&host=remote"}])("rejects unsafe staging configuration %j",override=>{
  const changed={...env,...override};expect(isBuilderStagingBillingConfigured(changed)).toBe(false);expect(()=>assertBuilderStripeEnvironment(changed)).toThrow();
 });
 it("requires actual matching connected-cluster evidence and rejects unavailable identity",async()=>{
  const query=vi.fn(async()=>[{ok:true}]);const client={$queryRaw:query} as unknown as Parameters<typeof verifyBuilderStagingBillingDatabase>[0];
  await expect(verifyBuilderStagingBillingDatabase(client,env)).resolves.toBe(true);
  expect(query.mock.calls).toHaveLength(1);
  query.mockResolvedValueOnce([{ok:false}]);await expect(assertBuilderStagingBillingDatabase(client,env)).rejects.toThrow("BUILDER_STAGING_DATABASE_IDENTITY_REQUIRED");
  query.mockResolvedValueOnce([]);await expect(verifyBuilderStagingBillingDatabase(client,env)).resolves.toBe(false);
  query.mockRejectedValueOnce(Error("database offline"));await expect(assertBuilderStagingBillingDatabase(client,env)).rejects.toThrow("database offline");
 });
 it("does not change ordinary production live or local development configuration",()=>{
  expect(()=>assertBuilderStripeEnvironment({NODE_ENV:"production",LEARNOIR_STRIPE_SECRET_KEY:"sk_live_fixture"})).not.toThrow();
  expect(()=>assertBuilderStripeEnvironment({NODE_ENV:"development",LEARNOIR_STRIPE_SECRET_KEY:"sk_test_fixture"})).not.toThrow();
 });
});
