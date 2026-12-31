import type {Prisma,PrismaClient} from "@zoeskoul/db";
import {growth,type Context} from "../mail/policy";
import type {mailObjects} from "@zoeskoul/storage-core/mail";

type Tx=Prisma.TransactionClient;
function need(value:unknown,code:string):asserts value{if(!value)throw Error(code)}

export async function storageUsed(tx: Tx, tenantId: string) {
  const sum = { where: { tenantId }, _sum: { bytes: true } } as const;
  return (
    ((await tx.mailDesign.aggregate(sum))._sum.bytes ?? 0) +
    ((await tx.mailLetter.aggregate(sum))._sum.bytes ?? 0) +
    ((await tx.mailInquiry.aggregate(sum))._sum.bytes ?? 0) +
    ((await tx.mailDeliveryArtifact.aggregate(sum))._sum.bytes ?? 0) +
    ((await tx.mailPrivateObject.aggregate({ where: { tenantId, kind: "media" }, _sum: { byteLength: true } }))._sum.byteLength ?? 0) +
    ((await tx.mailSentArchive.aggregate(sum))._sum.bytes ?? 0)
  );
}
// Journal bytes are an upper bound on remote retained bytes: pending PUTs
// may already exist, and unreferenced objects are never silently excluded.
export async function retainedObjectUsage(tx: Tx, tenantId: string) {
  const [row] = await tx.$queryRaw<{reserved: bigint; verified: bigint; unreferenced: bigint}[]>`
    SELECT COALESCE(sum(o."byteLength"),0)::bigint AS reserved,
      COALESCE(sum(o."byteLength") FILTER (WHERE o."verifiedAt" IS NOT NULL),0)::bigint AS verified,
      COALESCE(sum(o."byteLength") FILTER (WHERE NOT EXISTS (SELECT FROM "MailLetter" l WHERE l."tenantId"=o."tenantId" AND l."mimeObjectKey"=o."objectKey")
        AND NOT EXISTS (SELECT FROM "MailInquiry" i WHERE i."tenantId"=o."tenantId" AND i."fileObjectKey"=o."objectKey")
        AND NOT EXISTS (SELECT FROM "MailPublication" p WHERE p."tenantId"=o."tenantId" AND p."objectKey"=o."objectKey")
        AND NOT EXISTS (SELECT FROM "MailDeliveryArtifact" d WHERE d."tenantId"=o."tenantId" AND d."objectKey"=o."objectKey")
        AND NOT EXISTS (SELECT FROM "MailSentArchive" a WHERE a."tenantId"=o."tenantId" AND a."mimeObjectKey"=o."objectKey")),0)::bigint AS unreferenced
    FROM "MailPrivateObject" o WHERE o."tenantId"=${tenantId}`;
  const reserved = Number(row.reserved), verified = Number(row.verified), unreferenced = Number(row.unreferenced);
  need([reserved, verified, unreferenced].every(n => Number.isSafeInteger(n) && n >= 0), "MAIL_POLICY_UNAVAILABLE");
  return { reserved, verified, unreferenced };
}
// RLS and the caller's product authorizer are rechecked before replacing SQL bytes.
export async function persistMailObject(
  client:PrismaClient, lock:(tx:Tx,tenantId:string)=>Promise<unknown>,
  tenantId:string,kind:"message"|"form-upload"|"media"|"campaign-artifact",
  {namespace,port}:ReturnType<typeof mailObjects>,
  load:(tx:Tx)=>Promise<{bytes:Uint8Array,ctx:Context}|null>,
  attach:(tx:Tx,objectKey:string,bytes:Uint8Array<ArrayBuffer>)=>Promise<void>,
) {
  const pending = await client.$transaction(async tx => {
    await lock(tx, tenantId);
    const original = await load(tx);
    if (!original) return null;
    const { ctx } = original;
    const bytes = Uint8Array.from(original.bytes);
    const ref = await port.referenceFor(bytes);
    const where = { tenantId_objectKey: { tenantId, objectKey: ref.objectKey } };
    const prior = await tx.mailPrivateObject.findUnique({ where });
    if (prior) need(prior.kind === kind && prior.namespace === namespace && prior.sha256 === ref.sha256 &&
      prior.byteLength === ref.byteLength, "MAIL_R2_REFERENCE_INVALID");
    else {
      if (kind === "media") {
        growth(ctx, "storageBytes", await storageUsed(tx, tenantId), ref.byteLength);
      }
      growth(ctx, "storageBytes", (await retainedObjectUsage(tx, tenantId)).reserved, ref.byteLength);
      await tx.mailPrivateObject.create({ data: { tenantId, objectKey: ref.objectKey, namespace,
        kind, sha256: ref.sha256, byteLength: ref.byteLength } });
    }
    return { bytes, ref };
  });
  if (!pending) return false;
  // No network inside a database transaction. Pending rows and old bytes survive
  // a crash before or after this immutable, idempotent verified upload.
  await port.putVerified(pending.ref, pending.bytes);
  return client.$transaction(async tx => {
    await lock(tx, tenantId);
    const current = await load(tx);
    if (!current || !Buffer.from(current.bytes).equals(Buffer.from(pending.bytes))) return false;
    const objectKey = pending.ref.objectKey;
    const where = { tenantId_objectKey: { tenantId, objectKey } };
    const entry = await tx.mailPrivateObject.findUniqueOrThrow({ where });
    need(entry.namespace === namespace && entry.kind === kind && entry.sha256 === pending.ref.sha256 &&
      entry.byteLength === pending.ref.byteLength, "MAIL_R2_REFERENCE_INVALID");
    await tx.mailPrivateObject.update({ where, data: { verifiedAt: entry.verifiedAt ?? new Date() } });
    await attach(tx, objectKey, pending.bytes);
    return true;
  });
}
