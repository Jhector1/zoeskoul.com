import { productionWorkerLane } from "./runtimePolicy";
import { attestMailWorker } from "./runtime";
import { db, local } from "./store";
import { digest, need } from "./provider";
import { internal } from "./engines";
import { projectAuthority, permit } from "@zoeskoul/platform-server/mail/policy";
async function projectionAuthority(tenantId: string) {
  if (productionWorkerLane() === "projection") return attestMailWorker(tenantId);
  local();
}
// The passive campaign engine has no send credential and never starts a schedule.
export function listEngine(tenantId: string) {
  const profiles = JSON.parse(process.env.ZOEMAIL_LIST_ENGINES ?? "{}");
  const cfg = profiles[tenantId];
  if (productionWorkerLane() === "projection") {
    need(tenantId === process.env.ZOEMAIL_BUSINESS && Object.keys(profiles).length === 1 &&
      cfg?.url === "http://listmonk:9000" && cfg.user === "zoemail" &&
      cfg.database === "listmonk_" + digest(tenantId).slice(0,32) &&
      typeof cfg.token === "string" && cfg.token.length >= 16 && cfg.token.length <= 256 &&
      !/[\s:]/.test(cfg.token), "MAIL_DENIED");
  }
  need(
    cfg && cfg.tenant === tenantId && cfg.passive === true && cfg.token && cfg.user && cfg.database,
    "MAIL_DISABLED",
  );
  for (const [key, other] of Object.entries(profiles) as [string, typeof cfg][])
    if (key !== tenantId)
      need(
        other.url !== cfg.url && other.database !== cfg.database && other.token !== cfg.token,
        "MAIL_DENIED",
      );
  return async (path: string, payload?: unknown, method?: string) => {
    const verb = method ?? (payload ? "POST" : "GET");
    need((verb === "POST" && /^(lists|campaigns|subscribers)$/.test(path)) ||
      (["GET","PUT"].includes(verb) && /^(lists|campaigns|subscribers)\/[1-9][0-9]*$/.test(path)) ||
      (verb === "PUT" && /^subscribers\/[1-9][0-9]*\/blocklist$/.test(path)), "HOST_DENIED");
    return internal(
      cfg.url,
      "/api/" + path,
      { Authorization: "Basic " + Buffer.from(cfg.user + ":" + cfg.token).toString("base64") },
      payload,
      verb,
    );
  };
}
export async function projectRecord(
  tenantId: string,
  kind: "lists" | "subscribers" | "campaigns",
  localId: string,
  data: Record<string, unknown>,
) {
  await projectionAuthority(tenantId);
  const api = listEngine(tenantId);
  const key = { tenantId, kind, localId },
    where = { tenantId_kind_localId: key };
  const stamp = digest(JSON.stringify(data));
  const old = await db().mailProjection.findUnique({ where });
  if (old?.status === "ready" && old.stamp === stamp) return old.externalId!;
  // Persistent pending fence. Interrupted creation requires external-ID reconciliation.
  if (!old) await db().mailProjection.create({ data: { ...key, stamp, status: "pending" } });
  else
    need(
      old.externalId &&
        old.status === "ready" &&
        (
          await db().mailProjection.updateMany({
            where: { ...key, status: "ready", stamp: old.stamp },
            data: { stamp, status: "pending" },
          })
        ).count === 1,
      "BUSY",
    );
  const result = await api(
    kind + (old?.externalId ? "/" + old.externalId : ""),
    data,
    old?.externalId ? "PUT" : "POST",
  );
  const externalId = result.data?.id;
  need(Number.isInteger(externalId) && externalId > 0);
  need(!old?.externalId || old.externalId === externalId, "MAIL_DENIED");
  const saved = await db().mailProjection.updateMany({
    where: { ...key, status: "pending", stamp, externalId: old?.externalId ?? null },
    data: { externalId, status: "ready" },
  });
  need(saved.count === 1, "BUSY");
  return externalId as number;
}
export async function syncAudience(tenantId: string, projectId: string, owner: string, audienceId: string) {
  const authorize = async () =>
    db().$transaction(async (tx) => {
      const ctx = await projectAuthority(tx, tenantId, projectId, owner);
      permit(ctx, "mail.marketing");
      permit(ctx, "mail.contacts");
    });
  await authorize();
  const audience = await db().mailAudience.findFirstOrThrow({ where: { tenantId, id: audienceId } });
  const list = await projectRecord(tenantId, "lists", audienceId, {
    name: audience.name,
    type: "private",
    optin: "single",
    tags: ["zoemail", audienceId],
  });
  const entries = await db().mailMembership.findMany({
    where: { tenantId, audienceId },
    orderBy: { contactId: "asc" },
    take: 101,
  });
  need(entries.length <= 100, "TOO_LARGE");
  for (const member of entries) {
    await authorize();
    const contact = await db().mailContact.findFirst({
      where: {
        tenantId,
        id: member.contactId,
        blocks: { none: { channel: "marketing" } },
        consents: { some: { memberships: { some: { audienceId } } } },
      },
    });
    if (!contact) continue;
    const memberships = await db().mailMembership.findMany({
      where: { tenantId, contactId: member.contactId },
      select: { audienceId: true },
    });
    const mapped = await db().mailProjection.findMany({
      where: {
        tenantId,
        kind: "lists",
        status: "ready",
        localId: { in: memberships.map((x) => x.audienceId) },
      },
    });
    await projectRecord(tenantId, "subscribers", contact.id, {
      email: contact.email,
      name: "",
      status: "enabled",
      lists: mapped.map((m) => m.externalId),
      preconfirm_subscriptions: true,
      attribs: { zoemail_id: contact.id },
    });
  }
  return list;
}
export async function passiveCampaign(
  tenantId: string,
  id: string,
  list: number,
  subject: string,
  html: string,
  from: string,
) {
  return projectRecord(tenantId, "campaigns", id, {
    name: "Review " + id,
    // Render placeholders literally in passive reviews. Never evaluate an author's
    // text as an external engine template, including unknown directives.
    subject: subject.replaceAll("{{", "{ {"),
    from_email: from,
    lists: [list],
    type: "regular",
    content_type: "html",
    body: html.replaceAll("{", "&#123;"),
    messenger: "email",
    tags: ["zoemail"],
  });
}
export async function reconcileProjection(
  tenantId: string,
  kind: "lists" | "subscribers" | "campaigns",
  localId: string,
  externalId: number,
) {
  need(Number.isSafeInteger(externalId) && externalId > 0);
  await projectionAuthority(tenantId);
  const pending = await db().mailProjection.findFirstOrThrow({where:{ tenantId,kind,localId,status:"pending" }});
  need(!pending.externalId || pending.externalId === externalId, "MAIL_DENIED");
  const result = await listEngine(tenantId)(kind + "/" + externalId);
  const row = result.data;
  need(
    row.id === externalId &&
      (kind === "lists"
        ? row.tags.includes(localId)
        : kind === "subscribers"
          ? row.attribs?.zoemail_id === localId
          : row.name === "Review " + localId && row.status === "draft"),
  );
  return db().mailProjection.updateMany({
    where: { tenantId, kind, localId, status: "pending", stamp:pending.stamp, externalId:pending.externalId },
    data: { status: "ready", externalId, stamp: "reconciled" },
  });
}

