import {beforeEach, afterEach, expect, it, vi} from "vitest";
import {NextRequest} from "next/server";
import {accountsStagingOrigins as origins} from "@zoeskoul/app-config/accounts";
import {SESSION_COOKIE, HANDOFF_COOKIE, sha256} from "@/lib/auth/buildHandoff";
import {POST} from "./route";

const service = vi.fn();
const session = "s".repeat(43);
const ticket = "t".repeat(43);
function request(overrides = {}, cookie = session) {
  return new NextRequest("https://0.0.0.0:3004/api/auth/handoff/logout?locale=ht&returnTo=https://evil.test", {
    method: "POST", headers: {host: "zoebuild.test", origin: origins.builder, "x-forwarded-proto": "https",
      "sec-fetch-site": "same-origin", cookie: SESSION_COOKIE + "=" + cookie, ...overrides},
  });
}
beforeEach(() => {
  vi.stubGlobal("fetch", service.mockReset());
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_WEBSITE_ORIGIN", origins.website);
  vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN", origins.builder);
  vi.stubEnv("ZOESKOUL_BUILD_HANDOFF_SECRET", "x".repeat(48));
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it("passes only a session hash to Web and goes directly to Accounts with one opaque ticket", async () => {
  service.mockResolvedValue(Response.json({ticket, redirect: "https://evil.test"}));
  const r = await POST(request());
  expect(service.mock.calls[0]![0].href).toBe(origins.website + "/api/auth/build-handoff/revoke");
  expect(JSON.parse(service.mock.calls[0]![1].body)).toEqual({sessionHash: sha256(session), scope:"account", locale:"ht"});
  expect(r.status).toBe(303);
  expect(r.headers.get("location")).toBe(origins.accounts + "/api/auth/central/logout?ticket=" + ticket);
  expect(r.headers.get("referrer-policy")).toBe("no-referrer");
  for (const name of [SESSION_COOKIE, HANDOFF_COOKIE]) expect(r.headers.get("set-cookie")).toContain(name + "=;");
});
it.each([{origin:""}, {origin:origins.website}, {"sec-fetch-site":"cross-site"}, {host:"evil.test"},
  {"x-forwarded-proto":"http"}, {"x-forwarded-host":"evil.test"}, {authorization:"Bearer x"}])("rejects CSRF or bad ingress %j", async headers => {
  expect((await POST(request(headers))).status).toBe(403);
  expect(service).not.toHaveBeenCalled();
});
it("expires invalid and stale sessions locally without redirecting to a different session authority", async () => {
  service.mockResolvedValue(Response.json({expired:true}));
  for (const cookie of ["bad", session]) expect((await POST(request({}, cookie))).headers.get("location")).toBe(origins.builder + "/?locale=ht");
  expect(service).toHaveBeenCalledOnce();
});
it("keeps the cookie on outages or malformed responses", async () => {
  for (const result of [new Response(null, {status:503}), Response.json({ticket:"//evil"})]) {
    service.mockResolvedValueOnce(result);
    const r = await POST(request());
    expect(r.status).toBe(503);
    expect(r.headers.has("set-cookie")).toBe(false);
  }
});
it("retains the Web logout link for a legacy 204 service", async () => {
  service.mockResolvedValue(new Response(null, {status:204}));
  expect((await POST(request())).headers.get("location")).toContain(origins.website + "/api/auth/logout?");
});
it("blocks a staging editor paired with live Web before the service request", async () => {
  vi.stubEnv("NEXT_PUBLIC_WEBSITE_ORIGIN","https://zoeskoul.com");
  expect((await POST(request())).status).toBe(503);
  expect(service).not.toHaveBeenCalled();
});
