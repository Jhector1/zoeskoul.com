import "server-only";
import { platformRoute as delegate, unavailable } from "@zoeskoul/platform-server/payment";
import { getCurrentUserAccess } from "@/lib/access/currentUserAccess";
import { appCorsJson, isAppOriginAllowed } from "@/lib/http/appCors";

// Derive the operation type from the canonical transport rather than adding a
// second direct dependency on the provider contract package.
type WebPaymentPath = Parameters<typeof delegate<"web">>[1];

export async function platformRoute(caller: "web", path: WebPaymentPath, req: Request | undefined, target?: URL) {
  if (!req) return unavailable();
  // These two routes authenticate a Stripe event or a Builder service handoff,
  // not a browser session. Do not give them a user assertion.
  if (path === "stripe/webhook" || path === "billing/zoebuild-ai-credits")
    return delegate(caller, path, req, target);
  if (!isAppOriginAllowed(req)) return appCorsJson(req, {error:"Forbidden"}, {status:403});
  try {
    const access = await getCurrentUserAccess();
    return await delegate(caller, path, req, target,
      access.authenticated ? access.user?.id : undefined);
  } catch {
    return appCorsJson(req, {code:"SESSION_AUTHORITY_UNAVAILABLE"}, {status:503});
  }
}
