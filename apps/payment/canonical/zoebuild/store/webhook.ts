import {storeVault} from "../../../src/merchant/storeVault";
import Stripe from "stripe";

import {
  NextResponse,
} from "next/server";

import {
  prisma,
} from "@zoeskoul/platform-server/prisma";

import {
  BuildSecretStoreError,

} from "@zoeskoul/platform-server/security/buildSecretStore";

import {

  readStripeCommerceWebhookSecrets,
  reconcileStripeCommerceWebhookEvent,
  StripeCommerceWebhookError,
} from "./stripeCommerceWebhook";

import type {
  CommerceProviderEnvironment,
} from "@/lib/commerce/nativeCommerceProvider";
import {
  readBoundedRequestBody,
} from "@/lib/commerce/readBoundedRequestBody";

export const runtime =
  "nodejs";

export const dynamic =
  "force-dynamic";

const MAX_WEBHOOK_BYTES =
  1024 * 1024;

function json(
  body:
    Record<
      string,
      unknown
    >,
  status =
    200,
) {
  const response =
    NextResponse.json(
      body,
      {
        status,
      },
    );

  response.headers.set(
    "Cache-Control",
    "no-store, max-age=0",
  );

  return response;
}

function environmentValue(
  value:
    string,
):
  CommerceProviderEnvironment |
  null {
  return value ===
    "test" ||
    value ===
      "live"
    ? value
    : null;
}

async function storeAndConnection(
  buildProjectId:
    string,
  environment:
    CommerceProviderEnvironment,
) {
  const store =
    await prisma
      .commerceStore
      .findUnique({
        where: {
          buildProjectId,
        },
        select: {
          id:
            true,
        },
      });

  if (!store) {
    throw new StripeCommerceWebhookError(
      "COMMERCE_STORE_NOT_FOUND",
      "Commerce store not found.",
      404,
    );
  }

  const connection =
    await prisma
      .commerceProviderConnection
      .findUnique({
        where: {
          storeId_provider_environment: {
            storeId:
              store.id,
            provider:
              "stripe",
            environment,
          },
        },
        select: {
          id:
            true,
          environment:
            true,
          status:
            true,
          credentialsSecretRef:
            true,
          webhookSecretRef:
            true,
        },
      });

  if (
    !connection ||
    connection.status !==
      "active"
  ) {
    throw new StripeCommerceWebhookError(
      "STRIPE_WEBHOOK_CONNECTION_REQUIRED",
      "Stripe connection is not active for this environment.",
      503,
    );
  }

  return {
    store,
    connection,
  };
}

async function routeParams(
  context: {
    params:
      Promise<{
        buildProjectId:
          string;
        environment:
          string;
      }>;
  },
) {
  const params =
    await context.params;

  const buildProjectId =
    params
      .buildProjectId
      .trim();

  const environment =
    environmentValue(
      params
        .environment
        .trim(),
    );

  if (
    !buildProjectId ||
    !environment
  ) {
    throw new StripeCommerceWebhookError(
      "STRIPE_WEBHOOK_ROUTE_INVALID",
      "Stripe webhook route is invalid.",
      404,
    );
  }

  return {
    buildProjectId,
    environment,
  };
}

function webhookErrorResponse(
  error:
    unknown,
) {
  if (
    error instanceof
    StripeCommerceWebhookError
  ) {
    return json(
      {
        ok:
          false,
        code:
          error.code,
        message:
          error.message,
      },
      error.status,
    );
  }

  if (
    error instanceof
    BuildSecretStoreError
  ) {
    return json(
      {
        ok:
          false,
        code:
          "BUILD_SECRET_STORE_UNAVAILABLE",
        message:
          "Secure webhook configuration is unavailable.",
      },
      503,
    );
  }

  return json(
    {
      ok:
        false,
      code:
        "STRIPE_WEBHOOK_FAILED",
      message:
        "Stripe webhook processing failed.",
    },
    500,
  );
}

export async function POST(
  request:
    Request,
  context: {
    params:
      Promise<{
        buildProjectId:
          string;
        environment:
          string;
      }>;
  },
) {
  try {
    const {
      buildProjectId,
      environment,
    } =
      await routeParams(
        context,
      );


    const signature =
      request.headers
        .get(
          "stripe-signature",
        )
        ?.trim();

    if (!signature) {
      return json(
        {
          received:
            false,
          code:
            "STRIPE_SIGNATURE_REQUIRED",
        },
        400,
      );
    }

    const rawBytes =
      await readBoundedRequestBody(request, MAX_WEBHOOK_BYTES);

    if (rawBytes === null) {
      return json(
        {
          received:
            false,
          code:
            "STRIPE_WEBHOOK_TOO_LARGE",
        },
        413,
      );
    }

    const {
      store,connection,
    } =
      await storeAndConnection(
        buildProjectId,
        environment,
      );

    const secretStore =
      storeVault(buildProjectId,store.id);

    const {
      apiKey,
      webhookSecret,
    } =
      await readStripeCommerceWebhookSecrets({
        buildProjectId,
        environment,
        connection,
        secretStore,
      });

    const stripe =
      new Stripe(
        apiKey,
        {
          maxNetworkRetries:
            0,
          timeout:
            10_000,
        },
      );

    let event:
      Stripe.Event;

    try {
      event =
        stripe
          .webhooks
          .constructEvent(
            Buffer.from(rawBytes),
            signature,
            webhookSecret,
          );
    } catch {
      return json(
        {
          received:
            false,
          code:
            "STRIPE_SIGNATURE_INVALID",
        },
        400,
      );
    }

    const result =
      await reconcileStripeCommerceWebhookEvent(
        prisma,
        {
          buildProjectId,
          environment,
          event,
        },
      );

    return json({
      received:
        true,
      status:
        result.status,
      orderId:
        result.orderId,
    });
  } catch (
    error
  ) {
    return webhookErrorResponse(
      error,
    );
  }
}
