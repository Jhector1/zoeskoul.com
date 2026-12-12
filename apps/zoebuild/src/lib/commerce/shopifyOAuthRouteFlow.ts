import "server-only";

import { createHash } from "node:crypto";
import type { PrismaClient } from "@zoeskoul/db";
import {
  getShopifyCommerceAccessScopes,
  SHOPIFY_CONTENT_READ_SCOPES,
  SHOPIFY_METAOBJECT_WRITE_SCOPES, SHOPIFY_PRODUCT_METADATA_SCOPES, SHOPIFY_FILE_PUBLISH_SCOPES,
  parseShopifyStoreIdentity,
} from "@zoeskoul/build-imports";
import {
  beginShopifyOAuthState,
  oneTimeShopifyCallbackValidator,
  verifyAndConsumeShopifyOAuthCallback,
  type ShopifyOAuthScope,
} from "./shopifyOAuthCallbackBoundary";
import {authorizeSharedShopifyInstallation,createShopifySharedRemote} from "./shopifySharedInstallation";
import {shopifySharedProjectProjection} from "./shopifySharedCommerceBinding";
import { createShopifyOAuthTransport } from "./shopifyOAuthTransport";

const CANONICAL_SHOP = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const NONCE = /^[A-Za-z0-9_-]{43}$/;

export class ShopifyOAuthRouteFlowError extends Error {
  readonly code = "SHOPIFY_OAUTH_ROUTE_REJECTED" as const;
  constructor() {
    super("Shopify connection could not be completed securely.");
    this.name = "ShopifyOAuthRouteFlowError";
  }
}

function reject(): never { throw new ShopifyOAuthRouteFlowError(); }

function sha(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function exactShop(value: string): string {
  if (!CANONICAL_SHOP.test(value)) reject();
  const parsed = parseShopifyStoreIdentity(value);
  if (parsed.hostname !== value || parsed.origin !== `https://${value}/`) reject();
  return value;
}

export function trustedShopifyOAuthOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { return reject(); }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.port || url.search || url.hash || url.pathname !== "/") reject();
  return url.origin;
}

/** Next can reconstruct request.url with its private listener address. Use only
 * the fixed configured editor origin, with exact ingress Host and HTTPS proof
 * (same boundary as Web authentication handoff). Preserve the raw query. */
export function canonicalShopifyOAuthRequestUrl(request:Request,configuredOrigin:string):URL {
  const origin=trustedShopifyOAuthOrigin(configuredOrigin);
  const host=new URL(origin).host;
  const forwarded=request.headers.get("x-forwarded-host");
  if(request.headers.get("host")!==host||request.headers.get("x-forwarded-proto")!=="https"||(forwarded!==null&&forwarded!==host))reject();
  const incoming=new URL(request.url);
  if(incoming.username||incoming.password||incoming.hash||!incoming.pathname.startsWith("/")||incoming.pathname.startsWith("//"))reject();
  return new URL(origin+incoming.pathname+incoming.search);
}

/** One fixed HTTPS callback for every merchant, project and environment. */
export function shopifyOAuthCallbackUri(input: Readonly<{
  zoebuildOrigin: string;
}>): string {
  const origin = trustedShopifyOAuthOrigin(input.zoebuildOrigin);
  return new URL(
    "/api/build/commerce/providers/shopify/oauth/callback",
    `${origin}/`,
  ).toString();
}

export function requestedShopifyOAuthScopes(input:Readonly<{contentAccess?:boolean;metaobjectWriteAccess?:boolean;productMetadataAccess?:boolean;filePublishAccess?:boolean}>){
 return [...new Set([...getShopifyCommerceAccessScopes(), ...(input.contentAccess || input.metaobjectWriteAccess ? SHOPIFY_CONTENT_READ_SCOPES : []), ...(input.metaobjectWriteAccess ? SHOPIFY_METAOBJECT_WRITE_SCOPES : []), ...(input.productMetadataAccess ? SHOPIFY_PRODUCT_METADATA_SCOPES : []), ...(input.filePublishAccess ? SHOPIFY_FILE_PUBLISH_SCOPES : [])])];
}
export async function startShopifyOAuthFlow(input: Readonly<{
  client: PrismaClient;
  scope: Omit<ShopifyOAuthScope,"applicationId"|"requestedScopes">;
  clientId: string;
  clientSecret: string;
  now?: Date;
  contentAccess?: boolean;
  metaobjectWriteAccess?: boolean;
  productMetadataAccess?: boolean;
  filePublishAccess?: boolean;
}>): Promise<Readonly<{ authorizationUrl: string; browserBinding: string }>> {
  const shop = exactShop(input.scope.shopHostname);
  const requestedScopes=requestedShopifyOAuthScopes(input);
  const scope:ShopifyOAuthScope={...input.scope,applicationId:input.clientId,requestedScopes};
  const { state, browserBinding } = await beginShopifyOAuthState(
    input.client, scope, input.now,
  );
  try {
    const oauth = createShopifyOAuthTransport({
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      requiredScopes: getShopifyCommerceAccessScopes(),
      // No code exchange is possible from the initiation service.
      validateCallback: async () => { reject(); },
    });
    const redirect = await oauth.createAuthorizationRedirect({
      store: parseShopifyStoreIdentity(shop),
      state,
      redirectUri: input.scope.redirectUri,
      scopes: requestedScopes,
    });
    return { authorizationUrl: redirect.url, browserBinding };
  } catch {
    // Never leave a useable state if redirect assembly fails.
    await input.client.commerceProviderOAuthState.deleteMany({
      where: { stateHash: sha(state), consumedAt: null },
    }).catch(() => undefined);
    return reject();
  }
}

