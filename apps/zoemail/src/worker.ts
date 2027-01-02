import {loadPosition,savePosition} from "./archiveCursor";
import { db } from "./store";
import {writeFile} from "node:fs/promises";
import {attestMailWorker,publicSelector} from "./runtime";
import { deliver } from "./delivery";
import { postal } from "./engines";
import { recheck } from "./senders";
import { sync } from "./sync";
import type { MailPayloadCursor } from "./payloadStorage";
import { setTimeout as sleep } from "node:timers/promises";

const tenantId = process.env.ZOEMAIL_BUSINESS;
const lane = process.env.ZOEMAIL_LANE;
if (!tenantId || !lane || !["sync","archive","inventory","projection","marketing","transactional","dns"].includes(lane)) throw Error("MAIL_DISABLED");
const single=process.env.ZOEMAIL_WORKER_ONCE==="1";
let stopping = false;
let archiveCursor: MailPayloadCursor = {};
for (const signal of ["SIGTERM", "SIGINT"])
  process.once(signal, () => {
    stopping = true;
  });
try {
  await attestMailWorker(tenantId);
  if (lane === "projection") (await import("./projection")).listEngine(tenantId);
  if (lane === "inventory") {
    const { auditInventory } = await import("./inventory");
    const report = await auditInventory(tenantId);
    console.log(JSON.stringify(report));
    if (report.quarantined || report.pending) process.exitCode = 2;
    stopping = true;
  }
  if (process.env.ZOEMAIL_LANE === "projection" && process.env.ZOEMAIL_REVIEW_ID) {
    const { projectCampaign } = await import("./projection");
    await projectCampaign(tenantId, process.env.ZOEMAIL_REVIEW_ID ?? "");
    stopping = true;
  }
  let started=false;
  while (!stopping && !(started && single)) {
    started=true;
    try {
      await attestMailWorker(tenantId);
      if (process.env.ZOEMAIL_PRODUCTION_ENABLED==="1" && process.env.NODE_ENV==="production"){
        await writeFile("/tmp/mail-worker",publicSelector()+":"+lane,{mode:0o600});
      }
      if (process.env.ZOEMAIL_LANE === "projection") {
        const { projectWithdrawal } = await import("./projection");
        const changed=await projectWithdrawal(tenantId);
        if(!single)await sleep(changed ? 1000 : 5000);
        continue;
      }
      if (process.env.ZOEMAIL_LANE === "marketing") {
        const { schedule, reconcile } = await import("./campaign");
        await reconcile(tenantId);
        await schedule(tenantId).catch(() => console.warn("Campaign registration deferred"));
        if (!stopping && (process.env.ZOEMAIL_POSTAL || process.env.ZOEMAIL_POSTAL_CHANNEL_KEY)) await deliver(tenantId, "marketing", postal);
        if(!single)await sleep(1000);
        continue;
      }
      if (process.env.ZOEMAIL_LANE === "dns") {
        await recheck(tenantId);
        if(!single)await sleep(5000);
        continue;
      }
      if (process.env.ZOEMAIL_LANE === "transactional") {
        if (process.env.ZOEMAIL_POSTAL || process.env.ZOEMAIL_POSTAL_CHANNEL_KEY) await deliver(tenantId, "transactional", postal);
        if(!single)await sleep(1000);
        continue;
      }
      const due = lane === "archive" ? [] : await db().mailBox.findMany({
        where: {
          tenantId,
          secret: { not: null },
          nextSync: { lte: new Date() },
          health: { notIn: ["authentication", "paused"] },
          OR: [{ lease: null }, { leaseUntil: { lt: new Date() } }],
        },
        orderBy: { nextSync: "asc" },
        take: single?1:8,
        select: { id: true },
      });
      for (const { id } of due) {
        if (stopping) break;
        await sync(tenantId, id, null).catch(async () => {
          // Keep a blocked principal or exhausted grant from starving other due accounts.
          await db().mailBox.updateMany({
            where: { tenantId, id, nextSync: { lte: new Date() }, lease: null },
            data: { nextSync: new Date(Date.now() + 60000) },
          });
          console.warn("Mailbox sync deferred");
        });
      }
      if (!stopping && (lane==="archive" || process.env.NODE_ENV!=="production") && process.env.ZOEMAIL_R2_ARCHIVE === "1") {
        const { archiveMailPayloads } = await import("./payloadStorage");
        const persistent=single && lane==="archive" && process.env.ZOEMAIL_DIRECTORY_PEER==="1";
        if(persistent)archiveCursor=await loadPosition("/run/mail-archive",tenantId);
        const result = await archiveMailPayloads(tenantId, archiveCursor);
        archiveCursor = result.cursor;
        if(persistent)await savePosition("/run/mail-archive",tenantId,archiveCursor);
        if (result.deferred) console.warn("Mail payload archival deferred");
      }
    } catch {
      if(single)process.exitCode=1;
      console.warn("Mail worker cycle deferred");
    }
    if (!single && !stopping) await sleep(3000);
  }
} finally {
  await db().$disconnect();
}
