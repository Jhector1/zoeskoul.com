import "server-only";
import type { PrismaClient } from "@zoeskoul/db";
import { getShopifyCommerceAccessScopes, parseShopifyStoreIdentity, SHOPIFY_CONTENT_READ_SCOPES, SHOPIFY_METAOBJECT_WRITE_SCOPES, SHOPIFY_PRODUCT_METADATA_SCOPES, SHOPIFY_FILE_PUBLISH_SCOPES, type ShopifyAuthorizationCredential, type ShopifyAuthorizationPort } from "@zoeskoul/build-imports";
import { bindConnectorInstallation, beginBoundConnectorAuthorization, claimBoundConnectorRotation, completeBoundConnectorAuthorization, completeConnectorInstallationOperation, failConnectorInstallationOperation, listReusableConnectorInstallations, resolveBoundConnectorCredential, type ConnectorProjectScope, type ConnectorBindingProjection } from "../integrations/connectorInstallationAuthority";
import { containsConnectorCapabilities, normalizedConnectorCapabilities } from "../integrations/connectorInstallationEnvelope";
import { shopifyEffectiveAccessScopes } from "./shopifyEffectiveAccessScopes";
import { createShopifyStorefrontGraphql, type ShopifyStorefrontGraphqlRequest } from "./shopifyStorefrontGraphql";

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
const SHOP_ID = /^gid:\/\/shopify\/Shop\/[0-9]+$/;
const SKEW = 60_000;
// Candidate grants expire after 15 minutes; leave the normal refresh skew beyond that window.
const VERIFICATION_CREDENTIAL_VALIDITY_MS = 16 * 60_000;
const unavailable = (): never => { throw new Error("SHOPIFY_SHARED_INSTALLATION_UNAVAILABLE"); };
const token = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 4096 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : unavailable();
export type ShopifySharedScope = Omit<ConnectorProjectScope, "connectorId">;
type Saved = Readonly<{kind: "shopify-shared-installation"; version: 1; hostname: string; shopId: string; admin: ShopifyAuthorizationCredential; storefrontToken: string}>;
function scope(input: ShopifySharedScope): ConnectorProjectScope { return {...input, connectorId: "shopify"}; }
function hostname(value: string) { if (!HOST.test(value)) return unavailable(); return value; }
function requiredScopes(required: readonly string[]) {
  const base=getShopifyCommerceAccessScopes();
  const supported=new Set<string>([...base,...SHOPIFY_CONTENT_READ_SCOPES,...SHOPIFY_METAOBJECT_WRITE_SCOPES,...SHOPIFY_PRODUCT_METADATA_SCOPES,...SHOPIFY_FILE_PUBLISH_SCOPES]);
  if (!Array.isArray(required) || required.some(s=>!supported.has(s))) return unavailable();
  return normalizedConnectorCapabilities([...new Set([...base,...required])]);
}
function checkedAdmin(value: unknown, required: readonly string[], now: number, allowExpiredAccess = false): ShopifyAuthorizationCredential {
  const a = record(value), access = typeof a.accessTokenExpiresAt === "string" ? Date.parse(a.accessTokenExpiresAt) : NaN, refresh = typeof a.refreshTokenExpiresAt === "string" ? Date.parse(a.refreshTokenExpiresAt) : NaN;
  if (!token(a.accessToken) || !token(a.refreshToken) || !Number.isFinite(access) || !Number.isFinite(refresh) || refresh <= Math.max(access, now + SKEW) || (!allowExpiredAccess && access <= now + SKEW) || !Array.isArray(a.scopes) || !a.scopes.every(s=>typeof s === "string") || !containsConnectorCapabilities(shopifyEffectiveAccessScopes(a.scopes), required)) return unavailable();
  return {accessToken:a.accessToken, refreshToken:a.refreshToken, accessTokenExpiresAt:a.accessTokenExpiresAt as string, refreshTokenExpiresAt:a.refreshTokenExpiresAt as string, scopes:normalizedConnectorCapabilities(shopifyEffectiveAccessScopes(a.scopes))};
}
function saved(value: unknown, host: string, required: readonly string[], now: number): Saved {
  const v = record(value);
  if (v.kind !== "shopify-shared-installation" || v.version !== 1 || v.hostname !== host || typeof v.shopId !== "string" || !SHOP_ID.test(v.shopId) || !token(v.storefrontToken)) return unavailable();
  const admin = checkedAdmin(v.admin,required,now,true);
  if (v.storefrontToken === admin.accessToken || v.storefrontToken === admin.refreshToken) return unavailable();
  return {kind:"shopify-shared-installation",version:1,hostname:host,shopId:v.shopId,admin,storefrontToken:v.storefrontToken};
}
/** Provider operations are internal and must use the fixed, signed Shopify host.
 * The concrete port below shares the existing Storefront transport. */
