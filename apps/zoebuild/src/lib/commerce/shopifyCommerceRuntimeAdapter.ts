import "server-only";

import { isIP } from "node:net";
import type { PrismaClient } from "@zoeskoul/db";
import { resolveCommerceProviderEnvironment } from "./nativeCommerceProvider";
import type {
  CommerceCart,
  CommerceCartRuntimeInput,
  CommerceCatalogGetInput,
  CommerceCatalogListInput,
  CommerceCatalogProduct,
  CommerceCheckoutRuntimeInput,
  CommerceCheckoutResult,
} from "./commerceRuntimeContracts";
import type { CommerceProviderExecutionContext } from "./commerceRuntimeRegistry";
import { createShopifyOpaqueCartBridge, type ShopifyOpaqueCartSnapshot } from "./shopifyOpaqueCartBridge";
import { createShopifyStorefrontCart } from "./shopifyStorefrontCart";
import { createShopifyStorefrontCatalog } from "./shopifyStorefrontCatalog";
import { createSharedShopifyStorefrontPort } from "./shopifySharedInstallation";
import {requireSharedShopifyCommerceBinding,shopifySharedRemotePorts} from "./shopifySharedCommerceBinding";
import { positiveInt, shopifyGid } from "./shopifyStorefrontDomain";
import { resolveCommerceProvider } from "./commerceProviderResolver";
import { resolveExternalCommerceCartHandle } from "./externalCommerceCartHandle";
import { shopifyHostedCheckoutResult } from "./shopifyHostedCheckout";


/** Generic failure: neither tokens nor a shop's secret-bearing cart ID can escape. */
export class ShopifyCommerceRuntimeAdapterError extends Error {
  readonly code = "SHOPIFY_COMMERCE_RUNTIME_UNAVAILABLE" as const;
  constructor() {
    super("Shopify commerce capability is unavailable for this project and environment.");
    this.name = "ShopifyCommerceRuntimeAdapterError";
  }
}

function reject(): never {
  throw new ShopifyCommerceRuntimeAdapterError();
}

type Execution = CommerceProviderExecutionContext;

/**
 * Reverify the provider-neutral persisted context and derive the canonical shop
 * from the encrypted Admin identity, *not* from a request body, environment
 * variable or public config. The separate Storefront vault resolver rechecks
 * this exact shop, status, project and environment before releasing a GraphQL port.
 */
async function ports(client: PrismaClient, context: Execution, surface: "preview" | "published") {
  if (!context || context.provider !== "shopify" ||
      (context.environment !== "test" && context.environment !== "live") ||
      !context.buildProjectId?.trim() || !context.secretStore ||
      !context.connection?.id || !context.connection.externalAccountRef) reject();

  const store = await client.commerceStore.findUnique({
    where: { buildProjectId: context.buildProjectId }, select: { id: true, status: true },
  });
  if (!store || (surface === "published" ? store.status !== "active" :
      (store.status !== "active" && store.status !== "draft"))) reject();

  const bound=await requireSharedShopifyCommerceBinding(client,{buildProjectId:context.buildProjectId,storeId:store.id,environment:context.environment,connectionId:context.connection.id,required:[]});
  if(bound.bindingId!==context.connection.externalAccountRef)reject();
  const graphql=createSharedShopifyStorefrontPort(client,{...bound.scope,required:[],...shopifySharedRemotePorts(),expectedBindingId:bound.bindingId,expectedInstallationId:bound.installationId});
  const cartPort = createShopifyStorefrontCart(graphql);
  return {
    binding:{storeId:store.id,connectionId:bound.connectionId,bindingId:bound.bindingId,installationId:bound.installationId},
    catalog: createShopifyStorefrontCatalog(graphql),
    graphql,
    cartPort,
    shopHostname: bound.hostname,
    bridge: createShopifyOpaqueCartBridge(client, {
      buildProjectId: context.buildProjectId,
      environment: context.environment,
      secretStore: context.secretStore,
      cartPort,
    }),
  };
}

function assertSurface(
  input: CommerceCatalogListInput | CommerceCatalogGetInput | CommerceCartRuntimeInput | CommerceCheckoutRuntimeInput,
  context: Execution,
): void {
  if (input.buildProjectId !== context.buildProjectId ||
      resolveCommerceProviderEnvironment(input.surface) !== context.environment) reject();
}

/** An unregistered capability adapter; safe to prepare before migrations deploy. */
export async function listShopifyCommerceProducts(
  client: PrismaClient,
  input: CommerceCatalogListInput,
  context: Execution,
): Promise<readonly CommerceCatalogProduct[]> {
  assertSurface(input, context);
  return (await ports(client, context, input.surface)).catalog.listProducts(input.first);
}

export async function getShopifyCommerceProduct(
  client: PrismaClient,
  input: CommerceCatalogGetInput,
  context: Execution,
): Promise<CommerceCatalogProduct | null> {
  assertSurface(input, context);
  return (await ports(client, context, input.surface)).catalog.getProduct({ id: input.id, slug: input.slug });
}

function commerceCart(snapshot: ShopifyOpaqueCartSnapshot): CommerceCart {
  return {
    id: snapshot.cartToken,
    currency: snapshot.currency,
    totalQuantity: snapshot.totalQuantity,
    subtotalMinor: snapshot.subtotalMinor,
    items: snapshot.items.map((item) => ({
      merchandiseId: item.merchandiseId,
      quantity: item.quantity,
      title: item.title,
      variantTitle: item.variantTitle,
      sku: item.sku,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: item.lineTotalMinor,
    })),
  };
}

