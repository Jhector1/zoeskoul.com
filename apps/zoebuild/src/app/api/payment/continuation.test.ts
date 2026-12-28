import { describe, it, expect, vi, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { supportedLocales } from "@zoeskoul/app-config";
import { supportRouteAllowed } from "@/lib/auth/supportPolicy";
import { SESSION_COOKIE } from "@/lib/auth/buildHandoff";
import { GET } from "./callback/[provider]/route";
import { merchantRequest } from "@/lib/billing/merchantPayment";
vi.mock("@/lib/billing/merchantPayment", () => ({ merchantRequest: vi.fn() }));
const origin = "https://zoebuild.test";
function call(provider = "square") {
  vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN", origin);
  return GET(new NextRequest(origin + "/api/payment/callback/" + provider + "?state=synthetic"), {
    params: Promise.resolve({ provider }),
  });
}
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});
describe("merchant continuations", () => {
  it.each(supportedLocales)("returns only to the registered %s projects page", async (locale) => {
    const returnTo = origin + "/" + locale + "/projects";
    for (const provider of ["stripe", "square"]) {
      vi.mocked(merchantRequest).mockResolvedValueOnce(Response.json({ returnTo }));
      const response = await call(provider);
      expect(response.status).toBe(303);
      expect(response.headers.get("location")).toBe(returnTo);
    }
  });
  it.each([
    "https://other.test/en/projects",
    origin + "/ht/projects?next=evil",
    origin + "/admin",
    origin + "/de/projects",
  ])("rejects unregistered destination %s", async (returnTo) => {
    vi.mocked(merchantRequest).mockResolvedValueOnce(Response.json({ returnTo }));
    expect((await call()).status).toBe(400);
  });
  it("denies expired sessions and excludes support sessions", async () => {
    vi.mocked(merchantRequest).mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect((await call()).headers.has("location")).toBe(false);
    expect(SESSION_COOKIE).toBe("__Host-zoebuild-session");
    expect(supportRouteAllowed("POST", "/api/payment/connections")).toBe(false);
    expect(supportRouteAllowed("GET", "/api/payment/callback/square")).toBe(false);
  });
});