export interface ShopifySharedRemote {
  adminIdentity(host: string, credential: ShopifyAuthorizationCredential): Promise<{shopId:string; hostname:string}>;
  storefrontIdentity(host: string, environment: "test"|"live", publicToken: string): Promise<string>;
  provisionStorefront(host: string, credential: ShopifyAuthorizationCredential): Promise<{token:string; scopes:readonly string[]}>;
}
function checkIdentity(identity: {shopId:string;hostname:string}, host:string, prior?:string) {
  if (identity.hostname!==host || !SHOP_ID.test(identity.shopId) || (prior!==undefined && prior!==identity.shopId)) return unavailable();
  return identity.shopId;
}
/** Must be invoked ONLY after the existing OAuth verifier has authenticated and
 * atomically consumed callback state, HMAC and browser binding. `exchange` is
 * the one-time existing OAuth transport call, not a browser-provided operation.
 * A persisted global installation operation is reserved before that call. */
export async function authorizeSharedShopifyInstallation(client: PrismaClient, input: ShopifySharedScope & {verifiedShopHostname:string; required:readonly string[]; project?:ConnectorBindingProjection; exchange:()=>Promise<ShopifyAuthorizationCredential>; remote:ShopifySharedRemote}) {
  const host=hostname(input.verifiedShopHostname), requested=requiredScopes(input.required), s=scope(input);
  const {operation,previous,previousActive}=await beginBoundConnectorAuthorization(client,s,host,host);
  try {
    const admin=checkedAdmin(await input.exchange(),requested,Date.now());
    // Preserve the previously verified immutable shop identity even if its
    // access token has expired. Do not use a previous invalid token.
    const prior=previous?record(previous):null;
    if (prior && (prior.kind!=="shopify-shared-installation" || prior.version!==1 || prior.hostname!==host || typeof prior.shopId!=="string" || !SHOP_ID.test(prior.shopId))) return unavailable();
    const shopId=checkIdentity(await input.remote.adminIdentity(host,admin),host,prior?.shopId as string|undefined);
    let storefrontToken:string|null=null;
    if (previousActive && prior && token(prior.storefrontToken) && prior.storefrontToken!==admin.accessToken && prior.storefrontToken!==admin.refreshToken) {
      // Ambiguous network failures must not be treated as a revoked token.
      // A provider authentication denial needs explicit recovery, not blind minting.
      if (await input.remote.storefrontIdentity(host,input.environment,prior.storefrontToken)!==shopId) return unavailable();
      storefrontToken=prior.storefrontToken;
    }
    if (!storefrontToken) {
      const fresh=await input.remote.provisionStorefront(host,admin);
      if (!token(fresh.token)||fresh.token===admin.accessToken||fresh.token===admin.refreshToken||!containsConnectorCapabilities(shopifyEffectiveAccessScopes(fresh.scopes),getShopifyCommerceAccessScopes())) return unavailable();
      if (await input.remote.storefrontIdentity(host,input.environment,fresh.token)!==shopId) return unavailable();
      storefrontToken=fresh.token;
    }
    const value:Saved={kind:"shopify-shared-installation",version:1,hostname:host,shopId,admin,storefrontToken};
    return await completeBoundConnectorAuthorization(client,s,operation,value,admin.scopes,requested,input.project);
  } catch {
    // Token exchange may have retired the old token. No rollback to it.
    await failConnectorInstallationOperation(client,operation).catch(()=>undefined);
    return unavailable();
  }
}
export async function listReusableShopifyInstallations(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[]}) {
  return listReusableConnectorInstallations(client,scope(input),requiredScopes(input.required));
}
export async function bindReusableShopifyInstallation(client:PrismaClient,input:ShopifySharedScope & {installationId:string;required:readonly string[];project?:ConnectorBindingProjection}) {
  return bindConnectorInstallation(client,scope(input),input.installationId,requiredScopes(input.required),input.project);
}
/** Read a bound record and refresh centrally if necessary. No legacy secret refs,
 * no fallback to a different app/store, no blind retry of a remote mutation. */
