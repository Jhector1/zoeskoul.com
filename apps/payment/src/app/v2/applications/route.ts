import { prisma } from "@zoeskoul/db";
import { scopeId, verifyApplication, applicationPath } from "@zoeskoul/provider-contracts";
import { bounded, check, paymentWork, limit } from "../../../security";
import { application, dispatchApplication } from "../../../merchant/applications";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  try {
    const url = new URL(request.url);
    check(
      url.pathname === applicationPath &&
        !url.search &&
        !request.headers.has("cookie") &&
        !request.headers.has("authorization") &&
        request.headers.get("content-type") === "application/json",
    );
    const raw = new TextDecoder("utf-8", { fatal: true }).decode(await bounded(request, 8192));
    const app = application(request.headers.get("x-application"));
    const nonce = await verifyApplication("command", app.scope, raw, request.headers, app.requestKey);
    const envelope = JSON.parse(raw);
    check(Object.keys(envelope).length === 2);
    const { scope, command } = envelope;
    check(scopeId(scope) === scopeId(app.scope));
    return await paymentWork("merchant", async () => {
      await limit("application:" + app.scope.applicationId, 120);
      const claim = await prisma.paymentNonce.createMany({
        data: [{ id: nonce, expiresAt: new Date(Date.now() + 90000) }],
        skipDuplicates: true,
      });
      check(claim.count === 1);
      return dispatchApplication(app, command);
    });
  } catch {
    return Response.json({ code: "PAYMENT_REJECTED" }, { status: 403 });
  }
}
