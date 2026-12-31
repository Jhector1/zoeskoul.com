import { attestLane } from "./runtime";
import { db, lock, type Tx } from "./store";
import {inventoryStorage} from "./objectStorage";
import {MAIL_INVENTORY_MAX_ITEMS,type MailPayloadKind} from "@zoeskoul/storage-core/mailIdentity";
import { need } from "./provider";

// Dry-run by default. Partial listings and changed DB snapshots are not
// negative evidence. Uncertain PUTs remain charged even when absent.
export async function auditInventory(tenantId: string) {
  await attestLane(tenantId,"inventory");
  const reserve = process.env.ZOEMAIL_INVENTORY_RESERVE === "1";
  const read = (tx: Tx) => tx.mailPrivateObject.findMany({
    where: { tenantId }, orderBy: { objectKey: "asc" }, take: MAIL_INVENTORY_MAX_ITEMS+1,
    include: { _count: { select: { letters: true, inquiries: true, sentArchives: true,
      publications: true, deliveryArtifacts: true } } },
  });
  const entries = await read(db());
  need(entries.length <= MAIL_INVENTORY_MAX_ITEMS, "MAIL_INVENTORY_INCOMPLETE");
  const port = inventoryStorage(tenantId);
  const {namespace}=port;
  const inventory = await port.inventory();
  const remaining = new Map(inventory.map(item => [item.key,item.bytes]));
  let held = 0, pending = 0, pinned = 0;
  for (const entry of entries) {
    const remote = remaining.get(entry.objectKey);
    need(entry.namespace === namespace, "MAIL_R2_NAMESPACE_CHANGED");
    held += entry.byteLength;
    if (!entry.verifiedAt) pending++;
    if (entry._count.publications) pinned++;
    if (remote !== undefined || entry.verifiedAt) {
      need(remote === entry.byteLength, "MAIL_R2_INTEGRITY_FAILURE");
      await port.verify(entry.kind as MailPayloadKind,{ version: 1, objectKey: entry.objectKey,
        sha256: entry.sha256, byteLength: entry.byteLength });
      remaining.delete(entry.objectKey);
    }
  }
  for (const bytes of remaining.values()) held += bytes;
  need(Number.isSafeInteger(held), "MAIL_INVENTORY_INCOMPLETE");
  await db().$transaction(async tx => {
    await lock(tx, tenantId);
    need(JSON.stringify(entries) === JSON.stringify(await read(tx)), "MAIL_INVENTORY_CHANGED");
    if (!reserve || !remaining.size) return;
    need(entries.length + remaining.size <= MAIL_INVENTORY_MAX_ITEMS, "MAIL_INVENTORY_INCOMPLETE");
    // Observation only reserves capacity. Never grant a read reference from LIST.
    // Normal publication or staging still requires the exact source and verified GET.
    const rows = Array.from(remaining, ([objectKey,byteLength]) => {
      const [, , , kind, sha256] = objectKey.split("/");
      need(byteLength <= 2147483647, "MAIL_INVENTORY_INCOMPLETE");
      return { tenantId, objectKey, namespace, kind, sha256, byteLength };
    });
    await tx.mailPrivateObject.createMany({data:rows});
  });
  return { held, pending: pending + (reserve ? remaining.size : 0), pinned,
    quarantined: remaining.size, dryRun: !reserve, deletionEnabled: false };
}
