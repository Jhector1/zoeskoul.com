import { productionWorkerLane, productionDeliveryConfigured, localMailEnabled, postalEndpoint } from "./runtimePolicy";
import { attestMailWorker, attestMailRuntime, attestLane } from "./runtime";
import { bounded } from "./provider";
import { createHmac, timingSafeEqual, verify } from "node:crypto";
import { readBoundedRequestBody } from "@zoeskoul/platform-server/server/readBoundedRequestBody";
import { suppressReceipt } from "@zoeskoul/platform-server/mail/operations";
import { contactEmail } from "@zoeskoul/platform-server/mail/contracts";
import { db, lock, until, local } from "./store";
import { digest, need } from "./provider";
import type { Submit } from "./delivery";

export async function internal(
  base: string,
  path: string,
  headers: Record<string, string>,
  data?: unknown,
  method = data ? "POST" : "GET",
) {
  const lane=productionWorkerLane();
  const projection = lane === "projection";
  const dispatch = lane === "transactional" || lane === "marketing";
  if (projection) {
    await attestMailWorker(process.env.ZOEMAIL_BUSINESS!);
    need(base === "http://listmonk:9000" && !path.startsWith("/api/v1/") &&
      Object.keys(headers).join() === "Authorization", "HOST_DENIED");
  } else if(dispatch) {
    await attestMailWorker(process.env.ZOEMAIL_BUSINESS!);
    need(base === postalEndpoint(lane) && path === "/api/v1/send/message" && method === "POST" &&
      Object.keys(headers).join() === "X-Server-API-Key", "HOST_DENIED");
  } else local();
  need((projection || dispatch || /^http:\/\/127\.0\.0\.1:[1-9][0-9]{3,4}$/.test(base)) && /^\/api\/(?:v1\/send\/message|(?:lists|campaigns|subscribers)(?:\/[1-9][0-9]*(?:\/blocklist)?)?)$/.test(path), "HOST_DENIED");
  const res = await fetch(base + path, {
    method,
    headers: { ...headers, "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    body: data ? JSON.stringify(data) : undefined,
  });
  const bytes = await readBoundedRequestBody(res, 1000000);
  need(res.ok && bytes);
  return JSON.parse(Buffer.from(bytes).toString());
}
// Only the canonical outbox supplies a lease. Never turn archive access
// or an arbitrary caller-supplied recipient into permission to submit.
export const postal: Submit = async (mail, lease) => {
  const localFixture = localMailEnabled();
  if (!localFixture) {
    await attestLane(mail.tenantId,mail.channel);
    need(lease && (mail.channel==="marketing" || mail.channel==="transactional"), "MAIL_DENIED");
    const row = await db().mailDelivery.findFirstOrThrow({
      where:{tenantId:mail.tenantId,id:mail.id,channel:mail.channel,recipient:mail.recipient,
        lease,status:"submitting",leaseUntil:{gt:until(10)}},
      select:{attempts:true,purpose:true,event:{select:{fingerprint:true,projectId:true}},
        artifacts:{orderBy:{attempt:"desc"},take:1,select:{payload:true,attempt:true}}},
    });
    const frozen = row.artifacts[0];
    need(row.event.projectId===mail.projectId && frozen?.attempt===row.attempts && frozen.payload &&
      Buffer.from(frozen.payload).equals(Buffer.from(JSON.stringify({version:1,purpose:row.purpose,
        fingerprint:row.event.fingerprint,mail}))),"MAIL_DENIED");
    if(mail.channel==="marketing")need(row.purpose==="campaign" && mail.sender && mail.unsubscribe,"MAIL_DENIED");
    if(row.purpose==="test")need(process.env.ZOEMAIL_APPROVED_RECIPIENTS?.split(",").includes(mail.recipient),"SEND_DISABLED");
  }
  const profiles = JSON.parse(process.env.ZOEMAIL_POSTAL ?? "{}");
  const cfg = profiles[mail.tenantId]?.[mail.channel];
  if (cfg?.key) {
    const keys = Object.values(profiles).flatMap((channels) =>
      Object.values(channels as Record<string, { key: string }>).map((channel) => channel.key),
    );
    if (keys.filter((key) => key === cfg.key).length !== 1) return { status: "failed" };
  }
  const sender = mail.sender ?? cfg?.sender;
  if (!cfg?.key || !sender || (localFixture && !process.env.ZOEMAIL_APPROVED_RECIPIENTS?.split(",").includes(mail.recipient)))
    return { status: "failed" };
  const verified = await db().mailSender.findFirst({
    where: {
      tenantId: mail.tenantId,
      projectId: mail.projectId,
      email: sender,
      verifiedAt: { gt: until(-7200) },
    },
  });
  if (!verified) return { status: "failed" };
  if(!localFixture && await db().mailSuppression.findFirst({where:{
    tenantId:mail.tenantId,channel:mail.channel,contact:{email:mail.recipient},
  }})) return {status:"failed"};
  const response = await internal(
    cfg.url,
    "/api/v1/send/message",
    { "X-Server-API-Key": cfg.key },
    {
      to: [mail.recipient],
      from: sender,
      subject: mail.subject,
      plain_body: mail.text,
      html_body: mail.html,
      tag: mail.id,
      headers: {
        ...(mail.replyTo ? { "Reply-To": mail.replyTo } : {}),
        ...(mail.unsubscribe
          ? {
              "List-Unsubscribe": "<" + mail.unsubscribe + ">",
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
            }
          : {}),
      },
    },
  );
  if (response.status === "success" && response.data?.message_id)
    return { status: "accepted", externalId: String(response.data.message_id) };
  return { status: response.status === "error" ? "failed" : "uncertain" };
};
export function proof(secret: string, body: string) {
  need(secret.length >= 40, "MAIL_DISABLED");
  return createHmac("sha256", secret).update(body).digest("hex");
}
export function matches(secret: string, body: string, sig: string) {
  return (
    /^[a-f0-9]{64}$/.test(sig) &&
    timingSafeEqual(Buffer.from(proof(secret, body), "hex"), Buffer.from(sig, "hex"))
  );
}
const statuses: Record<string, string> = {
  MessageSent: "delivered",
  MessageDelayed: "temporary",
  MessageDeliveryFailed: "permanent",
  MessageBounced: "bounced",
  MessageHeld: "held",
  MessageLoaded: "opened",
  MessageLinkClicked: "clicked",
  Complaint: "complaint",
};
// Trusted local webhook ingress signs a timestamp, tenant and the original event body.
export const webhook = bounded(8, performWebhook);
async function performWebhook(
  tenantId: string,
  raw: string,
  time: string,
  signature: string,
  nativeSignature = "",
) {
  if (!localMailEnabled()) {
    need(productionDeliveryConfigured(),"MAIL_DISABLED");
    await attestMailRuntime(tenantId);
  }
  const key = process.env.ZOEMAIL_POSTAL_PUBLIC_KEY;
  if (key) {
    need(
      tenantId === process.env.ZOEMAIL_BUSINESS &&
        !time &&
        !signature &&
        /^[A-Za-z0-9+/]+={0,2}$/.test(nativeSignature) &&
        verify("RSA-SHA256", Buffer.from(raw), key, Buffer.from(nativeSignature, "base64")),
    );
  } else
    need(
      !nativeSignature &&
        /^\d{13}$/.test(time) &&
        Math.abs(Date.now() - Number(time)) <= 300000 &&
        matches(process.env.ZOEMAIL_HOOK_SECRET ?? "", tenantId + "." + time + "." + raw, signature),
    );
  const data = JSON.parse(raw);
  if (key)
    need(
      typeof data.timestamp === "number" &&
        Math.abs(Date.now() - data.timestamp * 1000) <= 3600000 &&
        typeof data.uuid === "string" &&
        data.uuid.length > 0,
    );
  need(Object.hasOwn(statuses, data.event));
  const kind = statuses[data.event],
    msg = data.payload?.original_message ?? data.payload?.message;
  need(msg && typeof msg.message_id === "string" && msg.message_id.length > 0);
  const email = contactEmail(msg.to);
  if (kind === "clicked" || kind === "opened") need(process.env.ZOEMAIL_TRACKING === "1");
  return db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const matchesTag = typeof msg.tag === "string" && /^[0-9a-f-]{36}$/.test(msg.tag);
    const rows = await tx.mailDelivery.findMany({
      where: {
        tenantId,
        recipient: email,
        OR: [
          { externalId: msg.message_id },
          ...(matchesTag
            ? [{ id: msg.tag, status: "uncertain", externalId: null, attempts: { gt: 0 } }]
            : []),
        ],
      },
      include: { event: true },
      take: 2,
    });
    need(rows.length === 1);
    const row = rows[0];
    if (matchesTag) need(row.id === msg.tag);
    if (row.externalId === null) {
      need(row.status === "uncertain" && matchesTag && kind !== "clicked" && kind !== "opened");
      await tx.mailDelivery.updateMany({
        where: { tenantId, id: row.id, status: "uncertain" },
        data: { externalId: msg.message_id, lease: null, leaseUntil: null },
      });
    }
    const { actorId, projectId } = row.event;
    const key = {
      tenantId,
      projectId,
      source: "postal",
      requestKey: digest(
        JSON.stringify([tenantId, row.id, data.event, data.uuid ?? data.payload.timestamp]),
      ),
    };
    if (await tx.mailEvent.findFirst({ where: key })) return { duplicate: true };
    await tx.mailEvent.create({
      data: {
        ...key,
        operation: "mail.delivery." + kind,
        purpose: kind,
        actorId,
        approvalRef: row.id,
        fingerprint: digest(raw),
      },
    });
    const hard = ["permanent", "bounced", "complaint"].includes(kind);
    if (
      hard ||
      (!["clicked", "opened"].includes(kind) &&
        ["accepted", "temporary", "held", "uncertain"].includes(row.status))
    )
      await tx.mailDelivery.updateMany({ where: { tenantId, id: row.id }, data: { status: kind } });
    if (hard) await suppressReceipt(tx, tenantId, row.id, "failure");
    if (row.channel === "marketing") {
      const campaigns = await tx.mailCampaign.findMany({
        where: { tenantId, eventId: row.eventId, status: { notIn: ["paused", "cancelled"] } },
      });
      await (await import("./campaign")).reconcileRows(tx, tenantId, campaigns);
    }
    return { duplicate: false };
  });
}
