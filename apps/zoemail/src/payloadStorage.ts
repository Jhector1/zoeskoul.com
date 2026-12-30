// Server-owned byte persistence. The existing SQL rows are the durable staging
// source; a journal entry precedes remote I/O. Never clear the only copy.
import { createCloudflareR2MailObjectStore, type MailPrivateObjectReference } from "@zoeskoul/build-application/cloudflare-r2";
import { readPrivateR2Configuration } from "@zoeskoul/build-application/cloudflare-r2-server-config";
import { allowance, growth, permit, projectAuthority, syncContext } from "@zoeskoul/platform-server/mail/policy";
import { attestMailWorker } from "./runtime";
import { db, lock, type Tx } from "./store";
import { digest, MAX_SOURCE, need } from "./provider";

export const FORM_UPLOAD_BYTES = 500000;
export const mediaLimit = 1_000_000;
export const deliveryLimit = 2_000_000;
export type Kind = "message" | "form-upload" | "media" | "campaign-artifact";
type DeliveryKey = { deliveryId: string; attempt: number };
type Pointer = { bytes: Uint8Array | null; ref: (MailPrivateObjectReference & { namespace: string }) | null };
type Target = ({ kind: "campaign-artifact" } & DeliveryKey) | { kind: "message"; boxId: string; id: string } | { kind: "form-upload"; eventId: string } | { kind: "submission"; actionId: string };
export function storage(tenantId: string, kind: Kind) {
  // Distinct Mail credentials. Never fall back to the IDE account or bucket.
  const config = readPrivateR2Configuration("mail");
  const namespace = `${config.accountId}/${config.bucket}`;
  const port = createCloudflareR2MailObjectStore(config,
    { tenantId, kind, maxBytes: ({"message": MAX_SOURCE, "form-upload": FORM_UPLOAD_BYTES, media: mediaLimit, "campaign-artifact": deliveryLimit})[kind] });
  return { namespace, port };
}
export async function payloadPointer(tx: Tx, tenantId: string, kind: Kind,
  bytes: Uint8Array | null, objectKey: string | null): Promise<Pointer> {
  if (!objectKey) return { bytes, ref: null };
  need(!bytes, "MAIL_R2_REFERENCE_INVALID");
  const entry = await tx.mailPrivateObject.findUnique({ where: { tenantId_objectKey: { tenantId, objectKey } } });
  need(entry?.verifiedAt && entry.kind === kind, "MAIL_R2_REFERENCE_INVALID");
  return { bytes: null, ref: { version: 1, objectKey, namespace: entry.namespace,
    sha256: entry.sha256, byteLength: entry.byteLength } };
}
export function payloadMatches(pointer: Pointer, bytes: Buffer | null) {
  if (pointer.ref) return !!bytes && pointer.ref.byteLength === bytes.length && pointer.ref.sha256 === digest(bytes);
  return (!!pointer.bytes === !!bytes) && digest(Buffer.from(pointer.bytes ?? [])) === digest(bytes ?? "");
}
export async function readPayload(tenantId: string, kind: Kind, pointer: Pointer) {
  if (!pointer.ref) return pointer.bytes ? Buffer.from(pointer.bytes) : null;
  const { namespace, port } = storage(tenantId, kind);
  need(namespace === pointer.ref.namespace, "MAIL_R2_NAMESPACE_CHANGED");
  return Buffer.from(await port.readVerified(pointer.ref));
}
// Recheck the original mailbox or project authority in both transactions. Do
// not expand the worker's scope, create grants, or charge the same bytes twice.
async function source(tx: Tx, tenantId: string, target: Target) {
  if (target.kind === "campaign-artifact") {
    const row = await tx.mailDeliveryArtifact.findFirst({
      // The transport still needs the frozen bytes while it proves its lease.
      where: { tenantId, deliveryId: target.deliveryId, attempt: target.attempt, objectKey: null,
        delivery: { status: { not: "submitting" } } },
      select: { payload: true, delivery: { select: { channel: true, event: { select: { projectId: true, actorId: true, operation: true } } } } },
    });
    if (!row?.payload) return null;
    const { channel, event } = row.delivery;
    const ctx = await projectAuthority(tx, tenantId, event.projectId, event.actorId);
    permit(ctx, "mail.open");
    permit(ctx, channel === "marketing" ? "mail.marketing" : event.operation === "mail.design.test" ? "mail.studio" : "mail.forms");
    allowance(ctx, "storageBytes");
    return { bytes: row.payload, ctx };
  }
  if (target.kind === "submission") {
    const row = await tx.mailSentArchive.findFirst({ where: { tenantId, actionId: target.actionId, mimeObjectKey: null },
      select: { mime: true, action: { select: { boxId: true, kind: true } } } });
    if (!row?.mime || row.action.kind !== "send") return null;
    const box = await tx.mailBox.findFirst({ where: { tenantId, id: row.action.boxId, secret: { not: null } }, select: { userId: true } });
    if (!box) return null;
    const ctx = await syncContext(tx, tenantId, box.userId, row.action.boxId);
    permit(ctx, "mail.open"); permit(ctx, "mail.read", row.action.boxId); allowance(ctx, "storageBytes");
    return { bytes: row.mime, ctx };
  }
  if (target.kind === "message") {
    const row = await tx.mailLetter.findFirst({ where: { tenantId, boxId: target.boxId, id: target.id,
      uid: { not: null }, mimeObjectKey: null, box: { secret: { not: null } } },
      select: { mime: true, box: { select: { userId: true } } } });
    if (!row?.mime) return null;
    const ctx = await syncContext(tx, tenantId, row.box.userId, target.boxId);
    permit(ctx, "mail.open"); permit(ctx, "mail.read", target.boxId); allowance(ctx, "storageBytes");
    return { bytes: row.mime, ctx };
  }
  const row = await tx.mailInquiry.findFirst({ where: { tenantId, eventId: target.eventId, fileObjectKey: null },
    select: { file: true, form: { select: { owner: true, projectId: true, boxId: true } } } });
  if (!row?.file) return null;
  const ctx = await projectAuthority(tx, tenantId, row.form.projectId, row.form.owner);
  permit(ctx, "mail.open"); permit(ctx, "mail.forms"); permit(ctx, "mail.read", row.form.boxId);
  allowance(ctx, "storageBytes");
  return { bytes: row.file, ctx };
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
// A single reserve, upload, verify and attach protocol for staged payloads
// and reviewed derivatives. Both callbacks run under the tenant lock.
export async function persistObject(
  tenantId: string, kind: Kind,
  load: (tx: Tx) => Promise<Awaited<ReturnType<typeof source>>>,
  attach: (tx: Tx, objectKey: string, bytes: Uint8Array<ArrayBuffer>) => Promise<void>,
) {
  const { namespace, port } = storage(tenantId, kind);
  const pending = await db().$transaction(async tx => {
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
        const { storageUsed } = await import("./applications");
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
  return db().$transaction(async tx => {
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
async function archiveOne(tenantId: string, target: Target) {
  const kind = target.kind === "submission" ? "message" : target.kind;
  return persistObject(tenantId, kind, tx => source(tx, tenantId, target), async (tx, objectKey, bytes) => {
    const changed = target.kind === "campaign-artifact"
      ? await tx.mailDeliveryArtifact.updateMany({ where: { tenantId, deliveryId: target.deliveryId,
          attempt: target.attempt, objectKey: null, payload: { equals: bytes } }, data: { payload: null, objectKey } })
      : target.kind === "message"
      ? await tx.mailLetter.updateMany({ where: { tenantId, boxId: target.boxId, id: target.id, mimeObjectKey: null,
          mime: { equals: bytes } }, data: { mime: null, mimeObjectKey: objectKey } })
      : target.kind === "submission"
      ? await tx.mailSentArchive.updateMany({ where: { tenantId, actionId: target.actionId, mimeObjectKey: null,
          mime: { equals: bytes } }, data: { mime: null, mimeObjectKey: objectKey } })
      : await tx.mailInquiry.updateMany({ where: { tenantId, eventId: target.eventId, fileObjectKey: null,
          file: { equals: bytes } }, data: { file: null, fileObjectKey: objectKey } });
    need(changed.count === 1, "MAIL_R2_SOURCE_CHANGED");

  });
}
// Explicit opt-in; leave staged bytes available if storage is unavailable. The
// existing tenant sync worker runs a bounded batch. No automatic deletion of
// journal objects (even unreferenced ones) until reclamation is implemented.
export type MailPayloadCursor = { message?: { boxId: string; id: string }; inquiry?: string; submission?: string; delivery?: DeliveryKey };
export async function archiveMailPayloads(tenantId: string, cursor: MailPayloadCursor = {}) {
  if (process.env.ZOEMAIL_R2_ARCHIVE !== "1") return { archived: 0, deferred: 0, cursor: {} as MailPayloadCursor };
  await attestMailWorker(tenantId);
  const messages = await db().mailLetter.findMany({ where: { tenantId, mime: { not: null }, uid: { not: null },
    mimeObjectKey: null, box: { secret: { not: null } }, ...(cursor.message ? { OR: [
      { boxId: { gt: cursor.message.boxId } }, { boxId: cursor.message.boxId, id: { gt: cursor.message.id } },
    ] } : {}) }, select: { boxId: true, id: true }, orderBy: [{ boxId: "asc" }, { id: "asc" }], take: 4 });
  const forms = await db().mailInquiry.findMany({ where: { tenantId, file: { not: null }, fileObjectKey: null,
    ...(cursor.inquiry ? { eventId: { gt: cursor.inquiry } } : {}) },
    select: { eventId: true }, orderBy: { eventId: "asc" }, take: 4 });
  const submissions = await db().mailSentArchive.findMany({ where: { tenantId, mime: { not: null }, mimeObjectKey: null,
    ...(cursor.submission ? { actionId: { gt: cursor.submission } } : {}) }, select: { actionId: true }, orderBy: { actionId: "asc" }, take: 4 });
  const deliveries = await db().mailDeliveryArtifact.findMany({
    where: { tenantId, payload: { not: null }, objectKey: null, delivery: { status: { not: "submitting" } }, ...(cursor.delivery ? { OR: [
      { deliveryId: { gt: cursor.delivery.deliveryId } },
      { deliveryId: cursor.delivery.deliveryId, attempt: { gt: cursor.delivery.attempt } },
    ] } : {}) }, select: { deliveryId: true, attempt: true }, orderBy: [{ deliveryId: "asc" }, { attempt: "asc" }], take: 4 });
  const targets: Target[] = [...deliveries.map(row => ({ kind: "campaign-artifact" as const, ...row })),
    ...messages.map(row => ({ kind: "message" as const, ...row })),
    ...forms.map(row => ({ kind: "form-upload" as const, ...row })),
    ...submissions.map(row => ({ kind: "submission" as const, ...row }))];
  let archived = 0, deferred = 0;
  for (const target of targets) {
    try { if (await archiveOne(tenantId, target)) archived++; }
    catch { deferred++; } // no raw message, object key or credential in logs
  }
  // Keyset traversal prevents one unavailable or revoked row from starving the
  // others. Reset at the end of each pass; pending bytes are retried next pass.
  const next: MailPayloadCursor = { delivery: deliveries.length === 4 ? deliveries.at(-1) : undefined, message: messages.length === 4 ? messages.at(-1) : undefined,
    inquiry: forms.length === 4 ? forms.at(-1)?.eventId : undefined,
    submission: submissions.length === 4 ? submissions.at(-1)?.actionId : undefined };
  return { archived, deferred, cursor: next };
}