export type ShopifyOAuthCompletionStage = "flow-input" | "flow-state" | "environment-before-exchange" | "signature-and-binding" | "token-exchange" | "environment-after-exchange" | "credential-storage";

/** The Shopify callback state is a database lookup key, not an authority. */
export async function completeShopifyOAuthFlow(input: Readonly<{
  client: PrismaClient;
  buildProjectId: string;
  ownerId:string;
  storeId: string;
  environment: "test" | "live";
  redirectUri: string;
  callbackUrl: string;
  onStage?: (stage: ShopifyOAuthCompletionStage) => void;
  browserBinding: string | null;
  clientId: string;
  clientSecret: string;
  now?: Date;
}>): Promise<Readonly<{ provider: "shopify"; environment: "test" | "live"; status: "active" }>> {
  input.onStage?.("flow-input");
  const now = input.now ?? new Date();
  if (!Number.isFinite(now.getTime()) || !input.browserBinding ||
      input.callbackUrl.length > 8192) reject();
  let callback: URL;
  try { callback = new URL(input.callbackUrl); } catch { return reject(); }
  if (callback.origin + callback.pathname !== input.redirectUri) reject();
  const stateValues = callback.searchParams.getAll("state");
  if (stateValues.length !== 1 || !NONCE.test(stateValues[0])) reject();

  input.onStage?.("flow-state");
  const pending = await input.client.commerceProviderOAuthState.findUnique({
    where: { stateHash: sha(stateValues[0]) },
    select: {
      buildProjectId: true, storeId: true, provider: true,
      environment: true, shopHostname: true, redirectUri: true,
      expiresAt: true, consumedAt: true, ownerId:true, applicationId:true, requestedScopes:true,
    },
  });
  if (!pending || pending.buildProjectId !== input.buildProjectId ||
      pending.storeId !== input.storeId || pending.provider !== "shopify" ||
      pending.environment !== input.environment || pending.redirectUri !== input.redirectUri ||
      pending.consumedAt !== null || pending.expiresAt <= now || pending.ownerId!==input.ownerId || pending.applicationId!==input.clientId || !pending.requestedScopes.length) reject();

  const scope: ShopifyOAuthScope = {
    buildProjectId: input.buildProjectId,
    storeId: input.storeId,
    environment: input.environment,
    shopHostname: exactShop(pending.shopHostname),
    redirectUri: input.redirectUri, ownerId:input.ownerId,applicationId:input.clientId,requestedScopes:pending.requestedScopes,
  };
  input.onStage?.("environment-before-exchange");
  // The shared installation reservation below enforces owner/application/environment before exchange.
  input.onStage?.("signature-and-binding");
  const verified = await verifyAndConsumeShopifyOAuthCallback(input.client, {
    callbackUrl: input.callbackUrl,
    clientSecret: input.clientSecret,
    browserBinding: input.browserBinding,
    scope,
    now,
  });
  const oauth = createShopifyOAuthTransport({
    clientId: input.clientId,
    clientSecret: input.clientSecret,
    requiredScopes: getShopifyCommerceAccessScopes(),
    validateCallback: oneTimeShopifyCallbackValidator(verified),
  });
  // Preproduction cutover must retire the old credential authority explicitly.
  // Do not risk a new offline exchange invalidating a still-bound old token.
  const outstanding=await input.client.commerceProviderConnection.count({where:{provider:"shopify",OR:[{credentialsSecretRef:{not:null}},{storefrontSecretRef:{not:null}}]}});
  if(outstanding!==0)reject();
  const shared={buildProjectId:scope.buildProjectId,ownerId:scope.ownerId,applicationId:scope.applicationId,environment:scope.environment};
  await authorizeSharedShopifyInstallation(input.client,{...shared,verifiedShopHostname:scope.shopHostname,required:scope.requestedScopes,remote:createShopifySharedRemote(),project:shopifySharedProjectProjection(shared,scope.storeId),exchange:async()=>{input.onStage?.("token-exchange");return oauth.exchangeAuthorizationCode(verified);}});
  input.onStage?.("credential-storage");
  // Never expose tokens, refresh tokens, or Shopify's raw responses.
  return { provider: "shopify", environment: input.environment, status: "active" };
}
