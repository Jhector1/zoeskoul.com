import {approvedCatalog,type Catalog} from "./recurring";
import { withRelease } from "./standalone";
import { registrationScope, entitlement, pushSubscriptions, startConsent } from "./subscriptions";
import { randomBytes } from "node:crypto";
import { prisma } from "@zoeskoul/db";
import {
  applicationActions,
  subscriptionOperations,
  type SubscriptionOperation,
  scopeId,
  signApplication,
  type ApplicationScope,
  type ApplicationAction,
  type ApplicationCommand,
  type PaymentNotification,
} from "@zoeskoul/provider-contracts";
import { generation } from "@zoeskoul/platform-server/payment/admission";
import { bounded, check, hash, id, mode } from "../security";
import { target, ownerFor } from "./connections";
import { binding, refund, view } from "./ledger";
import { dispatchCommerce } from "./dispatch";

export type Registration = {
  priorDeployments?: string[];
  catalog?: Catalog;
  standaloneArtifact?: string;
  continuityId?: string;
  operations?: SubscriptionOperation[];
  scope: ApplicationScope;
  actions: ApplicationAction[];
  requestKey: string;
  eventKey: string;
  endpoint: string;
};

// Operator-pinned server configuration. Registration cannot choose a URL,
// elevate permissions, move a connection, or turn on a provider.
export function applications(): Registration[] {
  const rows: Registration[] = JSON.parse(process.env.PAYMENT_APPLICATIONS_JSON ?? "[]");
  check(Array.isArray(rows) && rows.length <= 100);
  const keys = new Set<string>(),
    names = new Set<string>(),
    destinations = new Set<string>();
  for (const row of rows) {
    const s = row.scope;
    scopeId(s);
    if (row.standaloneArtifact !== undefined)
      check(typeof row.standaloneArtifact === "string" && /^[a-f0-9]{64}$/.test(row.standaloneArtifact));
    if (row.continuityId !== undefined)
      check(typeof row.continuityId === "string" && /^[a-f0-9]{64}$/.test(row.continuityId));
    check(s.environment === mode() && s.generation === generation("merchant"));
    check(Array.isArray(row.actions) && row.actions.every((a) => applicationActions.includes(a)));
    if (row.actions.includes("subscription"))
      check(
        Array.isArray(row.operations) &&
          row.operations.length > 0 &&
          row.operations.every((op) => Object.hasOwn(subscriptionOperations, op)),
      );
    if(row.priorDeployments!==undefined){
      check(row.continuityId && Array.isArray(row.priorDeployments) && row.priorDeployments.length<=16 &&
        new Set(row.priorDeployments).size===row.priorDeployments.length);
      for(const previous of row.priorDeployments){
        check(id(previous)!==s.deploymentId);
        const key=JSON.stringify([s.storeId,s.projectId,previous,s.connectionId]);
        check(!destinations.has(key));
        destinations.add(key);
      }
    }
    if(row.catalog!==undefined)approvedCatalog(row);
    const u = new URL(row.endpoint);
    check(
      u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        !u.search &&
        !u.hash &&
        !u.port &&
        /^[a-z0-9.-]+\.[a-z]{2,}$/.test(u.hostname) &&
        u.href === row.endpoint,
    );
    const destination = JSON.stringify([s.storeId, s.projectId, s.deploymentId, s.connectionId]);
    check(!names.has(s.applicationId) && !destinations.has(destination));
    names.add(s.applicationId);
    destinations.add(destination);
    for (const key of [row.requestKey, row.eventKey]) {
      check(
        typeof key === "string" &&
          /^[a-f0-9]{64}$/.test(key) &&
          !keys.has(key) &&
          !Object.entries(process.env).some(([n, v]) => n.startsWith("PAYMENT_KEY_") && v === key),
      );
      keys.add(key);
    }
  }
  return rows;
}
export function application(name: unknown) {
  const row = applications().find((r) => r.scope.applicationId === id(name));
  check(row);
  return row;
}
export async function authorizeScope(s: ApplicationScope) {
  check((await ownerFor(s)) === s.tenantId);
  await binding(s);
}
const registration = (r: Registration) =>
  hash(JSON.stringify([scopeId(r.scope), r.endpoint, hash(r.eventKey)]));
// A deployment is eligible for continuity only after its active owner and
// connection were checked at registration. Never rewrite the original ledger.
const releaseProof=(row:Registration,deployment:string)=>
  hash(JSON.stringify(["delivery",registrationScope(row),deployment]));
