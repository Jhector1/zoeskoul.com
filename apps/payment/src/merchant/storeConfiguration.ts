import { prisma } from "@zoeskoul/db";
import { check, id, limit, mode } from "../security";
import { storeVault, verifyStoreRefs } from "./storeVault";
import {
  connectStripeCommerceEnvironment,
  StripeCommerceConnectionError,
} from "../../canonical/zoebuild/store/stripeCommerceConnection";
import {
  configureStripeCommerceWebhookSecret,
  StripeCommerceWebhookError,
} from "../../canonical/zoebuild/store/stripeCommerceWebhook";
import { disconnectCommerceProviderEnvironment } from "../../../zoebuild/src/lib/commerce/commerceProviderConnectionLifecycle";

export async function configureStore(ownerId: string, input: Record<string, unknown>) {
  const buildProjectId = id(input.projectId),
    storeId = id(input.storeId),
    environment = mode();
  check(input.environment === environment);
  await limit("store-probe:" + buildProjectId, 10);
  await prisma.buildProject.findFirstOrThrow({
    where: { id: buildProjectId, status: { not: "archived" }, codeProject: { ownerId, archivedAt: null } },
    select: { id: true },
  });
  await prisma.commerceStore.findFirstOrThrow({
    where: { id: storeId, buildProjectId, status: "active" },
    select: { id: true },
  });
  await verifyStoreRefs(buildProjectId, storeId);
  const args = {
    buildProjectId,
    storeId,
    environment,
    secretStore: storeVault(buildProjectId, storeId),
  } as const;
  try {
    if (input.operation === "disconnect")
      return Response.json({
        ok: true,
        connection: await disconnectCommerceProviderEnvironment(prisma, { ...args, provider: "stripe" }),
      });
    check(typeof input.value === "string");
    const value = input.value.trim();
    check(
      ![
        process.env.LEARNOIR_STRIPE_SECRET_KEY,
        process.env.PAYMENT_CONNECT_KEY,
        process.env.STRIPE_WEBHOOK_SECRET,
      ].includes(value),
    );
    if (input.operation === "webhook") {
      const webhook = await configureStripeCommerceWebhookSecret(prisma, { ...args, webhookSecret: value });
      return Response.json({
        ok: true,
        webhook,
        endpointPath: `/api/build/projects/${encodeURIComponent(buildProjectId)}/commerce/providers/stripe/webhook/${environment}`,
      });
    }
    check(input.operation === "connect");
    return Response.json({
      ok: true,
      connection: await connectStripeCommerceEnvironment(prisma, { ...args, apiKey: value }),
    });
  } catch (error) {
    if (error instanceof StripeCommerceConnectionError || error instanceof StripeCommerceWebhookError)
      return Response.json({ ok: false, code: error.code, message: error.message }, { status: error.status });
    throw error;
  }
}
