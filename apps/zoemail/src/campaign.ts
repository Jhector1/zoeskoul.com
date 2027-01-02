import { attestLane, attestMailRuntime, publicSelector } from "./runtime";
import { localMailEnabled, productionReceiptsConfigured, productionWorkerLane } from "./runtimePolicy";
import {mailApplication} from "@zoeskoul/app-config/mail-application";
import {hasMailUnsubscribeLink} from "@zoeskoul/platform-server/mail/sdk";
import { randomUUID } from "node:crypto";
import type { Prisma } from "@zoeskoul/db";
import { identifier } from "@zoeskoul/platform-server/mail/contracts";
import { suppressReceipt } from "@zoeskoul/platform-server/mail/operations";
import {
  permit,
  projectAuthority,
  allowance,
  growth,
  type Context,
} from "@zoeskoul/platform-server/mail/policy";
import { db, lock, until, type Actor, type Tx } from "./store";
import { projectAccess } from "./applications";
import { proof, matches } from "./engines";
import { artifact, requirePublishedMedia } from "./studio";
import { need, digest } from "./provider";
import { id, header, type Input } from "./input";

export type Campaign = Prisma.MailCampaignGetPayload<{}>;
const stateKey = (tenantId: string, id: string) => ({ tenantId_id: { tenantId, id } });
function binding(c: Campaign) {
  return digest(
    JSON.stringify([
      "v1",
      c.tenantId,
      c.projectId,
      c.owner,
      c.id,
      c.designId,
      c.artifact,
      c.senderId,
      c.audienceId,
      c.filter,
      c.scheduledAt.toISOString(),
      c.timezone,
      c.budget,
      c.policy,
      c.selected,
      c.approvedBy,
    ]),
  );
}
async function scope(tx: Tx, c: Campaign, ctx: Context) {
  const { tenantId, projectId } = c;
  permit(ctx, "mail.marketing");
  permit(ctx, "mail.studio");
  permit(ctx, "mail.contacts");
  const design = await tx.mailDesign.findFirstOrThrow({ where: { tenantId, projectId, id: c.designId } });
  await requirePublishedMedia(tx, tenantId, projectId, ctx.userId, design.source);
  const sender = await tx.mailSender.findFirstOrThrow({
    where: { tenantId, projectId, id: c.senderId, verifiedAt: { gt: until(-7200) } },
  });
  const audience = await tx.mailAudience.findFirstOrThrow({ where: { tenantId, id: c.audienceId } });
  const policy = digest(
    JSON.stringify([
      design.hash,
      design.subject,
      design.preheader,
      sender.email,
      sender.challenge,
      audience.purpose,
      allowance(ctx, "marketingSends"),
      allowance(ctx, "campaignConcurrency"),
    ]),
  );
  need(
    artifact(design) === c.artifact &&
      design.hash === c.artifact &&
      c.budget <= allowance(ctx, "marketingSends"),
  );
  need(hasMailUnsubscribeLink(design.html,design.text));
  if (c.approval) {
    permit(ctx, "mail.approve");
    need(c.policy === policy && c.approvedBy === ctx.userId && binding(c) === c.approval, "STALE_MESSAGE");
  }
  return { design, sender, policy };
}
async function selection(tx: Tx, c: Campaign) {
  const rows = await tx.mailMembership.findMany({
    where: {
      tenantId: c.tenantId,
      audienceId: c.audienceId,
      consent: { contact: { email: { contains: c.filter }, blocks: { none: { channel: "marketing" } } } },
    },
    orderBy: { contactId: "asc" },
    take: c.budget + 1,
    select: { contactId: true },
  });
  need(rows.length > 0 && rows.length <= c.budget, "MAIL_CAPACITY_REACHED");
  return rows.map((r) => r.contactId);
}
async function auditCampaign(tx: Tx, c: Campaign, status: string) {
  return tx.mailEvent.create({
    data: {
      tenantId: c.tenantId,
      projectId: c.projectId,
      source: "campaign",
      operation: "mail.campaign." + status,
      actorId: c.owner,
      requestKey: randomUUID(),
      purpose: status,
      approvalRef: c.id,
      fingerprint: c.approval ?? binding(c),
    },
  });
}
// A one-shot authorization follows the immutable campaign approval. Record
// the binding in the existing audit stream so pause/resume cannot drop it.
async function automated(tx:Tx,c:Campaign){
  return !!await tx.mailEvent.findFirst({where:{tenantId:c.tenantId,projectId:c.projectId,
    source:"campaign",operation:"mail.campaign.automated",approvalRef:c.id},select:{id:true}});
}
async function automationSlot(tx:Tx,ctx:Context){
  const [row]=await tx.$queryRaw<[{used:number}]>`SELECT count(*)::int AS used
    FROM "MailCampaign" c WHERE c."tenantId"=${ctx.businessId}
    AND c.status IN ('scheduled','queued','sending') AND EXISTS
      (SELECT FROM "MailEvent" e WHERE e."tenantId"=c."tenantId" AND e."projectId"=c."projectId"
        AND e.source='campaign' AND e.operation='mail.campaign.automated' AND e."approvalRef"=c.id::text)`;
  growth(ctx,"automations",row.used,1);
}
export async function campaign(actor: Actor, input: Input) {
  const tenantId = actor.tenantId,
    projectId = identifier(input.projectId),
    owner = actor.identity.userId;
  return db().$transaction(async (tx) => {
    const ctx = await projectAccess(tx, actor, projectId, "mail.marketing");
    const where = { tenantId, projectId, owner };
    if (input.action === "campaign.list") {
      const campaigns = await tx.mailCampaign.findMany({ where, take: 30, orderBy: { createdAt: "desc" } });
      const designs = await tx.mailDesign.findMany({
        where: { tenantId, projectId },
        orderBy: { createdAt: "desc" },
        take: 75,
        select: { id: true, hash: true, subject: true, revision: true },
      });
      const senders = await tx.mailSender.findMany({
        where: { tenantId, projectId, verifiedAt: { gt: until(-7200) } },
        select: { id: true, email: true },
      });
      const audiences = await tx.mailAudience.findMany({
        where: { tenantId },
        take: 100,
        select: { id: true, name: true },
      });
      return { campaigns, designs, senders, audiences };
    }
    if (input.action === "campaign.create") {
      const timezone = header(input.timezone, 64),
        scheduledAt = new Date(header(input.scheduledAt, 48));
      new Intl.DateTimeFormat("en", { timeZone: timezone }).format(scheduledAt);
      const budget = Number(input.budget);
      need(Number.isSafeInteger(budget) && budget > 0 && budget <= 500);
      const designId = id(input.designId),
        design = await tx.mailDesign.findFirstOrThrow({ where: { projectId, tenantId, id: designId } });
      const c = await tx.mailCampaign.create({
        data: {
          ...where,
          designId,
          senderId: id(input.senderId),
          audienceId: id(input.audienceId),
          scheduledAt,
          timezone,
          budget,
          filter: header(input.filter ?? "", 120).toLowerCase(),
          status: "draft",
          artifact: design.hash,
          policy: "",
          selected: [],
        },
      });
      await scope(tx, c, ctx);
      await auditCampaign(tx, c, "draft");
      return c;
    }
    const c = await tx.mailCampaign.findFirstOrThrow({ where: { ...where, id: id(input.campaignId) } });
    if (input.action === "campaign.analytics") {
      const rows = c.eventId
        ? await tx.mailDelivery.findMany({
            where: { tenantId, eventId: c.eventId },
            select: { status: true, id: true, attempts: true, externalId: true },
          })
        : [];
      const counts: Record<string, number> = {};
      for (const row of rows) counts[row.status] = (counts[row.status] ?? 0) + 1;
      const events = await tx.mailEvent.groupBy({
        by: ["purpose"],
        where: { tenantId, projectId, source: "postal", approvalRef: { in: rows.map((r) => r.id) } },
        _count: true,
      });
      const withdrawals = await tx.mailEvent.count({
        where: {
          tenantId,
          projectId,
          operation: "mail.subscriptions.unsubscribe",
          requestKey: { startsWith: "withdraw-" },
          approvalRef: { in: rows.map((r) => r.id) },
        },
      });
      const eligible = await tx.mailMembership.count({
        where: {
          tenantId,
          audienceId: c.audienceId,
          contactId: { in: c.selected },
          consent: { contact: { blocks: { none: { channel: "marketing" } } } },
        },
      });
      return {
        selected: c.selected.length,
        eligible,
        withdrawals,
        submitted: rows.filter((r) => r.attempts).length,
        accepted: rows.filter((r) => r.externalId).length,
        attempts: rows.reduce((s, r) => s + r.attempts, 0),
        counts,
        events: Object.fromEntries(events.map((e) => [e.purpose, e._count])),
      };
    }
    const update = async (status: string, patch: Partial<Campaign> = {}) => {
      const next = await tx.mailCampaign.update({
        where: stateKey(tenantId, c.id),
        data: { ...patch, status },
      });
      await auditCampaign(tx, next, status);
      return next;
    };
    const state = c.status;
    if (input.action === "campaign.cancel" || input.action === "campaign.pause") {
      const cancel = input.action === "campaign.cancel";
      need(
        (cancel
          ? ["draft", "validated", "approved", "scheduled", "queued", "sending", "paused"]
          : ["scheduled", "queued", "sending"]
        ).includes(state),
      );
      if (c.eventId)
        await tx.mailDelivery.updateMany({
          where: { tenantId, eventId: c.eventId, status: { in: ["queued", "paused"] } },
          data: { status: cancel ? "cancelled" : "paused" },
        });
      return update(cancel ? "cancelled" : "paused");
    }
    const { policy } = await scope(tx, c, ctx);
    if (input.action === "campaign.validate" && state === "draft")
      return update("validated", { policy, selected: await selection(tx, c) });
    permit(ctx, "mail.approve");
    if (input.action === "campaign.approve" && state === "validated") {
      need(
        input.confirm === true &&
          input.artifact === c.artifact &&
          policy === c.policy &&
          JSON.stringify(c.selected) === JSON.stringify(await selection(tx, c)),
        "STALE_MESSAGE",
      );
      return update("approved", {
        approval: binding({ ...c, approvedBy: owner }),
        approvedBy: owner,
        approvedAt: new Date(),
      });
    }
    need(c.approval && input.approval === c.approval, "STALE_MESSAGE");
    if (input.action === "automation.schedule" && state === "approved") {
      need(input.confirm===true && input.artifact===c.artifact && c.scheduledAt.getTime()>Date.now(),"STALE_MESSAGE");
      await automationSlot(tx,ctx);
      await auditCampaign(tx,c,"automated");
      return update("scheduled");
    }
    if (input.action === "campaign.schedule" && state === "approved") return update("scheduled");
    if (input.action === "campaign.resume" && state === "paused") {
      if(await automated(tx,c))await automationSlot(tx,ctx);
      if (c.eventId) {
        await capacity(tx, ctx);
        await tx.mailDelivery.updateMany({
          where: { tenantId, eventId: c.eventId, status: "paused" },
          data: { status: "queued" },
        });
      }
      return update(c.eventId ? "queued" : "scheduled");
    }
    throw Error("INVALID_REQUEST");
  });
}
async function capacity(tx: Tx, ctx: Context) {
  growth(
    ctx,
    "campaignConcurrency",
    await tx.mailCampaign.count({
      where: { tenantId: ctx.businessId, status: { in: ["queued", "sending"] } },
    }),
    1,
  );
}
// The scheduled row is the registration. One serialized transaction materializes
// the approved cohort and checkpoints it on the existing immutable outbox.
export async function schedule(tenantId: string) {
  await attestLane(tenantId,"marketing");
  return db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const c = await tx.mailCampaign.findFirst({
      where: { tenantId, status: "scheduled", scheduledAt: { lte: new Date() } },
      orderBy: { scheduledAt: "asc" },
    });
    if (!c) return;
    try {
      const ctx = await projectAuthority(tx, tenantId, c.projectId, c.owner);
      await capacity(tx, ctx);
      if(await automated(tx,c))allowance(ctx,"automations");
      await scope(tx, c, ctx);
      need(c.approval);
    } catch (e) {
      if (
        !(e instanceof Error) ||
        (!["MAIL_DENIED", "MAIL_POLICY_UNAVAILABLE", "STALE_MESSAGE", "INVALID_REQUEST"].includes(
          e.message,
        ) &&
          (e as { code?: string }).code !== "P2025")
      )
        throw e;
      await tx.mailCampaign.update({ where: stateKey(tenantId, c.id), data: { status: "paused" } });
      await auditCampaign(tx, c, "paused");
      return;
    }
    const event = await auditCampaign(tx, c, "queued");
    const contacts = await tx.mailContact.findMany({
      where: { tenantId, id: { in: c.selected } },
      select: { email: true },
    });
    need(contacts.length === c.selected.length);
    await tx.mailDelivery.createMany({
      data: contacts.map((r) => ({
        tenantId,
        eventId: event.id,
        channel: "marketing",
        purpose: "campaign",
        recipient: r.email,
      })),
    });
    await tx.mailCampaign.update({
      where: stateKey(tenantId, c.id),
      data: { status: "queued", eventId: event.id },
    });
    return event.id;
  });
}
export async function marketingMail(
  tx: Tx,
  ctx: Context,
  eventId: string,
  deliveryId: string,
  recipient: string,
) {
  const tenantId = ctx.businessId;
  const c = await tx.mailCampaign.findFirstOrThrow({ where: { tenantId, eventId } });
  need(c.approval && ["queued", "sending"].includes(c.status));
  if(await automated(tx,c))allowance(ctx,"automations");
  const { design, sender } = await scope(tx, c, ctx);
  const member = await tx.mailMembership.findFirst({
    where: {
      tenantId,
      audienceId: c.audienceId,
      contactId: { in: c.selected },
      consent: { contact: { email: recipient, blocks: { none: { channel: "marketing" } } } },
    },
  });
  if (!member) return;
  const sig = proof(process.env.ZOEMAIL_UNSUBSCRIBE_SECRET ?? "", tenantId + "." + deliveryId);
  need(localMailEnabled() || productionWorkerLane()==="marketing","MAIL_DISABLED");
  const link = new URL("/api/unsubscribe",localMailEnabled()?mailApplication.localOrigin:mailApplication.productionOrigin);
  if(!localMailEnabled())link.searchParams.set("route",publicSelector());
  link.searchParams.set("id",deliveryId);
  link.searchParams.set("sig",sig);
  const unsubscribe=link.href;
  const personalize = (s: string, html = false) =>
    s.replace(/{{(email|unsubscribe)}}/g, (_, k) => {
      const v = k === "email" ? recipient : unsubscribe;
      return html ? v.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&quot;") : v;
    });
  await tx.mailCampaign.update({ where: stateKey(tenantId, c.id), data: { status: "sending" } });
  return {
    sender: sender.email,
    subject: personalize(design.subject),
    html: personalize(design.html, true),
    text: personalize(design.text),
    unsubscribe,
  };
}
export async function withdraw(tenantId: string, deliveryId: string, sig: string) {
  if(!localMailEnabled()) {
    need(productionReceiptsConfigured(),"MAIL_DISABLED");
    await attestMailRuntime(tenantId);
  }
  need(matches(process.env.ZOEMAIL_UNSUBSCRIBE_SECRET ?? "", tenantId + "." + deliveryId, sig));
  return db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    await suppressReceipt(tx, tenantId, deliveryId, "withdraw");
  });
}
export async function reconcile(tenantId: string) {
  await attestLane(tenantId,"marketing");
  await db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const rows = await tx.mailCampaign.findMany({
      where: { tenantId, status: { in: ["queued", "sending"] } },
      take: 40,
      orderBy: { updatedAt: "asc" },
    });
    await reconcileRows(tx, tenantId, rows);
  });
}

export async function reconcileRows(tx: Tx, tenantId: string, rows: Campaign[]) {
  for (const c of rows) {
    if (!c.eventId) continue;
    const states = await tx.mailDelivery.findMany({
      where: { tenantId, eventId: c.eventId },
      select: { status: true },
    });
    const has = (...names: string[]) => states.some((x) => names.includes(x.status));
    if (has("queued", "submitting", "paused")) continue;
    const status = has("uncertain")
      ? "uncertain"
      : has("failed", "permanent", "bounced", "complaint", "held", "temporary")
        ? has("accepted", "delivered")
          ? "partial"
          : "failed"
        : "completed";
    if (status !== c.status) {
      await tx.mailCampaign.update({ where: stateKey(tenantId, c.id), data: { status } });
      await auditCampaign(tx, c, status);
    }
  }
}

export { scope as campaignScope };
