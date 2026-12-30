import {terms,recurringCommand} from "../merchant/recurring";
import { withRelease } from "../merchant/standalone";
import { NextRequest } from "next/server";
import { application, authorizeScope } from "../merchant/applications";
import {
  confirm,
  review,
  validateRequest,
  registrationScope,
  consentAccess,
} from "../merchant/subscriptions";
import { check, hash, id, limit, paymentWork } from "../security";
import { subscriptionOrigin, scopeId } from "@zoeskoul/provider-contracts";

export async function authorizeSubscription(
  req: Request,
  caller: "web" | "zoebuild",
  resolve: () => Promise<string | undefined>,
  handlers: Record<string, (req: Request) => Promise<Response>>,
) {
  try {
    const { origin, search } = new URL(req.url);
    check(
      !search &&
        req.method === "POST" &&
        req.headers.get("origin") === origin &&
        req.headers.get("content-type") === "application/json" &&
        !req.headers.has("authorization") &&
        !new NextRequest(req.url, { headers: req.headers }).cookies.has("__Host-zoebuild-support"),
    );
    const cookie = req.headers.get("cookie");
    check(cookie);
    const buyer = id(await resolve());
    const { token, challenge } = await req.json();
    const ready = await paymentWork("merchant", async () => {
      await limit("consent:" + buyer, 40);
      const intent = await review(token);
      const row = application(intent.command.applicationId);
      const request = intent.command.request;
      const operation = validateRequest(row, request);
      check(
        registrationScope(row) === intent.scope &&
          intent.command.revision===row.catalog?.revision &&
          intent.command.release === hash(scopeId(row.scope)) &&
          subscriptionOrigin(row.scope, request.operation) === origin &&
          operation.includes(" " + caller + "/"),
      );
      await withRelease(row, () => authorizeScope(row.scope));
      const proof = await confirm(row, token, hash(cookie), buyer, challenge);
      if (proof) return Response.json({ challenge: proof, application: row.scope.applicationId, request, terms:row.catalog?terms(row,request):undefined });
      if (request.operation === "share" || request.operation === "revoke")
        return consentAccess(row, buyer, request);
      if(row.catalog)return recurringCommand(row,registrationScope(row),buyer,request,hash(token));
      return { operation, parameters: request.parameters };
    });
    if (ready instanceof Response) return ready;
    const { operation, parameters } = ready;
    const [method, path] = operation.split(" ");
    const target = new URL("/api/" + path.slice(caller.length + 1), origin);
    const headers = new Headers(req.headers);
    headers.delete("content-length");
    if (method === "GET")
      for (const [k, v] of Object.entries(parameters)) target.searchParams.set(k, String(v));
    const body = method === "GET" ? undefined : JSON.stringify(parameters);
    if (body) headers.set("content-length", String(Buffer.byteLength(body)));
    check(Object.hasOwn(handlers, operation));
    const response = await handlers[operation](new Request(target, { method, headers, body }));
    if (response.status >= 300 && response.status < 400) {
      const location = new URL(response.headers.get("location")!);
      check(location.origin === "https://checkout.stripe.com" && !location.username && !location.password);
      return Response.json({ url: location.href });
    }
    return response;
  } catch {
    return Response.json({ code: "PAYMENT_CONSENT_DENIED" }, { status: 403 });
  }
}
