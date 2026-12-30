import { attestLane } from "./runtime";
import { localMailEnabled } from "./runtimePolicy";
import { randomUUID } from "node:crypto";
import { growth, permit, projectAuthority } from "@zoeskoul/platform-server/mail/policy";
import { db, deliveryUsage, lock, until, type Tx } from "./store";
import { deliveryLimit } from "./payloadStorage";
import { storageUsed, template } from "./applications";
import { need } from "./provider";

export type Outgoing = {
  id: string;
  tenantId: string;
  recipient: string;
  channel: string;
  projectId: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  sender?: string;
  unsubscribe?: string;
};
export type Submit = (
  mail: Outgoing, lease?: string,
) => Promise<{ status: "accepted" | "retry" | "failed" | "uncertain"; externalId?: string }>;
type Channel = "transactional" | "marketing";
async function prepareDelivery(tx: Tx, tenantId: string, channel: Channel, lease: string) {
  await lock(tx, tenantId);
  await tx.mailDelivery.updateMany({
    where: { tenantId, channel, status: "submitting", leaseUntil: { lt: new Date() } },
    data: { status: "uncertain" },
  });
  const row = await tx.mailDelivery.findFirst({
    where: { tenantId, channel, status: "queued", due: { lte: new Date() } },
    orderBy: { due: "asc" },
    include: {
      event: {
        include: {
          contact: true,
          inquiry: {
            select: {
              message: true,
              form: { include: { box: { select: { email: true, health: true } } } },
            },
          },
        },
      },
    },
  });
  if (!row) return;
  const { recipient, id, event } = row,
    { projectId, actorId, inquiry } = event;
  const key = { tenantId, id };
  const stop = async (status: string) => {
    await tx.mailDelivery.updateMany({ where: key, data: { status } });
    return undefined;
  };
  try {
    const ctx = await projectAuthority(tx, tenantId, projectId, actorId);
    const denied = await tx.mailSuppression.findFirst({
      where: { tenantId, channel, contact: { email: recipient } },
    });
    if (denied) return stop("suppressed");
    const used = await deliveryUsage(tx, tenantId, channel);
    const base = { tenantId, id, recipient, channel, projectId };
    let mail: Outgoing;
    if (channel === "marketing") {
      const result = await (await import("./campaign")).marketingMail(tx, ctx, event.id, id, recipient);
      if (!result) return stop("suppressed");
      mail = { ...base, ...result };
    } else if (inquiry) {
      permit(ctx, "mail.forms");
      permit(ctx, "mail.read", inquiry.form.boxId);
      const { form, message } = inquiry;
      if (form.kind !== "inquiry" || form.acknowledge) permit(ctx, "mail.applications");
      if (!form.active || form.box.health === "disconnected") return stop("cancelled");
      const email = event.contact!.email;
      const acknowledgment = row.purpose === "acknowledgment" && form.kind === "inquiry" && form.acknowledge;
      need((acknowledgment || row.purpose === form.kind) &&
        recipient === (row.purpose === "inquiry" ? form.box.email : email), "MAIL_DENIED");
      mail = {
        ...base,
        subject: form.title,
        text:
          row.purpose === "acknowledgment"
            ? "We received your inquiry."
            : template(form.template, { email, message, title: form.title }),
        replyTo: row.purpose === "inquiry" && form.reply ? email : undefined,
      };
    } else if (event.operation === "mail.design.test") {
      need(row.purpose === "test" && process.env.ZOEMAIL_APPROVED_RECIPIENTS?.split(",").includes(recipient), "MAIL_DENIED");
      permit(ctx, "mail.studio");
      const design = await tx.mailDesign.findFirstOrThrow({
        where: { tenantId, projectId, id: event.approvalRef },
      });
      const { artifact, requirePublishedMedia } = await import("./studio");
      await requirePublishedMedia(tx, tenantId, projectId, ctx.userId, design.source);
      need(design.hash === event.fingerprint && artifact(design) === design.hash);
      mail = { ...base, subject: design.subject, html: design.html, text: design.text };
    } else return stop("failed");
    growth(
      ctx,
      channel === "marketing" ? "marketingSends" : "transactionalSends",
      used,
      row.attempts ? 0 : 1,
    );
    // Freeze exactly the authorized adapter input before transport. This
    // records attempts, including lost responses, never a delivery receipt.
    const payload = process.env.ZOEMAIL_DELIVERY_ARCHIVE === "1"
      ? Buffer.from(JSON.stringify({ version: 1, purpose: row.purpose, fingerprint: event.fingerprint, mail }))
      : null;
    if (payload) {
      need(payload.length <= deliveryLimit, "TOO_LARGE");
      growth(ctx, "storageBytes", await storageUsed(tx, tenantId), payload.length);
    }
    await tx.mailDelivery.updateMany({
      where: key,
      data: {
        attempts: { increment: 1 },
        submittedAt: new Date(),
        lease,
        leaseUntil: until(90),
        status: "submitting",
      },
    });
    if (payload) await tx.mailDeliveryArtifact.create({ data: {
      tenantId, deliveryId: id, attempt: row.attempts + 1, payload, bytes: payload.length,
    } });
    return { mail, attempt: row.attempts + 1 };
  } catch (error) {
    // A suspended sender cannot block unrelated authorized work behind it.
    if (
      error instanceof Error &&
      ([
        "TOO_LARGE",
        "MAIL_CAPACITY_REACHED",
        "MAIL_DENIED",
        "MAIL_POLICY_UNAVAILABLE",
        "INVALID_REQUEST",
        "STALE_MESSAGE",
        "MAIL_DISABLED",
      ].includes(error.message) ||
        (error as { code?: string }).code === "P2025")
    )
      return stop("held");
    throw error;
  }
}
// Only a definitive refusal before acceptance is retryable. A lost response is terminal until reconciled.
export async function deliver(tenantId: string, channel: Channel, transport: Submit) {
  await attestLane(tenantId,channel);
  if(!localMailEnabled()) need(transport === (await import("./engines")).postal, "MAIL_DISABLED");
  const lease = randomUUID();
  const work = await db().$transaction((tx) => prepareDelivery(tx, tenantId, channel, lease));
  if (!work) return;
  const { mail, attempt } = work;
  let result: Awaited<ReturnType<Submit>>;
  try {
    result = await transport(mail, lease);
  } catch {
    result = { status: "uncertain" };
  }
  const status = result.status === "retry" ? (attempt < 4 ? "queued" : "failed") : result.status;
  const saved = await db().mailDelivery.updateMany({
    where: { tenantId, id: mail.id, status: "submitting", lease, leaseUntil: { gt: new Date() } },
    data: {
      status,
      externalId: result.externalId,
      due: until(15 * 2 ** attempt),
      lease: null,
      leaseUntil: null,
    },
  });
  need(saved.count === 1, "BUSY");
  return status;
}