/** Public metadata only; checks the actual envelope and narrowed project grant. */
export async function observeSharedShopifyBinding(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[]}) {
 const bound=await resolveBoundConnectorCredential(client,scope(input),requiredScopes(input.required));
 const value=saved(bound.credential,hostname(bound.identity.externalResourceId),requiredScopes(input.required),Date.now());
 return {bindingId:bound.bindingId,installationId:bound.installationId,revision:bound.revision,hostname:value.hostname,shopId:value.shopId,scopes:bound.bindingCapabilities.filter(cap=>value.admin.scopes.includes(cap))};
}
async function resolveShared(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[];authorizationPort:Pick<ShopifyAuthorizationPort,"refreshAuthorizationCredential">;remote:ShopifySharedRemote;expectedBindingId?:string;expectedInstallationId?:string}, minimumValidityMs = SKEW) {
  const s=scope(input), required=requiredScopes(input.required);
  const initial=await resolveBoundConnectorCredential(client,s,required);
  if ((input.expectedBindingId&&initial.bindingId!==input.expectedBindingId)||(input.expectedInstallationId&&initial.installationId!==input.expectedInstallationId)) return unavailable();
  const host=hostname(initial.identity.externalResourceId);
  const old=saved(initial.credential,host,required,Date.now());
  if (Date.parse(old.admin.accessTokenExpiresAt!)>Date.now()+minimumValidityMs) return {...initial,value:old};
  const {operation,credential}=await claimBoundConnectorRotation(client,s,required,initial.revision,initial.installationId);
  try {
    const previous=saved(credential,host,required,Date.now());
    const admin=checkedAdmin(await input.authorizationPort.refreshAuthorizationCredential({store:parseShopifyStoreIdentity(host),refreshToken:previous.admin.refreshToken!}),required,Date.now());
    checkIdentity(await input.remote.adminIdentity(host,admin),host,previous.shopId);
    await completeConnectorInstallationOperation(client,operation,{...previous,admin},admin.scopes);
  } catch {
    await failConnectorInstallationOperation(client,operation).catch(()=>undefined);
    return unavailable();
  }
  const current=await resolveBoundConnectorCredential(client,s,required);
  if (current.bindingId!==initial.bindingId || current.installationId!==initial.installationId || current.revision!==initial.revision+1) return unavailable();
  const value=saved(current.credential,host,required,Date.now());
  if (Date.parse(value.admin.accessTokenExpiresAt!)<=Date.now()+minimumValidityMs) return unavailable();
  return {...current,value};
}
/** Prepare only the already-bound test installation before a candidate grant is
 * issued. Use the central rotation CAS and identity checks; never expose tokens
 * or accept a new shop, installation or revision during an active grant. */
export async function prepareSharedShopifyVerificationCredential(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[];authorizationPort:Pick<ShopifyAuthorizationPort,"refreshAuthorizationCredential">;remote:ShopifySharedRemote;expectedBindingId:string;expectedInstallationId:string}) {
  if(input.environment!=="test"||!input.expectedBindingId||!input.expectedInstallationId)return unavailable();
  const bound=await resolveShared(client,input,VERIFICATION_CREDENTIAL_VALIDITY_MS);
  return {bindingId:bound.bindingId,installationId:bound.installationId,revision:bound.revision};
}
/** Runtime port for trusted server-authored Storefront operations only. A fresh
 * binding is checked on every call, not just when a cart/catalog port is made.
 * Generated applications must not receive this generic GraphQL executor. */
