import "server-only";
import {disconnectSharedShopifyCommerceProject} from "./shopifySharedCommerceBinding";

import type {
  PrismaClient,
} from "@zoeskoul/db";

import type {
  ProviderConnectionKind,
} from "@zoeskoul/provider-platform";

import type {
  BuildSecretStore,
} from "@zoeskoul/platform-server/security/buildSecretStore";

import {
  type CommerceProviderConnectionLifecycleResult,
} from "./commerceProviderConnectionLifecycle";
import type {
  CommerceProviderEnvironment,
} from "./nativeCommerceProvider";
import {
  STRIPE_COMMERCE_PROVIDER_MANIFEST,
} from "./commerceProviderExecutableManifests";
export type CommerceProviderConnectionAdapterInput =
  Readonly<{
    buildProjectId:
      string;
    storeId:
      string;
    environment:
      CommerceProviderEnvironment;
    payload:
      Readonly<
        Record<
          string,
          unknown
        >
      >;
    secretStore:
      BuildSecretStore;
  }>;

export type CommerceProviderConnectionAdapter =
  Readonly<{
    provider:
      string;
    paymentsCredentialField?:string;
    connectionKind:
      ProviderConnectionKind;
    environments:
      readonly CommerceProviderEnvironment[];
    connect(
      client:
        PrismaClient,
      input:
        CommerceProviderConnectionAdapterInput,
    ):
      Promise<
        CommerceProviderConnectionLifecycleResult
      >;
    disconnect(
      client:
        PrismaClient,
      input:
        Omit<
          CommerceProviderConnectionAdapterInput,
          "payload"
        >,
    ):
      Promise<
        CommerceProviderConnectionLifecycleResult
      >;
  }>;

export class CommerceProviderConnectionAdapterError
  extends Error {
  readonly code:
    string;

  readonly status:
    number;

  constructor(
    code:
      string,
    message:
      string,
    status:
      number,
  ) {
    super(
      message,
    );

    this.name =
      "CommerceProviderConnectionAdapterError";

    this.code =
      code;

    this.status =
      status;
  }
}

const CONNECTION_ADAPTERS =
  new Map<
    string,
    CommerceProviderConnectionAdapter
  >();

export function registerCommerceProviderConnectionAdapter(
  adapter:
    CommerceProviderConnectionAdapter,
): void {
  const provider =
    adapter.provider
      .trim();

  if (
    !provider ||
    adapter.environments.length ===
      0
  ) {
    throw new Error(
      "Commerce provider connection adapter registration is invalid.",
    );
  }

  if (
    CONNECTION_ADAPTERS.has(
      provider,
    )
  ) {
    throw new Error(
      `Commerce provider connection adapter already registered: ${provider}`,
    );
  }

  CONNECTION_ADAPTERS.set(
    provider,
    {
      ...adapter,
      provider,
      environments: [
        ...new Set(
          adapter.environments,
        ),
      ],
    },
  );
}

export function getCommerceProviderConnectionAdapter(
  provider:
    string,
): CommerceProviderConnectionAdapter | null {
  return (
    CONNECTION_ADAPTERS.get(
      provider.trim(),
    ) ??
    null
  );
}

export function supportsCommerceProviderConnectionEnvironment(
  provider:
    string,
  environment:
    CommerceProviderEnvironment,
): boolean {
  return Boolean(
    getCommerceProviderConnectionAdapter(
      provider,
    )
      ?.environments
      .includes(
        environment,
      ),
  );
}

registerCommerceProviderConnectionAdapter({
  provider:
    STRIPE_COMMERCE_PROVIDER_MANIFEST.key,
  paymentsCredentialField:"apiKey",
  connectionKind:
    STRIPE_COMMERCE_PROVIDER_MANIFEST.connectionKinds[0],
  environments:
    STRIPE_COMMERCE_PROVIDER_MANIFEST.environments,

  async connect(){throw new CommerceProviderConnectionAdapterError("PAYMENTS_REQUIRED","Use Payments.",503);},
  async disconnect(){throw new CommerceProviderConnectionAdapterError("PAYMENTS_REQUIRED","Use Payments.",503);},
});


// Shopify merchants authorize through OAuth, never by POSTing tokens to this API.
// The standard connection route remains available for authenticated disconnect.
registerCommerceProviderConnectionAdapter({
  provider: "shopify",
  connectionKind: "credentials",
  environments: ["test", "live"],
  async connect() {
    throw new CommerceProviderConnectionAdapterError(
      "SHOPIFY_OAUTH_REQUIRED", "Connect Shopify through merchant authorization.", 409,
    );
  },
  async disconnect(client, input) {
    return disconnectSharedShopifyCommerceProject(client,{buildProjectId:input.buildProjectId,storeId:input.storeId,environment:input.environment});
  },
});
