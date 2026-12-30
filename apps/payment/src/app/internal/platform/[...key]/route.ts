import { withPaymentWebIdentity } from "@zoeskoul/platform-server/payment/webIdentity";
import { authorize, bounded, origin, paymentWork, unavailable, signedHeaders } from "../../../../security";
import { routes } from "../../../../platform/handlers.mjs";
export const dynamic = "force-dynamic";
async function dispatch(req: Request) {
  const url = new URL(req.url);
  const path = url.pathname.slice("/internal/platform/".length);
  const [caller, ...segments] = path.split("/");
  const operation = req.method + " " + path;
  const handler = Object.hasOwn(routes, operation) ? routes[operation] : null;
  if (!handler || (caller !== "zoebuild" && caller !== "web")) return new Response(null, { status: 404 });
  try {
    const raw = await bounded(req, path === "web/stripe/webhook" ? 1048576 : 65536);
    if (!(await authorize(caller, req, raw))) return new Response(null, { status: 403 });
    const webUser = req.headers.get("x-payment-web-user");
    if (webUser !== null && (caller !== "web" || !/^[A-Za-z0-9_-]{3,191}$/.test(webUser) ||
        path === "web/stripe/webhook" || path === "web/billing/zoebuild-ai-credits"))
      return new Response(null, {status:403});
    return await paymentWork("platform", async () => {
      const source = origin(
        (caller === "web" ? process.env.NEXT_PUBLIC_WEBSITE_ORIGIN : process.env.NEXT_PUBLIC_ZOEBUILD_ORIGIN) ??
          "",
      );
      const headers = new Headers();
      for (const f of signedHeaders) if (req.headers.has(f)) headers.set(f, req.headers.get(f)!);
      headers.set("host", new URL(source).host);
      if (req.method !== "GET") headers.set("content-length", String(raw.length));
      const target = new Request(source + "/api/" + segments.join("/") + url.search, {
        method: req.method,
        headers,
        body: req.method === "GET" ? undefined : new Uint8Array(raw),
      });
      // Never re-decode a Web cookie in Payments or fall back to an unrelated
      // local auth issuer. Even an older signed Web request is anonymous here.
      return caller === "web" ? await withPaymentWebIdentity(webUser, () => handler(target)) : await handler(target);
    });
  } catch {
    return unavailable();
  }
}
export { dispatch as GET, dispatch as POST, dispatch as PATCH };
