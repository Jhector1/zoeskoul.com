import { standaloneRelease } from "./standalone";
import { normalizeSupportedLocale, supportedLocales } from "@zoeskoul/app-config";
import { randomBytes, randomUUID } from "node:crypto";
import { prisma, type Prisma } from "@zoeskoul/db";
import type { PaymentTarget } from "@zoeskoul/provider-contracts";
import { check, hash, id, limit, mode, origin, setting } from "../security";
import {
  authorizeUrl,
  callback,
  enabled,
  monToken,
  revoke,
  squareHealth,
  squareToken,
  stripe,
  stripeHealth,
  type MonKeys,
  type Provider,
  type Tokens,
} from "./providers";
import { encryptProviderToken, decryptProviderToken } from "./merchant-provider-vault";

export type Connection = Prisma.PaymentConnectionGetPayload<object>;
export type Actor = { ownerId: string; sessionHash: string };
type Grant = {
  pending?: boolean;
  account: string;
  locations: string[];
  expiresAt?: Date;
  tokens?: Tokens | MonKeys;
};
export const context = (c: Connection) =>
  hash(
    JSON.stringify(["payment", c.id, c.ownerId, c.organizationId, c.provider, c.environment, c.accountRef]),
  );
const key = (kid: string) => setting("PAYMENT_VAULT_" + id(kid));
export function seal(value: object, aad: string) {
  const keyId = id(setting("PAYMENT_VAULT_ACTIVE"));
  const encrypted = encryptProviderToken(
    Buffer.from(JSON.stringify(value)).toString("base64url"),
    aad,
    key(keyId),
  );
  return { keyId, encrypted };
}
export function open<T>(v: { encrypted: string; keyId: string }, aad: string): T {
  const raw = decryptProviderToken(v.encrypted, aad, key(v.keyId));
  return JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as T;
}
async function save(actor: Actor, provider: Provider, grant: Grant) {
  const { account: accountRef, tokens, locations, expiresAt } = grant;
  const environment = mode(),
    scope = { provider, environment, accountRef } as const;
  return prisma.$transaction(async (tx) => {
    const existing = await tx.paymentConnection.findUnique({
      where: { provider_environment_accountRef: scope },
    });
    check(
      !existing ||
        (existing.ownerId === actor.ownerId && !existing.organizationId && existing.status !== "revoking"),
    );
    const data = {
      status: grant.pending ? "onboarding" : "active",
      locations,
      verifiedAt: new Date(),
      revokedAt: null,
      capabilities: provider === "moncash" ? ["checkout"] : ["checkout", "refund"],
    };
    const c = existing
      ? await tx.paymentConnection.update({ where: { id: existing.id, updatedAt: existing.updatedAt }, data })
      : await tx.paymentConnection.create({ data: { ...data, ...scope, ownerId: actor.ownerId } });
    if (tokens) {
      const secrets = { ...seal(tokens, context(c)), expiresAt, leaseId: null, leaseUntil: null };
      await tx.paymentCredential.upsert({
        where: { connectionId: c.id },
        create: { connectionId: c.id, ...secrets },
        update: secrets,
      });
    }
    await tx.paymentAudit.create({ data: { actor: actor.ownerId, subject: c.id, action: "authorized" } });
    return { connectionId: c.id, locations };
  });
}
const destination = (locale?: string) =>
  origin(setting("NEXT_PUBLIC_ZOEBUILD_ORIGIN")) + "/" + normalizeSupportedLocale(locale) + "/projects";
