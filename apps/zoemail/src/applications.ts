import {mailProductionFormsEnabled,mailStagingFormsEnabled,mailManualStudioEnabled,stagingInquiryAllowed} from "@zoeskoul/app-config/mail";
import {attestMailRuntime} from "./runtime";
import {productionMarketingEnabled,stagingFormActionEnabled} from "./runtimePolicy";
import { identifier, contactEmail } from "@zoeskoul/platform-server/mail/contracts";
import { projectContact } from "@zoeskoul/platform-server/mail/operations";
import {
  permit,
  projectAuthority,
  allowance,
  growth,
  businessContext,
} from "@zoeskoul/platform-server/mail/policy";
import { db, local, lock, until, type Actor, type Tx } from "./store";
import { need, digest, scan, attachment } from "./provider";
import { FORM_UPLOAD_BYTES, payloadPointer, payloadMatches, readPayload } from "./payloadStorage";
import { str, header, id, type Input } from "./input";

export async function projectAccess(tx: Tx, actor: Actor, projectId: string, permission: string) {
  if(!(permission==="mail.forms" && (mailStagingFormsEnabled() || mailProductionFormsEnabled())) &&
     !(["mail.marketing","mail.domain"].includes(permission) && productionMarketingEnabled()) &&
     !(permission==="mail.studio" && mailManualStudioEnabled()))local();
  await lock(tx, actor.tenantId);
  const ctx = await businessContext(tx, actor.tenantId, actor.identity);
  await projectAuthority(tx, actor.tenantId, projectId, ctx.userId);
  permit(ctx, "mail.open");
  permit(ctx, permission);
  return ctx;
}
export function template(text: string, values: Record<string, string>) {
  return text.replace(/{{([a-z]+)}}/g, (_, k) => {
    need(Object.hasOwn(values, k));
    return values[k];
  });
}
export async function website(actor: Actor, input: Input) {
  if(mailStagingFormsEnabled() || mailProductionFormsEnabled()){
    need(stagingFormActionEnabled(input.action),"MAIL_DISABLED");
    await attestMailRuntime(actor.tenantId);
  }else local();
  const projectId = identifier(input.projectId),
    tenantId = actor.tenantId;
  const formAccess = async (tx: Tx) => {
    const ctx = await projectAccess(tx, actor, projectId, "mail.forms");
    const scope = { tenantId, projectId }, owner = ctx.userId;
    const boxes = ctx.rights.filter(([k,,p]) => k === "mailbox" && p === "mail.read").map(([,key]) => key);
    return { ctx, scope, owner, where: { ...scope, owner, boxId: { in: boxes } } };
  };
  if (input.action === "inquiry.file") {
    const authorize = () => db().$transaction(async tx => {
      const { ctx, where } = await formAccess(tx);
      const inquiry = await tx.mailInquiry.findFirst({ where: { tenantId, eventId: id(input.eventId), form: where } });
      need(inquiry?.filename);
      return { filename: inquiry.filename, pointer: await payloadPointer(tx, tenantId, "form-upload", inquiry.file, inquiry.fileObjectKey),
        limit: allowance(ctx, "attachmentBytes") };
    });
    const current = await authorize();
    const bytes = await readPayload(tenantId, "form-upload", current.pointer);
    need(bytes);
    const safe = attachment(current.filename, bytes, current.limit);
    await scan(safe.content);
    const latest = await authorize();
    need(latest.filename === current.filename && payloadMatches(latest.pointer, bytes), "STALE_MESSAGE");
    attachment(latest.filename, bytes, latest.limit);
    return safe;
  }
  return db()
    .$transaction(async (tx) => {
      const { ctx, scope, owner, where } = await formAccess(tx);
      if (input.action === "form.save") {
        const boxId = id(input.boxId),
          title = header(input.title, 90).trim(),
          kind = identifier(input.kind);
        need(
          title &&
            ["inquiry", "booking", "appointment", "receipt", "registration", "notification"].includes(kind),
        );
        if(mailStagingFormsEnabled())need(stagingInquiryAllowed(kind,input.acknowledge),"MAIL_DISABLED");
        if (kind !== "inquiry" || input.acknowledge === true) permit(ctx, "mail.applications");
        permit(ctx, "mail.read", boxId);
        permit(ctx, "mail.manage", boxId);
        need(
          await tx.mailBox.findFirst({
            where: {
              tenantId,
              id: boxId,
              secret: { not: null },
              health: { in: ["connected", "partial", "queued"] },
            },
          }),
        );
        const content = str(input.template, 5000).trim();
        need(content);
        template(content, { email: "", message: "", title: "" });
        const data = {
          boxId,
          title,
          owner,
          kind,
          template: content,
          reply: input.reply === true,
          acknowledge: input.acknowledge === true,
          ...scope,
        };
        const form = await tx.mailForm.create({
          data: { ...data, id: input.formId ? id(input.formId) : undefined },
        });
        return { id: form.id };
      }
      if (input.action === "form.disable") {
        const result = await tx.mailForm.updateMany({
          where: { ...where, id: id(input.formId) },
          data: { active: false },
        });
        need(result.count === 1, "MAIL_DENIED");
        return { disabled: true };
      }
      const forms = await tx.mailForm.findMany({ where, take: 100 });
      const inquiries = await tx.mailInquiry.findMany({
        where: { tenantId, form: where },
        orderBy: { createdAt: "desc" },
        take: 50,
        select: {
          eventId: true,
          message: true,
          filename: true,
          createdAt: true,
          form: { select: { title: true, boxId: true } },
          event: {
            select: {
              contact: { select: { email: true } },
              deliveries: { select: { purpose: true, status: true } },
            },
          },
        },
      });
      return { forms, inquiries };
    });
}
export async function submit(
  tenantId: string,
  projectId: string,
  owner: string,
  input: Input,
  privateApp = false,
) {
  const staging=mailStagingFormsEnabled();
  if(staging || mailProductionFormsEnabled()){
    await attestMailRuntime(tenantId);
    need(!privateApp && (input.action==="submit" || input.action==="status"),"MAIL_DISABLED");
  }else local();
  const formId = id(input.formId),
    scope = { tenantId, projectId },
    action = input.action;
  const file = input.file as Input | undefined;
  const content = file ? Buffer.from(str(file.data, 700000), "base64") : null;
  if (content) {
    attachment(header(file!.name, 120), content, FORM_UPLOAD_BYTES);
    await scan(content);
  }
  return db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const form = await tx.mailForm.findFirst({
      where: { ...scope, id: formId, owner, active: true, box: { secret: { not: null } } },
      include: { box: { select: { email: true } } },
    });
    need(form, "MAIL_DENIED");
    if(staging)need(stagingInquiryAllowed(form.kind,form.acknowledge,privateApp),"MAIL_DISABLED");
    const ctx = await projectAuthority(tx, tenantId, projectId, owner);
    permit(ctx, "mail.open");
    permit(ctx, "mail.forms");
    permit(ctx, "mail.read", form.boxId);
    const app = form.kind !== "inquiry";
    if (app) need(privateApp, "MAIL_DENIED");
    if (app || form.acknowledge) permit(ctx, "mail.applications");
    if (action === "status") {
      const receipt = await tx.mailInquiry.findFirstOrThrow({
        where: { tenantId, formId, eventId: id(input.eventId) },
        select: { event: { select: { deliveries: { select: { purpose: true, status: true } } } } },
      });
      return receipt.event;
    }
    const email = contactEmail(input.email),
      message = str(input.message, 12000).trim();
    need(!input.website && message && (message.match(/https?:/gi) ?? []).length <= 4);
    if (action === "render" && privateApp)
      return { text: template(form.template, { title: form.title, email, message }) };
    need(action === (app ? "notify" : "submit"));
    const requestKey = digest(JSON.stringify([formId, identifier(input.requestKey)]));
    const source = app ? "generated_app" : "contact_form";
    const event = await projectContact(
      tx,
      scope,
      owner,
      source,
      { operation: "mail.contacts.capture", version: 1, purpose: form.kind, email, requestKey },
      "mail.forms",
      formId,
    );
    const key = { tenantId, eventId: event.id };
    const prior = await tx.mailInquiry.findFirst({ where: key });
    if (prior) {
      need(
        prior.formId === formId &&
          prior.message === message &&
          prior.filename === (file?.name ?? null) &&
          payloadMatches(await payloadPointer(tx, tenantId, "form-upload", prior.file, prior.fileObjectKey), content),
        "DUPLICATE",
      );
      return { eventId: event.id };
    }
    const recent = await tx.mailInquiry.count({
      where: { tenantId, form: { projectId }, createdAt: { gt: until(-60) } },
    });
    need(recent < 12, "RATE_LIMIT");
    if (content) need(content.length <= allowance(ctx, "attachmentBytes"), "TOO_LARGE");
    const bytes = Buffer.byteLength(message) + (content?.length ?? 0);
    growth(ctx, "storageBytes", await storageUsed(tx, tenantId), bytes);
    await tx.mailInquiry.create({
      data: {
        ...key,
        formId,
        message,
        bytes,
        file: content ? new Uint8Array(content) : null,
        filename: content ? String(file!.name) : null,
      },
    });
    const enqueue = (recipient: string, purpose: string) =>
      tx.mailDelivery.create({ data: { ...key, recipient, purpose, channel: "transactional" } });
    await enqueue(app ? email : form.box.email, form.kind);
    if (!app && form.acknowledge) await enqueue(email, "acknowledgment");
    return { eventId: event.id };
  });
}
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
