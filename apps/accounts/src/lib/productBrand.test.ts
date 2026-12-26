import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authenticationProductName } from "@zoeskoul/app-config/signup-product";
import { resolveAccountsEntry } from "./entry";

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("VERCEL_ENV", "production");
  for (const key of ["NEXT_PUBLIC_WEBSITE_ORIGIN", "NEXT_PUBLIC_ZOEBUILD_ORIGIN", "ZOESKOUL_COMMERCE_ORIGIN", "ZOESKOUL_MAIL_ORIGIN", "ZOESKOUL_TRUSTED_BROWSER_ORIGINS", "NEXT_PUBLIC_ZOESKOUL_ADDITIONAL_TRUSTED_BROWSER_ORIGINS", "STUDENT_APP_ORIGIN", "NEXT_PUBLIC_STUDENT_APP_ORIGIN"]) vi.stubEnv(key, "");
});
afterEach(() => vi.unstubAllEnvs());
const brand = (callbackUrl?: string, extra = {}) => {
  const {href} = resolveAccountsEntry({locale: "en", environment: "production", query: {callbackUrl, ...extra}});
  return authenticationProductName(href ? new URL(href).searchParams.get("callbackUrl") ?? "" : "");
};
describe("Accounts product branding", () => {
  it.each([undefined, "/en", "https://zoeskoul.com/fr", "https://evil.example", "/\\evil.example", "https://build.zoeskoul.com.evil.example", "https://accounts.zoeskoul.com/en/authenticate"])("defaults safely for %s", callback => expect(brand(callback)).toBe("ZoeSkoul"));
  it("recognizes an authorized builder deep link", () => expect(brand("https://build.zoeskoul.com/en/projects/a?tab=files")).toBe("ZoeBuild"));
  it("recognizes the existing builder handoff", () => expect(brand(`https://zoeskoul.com/api/auth/build-handoff/issue?state=${"a".repeat(64)}&returnTo=%2Ffr%2Fprojects`)).toBe("ZoeBuild"));
  it("does not trust an arbitrary product label or malformed handoff", () => {
    expect(brand("/en", {product: "zoemail"})).toBe("ZoeSkoul");
    expect(brand("https://zoeskoul.com/api/auth/build-handoff/issue?state=bad")).toBe("ZoeSkoul");
  });
  it("requires an approved and separately configured Mail origin", () => {
    const origin = "https://mail.example.test";
    vi.stubEnv("ZOESKOUL_MAIL_ORIGIN", origin);
    expect(brand(origin)).toBe("ZoeSkoul");
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS", origin);
    expect(brand(origin)).toBe("ZoeMail");
    vi.stubEnv("ZOESKOUL_COMMERCE_ORIGIN", origin);
    expect(brand(origin)).toBe("ZoeSkoul");
  });
  it("supports a distinct approved Commerce origin", () => {
    const origin = "https://commerce.example.test";
    vi.stubEnv("ZOESKOUL_COMMERCE_ORIGIN", origin);
    vi.stubEnv("ZOESKOUL_TRUSTED_BROWSER_ORIGINS", origin);
    expect(brand(origin)).toBe("ZoeCommerce");
  });
});