export async function begin(actor: Actor, name: string, locale?: string) {
  const provider = enabled(name);
  check(provider !== "moncash");
  await limit("oauth:" + actor.ownerId, 5);
  const state = randomBytes(32).toString("base64url"),
    stateHash = hash(state);
  const verifier = randomBytes(48).toString("base64url");
  const redirectUri = callback(provider);
  const url = authorizeUrl(provider, state, redirectUri, verifier);
  await prisma.paymentAuthorization.create({
    data: {
      ...actor,
      stateHash,
      environment: mode(),
      provider,
      redirectUri,
      returnTo: destination(locale),
      verifier: provider === "square" ? JSON.stringify(seal({ verifier }, stateHash)) : null,
      expiresAt: new Date(Date.now() + 300000),
    },
  });
  return { url };
}
export async function claim(actor: Actor, provider: Provider, state: string) {
  check(/^[a-zA-Z0-9_-]{43}$/.test(state));
  const stateHash = hash(state);
  const rows = await prisma.paymentAuthorization.updateManyAndReturn({
    where: {
      stateHash,
      ...actor,
      provider,
      environment: mode(),
      consumedAt: null,
      expiresAt: { gt: new Date() },
      redirectUri: callback(provider),
      returnTo: { in: supportedLocales.map(destination) },
    },
    data: { consumedAt: new Date() },
  });
  check(rows.length === 1);
  return rows[0];
}
// Only an opaque state crosses the browser back to the initiating product.
// Never forward the provider code to another application or store it in plaintext.
export async function continuation(name: string, state: string, code: string) {
  const provider = enabled(name);
  check(provider !== "moncash" && /^[!-~]{8,1024}$/.test(code) && /^[a-zA-Z0-9_-]{43}$/.test(state));
  const stateHash = hash(state);
  const where = {
    stateHash,
    provider,
    environment: mode(),
    redirectUri: callback(provider),
    consumedAt: null,
    expiresAt: { gt: new Date() },
    returnTo: { in: supportedLocales.map(destination) },
  } as const;
  const initial = await prisma.paymentAuthorization.findFirstOrThrow({ where });
  const existing = initial.verifier
    ? open<{ verifier?: string; code?: string }>(JSON.parse(initial.verifier), stateHash)
    : {};
  check(!existing.code);
  const updated = await prisma.paymentAuthorization.updateMany({
    where: { ...where, verifier: initial.verifier },
    data: { verifier: JSON.stringify(seal({ ...existing, code }, stateHash)) },
  });
  check(updated.count === 1);
  return (
    origin(setting("NEXT_PUBLIC_ZOEBUILD_ORIGIN")) + "/api/payment/callback/" + provider + "?state=" + state
  );
}
export async function finish(actor: Actor, name: string, state: string) {
  const provider = enabled(name);
  check(provider !== "moncash");
  const row = await claim(actor, provider, state);
  const { verifier, code } = open<{ verifier?: string; code: string }>(
    JSON.parse(row.verifier!),
    row.stateHash,
  );
  check(code);
  if (provider === "square") {
    check(verifier);
    await save(
      actor,
      provider,
      await squareToken({ code, code_verifier: verifier, redirect_uri: row.redirectUri }),
    );
  } else {
    const r = await stripe().oauth.token({ grant_type: "authorization_code", code });
    check(r.livemode === (mode() === "live") && r.scope === "read_write");
    const account = id(r.stripe_user_id);
    const remote = await stripe().accounts.retrieve(account);
    check(remote.id === account && remote.country === "US" && remote.default_currency === "usd");
    await save(actor, provider, { account, locations: [], pending: !remote.charges_enabled });
  }
  return { returnTo: row.returnTo };
}
export async function connectMon(actor: Actor) {
  enabled("moncash");
  await limit("mon:" + actor.ownerId, 5);
  // One operator-provisioned credential pair per account, never supplied by browser code.
  const keys = JSON.parse(setting("PAYMENT_MONCASH_" + hash(actor.ownerId))) as MonKeys;
  check(typeof keys.client === "string" && typeof keys.secret === "string");
  return save(actor, "moncash", await monToken({ client: keys.client, secret: keys.secret }));
}

