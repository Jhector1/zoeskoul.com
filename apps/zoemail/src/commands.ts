import { bounded } from "./provider";
import {mailActionEnabled} from "./runtimePolicy";
import {attestMailRuntime, publicSelector} from "./runtime";
import { randomUUID } from "node:crypto";
import { allowance, growth, permit } from "@zoeskoul/platform-server/mail/policy";
import { audit, access, connectMailbox, db, disconnect, lock, until, withBox, type Actor } from "./store";
import {
  draftSource,
  attachment,
  digest,
  imap,
  need,
  parse,
  prepare,
  profile,
  recipients,
  scan,
} from "./provider";
import { payloadPointer, readPayload, payloadMatches, retainedObjectUsage } from "./payloadStorage";
import { renderMessage } from "./render";
import { sync } from "./sync";

import { id, str, header, type Input } from "./input";
import { contactUsage } from "@zoeskoul/platform-server/mail/operations";
import { deliveryUsage, mailboxUsage, correspondenceUsage } from "./store";
import { website, storageUsed } from "./applications";
import {workspaceCapabilities} from "./workspaceCapabilities";
const drafts = "$local/drafts";
export function snapshot(actor: Actor, input: Input) {
  return db().$transaction(async (tx) => {
    const ctx = await access(tx, actor),
      tenantId = actor.tenantId;
    const permitted = ctx.rights
      .filter(([kind, , p]) => kind === "mailbox" && p === "mail.read")
      .map(([, key]) => key);
    const boxes = await tx.mailBox.findMany({
      where: { tenantId, id: { in: permitted } },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        email: true,
        health: true,
        syncedAt: true,
        imap: true,
        smtp: true,
        port: true,
        provider: true,
        saveSent: true,
        signature: true,
        folders: { select: { path: true, special: true, partial: true } },
      },
    });
    const active = boxes.filter((b) => b.health !== "disconnected");
    const boxId = input.boxId ? id(input.boxId) : undefined;
    if (boxId)
      need(
        active.find((b) => b.id === boxId),
        "MAIL_DENIED",
      );
    const visible = boxId ? [boxId] : active.map((b) => b.id);
    const folder = str(input.folder ?? "INBOX", 512),
      q = str(input.q ?? "", 128).trim();
    const page = Number(input.page ?? 0);
    need(Number.isSafeInteger(page) && page >= 0 && page <= 200);
    const rows = await tx.mailLetter.findMany({
      where: {
        tenantId,
        boxId: { in: visible },
        AND: [{ OR: [{ draftOwner: null }, { draftOwner: ctx.userId }] }],
        ...(q
          ? {
              OR: ["subject", "sender", "body", "recipients"].map((k) => ({
                [k]: { contains: q, mode: "insensitive" },
              })),
            }
          : { path: folder }),
      },
      orderBy: [{ date: "desc" }, { id: "desc" }],
      skip: page * 40,
      take: 41,
      select: {
        id: true,
        boxId: true,
        subject: true,
        sender: true,
        recipients: true,
        thread: true,
        date: true,
        seen: true,
        flagged: true,
        path: true,
        body: true,
        attachments: true,
      },
    });
    const actions = await tx.mailAction.findMany({
      where: { tenantId, boxId: { in: visible }, kind: "send" },
      orderBy: { createdAt: "desc" },
      take: 12,
      select: { id: true, status: true, createdAt: true, boxId: true, actor: true, archive: { select: { actionId: true } } },
    });
    const capabilities=workspaceCapabilities(ctx);
    const catalog=await tx.$queryRaw<{id:string;title:string}[]>`
      SELECT id,title FROM public.mail_project_catalog(${tenantId},${ctx.userId},${actor.identity.authority.epoch}::uuid)
    `;
    return {
      projects:catalog.slice(0,500),
      moreProjects:catalog.length>500,
      capabilities,
      ...(process.env.ZOEMAIL_DIRECTORY_PEER==="1"?{directory:true}:{}),
      boxes: boxes.map((b) => ({
        ...b,
        permissions: ctx.rights.filter(([k, r]) => k === "mailbox" && r === b.id).map((x) => x[2]),
      })),
      canConnect:capabilities.connect,
      ...(process.env.NODE_ENV==="production" && process.env.ZOEMAIL_PRODUCTION_ENABLED==="1" ? {mailRoute:publicSelector()} : {}),
      actions: actions.map(({actor: owner, archive, ...row}) => ({...row, archived: owner === ctx.userId && !!archive})),
      more: rows.length > 40,
      letters: rows.slice(0, 40).map(({ body, ...rest }) => ({ ...rest, preview: body.slice(0, 150) })),
    };
  });
}
async function letter(actor: Actor, input: Input, auditKind = "read") {
  const tenantId = actor.tenantId,
    boxId = id(input.boxId),
    key = id(input.id);
  return db().$transaction(async (tx) => {
    const ctx = await access(tx, actor);
    permit(ctx, "mail.read", boxId);
    const result = await tx.mailLetter.findFirst({
      omit: { mime: true, mimeObjectKey: true },
      where: {
        tenantId,
        boxId,
        id: key,
        OR: [{ draftOwner: null }, { draftOwner: ctx.userId }],
        box: { secret: { not: null } },
      },
    });
    need(result, "NOT_AVAILABLE");
    await audit(tx, ctx, boxId, auditKind);
    const related = result.uid
      ? await tx.mailLetter.findMany({
          where: { tenantId, boxId, thread: result.thread, id: { not: key }, uid: { not: null } },
          orderBy: { date: "desc" },
          take: 25,
          select: { boxId: true, id: true, subject: true, date: true, seen: true },
        })
      : [];
    return { ...result, related };
  });
}
// Read the same authorized cached message for rendering and attachment extraction.
// A mailbox need not be reachable to read its retained cache; provider mutations
// still validate the live UID and UIDVALIDITY in providerEdit.
async function letterPayload(actor: Actor, row: Awaited<ReturnType<typeof letter>>) {
  return db().$transaction(async tx => {
    const ctx = await access(tx, actor);
    permit(ctx, "mail.read", row.boxId);
    const data = await tx.mailLetter.findFirst({ where: {
      tenantId: actor.tenantId, boxId: row.boxId, id: row.id, uid: row.uid,
      validity: row.validity, path: row.path, draftOwner: null, box: { secret: { not: null } },
    }, select: { mime: true, mimeObjectKey: true } });
    need(data, "STALE_MESSAGE");
    return { pointer: await payloadPointer(tx, actor.tenantId, "message", data.mime, data.mimeObjectKey), ctx };
  });
}
async function download(actor: Actor, input: Input) {
  const row = await letter(actor, input, "download");
  need(row.uid && row.validity, "READ_ONLY");
  const index = Number(input.index);
  need(Number.isSafeInteger(index) && index >= 0 && index < 60);
  const original = await letterPayload(actor, row);
  const raw = await readPayload(actor.tenantId, "message", original.pointer);
  need(raw, "STALE_MESSAGE");
  const file = (await parse(raw)).files[index];
  need(file && digest(file.content) === input.hash, "STALE_MESSAGE");
  const safe = attachment(file.filename ?? "", file.content, allowance(original.ctx, "attachmentBytes"));
  await scan(safe.content);
  const latest = await letterPayload(actor, row);
  need(payloadMatches(latest.pointer, raw), "STALE_MESSAGE");
  attachment(safe.filename, safe.content, allowance(latest.ctx, "attachmentBytes"));
  return safe;
}
async function providerEdit(actor: Actor, input: Input) {
  const row = await letter(actor, input);
  const { tenantId, boxId, uid, validity, path } = row;
  const action = str(input.action, 16),
    target = str(input.target ?? "", 512);
  need(uid && validity, "READ_ONLY");
  return withBox(tenantId, boxId, actor, "mail.manage", async (w) => {
    return imap(w.box, async (c) => {
      const folder = await c.mailboxOpen(path, { readOnly: false });
      need(folder.uidValidity.toString() === validity, "STALE_MESSAGE");
      await db().$transaction(async (tx) => {
        const ctx = await w.fence(tx);
        await audit(tx, ctx, boxId, action, "requested");
      });
      need(!folder.readOnly, "READ_ONLY");
      if (action === "move") {
        need(
          c.capabilities.has("MOVE") &&
            target !== path &&
            (await db().mailFolder.findFirst({ where: { tenantId, boxId, path: target } })),
          "READ_ONLY",
        );
        need(await c.messageMove(String(uid), target, { uid: true }), "STALE_MESSAGE");
      } else {
        need((action === "seen" || action === "flag") && typeof input.value === "boolean");
        const flag = action === "seen" ? "\\Seen" : "\\Flagged";
        need(
          await (input.value
            ? c.messageFlagsAdd(String(uid), [flag], { uid: true })
            : c.messageFlagsRemove(String(uid), [flag], { uid: true })),
          "STALE_MESSAGE",
        );
      }
      return db().$transaction(async (tx) => {
        await w.fence(tx);
        const where = { tenantId_boxId_id: { tenantId, boxId, id: row.id } };
        if (action === "move") {
          await tx.mailLetter.delete({ where });
          await tx.mailBox.update({
            where: { tenantId_id: { tenantId, id: boxId } },
            data: { nextSync: new Date() },
          });
        } else
          await tx.mailLetter.update({
            where,
            data: action === "seen" ? { seen: !!input.value } : { flagged: !!input.value },
          });
        return { updated: true };
      });
    });
  });
}

