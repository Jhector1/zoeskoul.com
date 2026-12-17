import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  websiteOrigin: "http://localhost:3000",
  zoebuildOrigin: "https://zoebuild-editor.localhost",
}));
vi.mock("@/lib/auth/buildHandoff", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/buildHandoff")>();
  return { ...actual, requireHandoffOrigins: () => ({ ...mocks }) };
});
import { GET } from "./route";

const headers = {
  host: "zoebuild-editor.localhost",
  "x-forwarded-host": "zoebuild-editor.localhost",
  "x-forwarded-proto": "https",
};
const path = "/api/auth/handoff/start?returnTo=%2Fen%2Fprojects%2Fabc&locale=en";
afterEach(() => {
  vi.unstubAllEnvs();
  mocks.zoebuildOrigin = "https://zoebuild-editor.localhost";
});

describe("canonical native HTTPS handoff in development", () => {
  it.each(["https://localhost:3004", "http://127.0.0.1:3004", "https://zoebuild-editor.localhost"])(
    "uses the fixed Web login authority with internal request origin %s", async (origin) => {
      vi.stubEnv("NODE_ENV", "development");
      const res = await GET(new NextRequest(origin + path, { headers }));
      expect(res.status).toBe(303);
      const destination = new URL(res.headers.get("location")!);
      expect(destination.origin).toBe(mocks.websiteOrigin);
      expect(destination.pathname).toBe("/en/authenticate");
      const issuer = new URL(destination.searchParams.get("callbackUrl")!);
      expect(issuer.origin).toBe(mocks.websiteOrigin);
      expect(issuer.pathname).toBe("/api/auth/build-handoff/issue");
      expect(issuer.searchParams.get("returnTo")).toBe("/en/projects/abc");
      expect(issuer.searchParams.get("state")).toMatch(/^[a-f0-9]{64}$/);
      const cookie = res.headers.get("set-cookie")!;
      expect(cookie).toContain("__Host-zoebuild-handoff=");
      expect(cookie).toMatch(/;\s*HttpOnly/i);
      expect(cookie).toMatch(/;\s*Secure/i);
      expect(cookie).toMatch(/;\s*SameSite=Lax/i);
      expect(cookie).toMatch(/;\s*Path=\//i);
      expect(cookie).not.toMatch(/;\s*Domain=/i);
      expect(res.headers.get("cache-control")).toBe("no-store");
    });
  it.each([
    { ...headers, host: "evil.example" },
    { ...headers, host: "localhost:3004" },
    { ...headers, "x-forwarded-proto": "http" },
    { ...headers, "x-forwarded-proto": "https,http" },
    { ...headers, "x-forwarded-host": "evil.example" },
    { ...headers, "x-forwarded-host": "zoebuild-editor.localhost,evil.example" },
    { host: headers.host },
    { "x-forwarded-host": headers.host, "x-forwarded-proto": "https" },
  ])("fails closed without relocation or verifier for invalid ingress", async (invalid) => {
    vi.stubEnv("NODE_ENV", "development");
    const h = new Headers();
    for (const [name, value] of Object.entries(invalid)) {
      if (typeof value === "string") h.set(name, value);
    }
    const res = await GET(new NextRequest(mocks.zoebuildOrigin + path, { headers: h }));
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
  it("retires the obsolete HTTP builder handoff", async () => {
    vi.stubEnv("NODE_ENV", "development");
    mocks.zoebuildOrigin = "http://localhost:3004";
    const res = await GET(new NextRequest(mocks.zoebuildOrigin + path, {
      headers: { host: "localhost:3004", "x-forwarded-proto": "http" },
    }));
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
  });
  it("does not honor an untrusted external return path", async () => {
    const res = await GET(new NextRequest(mocks.zoebuildOrigin +
      "/api/auth/handoff/start?returnTo=https%3A%2F%2Fevil.example", { headers }));
    const target = new URL(res.headers.get("location")!);
    const issuer = new URL(target.searchParams.get("callbackUrl")!);
    expect(issuer.searchParams.get("returnTo")).toBe("/en/projects");
  });
});
