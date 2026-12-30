// Server-owned byte persistence. The existing SQL rows are the durable staging
// source; a journal entry precedes remote I/O. Never clear the only copy.
import { createCloudflareR2MailObjectStore, type MailPrivateObjectReference } from "@zoeskoul/build-application/cloudflare-r2";
import { readPrivateR2Configuration } from "@zoeskoul/build-application/cloudflare-r2-server-config";
import { allowance, permit, projectAuthority, syncContext } from "@zoeskoul/platform-server/mail/policy";
import { attestMailWorker } from "./runtime";
import { db, lock, type Tx } from "./store";
import { digest, MAX_SOURCE, need } from "./provider";

export const FORM_UPLOAD_BYTES = 500000;
type Kind = "message" | "form-upload";
type Pointer = { bytes: Uint8Array | null; ref: (MailPrivateObjectReference & { namespace: string }) | null };
type Target = { kind: "message"; boxId: string; id: string } | { kind: "form-upload"; eventId: string };
function storage(tenantId: string, kind: Kind) {
  // Distinct Mail credentials. Never fall back to the IDE account or bucket.
  const config = readPrivateR2Configuration("mail");
  const namespace = `${config.accountId}/${config.bucket}`;
  const port = createCloudflareR2MailObjectStore(config,
    { tenantId, kind, maxBytes: kind === "message" ? MAX_SOURCE : FORM_UPLOAD_BYTES });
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
  if (target.kind === "message") {
    const row = await tx.mailLetter.findFirst({ where: { tenantId, boxId: target.boxId, id: target.id,
      uid: { not: null }, mimeObjectKey: null, box: { secret: { not: null } } },
      select: { mime: true, box: { select: { userId: true } } } });
    if (!row?.mime) return null;
    const ctx = await syncContext(tx, tenantId, row.box.userId, target.boxId);
    permit(ctx, "mail.open"); permit(ctx, "mail.read", target.boxId); allowance(ctx, "storageBytes");
    return row.mime;
  }
  const row = await tx.mailInquiry.findFirst({ where: { tenantId, eventId: target.eventId, fileObjectKey: null },
    select: { file: true, form: { select: { owner: true, projectId: true, boxId: true } } } });
  if (!row?.file) return null;
  const ctx = await projectAuthority(tx, tenantId, row.form.projectId, row.form.owner);
  permit(ctx, "mail.open"); permit(ctx, "mail.forms"); permit(ctx, "mail.read", row.form.boxId);
  allowance(ctx, "storageBytes");
  return row.file;
}
async function archiveOne(tenantId: string, target: Target) {
  const { namespace, port } = storage(tenantId, target.kind);
  const pending = await db().$transaction(async tx => {
    await lock(tx, tenantId);
    const bytes = await source(tx, tenantId, target);
    if (!bytes) return null;
    const ref = await port.referenceFor(bytes);
    const where = { tenantId_objectKey: { tenantId, objectKey: ref.objectKey } };
    const prior = await tx.mailPrivateObject.findUnique({ where });
    if (prior) need(prior.kind === target.kind && prior.namespace === namespace && prior.sha256 === ref.sha256 &&
      prior.byteLength === ref.byteLength, "MAIL_R2_REFERENCE_INVALID");
    else await tx.mailPrivateObject.create({ data: { tenantId, objectKey: ref.objectKey, namespace,
      kind: target.kind, sha256: ref.sha256, byteLength: ref.byteLength } });
    return { bytes, ref };
  });
  if (!pending) return false;
  // No network inside a database transaction. Pending rows and old bytes survive
  // a crash before or after this immutable, idempotent verified upload.
  await port.putVerified(pending.ref, pending.bytes);
  return db().$transaction(async tx => {
    await lock(tx, tenantId);
    const current = await source(tx, tenantId, target);
    if (!current || !Buffer.from(current).equals(Buffer.from(pending.bytes))) return false;
    const objectKey = pending.ref.objectKey;
    const where = { tenantId_objectKey: { tenantId, objectKey } };
    const entry = await tx.mailPrivateObject.findUniqueOrThrow({ where });
    need(entry.namespace === namespace && entry.kind === target.kind && entry.sha256 === pending.ref.sha256 &&
      entry.byteLength === pending.ref.byteLength, "MAIL_R2_REFERENCE_INVALID");
    await tx.mailPrivateObject.update({ where, data: { verifiedAt: entry.verifiedAt ?? new Date() } });
    const changed = target.kind === "message"
      ? await tx.mailLetter.updateMany({ where: { tenantId, boxId: target.boxId, id: target.id, mimeObjectKey: null,
          mime: { equals: pending.bytes } }, data: { mime: null, mimeObjectKey: objectKey } })
      : await tx.mailInquiry.updateMany({ where: { tenantId, eventId: target.eventId, fileObjectKey: null,
          file: { equals: pending.bytes } }, data: { file: null, fileObjectKey: objectKey } });
    need(changed.count === 1, "MAIL_R2_SOURCE_CHANGED");
    return true;
  });
}
// Explicit opt-in; leave staged bytes available if storage is unavailable. The
// existing tenant sync worker runs a bounded batch. No automatic deletion of
// journal objects (even unreferenced ones) until reclamation is implemented.
export type MailPayloadCursor = { message?: { boxId: string; id: string }; inquiry?: string };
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
  const targets: Target[] = [...messages.map(row => ({ kind: "message" as const, ...row })),
    ...forms.map(row => ({ kind: "form-upload" as const, ...row }))];
  let archived = 0, deferred = 0;
  for (const target of targets) {
    try { if (await archiveOne(tenantId, target)) archived++; }
    catch { deferred++; } // no raw message, object key or credential in logs
  }
  // Keyset traversal prevents one unavailable or revoked row from starving the
  // others. Reset at the end of each pass; pending bytes are retried next pass.
  const next: MailPayloadCursor = { message: messages.length === 4 ? messages.at(-1) : undefined,
    inquiry: forms.length === 4 ? forms.at(-1)?.eventId : undefined };
  return { archived, deferred, cursor: next };
}
