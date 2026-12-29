import { bounded } from "./provider";
import { storageUsed } from "./applications";
import type { ImapFlow } from "imapflow";
import { allowance, growth } from "@zoeskoul/platform-server/mail/policy";
import { audit, db, until, withBox, type Actor, type Work } from "./store";
import { digest, displayError, imap, MAX_SOURCE, need, parse } from "./provider";
import { seal, open } from "./vault";

export async function waitForChange(client: ImapFlow, ms: number) {
  if (!client.capabilities.has("IDLE")) return false;
  await client.mailboxOpen("INBOX", { readOnly: true });
  let changed = false;
  const end = () => {
    void client.noop().catch(() => client.close());
  };
  const wake = () => {
    changed = true;
    end();
  };
  client.once("exists", wake);
  const timer = setTimeout(end, ms);
  try {
    await client.idle();
    return changed;
  } finally {
    clearTimeout(timer);
    client.off("exists", wake);
  }
}

// Recheck a bounded window of UIDs and flags. Fetch bodies only when absent.
// Commit cursor, removals and replacements together for each folder.
export async function synchronize(w: Work, client: ImapFlow, idle = false) {
  const { box, ctx, fence } = w;
  const tenantId = box.tenantId,
    boxId = box.id;
  const scope = { tenantId, boxId };
  const cap = Math.min(500, allowance(ctx, "historyMessages"));
  let remaining = Math.min(50, allowance(ctx, "syncMessages"));
  const all = (await client.list()).filter((f) => !f.flags.has("\\Noselect"));
  need(all.length && all.length <= 100, "TOO_LARGE");
  let partial = false,
    backlog = false;
  for (const f of all) {
    const path = f.path;
    need(path.length <= 512 && !path.startsWith("$local/"));
    const folder = await client.mailboxOpen(path, { readOnly: true });
    const validity = folder.uidValidity.toString();
    const key = { ...scope, path };
    const where = { tenantId_boxId_path: key };
    const cursor = await db().mailFolder.findUnique({ where });
    const limit = Math.min(cap, 50 + (cursor?.history ?? 0));
    const lastUid = cursor?.validity === validity ? cursor.lastUid : 0;
    const window = folder.exists
      ? await client.fetchAll(Math.max(1, folder.exists - limit + 1) + ":" + folder.exists, {
          uid: true,
          flags: true,
          size: true,
        })
      : [];
    const current = await db().mailLetter.findMany({
      where: { ...key, validity },
      select: { uid: true, seen: true, flagged: true, id: true },
    });
    const known = new Map(current.map((x) => [x.uid, x]));
    let incomplete = folder.exists > limit;
    const records: Array<
      | { type: "flags"; id: string; seen: boolean; flagged: boolean }
      | {
          type: "new";
          data: Awaited<ReturnType<typeof parse>>["fields"] &
            typeof key & {
              mime: Uint8Array<ArrayBuffer>;
              uid: number;
              id: string;
              validity: string;
              seen: boolean;
              flagged: boolean;
            };
        }
    > = [];
    for (const item of window.sort((a, b) => b.uid - a.uid)) {
      const uid = item.uid,
        seen = !!item.flags?.has("\\Seen"),
        flagged = !!item.flags?.has("\\Flagged");
      const prior = known.get(uid);
      const id = digest(JSON.stringify([path, validity, uid]));
      if (prior) {
        if (prior.seen !== seen || prior.flagged !== flagged)
          records.push({ type: "flags" as const, id, seen, flagged });
        continue;
      }
      if (!item.size || item.size > MAX_SOURCE) {
        incomplete = true;
        continue;
      }
      if (!remaining) {
        incomplete = backlog = true;
        continue;
      }
      remaining--;
      const msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true });
      if (!msg || msg.uid !== uid || !msg.source) {
        incomplete = true;
        continue;
      }
      try {
        const parsed = await parse(msg.source);
        records.push({
          type: "new" as const,
          data: {
            ...key,
            ...parsed.fields,
            mime: new Uint8Array(msg.source),
            id,
            uid,
            validity,
            seen,
            flagged,
          },
        });
      } catch {
        incomplete = true;
      }
    }
    await db().$transaction(async (tx) => {
      const live = await fence(tx);
      await tx.mailLetter.deleteMany({
        where: {
          ...key,
          OR: [
            { validity: { not: validity } },
            ...(window.length ? [{ uid: { notIn: window.map((x) => x.uid) } }] : [{ uid: { not: null } }]),
          ],
        },
      });
      const used = await storageUsed(tx, tenantId);
      growth(
        live,
        "storageBytes",
        used,
        records.reduce((s, r) => s + (r.type === "new" ? r.data.bytes : 0), 0),
      );
      for (const record of records) {
        if (record.type === "flags") {
          await tx.mailLetter.updateMany({
            where: { ...scope, id: record.id },
            data: { seen: record.seen, flagged: record.flagged },
          });
        } else {
          await tx.mailLetter.create({ data: record.data });
          if (f.specialUse === "\\Sent" && record.data.messageId) {
            await tx.mailAction.updateMany({
              where: {
                ...scope,
                kind: "send",
                messageId: record.data.messageId,
                status: { in: ["uncertain", "submitting", "accepted-copy-pending"] },
              },
              data: { status: "sent-copy-found" },
            });
          }
        }
      }
      const state = {
        special: f.specialUse ?? null,
        validity,
        lastUid: Math.max(lastUid, ...records.map((r) => (r.type === "new" ? r.data.uid : 0))),
        partial: incomplete,
      };
      await tx.mailFolder.upsert({ where, create: { ...key, ...state }, update: state });
    });
    partial ||= incomplete;
  }
  const changed = idle && !backlog && (await waitForChange(client, 4000));
  await db().$transaction(async (tx) => {
    const live = await fence(tx);
    const paths = all.map((f) => f.path);
    await tx.mailLetter.deleteMany({ where: { ...scope, uid: { not: null }, path: { notIn: paths } } });
    await tx.mailFolder.deleteMany({ where: { ...scope, path: { notIn: paths } } });
    await tx.mailAction.updateMany({
      where: { ...scope, kind: "send", status: "submitting", createdAt: { lt: until(-120) } },
      data: { status: "uncertain" },
    });
    const health = partial ? "partial" : "connected";
    const rotation =
      box.secret?.split(".")[0] !== process.env.ZOEMAIL_KEY_ID
        ? seal(box, open(box, box.secret))
        : undefined;
    await tx.mailBox.update({
      where: { tenantId_id: { tenantId, id: boxId } },
      data: {
        health,
        syncedAt: new Date(),
        failures: 0,
        secret: rotation,
        nextSync: until(changed || backlog ? 1 : 45),
      },
    });
    await audit(tx, live, boxId, "sync", health);
  });
  return { partial };
}

export const sync = bounded(4, performSync);
function performSync(tenantId: string, id: string, actor: Actor | null) {
  return withBox(tenantId, id, actor, "mail.sync", async (w) => {
    try {
      return await imap(w.box, (c) => synchronize(w, c, !actor));
    } catch (e) {
      const reason = displayError(e),
        attempt = w.box.failures + 1;
      const health =
        reason === "AUTHENTICATION_FAILED" ? "authentication" : attempt >= 6 ? "paused" : "retrying";
      await db().$transaction(async (tx) => {
        const ctx = await w.fence(tx);
        await tx.mailBox.update({
          where: { tenantId_id: { tenantId, id } },
          data: {
            health,
            failures: attempt,
            nextSync: until(Math.min(3600, 15 * 2 ** Math.min(8, attempt))),
          },
        });
        await audit(tx, ctx, id, "sync", reason);
      });
      throw Error(reason);
    }
  });
}