export async function credential(c: Connection, actor: string) {
  check(c.environment === mode() && c.status === "active");
  const provider = enabled(c.provider);
  if (provider === "stripe") return "";
  const connectionId = c.id;
  const v = await prisma.paymentCredential.findUniqueOrThrow({
    where: { connectionId, connection: { status: "active", environment: mode() } },
  });
  await prisma.paymentAudit.create({ data: { actor, subject: connectionId, action: "credential.read" } });
  const stored = open<Tokens | MonKeys>(v, context(c));
  if (
    stored.access &&
    v.expiresAt &&
    v.expiresAt.getTime() > Date.now() + (provider === "square" ? 86400000 : 10000)
  )
    return stored.access;
  const leaseId = randomUUID();
  // PKCE refresh tokens are single use. A lost response requires reauthorization.
  const claimed = await prisma.paymentCredential.updateMany({
    where: {
      connectionId,
      updatedAt: v.updatedAt,
      OR: [{ leaseId: null }, ...(provider === "moncash" ? [{ leaseUntil: { lt: new Date() } }] : [])],
    },
    data: { leaseId, leaseUntil: new Date(Date.now() + 45000) },
  });
  check(claimed.count === 1);
  try {
    const next =
      provider === "square"
        ? await squareToken({ refresh_token: (stored as Tokens).refresh }, c.accountRef)
        : await monToken(stored as MonKeys);
    check(next.account === c.accountRef);
    await prisma.$transaction(async (tx) => {
      const saved = await tx.paymentCredential.updateMany({
        where: { connectionId, leaseId, connection: { status: "active" } },
        data: {
          ...seal(next.tokens, context(c)),
          expiresAt: next.expiresAt,
          leaseId: null,
          leaseUntil: null,
        },
      });
      check(saved.count === 1);
      await tx.paymentConnection.update({
        where: { id: c.id, status: "active" },
        data: { locations: next.locations, verifiedAt: new Date() },
      });
      await tx.paymentAudit.create({ data: { actor, subject: c.id, action: "credential.refreshed" } });
    });
    return next.tokens.access;
  } catch {
    if (provider === "square")
      await prisma.paymentConnection.updateMany({
        where: { id: c.id, status: "active", vault: { leaseId } },
        data: { status: "reauthorize" },
      });
    throw Error("REFRESH_FAILED");
  }
}
export async function owned(ownerId: string, connectionId: string) {
  return prisma.paymentConnection.findFirstOrThrow({
    where: { ownerId, id: id(connectionId), environment: mode(), organizationId: null },
  });
}
export async function health(c: Connection) {
  const provider = enabled(c.provider);
  if (provider === "stripe" && c.status === "onboarding") {
    await stripeHealth(c.accountRef);
    await prisma.paymentConnection.update({
      where: { id: c.id, status: "onboarding" },
      data: { status: "active", verifiedAt: new Date() },
    });
    return { locations: [] };
  }
  const access = await credential(c, c.ownerId);
  if (provider === "stripe") await stripeHealth(c.accountRef);
  const locations = provider === "square" ? await squareHealth(c.accountRef, access) : [];
  await prisma.paymentConnection.update({
    where: { id: c.id, status: "active" },
    data: { locations, verifiedAt: new Date() },
  });
  return { locations };
}
export async function onboard(c: Connection, locale?: string) {
  check(enabled(c.provider) === "stripe" && c.status === "onboarding");
  const result = await stripe().accountLinks.create({
    account: c.accountRef,
    type: "account_onboarding",
    return_url: destination(locale),
    refresh_url: destination(locale),
  });
  const url = new URL(result.url);
  check(url.origin === "https://connect.stripe.com" && !url.username && !url.password);
  return { url: result.url };
}
export async function disconnect(c: Connection) {
  if (c.status === "revoked") return;
  check(["active", "onboarding", "reauthorize"].includes(c.status));
  const provider = enabled(c.provider);
  await prisma.$transaction(async (tx) => {
    await tx.paymentConnection.update({
      where: { id: c.id, updatedAt: c.updatedAt },
      data: { status: "revoking" },
    });
    await tx.paymentBinding.updateMany({
      where: { connectionId: c.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await tx.paymentAudit.create({
      data: { actor: c.ownerId, subject: c.id, action: "disconnect.requested" },
    });
  });
  await revoke(provider, c.accountRef);
  await prisma.$transaction(async (tx) => {
    await tx.paymentConnection.update({
      where: { id: c.id, status: "revoking" },
      data: { status: "revoked", revokedAt: new Date() },
    });
    // Square confirms merchant-wide revocation using the application secret, not
    // the stored grant. Dispose of that grant (including an abandoned refresh
    // lease) in the same transaction as the terminal status and audit receipt.
    // An uncertain provider response never reaches this transaction.
    if (provider === "square") {
      await tx.paymentCredential.deleteMany({ where: { connectionId: c.id } });
    }
    // Other provider retention policies are unchanged; MonCash has no remote
    // revocation acknowledgement in revoke().
    await tx.paymentAudit.create({ data: { actor: c.ownerId, subject: c.id, action: "disconnected" } });
  });
}
export function target(t: PaymentTarget) {
  return { storeId: id(t.storeId), projectId: id(t.projectId), deploymentId: id(t.deploymentId) };
}
export async function ownerFor(t: PaymentTarget) {
  const { projectId, storeId, deploymentId } = target(t);
  const pin = standaloneRelease(t);
  const d = await prisma.buildDeployment.findFirstOrThrow({
    where: {
      id: deploymentId,
      buildProjectId: projectId,
      status: "ready",
      environment: mode() === "live" ? "production" : "preview",
      ...(pin
        ? {
            kind: "standalone",
            provider: "external",
            hostname: pin.hostname,
            artifactHash: pin.artifactHash,
            hostedActivations: { none: {} },
          }
        : mode() === "live"
          ? { hostedActivations: { some: { buildProjectId: projectId, deploymentId } } }
          : {}),
    },
    select: {
      buildProject: {
        select: { status: true, codeProject: { select: { ownerId: true, archivedAt: true } } },
      },
    },
  });
  if (pin)
    check(pin.scope.tenantId === d.buildProject.codeProject.ownerId && pin.scope.environment === mode());
  check(d.buildProject.status !== "archived" && !d.buildProject.codeProject.archivedAt);
  await prisma.commerceStore.findFirstOrThrow({
    where: { id: storeId, buildProjectId: projectId, status: "active" },
  });
  return d.buildProject.codeProject.ownerId;
}
export async function bind(c: Connection, t: PaymentTarget, locationId?: string, remove = false) {
  const scope = { connectionId: c.id, ...target(t) };
  if (remove) locationId = undefined;
  if (!remove) {
    check((await ownerFor(t)) === c.ownerId && c.status === "active");
    if (c.provider === "square") check(c.locations.includes(id(locationId)));
    else check(locationId == null);
  }
  const data = { locationId: locationId ?? null, grantedAt: new Date(), revokedAt: null };
  await prisma.$transaction(async (tx) => {
    const where = { connectionId_storeId_projectId_deploymentId: scope };
    if (remove) await tx.paymentBinding.update({ where, data: { revokedAt: new Date() } });
    else {
      await tx.paymentConnection.update({
        where: { id: c.id, status: "active" },
        data: { updatedAt: new Date() },
      });
      await tx.paymentBinding.upsert({ where, create: { ...scope, ...data }, update: data });
    }
    await tx.paymentAudit.create({
      data: {
        actor: c.ownerId,
        subject: c.id,
        action: JSON.stringify([remove ? "unbind" : "bind", scope, locationId]),
      },
    });
  });
}