function fields(input: Input) {
  need(!("from" in input) && !("html" in input) && !("headers" in input));
  return {
    recipients: header(input.to, 1500),
    cc: header(input.cc, 1500),
    bcc: header(input.bcc, 1500),
    subject: header(input.subject),
    body: str(input.body, 128000),
  };
}
async function draft(actor: Actor, input: Input) {
  const tenantId = actor.tenantId,
    boxId = id(input.boxId),
    draftId = input.draftId ? id(input.draftId) : randomUUID();
  const key = { tenantId, boxId, id: draftId, path: drafts, draftOwner: actor.identity.userId };
  return db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const ctx = await access(tx, actor);
    permit(ctx, "mail.send", boxId);
    const box = await tx.mailBox.findFirst({ where: { tenantId, id: boxId, secret: { not: null } } });
    need(box, "DISCONNECTED");
    const prior = await tx.mailLetter.findFirst({ where: key });
    if (input.draftId) need(prior, "NOT_AVAILABLE");
    if (input.action === "discard") {
      need(prior, "NOT_AVAILABLE");
      await tx.mailLetter.deleteMany({ where: key });
    } else {
      need(!input.file, "INVALID_REQUEST");
      const data = fields(input);
      const bytes = Buffer.byteLength(JSON.stringify(data));
      const used = await storageUsed(tx, tenantId);
      growth(ctx, "storageBytes", used - (prior?.bytes ?? 0), bytes);
      const payload = { ...data, date: new Date(), bytes };
      if (prior) await tx.mailLetter.updateMany({ where: key, data: payload });
      else
        await tx.mailLetter.create({
          data: {
            ...key,
            ...payload,
            thread: draftId,
            seen: true,
            sender: box.email,
            replyTo: "",
            attachments: [],
          },
        });
    }
    await audit(tx, ctx, boxId, input.action === "discard" ? "discard" : "draft");
    return { draftId };
  });
}
const send = bounded(3, performSend);
async function performSend(actor: Actor, input: Input) {
  const tenantId = actor.tenantId,
    boxId = id(input.boxId),
    key = id(input.requestId);
  const data = fields(input),
    { subject, body } = data;
  const to = recipients(data.recipients),
    cc = recipients(data.cc),
    bcc = recipients(data.bcc);
  const envelope = [...new Set([...to, ...cc, ...bcc])];
  need(to.length && envelope.length <= 10 && body.trim() && subject.trim());
  const draftId = input.draftId ? id(input.draftId) : undefined;
  const reply = input.replyId ? await letter(actor, { boxId, id: input.replyId }) : null;
  const fingerprint = digest(JSON.stringify([boxId, data, input.replyId, input.file, draftId]));
  const where = { tenantId_id: { tenantId, id: key } };
  return withBox(tenantId, boxId, actor, "mail.send", async (w) => {
    const prior = await db().mailAction.findUnique({ where });
    if (prior) {
      need(prior.actor === actor.identity.userId && prior.fingerprint === fingerprint, "DUPLICATE");
      return { status: prior.status };
    }
    const attachments = [];
    if (input.file) {
      const file = input.file as Input;
      const content = Buffer.from(str(file.data, 5600000), "base64");
      attachments.push(attachment(str(file.name, 128), content, allowance(w.ctx, "attachmentBytes")));
      await scan(content);
    }
    const messageId = "<" + randomUUID() + "@" + w.box.email.split("@")[1] + ">";
    const message = await prepare(
      w.box,
      {
        subject,
        text: body,
        to,
        cc,
        bcc,
        messageId,
        attachments,
        ...(reply?.messageId
          ? { inReplyTo: reply.messageId, references: [reply.thread, reply.messageId] }
          : {}),
      },
      envelope,
    );
    if(actor.identity.authority.browser){
      const {browserActive}=await import("@zoeskoul/platform-server/auth/browserAuthority");
      need(await browserActive(actor.identity.userId,actor.identity.authority),"MAIL_SESSION_EXPIRED");
    }
    // Committed before SMTP. A crash after this point cannot automatically re-enter sending.
    await db().$transaction(async (tx) => {
      const ctx = await w.fence(tx);
      const used = await correspondenceUsage(tx, tenantId);
      growth(ctx, "businessSends", used, 1);
      need(
        !(await tx.mailSuppression.findFirst({
          where: { tenantId, channel: "transactional", contact: { email: { in: envelope } } },
        })),
        "MAIL_DENIED",
      );
      const keepArchive = process.env.ZOEMAIL_SENT_ARCHIVE === "1";
      if (keepArchive) growth(ctx, "storageBytes", await storageUsed(tx, tenantId), message.raw.length);
      await tx.mailAction.create({
        data: {
          id: key,
          tenantId,
          boxId,
          kind: "send",
          actor: ctx.userId,
          status: "submitting",
          fingerprint,
          messageId,
        },
      });
      if (keepArchive) await tx.mailSentArchive.create({ data: { tenantId, actionId: key, bytes: message.raw.length, mime: message.raw } });
    });
    let status = "uncertain";
    try {
      status = await message.submit();
    } catch (e) {
      if ((e as { code?: string }).code === "EAUTH") status = "authentication";
    }
    if (status === "accepted" && w.box.saveSent) {
      try {
        const sent = await db().mailFolder.findFirst({ where: { tenantId, boxId, special: "\\Sent" } });
        need(sent);
        await imap(w.box, async (c) => {
          await c.mailboxOpen(sent.path);
          const existing = await c.search({ header: { "message-id": messageId } }, { uid: true });
          need(existing && Array.isArray(existing));
          await db().$transaction((tx) => w.fence(tx));
          if (!existing.length) need(await c.append(sent.path, message.raw, ["\\Seen"]));
        });
      } catch {
        status = "accepted-copy-pending";
      }
    }
    await db().$transaction(async (tx) => {
      await w.fence(tx);
      await tx.mailAction.update({ where, data: { status } });
      if (draftId && status.startsWith("accepted"))
        await tx.mailLetter.deleteMany({
          where: { tenantId, boxId, id: draftId, path: drafts, draftOwner: actor.identity.userId },
        });
      await tx.mailBox.update({
        where: { tenantId_id: { tenantId, id: boxId } },
        data: { nextSync: new Date(), health: status === "authentication" ? "authentication" : undefined },
      });
    });
    return { status };
  });
}

