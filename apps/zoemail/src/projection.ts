import { db, local } from "./store";
import { digest, need } from "./provider";
import { internal } from "./engines";
import { projectAuthority, permit } from "@zoeskoul/platform-server/mail/policy";
// The passive campaign engine has no send credential and never starts a schedule.
export function listEngine(tenantId: string) {
  const profiles = JSON.parse(process.env.ZOEMAIL_LIST_ENGINES ?? "{}");
  const cfg = profiles[tenantId];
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
  return async (path: string, payload?: unknown, method?: string) =>
    internal(
      cfg.url,
      "/api/" + path,
      { Authorization: "Basic " + Buffer.from(cfg.user + ":" + cfg.token).toString("base64") },
      payload,
      method,
    );
}
export async function projectRecord(
  tenantId: string,
  kind: "lists" | "subscribers" | "campaigns",
  localId: string,
  data: Record<string, unknown>,
) {
  local();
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
  await db().mailProjection.update({ where, data: { externalId, status: "ready" } });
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
    subject,
    from_email: from,
    lists: [list],
    type: "regular",
    content_type: "html",
    body: html,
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
    where: { tenantId, kind, localId, status: "pending" },
    data: { status: "ready", externalId, stamp: "reconciled" },
  });
}
