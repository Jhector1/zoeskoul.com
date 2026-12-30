import {terms,recurringProjection,type Projection} from "./recurring";
import { randomBytes } from "node:crypto";
import { prisma } from "@zoeskoul/db";
import { readBuilderPaidAccess } from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {
  scopeId,
  signApplication,
  subscriptionOperations,
  subscriptionOrigin,
  type SubscriptionRequest,
  type SubscriptionEvent,
} from "@zoeskoul/provider-contracts";
import { bounded, check, hash, paymentWork } from "../security";
import type { Registration } from "./applications";

// Only an operator-pinned continuity ID can carry an existing authorization
// to a re-registered release. The active signed scope still pins the deployment.
export function registrationScope(row: Registration) {
  const s = row.scope;
  return hash(
    JSON.stringify(
      row.continuityId
        ? [
            s.applicationId,
            s.tenantId,
            s.projectId,
            s.storeId,
            s.connectionId,
            s.environment,
            row.endpoint,
            row.continuityId,
            ...(row.catalog?[row.catalog.product]:[]),
          ]
        : [scopeId(s), row.endpoint],
    ),
  );
}
const opaque = () => randomBytes(32).toString("hex");
function subscriberId(value: unknown) {
  check(typeof value === "string" && /^[a-f0-9]{64}$/.test(value));
  return value;
}
export function validateRequest(row: Registration, request: SubscriptionRequest) {
  const { operation, parameters: p } = request;
  check(
    row.actions.includes("subscription") &&
      row.operations?.includes(operation) &&
      Object.hasOwn(subscriptionOperations, operation),
  );
  check(
    Object.keys(request).sort().join(",") === "operation,parameters" &&
      p &&
      typeof p === "object" &&
      !Array.isArray(p),
  );
  check(
    Object.entries(p).every(
      ([k, v]) =>
        /^[A-Za-z][a-zA-Z0-9]{0,39}$/.test(k) &&
        !/user|buyer|owner|customer|redirect|url|secret|token|return|cookie|authorization/i.test(k) &&
        (typeof v === "boolean" ||
          Number.isSafeInteger(v) ||
          (typeof v === "string" && /^[a-zA-Z0-9_.:+-]{1,256}$/.test(v))),
    ),
  );
  if (operation === "share" || operation === "revoke") {
    check(
      row.actions.includes("entitlement") &&
        row.actions.includes("register") &&
        Object.keys(p).join() === "subscriber",
    );
    subscriberId(p.subscriber);
  }
  if (operation === "create" || operation === "continue")
    check(
      typeof p.priceId === "string" && typeof p.checkoutAttemptId === "string" && !Object.hasOwn(p, "action"),
    );
  if (operation === "upgrade" || operation === "downgrade") check(typeof p.reviewBinding === "string");
  if(row.catalog)terms(row,request);
  return subscriptionOperations[operation];
}
export async function startConsent(row: Registration, request: SubscriptionRequest) {
  validateRequest(row, request);
  const token = opaque(),
    scope = registrationScope(row);
  const command = JSON.stringify({
    applicationId: row.scope.applicationId,
    release: hash(scopeId(row.scope)),
    revision:row.catalog?.revision,
    request,
  });
  await prisma.$executeRaw`INSERT INTO public.payment_consent(id,scope,command,expires)
 VALUES (${hash(token)},${scope},${command}::jsonb,now()+interval '5 minutes')`;
  return Response.json({
    url: subscriptionOrigin(row.scope, request.operation) + "/api/billing/application#" + token,
  });
}
export async function review(token: string) {
  const [intent] = await prisma.$queryRaw<
    { scope: string; command: { applicationId: string; release: string; revision?:string; request: SubscriptionRequest } }[]
  >`
 SELECT scope,command FROM public.payment_consent WHERE id=${hash(subscriberId(token))} AND expires>now() AND consumed IS NULL`;
  check(intent);
  return intent;
}
export async function confirm(
  row: Registration,
  token: string,
  session: string,
  buyer: string,
  challenge?: string,
) {
  const scope = registrationScope(row);
  const proof = (v: string) => "consent:" + hash(JSON.stringify([scope, token, session, buyer, v]));
  if (challenge === undefined) {
    const nonce = opaque();
    await prisma.paymentNonce.create({ data: { id: proof(nonce), expiresAt: new Date(Date.now() + 60000) } });
    return nonce;
  }
  await prisma.$transaction(async (tx) => {
    check(
      (
        await tx.paymentNonce.deleteMany({
          where: { id: proof(subscriberId(challenge)), expiresAt: { gt: new Date() } },
        })
      ).count === 1,
    );
    check(
      (await tx.$executeRaw`UPDATE public.payment_consent SET consumed=now() WHERE id=${hash(token)} AND scope=${scope} AND expires>now() AND consumed IS NULL`) ===
        1,
    );
  });
}
export async function consentAccess(row: Registration, buyer: string, request: SubscriptionRequest) {
  const scope = registrationScope(row),
    subscriber = subscriberId(request.parameters.subscriber);
  check(request.operation === "share" || request.operation === "revoke");
  if (request.operation === "share") {
    check(
      (await prisma.$executeRaw`INSERT INTO public.payment_subscriber(scope,subscriber,buyer,expires)
    VALUES(${scope},${subscriber},${buyer},now()+interval '30 days')
    ON CONFLICT(scope,subscriber) DO UPDATE SET expires=EXCLUDED.expires WHERE payment_subscriber.buyer=EXCLUDED.buyer`) ===
        1,
    );
  } else {
    check(
      (await prisma.$executeRaw`UPDATE public.payment_subscriber SET expires=now() WHERE scope=${scope} AND subscriber=${subscriber} AND buyer=${buyer}`) ===
        1,
    );
  }
  return Response.json({ ok: true });
}
export async function entitlement(row: Registration, ref: string): Promise<SubscriptionEvent> {
  const scope = registrationScope(row),
    subscriber = subscriberId(ref);
  check(row.actions.includes("entitlement"));
  let observed:{version:number; expires:Date}|undefined, scoped:Projection|undefined;
  if(row.catalog){
    [observed]=await prisma.$queryRaw<{version:number;expires:Date}[]>`SELECT version,expires FROM payment_subscriber
      WHERE scope=${scope} AND subscriber=${subscriber}`;
    check(observed);
    try {
      scoped=await recurringProjection(row,scope,subscriber,observed.expires);
    } catch {
      console.warn(JSON.stringify({event:"payment.funding_unconfirmed",application:row.scope.applicationId}));
      scoped={product:row.catalog.product,funded:false,plan:null,until:null,revision:null,status:"restricted"};
    }
  }
  return paymentWork(row.catalog?"merchant":"platform", async () =>
    prisma.$transaction(async (tx) => {
      const [grant] = await tx.$queryRaw<{ buyer: string; expires: Date; version: number }[]>`
    SELECT buyer,expires,version FROM public.payment_subscriber WHERE scope=${scope} AND subscriber=${subscriber} FOR UPDATE`;
      check(grant);
      check(!observed || (observed.version===grant.version && observed.expires.getTime()===grant.expires.getTime()));
      const access =
        !scoped && grant.expires.getTime() > Date.now()
          ? await readBuilderPaidAccess({ client: tx, userId: grant.buyer })
          : null;
      const until = access
        ? new Date(Math.min(grant.expires.getTime(), access.periodEnd.getTime())).toISOString()
        : null;
      const state = scoped ?? {
        product: "builder_ai" as const,
        funded: !!access,
        until,
        plan: access?.packageKey ?? null,
        revision: access?.revisionId ?? null,
      };
      const data = JSON.stringify(state);
      const changed =
        await tx.$executeRaw`UPDATE public.payment_subscriber SET projection=${data}::jsonb,version=version+1
    WHERE scope=${scope} AND subscriber=${subscriber} AND projection IS DISTINCT FROM ${data}::jsonb`;
      const version = grant.version + changed;
      return { ...state, subscriber, version, id: state.product+"_" + subscriber + "_" + version };
    }),
  );
}
// Snapshots supersede old states. A failed acknowledgement cannot clear a newer version.
export async function pushSubscriptions(row: Registration) {
  const scope = registrationScope(row);
  const rows = await prisma.$queryRaw<
    { subscriber: string }[]
  >`SELECT subscriber FROM public.payment_subscriber
  WHERE scope=${scope} AND (expires>now() OR version>acknowledged OR projection->>'funded'='true')
  ORDER BY subscriber`;
  let failed = false;
  for (const { subscriber } of rows) {
    try {
      const event = await entitlement(row, subscriber);
      const [pending] =
        (await prisma.$queryRaw`SELECT 1 FROM public.payment_subscriber WHERE scope=${scope} AND subscriber=${subscriber}
     AND version=${event.version} AND acknowledged<version`) as unknown[];
      if (!pending) continue;
      const body = JSON.stringify({ scope: row.scope, event });
      const headers = await signApplication("subscription", row.scope, body, row.eventKey);
      headers.set("x-payment-event", "subscription");
      const response = await fetch(row.endpoint, {
        method: "POST",
        headers,
        body,
        signal: AbortSignal.timeout(5000),
        redirect: "error",
        cache: "no-store",
      });
      check(response.ok && JSON.parse((await bounded(response, 1024)).toString("utf8")).ack === event.id);
      await prisma.$executeRaw`UPDATE public.payment_subscriber SET acknowledged=${event.version}
   WHERE scope=${scope} AND subscriber=${subscriber} AND version=${event.version} AND acknowledged<version`;
    } catch {
      // Leave this version pending. Other subscribers may require immediate revocation.
      failed = true;
    }
  }
  check(!failed);
}
