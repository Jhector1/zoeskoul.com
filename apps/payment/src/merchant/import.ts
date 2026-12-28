import { prisma } from "@zoeskoul/db";
import { check, id, mode, setting } from "../security";
import { context, open, seal } from "./connections";
import { providerTokenContext, decryptProviderToken } from "./merchant-provider-vault";
import type { Tokens } from "./providers";

/** Offline import only. The operator supplies an independently reviewed identity map.
 * Nothing imports an active grant or silently takes over the old refresh worker. */
export type SquareExport = {
  organizationId: string;
  connectionId: string;
  accountRef: string;
  provider: string;
  paymentEnvironment: string;
  status: string;
  refreshLeaseId: string | null;
  encryptedAccess: string;
  encryptedRefresh: string;
  expiresAt: string;
};
export function unwrap(row: SquareExport) {
  check(
    row.provider === "square" &&
      row.paymentEnvironment === "SANDBOX" &&
      mode() === "test" &&
      row.status === "VERIFIED" &&
      row.refreshLeaseId === null &&
      Number.isFinite(Date.parse(row.expiresAt)),
  );
  const scope = { organizationId: id(row.organizationId), provider: "square", accountRef: id(row.accountRef) };
  const read = (kind: "access" | "refresh", value: string) =>
    decryptProviderToken(value, providerTokenContext({ ...scope, kind }));
  return {
    access: read("access", row.encryptedAccess),
    refresh: read("refresh", row.encryptedRefresh),
    legacyCodeFlow: true,
  };
}
export async function importSquare(row: SquareExport, mapping: Readonly<Record<string, string>>, apply = false) {
  const tokens = unwrap(row);
  const ownerId = id(mapping[row.organizationId]);
  const connectionId = id(row.connectionId);
  const environment = mode();
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT public.payment_import_gate('test',${setting("PAYMENT_DB_SYSTEM_ID")},
      ${setting("PAYMENT_DATABASE")},${setting("PAYMENT_MERCHANT_GENERATION")})`;
    await tx.user.findUniqueOrThrow({ where: { id: ownerId }, select: { id: true } });
    const existing = await tx.paymentConnection.findFirst({
      where: { OR: [{ id: connectionId }, { provider: "square", accountRef: row.accountRef, environment }] },
      include: { vault: true },
    });
    if (existing) {
      check(
        existing.id === connectionId &&
          existing.environment === environment &&
          existing.provider === "square" &&
          existing.organizationId === row.organizationId &&
          existing.ownerId === ownerId &&
          existing.accountRef === row.accountRef &&
          existing.status === "imported" &&
          existing.vault,
      );
      const old = open<Tokens>(existing.vault, context(existing));
      check(
        old.access === tokens.access &&
          old.refresh === tokens.refresh &&
          existing.vault.expiresAt?.getTime() === Date.parse(row.expiresAt),
      );
      return "unchanged";
    }
    if (!apply) return "eligible";
    const connection = await tx.paymentConnection.create({
      data: {
        id: connectionId,
        ownerId,
        organizationId: row.organizationId,
        accountRef: row.accountRef,
        environment,
        provider: "square",
        capabilities: [],
        locations: [],
        status: "imported",
      },
    });
    const aad = context(connection),
      envelope = seal(tokens, aad);
    const verified = open<Tokens>(envelope, aad);
    check(verified.access === tokens.access && verified.refresh === tokens.refresh);
    await tx.paymentCredential.create({ data: { connectionId, ...envelope, expiresAt: new Date(row.expiresAt) } });
    await tx.paymentAudit.create({
      data: { actor: "migration", subject: connectionId, action: "square.imported.inactive" },
      select: { id: true },
    });
    return "imported";
  });
}
export async function rewrap(connectionId: string) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT public.payment_import_gate(${mode()},${setting("PAYMENT_DB_SYSTEM_ID")},
      ${setting("PAYMENT_DATABASE")},${setting("PAYMENT_MERCHANT_GENERATION")})`;
    const c = await tx.paymentConnection.findUniqueOrThrow({
      where: { id: id(connectionId) },
      include: { vault: true },
    });
    check(c.vault && !c.vault.leaseId && c.environment === mode() && c.status !== "revoked");
    const aad = context(c);
    const next = seal(open<object>(c.vault, aad), aad);
    if (next.keyId === c.vault.keyId) return;
    await tx.paymentCredential.update({
      where: { connectionId, updatedAt: c.vault.updatedAt, leaseId: null },
      data: next,
    });
    await tx.paymentAudit.create({
      data: { actor: "operator", subject: connectionId, action: "credential.rewrapped" },
      select: { id: true },
    });
  });
}