// Only the submitting principal, with a current mailbox read grant, can
// export this private attempt. A submission archive is not proof of delivery.
async function submissionArchive(actor: Actor, input: Input) {
  const tenantId = actor.tenantId, boxId = id(input.boxId), actionId = id(input.id);
  const pointer = () => db().$transaction(async tx => {
    const ctx = await access(tx, actor);
    permit(ctx, "mail.read", boxId);
    need(await tx.mailBox.findFirst({ where: { tenantId, id: boxId, secret: { not: null } }, select: { id: true } }), "DISCONNECTED");
    const row = await tx.mailSentArchive.findFirst({ where: { tenantId, actionId,
      action: { kind: "send", boxId, actor: ctx.userId } }, select: { mime: true, mimeObjectKey: true } });
    need(row, "NOT_AVAILABLE");
    return payloadPointer(tx, tenantId, "message", row.mime, row.mimeObjectKey);
  });
  const original = await pointer();
  const raw = await readPayload(tenantId, "message", original);
  need(raw, "NOT_AVAILABLE");
  await scan(raw);
  need(payloadMatches(await pointer(), raw), "STALE_MESSAGE");
  return { filename: "submission.eml", content: raw };
}
export async function execute(actor: Actor, input: Input) {
  need(mailActionEnabled(input.action), "MAIL_DISABLED");
  await attestMailRuntime(actor.tenantId);
  switch (input.action) {
    case "administration":
      return db().$transaction(async (tx) => {
        const ctx = await access(tx, actor);
        permit(ctx, "mail.contacts");
        const tenantId = ctx.businessId;
        const usage: Record<string, number> = {
          storageBytes: await storageUsed(tx, tenantId),
          contacts: await contactUsage(tx, tenantId, "contacts"),
          subscribers: await contactUsage(tx, tenantId, "subscribers"),
          audiences: await contactUsage(tx, tenantId, "audiences"),
          mailboxes: await mailboxUsage(tx, tenantId),
          businessSends: await correspondenceUsage(tx, tenantId),
          transactionalSends: await deliveryUsage(tx, tenantId, "transactional"),
          marketingSends: await deliveryUsage(tx, tenantId, "marketing"),
        };
        return {
          usage,
          limits: Object.entries(ctx.limits).map(([key, value]) => ({ key, limit: String(value) })),
          rights: ctx.rights
            .filter(([type, , p]) => type === "workspace" && p.startsWith("mail."))
            .map(([, , p]) => p),
          retainedObjects: await retainedObjectUsage(tx, tenantId),
          scannerConfigured: !!process.env.ZOEMAIL_CLAMD_SOCKET,
        };
      });
    case "campaign.create":
    case "campaign.list":
    case "campaign.analytics":
    case "campaign.validate":
    case "campaign.approve":
    case "automation.schedule":
    case "campaign.schedule":
    case "campaign.pause":
    case "campaign.resume":
    case "campaign.cancel":
      return (await import("./campaign")).campaign(actor, input);
    case "sender.add":
    case "sender.list":
    case "sender.check":
    case "audience.create":
    case "subscribers.import":
    case "subscribers.list":
    case "subscribers.export":
    case "subscribers.unsubscribe":
    case "subscribers.block":
      return (await import("./marketing")).marketing(actor, input);
    case "design.reviewImage":
    case "design.publishImage":
    case "design.media":
    case "assistant.plan":
    case "design.ai":
    case "design.save":
    case "design.preview":
    case "design.test":
    case "design.get":
    case "design.list":
      return (await import("./studio")).studio(actor, input);
    case "form.save":
    case "form.list":
    case "form.disable":
    case "inquiry.file":
      return website(actor, input);
    case "list":
      return snapshot(actor, input);
    case "oauth.begin":
      await db().$transaction(async tx=>{
        await lock(tx,actor.tenantId);
        const ctx=await access(tx,actor);
        permit(ctx,"mail.connect");
        allowance(ctx,"providerConnections");
        const recent=await tx.mailAction.count({where:{tenantId:actor.tenantId,kind:"oauth",createdAt:{gt:until(-600)}}});
        need(recent<12,"RATE_LIMIT");
        await audit(tx,ctx,randomUUID(),"oauth");
      });
      return (await import("./oauth")).begin(actor,input.provider,input.email);
    case "profile":
      return db().$transaction(async (tx) => {
        permit(await access(tx, actor), "mail.connect");
        return profile(header(input.domain, 253),input.provider);
      });
    case "signature":
      return db().$transaction(async (tx) => {
        const tenantId = actor.tenantId,
          boxId = id(input.boxId),
          ctx = await access(tx, actor);
        permit(ctx, "mail.manage", boxId);
        const update = await tx.mailBox.updateMany({
          where: { tenantId, id: boxId, secret: { not: null } },
          data: { signature: str(input.text, 1200) },
        });
        need(update.count === 1, "DISCONNECTED");
        await audit(tx, ctx, boxId, "signature");
        return { updated: true };
      });
    case "connect":
      return connectMailbox(actor, input);
    case "sync":
      return sync(actor.tenantId, id(input.boxId), actor);
    case "disconnect":
      return disconnect(actor, id(input.boxId));
    case "history": {
      const boxId = id(input.boxId),
        tenantId = actor.tenantId,
        path = str(input.folder, 512);
      await db().$transaction(async (tx) => {
        await lock(tx, tenantId);
        const ctx = await access(tx, actor);
        permit(ctx, "mail.sync", boxId);
        permit(ctx, "mail.read", boxId);
        const where = { tenantId_boxId_path: { tenantId, boxId, path } };
        const f = await tx.mailFolder.findUniqueOrThrow({ where });
        need(f.history + 50 < Math.min(500, allowance(ctx, "historyMessages")), "MAIL_CAPACITY_REACHED");
        await tx.mailFolder.update({ where, data: { history: { increment: 50 } } });
      });
      return sync(tenantId, boxId, actor);
    }
    case "images":
    case "read": {
      const row = await letter(actor, input);
      if (!row.uid) return row;
      const { pointer, ctx } = await letterPayload(actor, row);
      const raw = await readPayload(actor.tenantId, "message", pointer);
      if (!raw) return row;
      const render = await renderMessage(raw, input.action === "images", Number(ctx.limits.attachmentBytes ?? 0n)).catch(() => ({
        html: "",
        blocked: false,
      }));
      const current = await letterPayload(actor, row);
      need(payloadMatches(current.pointer, raw), "STALE_MESSAGE");
      // A concurrent allowance reduction must not release inline attachment data.
      need((current.ctx.limits.attachmentBytes ?? 0n) >= (ctx.limits.attachmentBytes ?? 0n), "MAIL_DENIED");
      return { ...row, ...render };
    }
    case "seen":
    case "flag":
    case "move":
      return providerEdit(actor, input);
    case "download":
      return download(actor, input);
    case "submission.archive":
      return submissionArchive(actor, input);
    case "mirror":
      return mirror(actor, input);
    case "draft":
    case "discard":
      return draft(actor, input);
    case "send":
      return send(actor, input);
    default:
      throw Error("INVALID_REQUEST");
  }
}