async function sources(row:Registration){
  for(const previous of row.priorDeployments??[]){
    await prisma.paymentAudit.findUniqueOrThrow({where:{id:releaseProof(row,previous)}});
    await prisma.paymentBinding.findFirstOrThrow({where:{...target(row.scope),deploymentId:previous,
      connectionId:row.scope.connectionId,revokedAt:null}});
  }
  return [row.scope.deploymentId,...row.priorDeployments??[]];
}
async function registeredOrder(row:Registration,orderId:string) {
  const s=row.scope;
  await authorizeScope(s);
  return prisma.merchantPayment.findFirstOrThrow({where:{...target(s),deploymentId:{in:await sources(row)},
    connectionId:s.connectionId,environment:mode(),orderId:id(orderId)},include:{connection:true}});
}
function approvalId(s: ApplicationScope, order: string, request: string, amount: number, token: string) {
  check(Number.isSafeInteger(amount) && amount > 0 && /^[a-f0-9]{64}$/.test(token));
  return "refund:" + hash(JSON.stringify([scopeId(s), id(order), id(request), amount, token]));
}
export async function approveRefund(
  ownerId: string,
  connection: string,
  input: {
    applicationId: string;
    orderId: string;
    requestId: string;
    amountMinor: number;
  },
) {
  const row = application(input.applicationId),
    s = row.scope;
  check(s.tenantId === ownerId && s.connectionId === connection && row.actions.includes("refund"));
  return withRelease(row, async () => {
    await authorizeScope(s);
    const payment = await registeredOrder(row,input.orderId);
    check(input.amountMinor <= payment.amountMinor);
    const approval = randomBytes(32).toString("hex");
    await prisma.paymentNonce.create({
      data: {
        id: approvalId(s, input.orderId, input.requestId, input.amountMinor, approval),
        expiresAt: new Date(Date.now() + 60000),
      },
    });
    return { approval };
  });
}
export async function dispatchApplication(row: Registration, cmd: ApplicationCommand) {
  return withRelease(row, async () => {
    const s = row.scope;
    check(row.actions.includes(cmd.action));
    const fields =
      cmd.action === "subscription"
        ? ["action", "request"]
        : cmd.action === "entitlement"
          ? ["action", "subscriber"]
          : cmd.action === "refund"
            ? ["action", "orderId", "requestId", "amountMinor", "approval"]
            : cmd.action === "checkout" || cmd.action === "status"
              ? ["action", "orderId"]
              : ["action"];
    check(Object.keys(cmd).length === fields.length && fields.every((k) => Object.hasOwn(cmd, k)));
    await authorizeScope(s);
    const scope = target(s),
      connectionId = s.connectionId,
      environment = mode();
    switch (cmd.action) {
      case "subscription":
        return startConsent(row, cmd.request);
      case "entitlement":
        return Response.json(await entitlement(row, cmd.subscriber));
      case "register":
        await sources(row);
        if(row.continuityId) await prisma.paymentAudit.createMany({data:[{id:releaseProof(row,s.deploymentId),
          actor:s.tenantId,subject:s.connectionId,action:"application.release"}],skipDuplicates:true});
        await prisma.paymentAudit.createMany({
          data: [
            {
              id: registration(row),
              actor: s.applicationId,
              subject: s.connectionId,
              action: "application.register",
            },
          ],
          skipDuplicates: true,
        });
        return Response.json({ ok: true });
      case "methods":
        return dispatchCommerce({ action: "methods", target: scope, environment }, connectionId);
      case "history":
        return dispatchCommerce({ action: "history", target: { ...scope, connectionId }, environment },undefined,await sources(row));
      case "status":
        return Response.json(view(await registeredOrder(row,cmd.orderId)));
      case "checkout":
        return dispatchCommerce({
          action: cmd.action,
          target: { ...scope, connectionId, orderId: id(cmd.orderId) },
          environment,
        });
      case "refund": {
        const payment = await registeredOrder(row,cmd.orderId);
        const used = await prisma.paymentNonce.deleteMany({
          where: {
            id: approvalId(s, cmd.orderId, cmd.requestId, cmd.amountMinor, cmd.approval),
            expiresAt: { gt: new Date() },
          },
        });
        check(used.count === 1);
        return Response.json(await refund(payment, cmd.requestId, cmd.amountMinor));
      }
      default:
        throw Error("UNSUPPORTED_PAYMENT_OPERATION");
    }
  });
}

// PaymentOutbox has one acknowledgement per event. Reserve a configured
// push destination before registration, so private polling cannot consume
// deliveries during initial registration or key rotation.
export function assertPollingAllowed(
  t: Pick<ApplicationScope, "projectId" | "deploymentId" | "storeId" | "connectionId">,
) {
  check(
    !applications().some(
      ({ scope: s, actions,priorDeployments }) =>
        actions.includes("register") &&
        s.projectId === t.projectId &&
        s.storeId === t.storeId &&
        (s.deploymentId === t.deploymentId || !!priorDeployments?.includes(t.deploymentId)) &&
        s.connectionId === t.connectionId,
    ),
  );
}
export async function deliverApplications() {
  let delivered = 0,
    failed = 0;
  for (const row of applications()) {
    const s = row.scope;
    if (!row.actions.includes("register")) continue;
    try {
      if (!(await prisma.paymentAudit.findUnique({ where: { id: registration(row) } }))) continue;
      await withRelease(row, async () => {
        await authorizeScope(s);
        const t = { ...target(s), connectionId: s.connectionId };
        let subscriptionFailure = false;
        if (row.actions.includes("entitlement")) {
          try {
            await pushSubscriptions(row);
          } catch {
            subscriptionFailure = true;
          }
        }
        const releases=await sources(row);
        const page = await dispatchCommerce({ action: "events", target: t, environment: mode() },undefined,releases);
        check(page.ok);
        for (const event of (await page.json()) as PaymentNotification[]) {
          const body = JSON.stringify({ scope: s, event });
          const headers = await signApplication("event", s, body, row.eventKey);
          const result = await fetch(row.endpoint, {
            method: "POST",
            headers,
            body,
            redirect: "error",
            signal: AbortSignal.timeout(5000),
            cache: "no-store",
          });
          check(result.ok && JSON.parse((await bounded(result, 1024)).toString("utf8")).ack === event.id);
          check(
            (await dispatchCommerce({ action: "ack", target: t, eventId: event.id, environment: mode() },undefined,releases)).ok,
          );
          delivered++;
        }
        check(!subscriptionFailure);
      });
    } catch {
      failed++;
      console.warn(JSON.stringify({ event: "payment.delivery_failed", application: s.applicationId }));
    }
  }
  return { delivered, failed };
}
