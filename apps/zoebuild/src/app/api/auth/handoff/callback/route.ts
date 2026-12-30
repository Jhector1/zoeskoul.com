import { navigationMarker,navigationCookie,navigationOptions } from "@zoeskoul/platform-server/auth/navigation";
import { NextResponse, type NextRequest } from "next/server";
import {
  HANDOFF_COOKIE, SESSION_COOKIE, SESSION_SECONDS, constantTimeEqual,
  exchangeHandoff, isOpaque, randomOpaque, readBuilderSession,
  requireHandoffOrigins, revokeBuilderSession, safeReturnPath, sha256,
} from "@/lib/auth/buildHandoff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A failed handoff must terminate on a public page, not restart authentication. */
type HandoffFailure =
  | "invalid_request"
  | "exchange_rejected"
  | "authority_unavailable"
  | "session_unavailable";

export async function GET(request: NextRequest) {
  const { zoebuildOrigin } = requireHandoffOrigins();
  const challenge = HANDOFF_COOKIE+"-"+request.nextUrl.searchParams.get("state");
  const cookieName=request.cookies.has(challenge)?challenge:HANDOFF_COOKIE;
  const verifier = request.cookies.get(cookieName)?.value;
  const ticket = request.nextUrl.searchParams.get("ticket");
  const state = request.nextUrl.searchParams.get("state");
  const returnTo = safeReturnPath(request.nextUrl.searchParams.get("returnTo"));
  const valid = isOpaque(verifier) && isOpaque(ticket) && typeof state === "string" &&
    /^[a-f0-9]{64}$/.test(state) && constantTimeEqual(sha256(verifier), state);

  let sessionToken: string | null = null;
  let failure: HandoffFailure = valid ? "exchange_rejected" : "invalid_request";
  if (valid) {
    try {
      const candidate = randomOpaque();
      if (await exchangeHandoff(ticket, state, candidate)) {
        // A stored session is not enough: verify that the Website authority can
        // resolve it to an authenticated user *before* sending a browser onward.
        const session = await readBuilderSession(candidate);
        if (session.authenticated && session.user?.id) {
          // A browser may arrive with another still-valid Builder identity.
          // Retire that exact session before replacing its host-only cookie.
          const previous = request.cookies.get(SESSION_COOKIE)?.value;
          if (isOpaque(previous) && previous !== candidate && !(await revokeBuilderSession(previous))) {
            await revokeBuilderSession(candidate);
            throw Error("Previous session retirement unavailable");
          }
          sessionToken = candidate;
          // A successfully authenticated login is enough to request Free.
          // A billing outage must not invalidate a valid session: the existing
          // authenticated page-entry path retries the same idempotent grant.
          try {
            const {activateV1FreeAccountForVerifiedLogin}=await import("@/lib/billing/v1FreeChatPresentation");
            await activateV1FreeAccountForVerifiedLogin(session.user.id);
          } catch {
            console.warn("[zoebuild-auth] Free allowance confirmation deferred");
          }
        } else {
          failure = "session_unavailable";
          await revokeBuilderSession(candidate);
        }
      }
    } catch {
      // Never log or echo ticket, verifier, state, credentials or session token.
      failure = "authority_unavailable";
    }
  }

  const destination = new URL(
    sessionToken ? returnTo : `/auth/handoff/error?reason=${failure}`,
    zoebuildOrigin,
  );
  const response = NextResponse.redirect(destination, 303);
  response.cookies.set(cookieName, "", {
    httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0,
  });
  if (sessionToken) {
    if (cookieName===challenge) response.cookies.set(navigationCookie,navigationMarker("builder",returnTo,
      sessionToken,process.env.ZOESKOUL_BUILD_HANDOFF_SECRET??""),navigationOptions);
    response.cookies.set(SESSION_COOKIE, sessionToken, {
      httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: SESSION_SECONDS,
    });
  } else {
    response.cookies.set(SESSION_COOKIE, "", {
      httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0,
    });
    console.warn("[zoebuild-auth] handoff terminated", { reason: failure });
  }
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
