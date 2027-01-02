import { attestLane } from "./runtime";
import { bounded } from "./provider";
import { resolveTxt, resolveCname } from "node:dns/promises";
import { db, until } from "./store";
import { need } from "./provider";

type Sender = { domain: string; challenge: string; tenantId: string; email: string };
export function instructions(s: Sender) {
  const cfg = process.env.ZOEMAIL_DIRECTORY_PEER==="1" && s.tenantId===process.env.ZOEMAIL_BUSINESS
    ? JSON.parse(process.env.ZOEMAIL_SENDER_DNS??"null")
    : JSON.parse(process.env.ZOEMAIL_SENDER_PROFILES ?? "{}")[s.tenantId]?.[s.email];
  return [
    { host: "_zoemail." + s.domain, type: "TXT", value: "zoemail=" + s.challenge },
    { host: s.domain, type: "TXT", value: cfg?.spf ?? "" },
    { host: (cfg?.selector ?? "postal") + "._domainkey." + s.domain, type: "TXT", value: cfg?.dkim ?? "" },
    { host: "_dmarc." + s.domain, type: "TXT", value: cfg?.dmarc ?? "" },
    { host: "rp." + s.domain, type: "CNAME", value: cfg?.returnPath ?? "" },
  ];
}
export type Lookup = (host: string, expected: string, type: string) => Promise<string[]>;
export const verifySender = bounded(2, performVerifySender);
async function performVerifySender(tenantId: string, id: string, fixture?: Lookup) {
  await attestLane(tenantId,"dns");
  need(!fixture || process.env.NODE_ENV === "test");
  const sender = await db().mailSender.findFirstOrThrow({ where: { tenantId, id } });
  const records = instructions(sender);
  const configured =
    records.every((r) => !!r.value) &&
    /^v=spf1 /i.test(records[1].value) &&
    /\bp=.{12}/.test(records[2].value) &&
    /^v=DMARC1;/i.test(records[3].value);
  const lookup: Lookup =
    fixture ??
    (async (host, _, type) =>
      type === "TXT" ? (await resolveTxt(host)).map((a) => a.join("")) : resolveCname(host));
  const checks: Record<string, boolean> = {};
  for (const r of records) {
    checks[r.host] = false;
    if (!configured || (!fixture && process.env.ZOEMAIL_DNS_READ !== "1")) continue;
    try {
      const results = await lookup(r.host, r.value, r.type);
      const applicable = r.host === sender.domain ? results.filter((v) => /^v=spf1\b/i.test(v)) : results;
      checks[r.host] = applicable.length === 1 && applicable[0] === r.value;
    } catch {
      /* DNS is unverified until the next successful check. */
    }
  }
  const ok = configured && Object.values(checks).every(Boolean);
  const updated = await db().mailSender.updateMany({
    where: { tenantId, id, challenge: sender.challenge, nextCheck: sender.nextCheck },
    data: { verifiedAt: ok ? new Date() : null, checks, nextCheck: until(ok ? 3600 : 300) },
  });
  need(updated.count === 1, "BUSY");
  return { verified: ok, checks };
}
export async function recheck(tenantId: string, fixture?: Lookup) {
  const due = await db().mailSender.findFirst({
    where: { tenantId, nextCheck: { lte: new Date() } },
    orderBy: { nextCheck: "asc" },
  });
  if (due) return verifySender(tenantId, due.id, fixture);
}