// Explicit provider filing. Match the previously recorded Message-ID and never
// delete provider content. A different existing revision needs user resolution.
async function mirror(actor: Actor, input: Input) {
  const row = await letter(actor, input);
  need(row.draftOwner === actor.identity.userId && !row.bcc && row.path === drafts);
  const { tenantId, boxId } = row;
  return withBox(tenantId, boxId, actor, "mail.send", async (w) => {
    const folder = await db().mailFolder.findFirst({ where: { tenantId, boxId, special: "\\Drafts" } });
    need(folder, "READ_ONLY");
    const mark =
      "<" +
      digest(JSON.stringify([row.id, row.recipients, row.cc, row.subject, row.body])) +
      "@" +
      w.box.email.split("@")[1] +
      ">";
    const raw = await draftSource(w.box.email, row, mark);
    await imap(w.box, async (c) => {
      const state = await c.mailboxOpen(folder.path);
      need(!state.readOnly && c.capabilities.has("UIDPLUS"), "READ_ONLY");
      const matches = await c.search({ header: { "message-id": mark } }, { uid: true });
      need(Array.isArray(matches) && matches.length <= 1, "DUPLICATE");
      if (matches.length) return;
      if (row.mirror) {
        const previous = await c.search({ header: { "message-id": row.mirror } }, { uid: true });
        need(Array.isArray(previous) && !previous.length, "DUPLICATE");
      }
      await db().$transaction(async (tx) => {
        await w.fence(tx);
        const changed = await tx.mailLetter.updateMany({
          where: { tenantId, boxId, id: row.id, date: row.date },
          data: { mirror: mark },
        });
        need(changed.count === 1, "STALE_MESSAGE");
      });
      need(await c.append(folder.path, raw, ["\\Draft"]));
    });
    return { mirrored: true };
  });
}