// Explicit single-campaign passive projection. A scheduler must never call an engine start endpoint.
export async function projectCampaign(tenantId: string, id: string) {
  await projectionAuthority(tenantId);
  const load = () =>
    db().$transaction(async (tx) => {
      const c = await tx.mailCampaign.findFirstOrThrow({
        where: {
          tenantId,
          id,
          approval: { not: null },
          status: { in: ["approved", "scheduled", "queued", "sending", "completed", "partial"] },
        },
      });
      const ctx = await projectAuthority(tx, tenantId, c.projectId, c.owner);
      const { design, sender } = await (await import("./campaign")).campaignScope(tx, c, ctx);
      return { c, design, sender };
    });
  const { c } = await load();
  const list = await syncAudience(tenantId, c.projectId, c.owner, c.audienceId);
  const { design, sender } = await load();
  return passiveCampaign(tenantId, id, list, design.subject, design.html, sender.email);
}

// Project one canonical withdrawal per tick. A crash after the PUT is harmless.
// Re-read the provider identity and status before checkpointing or retrying.
export async function projectWithdrawal(tenantId: string) {
  await projectionAuthority(tenantId);
  const [row] = await db().$queryRaw<
    { localId: string; externalId: number; stamp: string; email: string }[]
  >`SELECT p."localId",p."externalId",p.stamp,c.email FROM "MailProjection" p
 JOIN "MailSuppression" s ON s."tenantId"=p."tenantId" AND s."contactId"::text=p."localId" AND s.channel='marketing'
 JOIN "MailContact" c ON c."tenantId"=s."tenantId" AND c.id=s."contactId"
 WHERE p."tenantId"=${tenantId} AND p.kind='subscribers' AND p.status='ready' AND p."externalId" IS NOT NULL
 ORDER BY p."updatedAt" ASC LIMIT 1`;
  if (!row) return false;
  const api = listEngine(tenantId),
    path = "subscribers/" + row.externalId;
  const where = {
    tenantId,
    kind: "subscribers",
    localId: row.localId,
    externalId: row.externalId,
    stamp: row.stamp,
    status: "ready",
  };
  const read = async () => {
    const result = (await api(path)).data;
    need(
      result?.id === row.externalId &&
        result?.attribs?.zoemail_id === row.localId &&
        result.email === row.email,
      "MAIL_DENIED",
    );
    return result.status;
  };
  try {
    if ((await read()) !== "blocklisted") {
      await api(path + "/blocklist", undefined, "PUT");
      need((await read()) === "blocklisted");
    }
    await db().mailProjection.updateMany({ where, data: { status: "blocked" } });
    return true;
  } catch (e) {
    await db().mailProjection.updateMany({ where, data: { updatedAt: new Date() } });
    throw e;
  }
}