/**
 * NOT a registered CartHandler yet. Buyer IP is mandatory and must be produced
 * by trusted HTTP ingress (never from a generated site or JSON command).
 * The current provider-neutral CartHandler signature has no request IP field;
 * do not register Shopify until that transport boundary is completed.
 */
export async function executeShopifyCommerceCartCommand(
  client: PrismaClient,
  input: CommerceCartRuntimeInput,
  context: Execution,
  trusted: Readonly<{ buyerIp: string }>,
): Promise<CommerceCart> {
  assertSurface(input, context);
  if (!trusted || typeof trusted.buyerIp !== "string" || isIP(trusted.buyerIp) === 0) reject();
  const bridge = (await ports(client, context, input.surface)).bridge;
  const command = input.command;
  let snapshot: ShopifyOpaqueCartSnapshot;
  switch (command.operation) {
    case "get":
      snapshot = await bridge.read({ cartToken: command.cartId, buyerIp: trusted.buyerIp });
      break;
    case "add": {
      const merchandiseId = shopifyGid(command.merchandiseId, "ProductVariant");
      const quantity = positiveInt(command.quantity);
      snapshot = command.cartId == null
        ? await bridge.create({ merchandiseId, quantity, buyerIp: trusted.buyerIp })
        : await bridge.add({ cartToken: command.cartId, merchandiseId, quantity, buyerIp: trusted.buyerIp });
      break;
    }
    case "update":
      snapshot = await bridge.update({
        cartToken: command.cartId,
        merchandiseId: shopifyGid(command.merchandiseId, "ProductVariant"),
        quantity: positiveInt(command.quantity),
        buyerIp: trusted.buyerIp,
      });
      break;
    case "remove":
      snapshot = await bridge.remove({
        cartToken: command.cartId,
        merchandiseId: shopifyGid(command.merchandiseId, "ProductVariant"),
        buyerIp: trusted.buyerIp,
      });
      break;
    default:
      return reject();
  }
  return commerceCart(snapshot);
}

/**
 * Detached hosted-checkout executor. Shopify hosts its own checkout and owns
 * the eventual order; creating a ZoeBuild order here would be fictitious.
 * A separate provider registration/merchant enablement phase is required.
 * The resolved cart, orders and payments owners MUST also be Shopify for this
 * exact project, store, environment and connection: never silently use Stripe
 * (or any other ZoeBuild-configured payment processor) with Shopify checkout.
 */
export async function beginShopifyCommerceHostedCheckout(
  client: PrismaClient,
  input: CommerceCheckoutRuntimeInput,
  context: Execution,
): Promise<CommerceCheckoutResult> {
  assertSurface(input, context);
  const buyerIp = context.verifiedBuyerIp;
  if (!buyerIp || isIP(buyerIp) === 0) reject();

  // Checkout currently reaches this detached adapter only by explicit trusted
  // caller invocation. Verify all other capability ownership before loading
  // secrets or making a remote request.
  try {
    const owners = await Promise.all(
      (["cart", "orders", "checkout", "payments"] as const).map((capability) =>
        resolveCommerceProvider(client, {
          buildProjectId: input.buildProjectId,
          surface: input.surface,
          capability,
        }),
      ),
    );
    if (owners.some((owner) => owner.provider !== "shopify" ||
        owner.environment !== context.environment ||
        owner.connection.id !== context.connection.id ||
        owner.storeId !== owners[0]!.storeId)) reject();
  } catch { return reject(); }

  const connection = await ports(client, context, input.surface);
  if (!context.secretStore) reject();
  const stored = await resolveExternalCommerceCartHandle(client, {
    buildProjectId: context.buildProjectId,
    provider: "shopify",
    environment: context.environment,
    cartToken: input.request.cartId,
    secretStore: context.secretStore,
  });

  // Shopify recommends fetching checkoutUrl at the moment of navigation.
  // The buyer-IP proof is passed to BOTH Storefront queries.
  const cart = await connection.cartPort.getCart({
    remoteCartId: stored.remoteCartId,
    buyerIp,
  });
  if (cart.remoteCartId !== stored.remoteCartId || cart.currency !== stored.currency ||
      cart.totalQuantity < 1 || cart.items.length < 1) reject();

  const shop = await connection.graphql.execute<{
    shop: { primaryDomain: { host: string; sslEnabled: boolean } };
  }>({
    document: "query ZoeBuildHostedCheckoutDomain { shop { primaryDomain { host sslEnabled } } }",
    audience: { kind: "buyer", ip: buyerIp },
  });

  if (!shop?.shop?.primaryDomain) reject();
  return shopifyHostedCheckoutResult({
    url: cart.checkoutUrl,
    shopHostname: connection.shopHostname,
    primaryDomain: shop.shop.primaryDomain,
  });
}

export async function readShopifyPreviewContent(client:PrismaClient,context:Execution,method:import("./shopifyContentContract").ContentMethod,input:Record<string,unknown>){
 if(context.environment!=="test")reject();
 const {readShopifyStorefrontContent}=await import("./shopifyContentReads");
 const port=await ports(client,context,"preview");
 const result=await readShopifyStorefrontContent(port.graphql,method,input);
 const owner=await resolveCommerceProvider(client,{buildProjectId:context.buildProjectId,surface:"preview",capability:"catalog"});
 if(owner.provider!=="shopify"||owner.environment!=="test"||owner.storeId!==port.binding.storeId||owner.connection.id!==context.connection.id||owner.connection.externalAccountRef!==context.connection.externalAccountRef)reject();
 const current=await requireSharedShopifyCommerceBinding(client,{buildProjectId:context.buildProjectId,storeId:port.binding.storeId,environment:"test",connectionId:port.binding.connectionId,required:[]});
 if(current.bindingId!==port.binding.bindingId||current.installationId!==port.binding.installationId)reject();
 return result;
}
