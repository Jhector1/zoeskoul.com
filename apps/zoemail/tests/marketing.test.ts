import { it, expect, vi } from "vitest";
import { normalizeSendingDomain } from "@zoeskoul/app-config/customer-hostname";
import { listEngine } from "../src/projection";
import { proof, matches } from "../src/engines";
it("preserves IDNA and strips paths without changing the builder host policy", () => {
  expect(normalizeSendingDomain("https://BÜCHER.org/shop")).toBe("xn--bcher-kva.org");
  for (const v of ["ftp://x.org", "https://admin@a.org", "localhost", "x.zoeskoul.com", "127.1", "a..org"])
    expect(() => normalizeSendingDomain(v)).toThrow();
});
it("binds ingress to exact body bytes", () => {
  const secret = "a".repeat(48),
    sig = proof(secret, "body");
  expect(matches(secret, "body", sig)).toBe(true);
  expect(matches(secret, "changed", sig)).toBe(false);
});
it("refuses a shared engine or database", () => {
  const a = {
    url: "http://127.0.0.1:4000",
    database: "a",
    token: "a",
    tenant: "a",
    user: "api",
    passive: true,
  };
  vi.stubEnv("ZOEMAIL_LIST_ENGINES", JSON.stringify({ a, b: { ...a, tenant: "b" } }));
  try {
    expect(() => listEngine("a")).toThrow("MAIL_DENIED");
  } finally {
    vi.unstubAllEnvs();
  }
});
