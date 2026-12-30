import { NextRequest } from "next/server";
import { afterEach, expect, test, vi } from "vitest";
import { HANDOFF_COOKIE, SESSION_COOKIE, randomOpaque, sha256 } from "@/lib/auth/buildHandoff";
import { GET } from "./route";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("does not install a new identity while the previous session cannot be retired", async () => {
  vi.stubEnv("NEXT_PUBLIC_WEBSITE_ORIGIN", "https://zoeskoul.com");
  vi.stubEnv("NEXT_PUBLIC_ZOEBUILD_ORIGIN", "https://build.zoeskoul.com");
  vi.stubEnv("ZOESKOUL_BUILD_HANDOFF_SECRET", randomOpaque() + randomOpaque());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const previous = randomOpaque(), verifier = randomOpaque();
  const state = sha256(verifier);
  const revocations: string[] = [];
  let candidate: string | undefined;
  vi.stubGlobal("fetch", async (url: URL, options: RequestInit) => {
    const body = JSON.parse(String(options.body));
    if (url.pathname.endsWith("/exchange")) {
      candidate = body.sessionHash;
      return Response.json({ ok: true });
    }
    if (url.pathname.endsWith("/session"))
      return Response.json({
        authenticated: true,
        user: { id: "current", name: null, email: "current@example.invalid", image: null },
        roles: [], capabilities: [],
        onboarding: { status: "not_started", version: 1, learnerDepartments: [], teacherDepartments: [] },
      });
    if (url.pathname.endsWith("/revoke")) {
      revocations.push(body.sessionHash);
      return new Response(null, { status: body.sessionHash === candidate ? 204 : 503 });
    }
    throw Error("Unexpected endpoint");
  });
  const request = new NextRequest(
    "https://build.zoeskoul.com/api/auth/handoff/callback?" +
      new URLSearchParams({ state, ticket: randomOpaque(), returnTo: "/en/projects" }),
    { headers: { cookie: HANDOFF_COOKIE + "=" + verifier + "; " + SESSION_COOKIE + "=" + previous } },
  );
  const response = await GET(request);
  expect(candidate).toMatch(/^[a-f0-9]{64}$/);
  expect(revocations).toEqual([sha256(previous), candidate]);
  expect(response.cookies.get(SESSION_COOKIE)?.value).toBe("");
  expect(response.headers.get("location")).toContain("handoff/error?reason=authority_unavailable");
});
