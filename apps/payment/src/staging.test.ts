import { accountsStagingOrigins as origins } from "@zoeskoul/app-config/accounts";
import { checkAccounts, checkPayment } from "./staging";
const cluster = "7340000123456789000";
const accounts = {
  NODE_ENV: "production",
  ZOESKOUL_ACCOUNTS_CENTRAL_STAGING: "true",
  ZOESKOUL_ACCOUNTS_CENTRAL_PROD: "false",
  ZOESKOUL_ACCOUNTS_ENTRY_ENABLED: "true",
  ZOESKOUL_ACCOUNTS_LEGACY_SESSION_POLICY: "reauthenticate",
  ZOESKOUL_ACCOUNTS_WEBSITE_ORIGIN: origins.website,
  ZOESKOUL_ACCOUNTS_ORIGIN: origins.accounts,
  KEYCLOAK_ISSUER: origins.issuer,
  ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID: cluster,
  DATABASE_URL: "postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul",
  ZOESKOUL_BUILD_HANDOFF_REDIS_URL: "redis://:fixture@zoebuild-handoff-redis:6379/0",
};
const env = {
  KEYCLOAK_ISSUER: origins.issuer,
  ZOESKOUL_ACCOUNTS_ORIGIN: origins.accounts,
  APP_ORIGIN: origins.website,
  NEXT_PUBLIC_WEBSITE_ORIGIN: origins.website,
  NEXT_PUBLIC_ZOEBUILD_ORIGIN: origins.builder,
  PAYMENT_ENVIRONMENT: "test",
  PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.test",
  PAYMENT_DATABASE: "zoeskoul",
  PAYMENT_DB_SYSTEM_ID: cluster,
  ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID: cluster,
  ZOEBUILD_STAGING_DB_SYSTEM_ID: cluster,
  DATABASE_URL: accounts.DATABASE_URL.replace("zoeskoul_app", "zoeskoul_payment"),
  PAYMENT_PLATFORM_GENERATION: "4",
  PAYMENT_MERCHANT_GENERATION: "2",
  LEARNOIR_STRIPE_SECRET_KEY: "sk_test_fixture",
};
test("staging pins the Accounts cluster and distinct Payment login", () => {
  expect(checkAccounts(accounts)).toBe(cluster);
  expect(() => checkPayment(env, cluster)).not.toThrow();
  expect(() => checkAccounts({ ...accounts, ZOESKOUL_BUILD_HANDOFF_REDIS_URL: "" })).toThrow();
});
test.each([
  { DATABASE_URL: accounts.DATABASE_URL },
  { PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.com" },
  { APP_ORIGIN: undefined },
  { APP_ORIGIN: "" },
  { APP_ORIGIN: "https://zoeskoul.com" },
  { APP_ORIGIN: origins.builder },
  { APP_ORIGIN: origins.website + "/" },
  { NEXT_PUBLIC_ZOEBUILD_ORIGIN: "https://zoebuild.test/" },
  { PAYMENT_DB_SYSTEM_ID: "1" },
  { PAYMENT_MERCHANT_GENERATION: "" },
  { PAYMENT_SQUARE_APP_ID: "live" },
  { PAYMENT_CONNECT_KEY: "sk_live_invalid" },
  { PAYMENT_NATCASH_MODE: "test" },
  { PAYMENT_MONCASH_MODE: "live" },
])("reject mixed staging configuration %j", (change) => {
  expect(() => checkPayment({ ...env, ...change }, cluster)).toThrow();
});

test("canonical Payment must use its own principal even under Accounts staging", () => {
  expect(checkAccounts({ ...accounts, ...env, PAYMENT_RUNTIME: "canonical" })).toBe(cluster);
  expect(() => checkAccounts({ ...accounts, PAYMENT_RUNTIME: "canonical" })).toThrow();
  expect(() => checkAccounts({ ...accounts, ...env })).toThrow();
});
