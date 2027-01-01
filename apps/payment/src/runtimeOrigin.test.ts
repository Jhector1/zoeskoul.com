import { vi } from "vitest";
import { getProductionAppOrigin } from "@zoeskoul/app-config";
import { accountsStagingOrigins } from "@zoeskoul/app-config/accounts";
import { enforceSameOriginPost } from "@zoeskoul/platform-server/http";
import { validateRuntime } from "./security";

const website = getProductionAppOrigin("website");
const builder = getProductionAppOrigin("zoebuild");
const fixture = {
  NODE_ENV: "production",
  PAYMENT_ENVIRONMENT: "live",
  PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.com",
  DATABASE_URL: "postgresql://zoeskoul_payment:fixture@zoeskoul-postgres17:5432/zoeskoul",
  PAYMENT_DATABASE: "zoeskoul",
  PAYMENT_RUNTIME: "canonical",
  APP_ORIGIN: website,
  NEXT_PUBLIC_WEBSITE_ORIGIN: website,
  NEXT_PUBLIC_ZOEBUILD_ORIGIN: builder,
  ZOESKOUL_ACCOUNTS_CENTRAL_PROD: "true",
  ZOESKOUL_ACCOUNTS_CENTRAL_STAGING: "false",
  ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID: "7340000123456789000",
  PAYMENT_DB_SYSTEM_ID: "7340000123456789000",
  ZOESKOUL_ACCOUNTS_ORIGIN: "https://accounts.zoeskoul.com",
  PAYMENT_DELEGATION: "",
  PAYMENT_STORE_DELEGATION: "",
  PAYMENT_NATCASH_MODE: "",
  PAYMENT_STRIPE_MODE: "",
  PAYMENT_SQUARE_MODE: "",
  PAYMENT_MONCASH_MODE: "",
};
beforeEach(() => {
  for (const [key, value] of Object.entries(fixture)) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

test("live Payment accepts the website origin and keeps strict subscription request checks", () => {
  expect(() => validateRuntime()).not.toThrow();
  for (const path of ["checkout", "portal"]) {
    const request = (headers: HeadersInit) => new Request(`${website}/api/billing/${path}`, { method: "POST", headers });
    expect(enforceSameOriginPost(request({ origin: website }))).toBe(true);
    expect(enforceSameOriginPost(request({ referer: website + "/billing" }))).toBe(true);
    expect(enforceSameOriginPost(request({ origin: builder }))).toBe(false);
    expect(enforceSameOriginPost(request({ origin: "https://payments.zoeskoul.com" }))).toBe(false);
    expect(enforceSameOriginPost(request({ origin: "https://foreign.invalid", referer: website }))).toBe(false);
    expect(enforceSameOriginPost(request({}))).toBe(false);
  }
});

test.each([undefined, "", builder, "https://payments.zoeskoul.com", accountsStagingOrigins.website, website + "/"])(
  "live Payment rejects noncanonical APP_ORIGIN %s", (value) => {
    vi.stubEnv("APP_ORIGIN", value);
    expect(() => validateRuntime()).toThrow("PAYMENT_REJECTED");
  },
);

test("even the isolated staging fixture requires its own website origin", () => {
  for (const [key, value] of Object.entries({
    PAYMENT_ENVIRONMENT: "test",
    PAYMENT_PUBLIC_ORIGIN: "https://payments.zoeskoul.test",
    DATABASE_URL: "postgresql://v18runtime:fixture@127.0.0.1:55491/payment_v18",
    PAYMENT_DATABASE: "payment_v18",
    NEXT_PUBLIC_WEBSITE_ORIGIN: accountsStagingOrigins.website,
    NEXT_PUBLIC_ZOEBUILD_ORIGIN: accountsStagingOrigins.builder,
    APP_ORIGIN: accountsStagingOrigins.website,
  })) vi.stubEnv(key, value);
  expect(() => validateRuntime()).not.toThrow();
  vi.stubEnv("APP_ORIGIN", website);
  expect(() => validateRuntime()).toThrow("PAYMENT_REJECTED");
});
