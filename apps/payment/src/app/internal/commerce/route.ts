import { prisma } from "@zoeskoul/db";
import type { MerchantCommand } from "@zoeskoul/provider-contracts";
import { paymentWork, authorize, bounded, check, id, limit, mode } from "../../../security";
import { binding, checkout, lookup, methods, view } from "../../../merchant/ledger";
import { target } from "../../../merchant/connections";
export const dynamic = "force-dynamic";
// Only the trusted Commerce backend has this key. Browser and generated code must never sign.
export async function POST(req: Request) {
  try {
    const raw = await bounded(req, 8192);
    if (!(await authorize("commerce", req, raw))) return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const cmd = JSON.parse(raw.toString()) as MerchantCommand & { environment: string };
      check(cmd.environment === mode());
      const scope = target(cmd.target);
      await limit("store:" + scope.storeId, 120);
      if (cmd.action === "methods") return Response.json(await methods(scope));
      if (cmd.action === "checkout") return Response.json(await checkout(cmd.target));
      if (cmd.action === "status") return Response.json(view(await lookup(cmd.target)));
      // Refunds require interactive, verified owner authority on /internal/merchant.
      if (!["history", "events", "ack"].includes(cmd.action)) return new Response(null, { status: 403 });
      const { connectionId } = await binding(cmd.target);
      const where = { ...scope, connectionId, environment: mode() } as const;
      if (cmd.action === "history")
        return Response.json(
          await prisma.merchantPayment.findMany({
            where,
            take: 50,
            orderBy: { id: "asc" },
            ...(cmd.cursor ? { cursor: { id: id(cmd.cursor) }, skip: 1 } : {}),
            select: {
              id: true,
              orderId: true,
              state: true,
              amountMinor: true,
              currency: true,
              createdAt: true,
              version: true,
            },
          }),
        );
      if (cmd.action === "events")
        return Response.json(
          await prisma.$queryRaw`
      SELECT o.id, o."connectionId",o."storeId",o."orderId",o.state,o.version,o."amountMinor",o.currency,o."createdAt",
        p.id AS "paymentId",p.environment FROM "PaymentOutbox" o JOIN "MerchantPayment" p
        ON p."storeId"=o."storeId" AND p."orderId"=o."orderId" AND p."connectionId"=o."connectionId"
      WHERE o."connectionId"=${connectionId} AND o."storeId"=${scope.storeId}
        AND p.environment::text=${where.environment} AND p."deploymentId"=${scope.deploymentId} AND p."projectId"=${scope.projectId}
        AND o."acknowledgedAt" IS NULL ORDER BY o."createdAt",o."version",o.id LIMIT 50`,
        );
      check(cmd.action === "ack");
      const event = await prisma.paymentOutbox.findFirstOrThrow({
        where: { id: id(cmd.eventId), connectionId, storeId: scope.storeId },
      });
      await prisma.merchantPayment.findFirstOrThrow({ where: { ...where, orderId: event.orderId } });
      if (!event.acknowledgedAt)
        await prisma.paymentOutbox.updateMany({
          where: { id: event.id, acknowledgedAt: null },
          data: { acknowledgedAt: new Date() },
        });
      return Response.json({ ok: true });
    });
  } catch {
    return Response.json({ code: "PAYMENT_REJECTED" }, { status: 409 });
  }
}
