import { prisma } from "@zoeskoul/db";
import {storeVault} from "../../../merchant/storeVault";
import { paymentWork, authorize, bounded, check, id, limit, mode, unavailable } from "../../../security";
import { prepare, inspect } from "../../../platform/store.mjs";
export const dynamic = "force-dynamic";
/** Preserve existing per-store credentials, provider idempotency and inventory expiry.
 * Never accept a quote, key, settlement decision or redirect URL from the caller. */
export async function POST(req: Request) {
  try {
    check(!process.env.PAYMENT_STORE_DELEGATION);
    const raw = await bounded(req, 4096);
    if (!(await authorize("zoebuild", req, raw))) return new Response(null, { status: 403 });
    return await paymentWork("merchant", async () => {
      const input = JSON.parse(raw.toString());
      const buildProjectId = id(input.projectId),
        environment = mode(),
        orderId = id(input.orderId);
      check(input.environment === environment);
      await limit("store-stripe:" + buildProjectId);
      const connection = await prisma.commerceProviderConnection.findFirstOrThrow({
        where: {
          id: id(input.connectionId),
          environment,
          provider: "stripe",
          status: "active",
          store: { buildProjectId },
        },
      });
      const order = await prisma.commerceOrder.findFirstOrThrow({
        where: {
          id: orderId,
          storeId: connection.storeId,
          paymentEnvironment: environment,
          paymentProvider: "stripe",
        },
        include: { items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
      });
      const args = {
        buildProjectId,
        environment,
        connection,
        secretStore: storeVault(buildProjectId,connection.storeId),
      } as const;
      if (input.action === "checkout") {
        check(
          order.status === "pending" &&
            ["pending", "authorized"].includes(order.paymentStatus) &&
            order.cartId &&
            order.checkoutExpiresAt &&
            order.checkoutExpiresAt.getTime() > Date.now() &&
            !order.paymentProviderRef,
        );
        await prisma.commerceProviderRoute.findFirstOrThrow({
          where: {
            connectionId: connection.id,
            storeId: order.storeId,
            environment,
            provider: "stripe",
            capability: "payments",
          },
        });
        const handler = await prepare(args);
        const payments = handler.forOrder({
          ...order,
          cartId: order.cartId,
          checkoutExpiresAt: order.checkoutExpiresAt,
          paymentEnvironment: environment,
          paymentProvider: "stripe",
          items: order.items.map((item) => ({
            ...item,
            merchandiseId: item.variantId ?? "",
            variantTitle: item.variantTitle ?? "",
          })),
        });
        return Response.json(
          await payments.createPaymentSession({
            orderId,
            amountMinor: order.totalMinor,
            currency: order.currency,
            idempotencyKey: orderId,
          }),
        );
      }
      const ref = id(input.reference);
      check(ref === order.paymentProviderRef && ["inspect", "expire","paid","expired"].includes(input.action));
      const prepared = await inspect(args);
      const handler = prepared.forOrder({
        ...order,
        paymentProviderRef: ref,
        paymentProvider: "stripe",
      });
      if(input.action==="paid" || input.action==="expired"){
        const observed=await handler.inspectPayment!(ref);
        check(observed.state===input.action && observed.remoteResourceId===ref);
        const reconcile=input.action==="paid"?prepared.reconcilePaid:prepared.reconcileExpired;
        return Response.json(await reconcile(prisma,{buildProjectId,orderId,providerRef:ref}));
      }
      if (input.action === "inspect") return Response.json(await handler.inspectPayment!(ref));
      check(
        order.status === "pending" && order.checkoutExpiresAt && order.checkoutExpiresAt.getTime() <= Date.now(),
      );
      return Response.json(await handler.cancelPayment!(ref));
    });
  } catch {
    return unavailable();
  }
}
