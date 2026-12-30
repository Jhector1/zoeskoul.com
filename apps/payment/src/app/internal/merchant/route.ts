import { storeKey, openStoreCredential } from "../../../merchant/storeIngress";
import { configureStore } from "../../../merchant/storeConfiguration";
import { withRelease } from "../../../merchant/standalone";
import { application, approveRefund } from "../../../merchant/applications";
import { paymentProviders } from "@zoeskoul/provider-contracts";
import { enabled } from "../../../merchant/providers";
import { prisma } from "@zoeskoul/db";
import { session } from "../../../platform/handlers.mjs";
import { paymentWork, authorize, bounded, check, id, limit, mode } from "../../../security";
import {
  begin,
  bind,
  connectMon,
  disconnect,
  finish,
  health,
  onboard,
  owned,
} from "../../../merchant/connections";
import { lookup, refund } from "../../../merchant/ledger";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const raw = await bounded(req, 8192);
    if (!(await authorize("zoebuild", req, raw))) return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const input = JSON.parse(raw.toString("utf8"));
      const sessionHash = input.sessionHash;
      check(typeof sessionHash === "string" && /^[a-f0-9]{64}$/.test(sessionHash));
      const account = await session(sessionHash);
      check(account.authenticated && account.user);
      const ownerId = id(account.user.id),
        actor = { ownerId, sessionHash };
      await limit("owner:" + ownerId);
      const { action, provider } = input;
      if (action === "store-key") return storeKey(actor, input);
      if (action === "store-configure")
        return configureStore(ownerId, await openStoreCredential(actor, input));
      if (action === "options") {
        const projectId = id(input.projectId),
          environment = mode();
        await prisma.buildProject.findFirstOrThrow({
          where: { id: projectId, status: { not: "archived" }, codeProject: { ownerId, archivedAt: null } },
          select: { id: true },
        });
        const store = await prisma.commerceStore.findFirst({
          where: { buildProjectId: projectId, status: "active" },
          select: { id: true },
        });
        const deployments = await prisma.buildDeployment.findMany({
          where: {
            buildProjectId: projectId,
            status: "ready",
            environment: environment === "live" ? "production" : "preview",
            ...(environment === "live" ? { hostedActivations: { some: { buildProjectId: projectId } } } : {}),
          },
          orderBy: { createdAt: "desc" },
          take: 25,
          select: { id: true, createdAt: true },
        });
        const connections = await prisma.paymentConnection.findMany({
          where: { ownerId, organizationId: null, environment, status: { not: "revoked" } },
          select: {
            id: true,
            provider: true,
            status: true,
            locations: true,
            bindings: {
              where: { projectId, revokedAt: null },
              select: { deploymentId: true, locationId: true },
            },
          },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        const providers = Object.keys(paymentProviders).filter((key) => {
          try {
            enabled(key);
            return true;
          } catch {
            return false;
          }
        });
        return Response.json({
          environment,
          providers,
          storeId: store?.id ?? null,
          deployments,
          connections,
        });
      }
      if (action === "begin") return Response.json(await begin(actor, id(provider), input.locale));
      if (action === "finish") return Response.json(await finish(actor, id(provider), input.state));
      if (action === "moncash") return Response.json(await connectMon(actor));
      if (action === "list")
        return Response.json(
          await prisma.paymentConnection.findMany({
            where: { ownerId, environment: mode(), organizationId: null },
            take: 100,
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              provider: true,
              environment: true,
              status: true,
              locations: true,
              capabilities: true,
              verifiedAt: true,
            },
          }),
        );
      const c = await owned(ownerId, input.connectionId);
      switch (action) {
        case "onboard":
          return Response.json(await onboard(c, input.locale));
        case "health":
          return Response.json(await health(c));
        case "bind":
        case "unbind":
          if (input.applicationId && action === "bind") {
            const row = application(input.applicationId);
            check(
              row.scope.connectionId === c.id && row.scope.tenantId === ownerId && row.standaloneArtifact,
            );
            await withRelease(row, () => bind(c, row.scope, input.locationId));
          } else await bind(c, input.target, input.locationId, action === "unbind");
          break;
        case "disconnect":
          await disconnect(c);
          break;
        case "approve-refund":
          return Response.json(await approveRefund(ownerId, c.id, input));
        case "refund": {
          const p = await lookup({ ...input.target, connectionId: c.id });
          return Response.json(await refund(p, id(input.requestId), input.amountMinor));
        }
        default:
          return new Response(null, { status: 400 });
      }
      return Response.json({ ok: true });
    });
  } catch {
    return Response.json({ code: "MERCHANT_OPERATION_UNAVAILABLE" }, { status: 409 });
  }
}