export function createSharedShopifyStorefrontPort(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[];authorizationPort:Pick<ShopifyAuthorizationPort,"refreshAuthorizationCredential">;remote:ShopifySharedRemote;fetchImpl?:typeof fetch;expectedBindingId?:string;expectedInstallationId?:string}) {
  return {async execute<T extends Readonly<Record<string,unknown>>>(request:ShopifyStorefrontGraphqlRequest):Promise<T> {
    const bound=await resolveShared(client,input);
    if ((input.expectedBindingId && bound.bindingId!==input.expectedBindingId)||(input.expectedInstallationId && bound.installationId!==input.expectedInstallationId)) return unavailable();
    const result=await createShopifyStorefrontGraphql({shopHostname:bound.value.hostname,environment:input.environment,publicToken:bound.value.storefrontToken,fetchImpl:input.fetchImpl}).execute<T>(request);
    const latest=await resolveBoundConnectorCredential(client,scope(input),requiredScopes(input.required));
    if (latest.bindingId!==bound.bindingId || latest.installationId!==bound.installationId || latest.revision!==bound.revision) return unavailable();
    return result;
  }};
}
/** Internal Admin operations already have fixed server-authored documents and
 * owner mutation approvals. This resolver supplies the narrowed credential
 * and revision only; it does not replace those execution gates. */
export async function resolveSharedShopifyAdminCredential(client:PrismaClient,input:ShopifySharedScope & {required:readonly string[];authorizationPort:Pick<ShopifyAuthorizationPort,"refreshAuthorizationCredential">;remote:ShopifySharedRemote;expectedBindingId?:string;expectedInstallationId?:string}) {
  if (!input.required.length) return unavailable();
  const bound=await resolveShared(client,input);
  return {bindingId:bound.bindingId,installationId:bound.installationId,revision:bound.revision,hostname:bound.value.hostname,shopId:bound.value.shopId,accessToken:bound.value.admin.accessToken,scopes:requiredScopes(input.required)};
}

/** Concrete provider transport, built on the existing bounded Storefront port.
 * Admin queries are fixed, use the canonical host, and never follow redirects. */
export function createShopifySharedRemote(fetchImpl:typeof fetch=fetch):ShopifySharedRemote {
  async function admin(host:string, credential:ShopifyAuthorizationCredential, query:string, variables:Record<string,unknown>={}) {
    hostname(host); if (!token(credential.accessToken)) return unavailable();
    const response=await fetchImpl(`https://${host}/admin/api/2026-10/graphql.json`,{method:"POST",credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10_000),headers:{"Content-Type":"application/json",Accept:"application/json","X-Shopify-Access-Token":credential.accessToken},body:JSON.stringify({query,variables})});
    if(!response.ok||!response.body||Number(response.headers.get("content-length")||0)>512_000) return unavailable();
    const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
    try {for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>512_000){await reader.cancel();return unavailable();}chunks.push(value);}} finally {reader.releaseLock();}
    const payload=record(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    if(payload.errors!==undefined&&(!Array.isArray(payload.errors)||payload.errors.length)) return unavailable();
    return record(payload.data);
  }
  return {
    async adminIdentity(host,credential){const data=await admin(host,credential,"query ZoeBuildSharedShopIdentity { shop { id myshopifyDomain } }");const shop=record(data.shop);if(typeof shop.id!=="string"||typeof shop.myshopifyDomain!=="string")return unavailable();return {shopId:shop.id,hostname:shop.myshopifyDomain};},
    async storefrontIdentity(host,environment,publicToken){const data=await createShopifyStorefrontGraphql({shopHostname:host,environment,publicToken,fetchImpl}).execute<{shop:{id:string}}>({document:"query ZoeBuildSharedStorefrontIdentity { shop { id } }",audience:{kind:"system"}});if(!SHOP_ID.test(data.shop?.id??""))return unavailable();return data.shop.id;},
    async provisionStorefront(host,credential){const data=await admin(host,credential,"mutation ZoeBuildSharedStorefrontToken($input: StorefrontAccessTokenInput!) { storefrontAccessTokenCreate(input: $input) { userErrors { message } storefrontAccessToken { accessToken accessScopes { handle } } } }",{input:{title:"ZoeBuild Storefront"}});const result=record(data.storefrontAccessTokenCreate);if(!Array.isArray(result.userErrors)||result.userErrors.length)return unavailable();const t=record(result.storefrontAccessToken);if(!token(t.accessToken)||!Array.isArray(t.accessScopes))return unavailable();const scopes=t.accessScopes.map(entry=>record(entry).handle);if(!scopes.every(s=>typeof s==="string"))return unavailable();return {token:t.accessToken,scopes:scopes as string[]};}
  };
}
