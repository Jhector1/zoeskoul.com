import { paymentVersion, platformOperation, type PlatformPath } from "@zoeskoul/provider-contracts";
import { generation, withAuthority } from "@zoeskoul/platform-server/payment/admission";
import { createHmac, randomUUID } from "node:crypto";
export const signedHeaders = [
  "cookie",
  "authorization",
  "origin",
  "referer",
  "content-type",
  "stripe-signature",
  "sec-fetch-site",
] as const;
export function signature(
  key: string,
  mode: string,
  method: string,
  path: string,
  h: Headers,
  raw: Uint8Array,
) {
  if (!/^[a-f0-9]{64}$/i.test(key)) throw Error("PAYMENT_KEY");
  const meta = [
    paymentVersion,
    mode,
    method,
    path,
    ...["x-service", "x-nonce", "x-time", "x-payment-generation", ...signedHeaders].map((f) => h.get(f)),
  ];
  // Optional extension: legacy/worker envelopes without an identity are unchanged.
  const webUser = h.get("x-payment-web-user");
  if (webUser !== null) meta.push("payment-web-user.v1", webUser);
  return createHmac("sha256", Buffer.from(key, "hex")).update(JSON.stringify(meta)).update(raw).digest("hex");
}
export async function bounded(req: Pick<Request, "body">, max = 65536) {
  const reader = req.body?.getReader(),
    parts: Uint8Array[] = [];
  let size = 0;
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw Error("PAYMENT_BODY");
      }
      parts.push(value);
    }
  return Buffer.concat(parts);
}
export function unavailable() {
  return Response.json(
    { code: "PAYMENT_UNAVAILABLE" },
    { status: 503, headers: { "cache-control": "no-store" } },
  );
}

export async function sendPayment(
  caller: "web" | "zoebuild" | "commerce" | "worker",
  path: string,
  req: Request,
  verifiedWebUser?: string,
) {
  const origin = process.env.PAYMENT_INTERNAL_ORIGIN;
  const mode = process.env.PAYMENT_ENVIRONMENT;
  if (
    !origin?.startsWith("https://") ||
    new URL(origin).origin !== origin ||
    !/^\/internal\/[a-z0-9/-]+$/.test(path) ||
    (mode !== "test" && mode !== "live")
  )
    throw Error("PAYMENT_CONFIG");
  const revision = generation(path.startsWith("/internal/platform/") ? "platform" : "merchant");
  if (!/^[1-9][0-9]{0,9}$/.test(revision)) throw Error("PAYMENT_CONFIG");
  const h = new Headers({
    "x-payment-generation": revision,
    "x-service": caller,
    "x-nonce": randomUUID(),
    "x-time": String(Date.now()),
  });
  for (const f of signedHeaders) if (req.headers.has(f)) h.set(f, req.headers.get(f)!);
  // Never copy this header from a browser request. Only the server-side Web
  // adapter supplies it after the canonical session and user lookup succeed.
  if (verifiedWebUser !== undefined) {
    if (caller !== "web" || !path.startsWith("/internal/platform/web/") ||
        !/^[A-Za-z0-9_-]{3,191}$/.test(verifiedWebUser)) throw Error("PAYMENT_WEB_IDENTITY");
    h.set("x-payment-web-user", verifiedWebUser);
  }
  const raw = await bounded(req, path.endsWith("stripe/webhook") ? 1048576 : 65536);
  const target = path + new URL(req.url).search;
  h.set(
    "x-payment-signature",
    signature(process.env["PAYMENT_KEY_" + caller.toUpperCase()] ?? "", mode, req.method, target, h, raw),
  );
  const result = await fetch(origin + target, {
    method: req.method,
    headers: h,
    body: req.method === "GET" ? undefined : new Uint8Array(raw),
    signal: AbortSignal.timeout(20000),
    cache: "no-store",
    redirect: "manual",
  });
  const headers = new Headers({ "cache-control": "private, no-store" });
  for (const f of [
    "content-type",
    "location",
    "access-control-allow-origin",
    "access-control-allow-credentials",
    "vary",
    "retry-after",
    "x-request-id",
  ])
    if (result.headers.has(f)) headers.set(f, result.headers.get(f)!);
  for (const c of result.headers.getSetCookie()) headers.append("set-cookie", c);
  return new Response(result.body, { status: result.status, headers });
}

/** Platform compatibility adapter. Only a fenced delegation can execute. */
export async function platformRoute<S extends "web" | "zoebuild">(
  caller: S,
  path: PlatformPath<S>,
  req: Request | undefined,
  target?: URL,
  verifiedWebUser?: string,
) {
  try {
    return await withAuthority("platform", "product", async (owner) => {
      if (owner !== "delegate" || !req) return unavailable();
      platformOperation(caller, path, req.method);
      const request = target ? new Request(target, req) : req;
      return sendPayment(caller, "/internal/platform/" + caller + "/" + path, request, verifiedWebUser);
    });
  } catch {
    return unavailable();
  }
}

// A link never mutates billing on navigation. The fragment stays out of
// request logs. Only a deliberate same-origin confirmation can spend it.
export function subscriptionReview() {
  const nonce = randomUUID();
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
 <title>Review subscription request</title><main><h1>Review subscription request</h1>
 <p>Continue only if you recognize this application and initiated the request for your signed-in account.</p>
 <pre id="details">Checking request…</pre><button id="approve" disabled>Confirm request</button>
 <button id="decline">Decline</button><p role="status" id="result"></p></main>
 <script nonce="${nonce}">
 const token=location.hash.slice(1);history.replaceState(null,"",location.pathname);
 const button=document.getElementById("approve"),details=document.getElementById("details"),result=document.getElementById("result");
 document.getElementById("decline").onclick=()=>location.replace("/");
 const post=async challenge=>{
  const res=await fetch(location.pathname,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token,challenge}),redirect:"error",cache:"no-store"});
  if(!res.ok)throw Error();
  return res.json();
 };
 post().then(({challenge,application,request,terms})=>{
   if(!challenge||!request)throw Error();
   details.textContent=application+"\\n"+request.operation+"\\n"+JSON.stringify(request.parameters,null,2);
   if(terms){
     details.textContent+="\\n"+JSON.stringify(terms,null,2);
     result.textContent="Amounts are in USD cents. Changes apply at renewal. Creation shares funding status for 30 days. Revoking sharing does not cancel billing.";
   }else if(request.operation==="share")result.textContent="Allow this application to receive your funded Builder plan and expiry for 30 days. Only approve your own subscriber reference.";
   button.disabled=false;
   button.onclick=async()=>{
    button.disabled=true;
    try{
      const response=await post(challenge);
      if(response.url){
       const url=new URL(response.url);
       if(!["https://billing.stripe.com","https://checkout.stripe.com"].includes(url.origin)||url.username||url.password)throw Error();
       location.assign(url.href);return;
      }
      result.textContent=JSON.stringify(response,null,2);
    }catch{result.textContent="Check billing status before taking any further action. Do not retry this request."}
   };
 }).catch(()=>{details.textContent="Sign in and request a fresh link from the application."});
 </script></html>`;
  return new Response(page, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
    },
  });
}
