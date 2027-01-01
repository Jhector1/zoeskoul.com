import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import { accountsStagingConfigured, accountsStagingOrigins } from "@zoeskoul/app-config/accounts";
type Env = Readonly<Record<string, string | undefined>>;

// Offline release check. Verify each service configuration separately. Never put
// the Accounts login or Redis secret into a Payment build or a browser value.
export function checkAccounts(env: Env) {
  if (!accountsStagingConfigured(env)) throw Error("ACCOUNTS_STAGING_INVALID");
  return env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID!;
}
export function checkPayment(env: Env, expectedCluster: string) {
  const db = new URL(env.DATABASE_URL ?? "");
  if (
    !/^[1-9][0-9]{8,19}$/.test(expectedCluster) ||
    env.PAYMENT_DATABASE !== "zoeskoul" ||
    env.PAYMENT_DB_SYSTEM_ID !== expectedCluster ||
    env.ZOEBUILD_STAGING_DB_SYSTEM_ID !== expectedCluster ||
    env.ZOESKOUL_ACCOUNTS_STAGING_DB_SYSTEM_ID !== expectedCluster ||
    env.PAYMENT_ENVIRONMENT !== "test" ||
    env.PAYMENT_PUBLIC_ORIGIN !== "https://payments.zoeskoul.test" ||
    env.APP_ORIGIN !== accountsStagingOrigins.website ||
    env.NEXT_PUBLIC_WEBSITE_ORIGIN !== accountsStagingOrigins.website ||
    env.NEXT_PUBLIC_ZOEBUILD_ORIGIN !== accountsStagingOrigins.builder ||
    env.ZOESKOUL_ACCOUNTS_ORIGIN !== accountsStagingOrigins.accounts ||
    env.KEYCLOAK_ISSUER !== accountsStagingOrigins.issuer ||
    env.PAYMENT_DELEGATION ||
    env.PAYMENT_STORE_DELEGATION ||
    db.protocol !== "postgresql:" ||
    db.host !== platformPostgres.hostPort ||
    db.pathname !== "/zoeskoul" ||
    db.username !== "zoeskoul_payment" ||
    !db.password ||
    db.hash ||
    db.search ||
    !["PLATFORM", "MERCHANT"].every((k) => /^[1-9][0-9]{0,9}$/.test(env["PAYMENT_" + k + "_GENERATION"] ?? "")) ||
    !env.LEARNOIR_STRIPE_SECRET_KEY?.startsWith("sk_test_") ||
    (env.PAYMENT_CONNECT_KEY &&
      (!env.PAYMENT_CONNECT_KEY.startsWith("sk_test_") ||
        env.PAYMENT_CONNECT_KEY === env.LEARNOIR_STRIPE_SECRET_KEY)) ||
    (env.PAYMENT_STRIPE_MODE && (!env.PAYMENT_CONNECT_KEY || !env.PAYMENT_CONNECT_CLIENT_ID)) ||
    (env.PAYMENT_SQUARE_APP_ID && !env.PAYMENT_SQUARE_APP_ID.startsWith("sandbox-")) ||
    (env.PAYMENT_SQUARE_MODE &&
      (!env.PAYMENT_SQUARE_APP_ID || !env.PAYMENT_SQUARE_SECRET || !env.PAYMENT_SQUARE_WEBHOOK_KEY)) ||
    env.PAYMENT_NATCASH_MODE ||
    ["SQUARE", "STRIPE", "MONCASH"].some((k) => {
      const value = env["PAYMENT_" + k + "_MODE"];
      return value && value !== "test";
    })
  )
    throw Error("PAYMENT_STAGING_INVALID");
}
