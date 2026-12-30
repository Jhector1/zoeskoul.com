import { productionMarketingEnabled } from "./runtimePolicy";
import { randomUUID } from "node:crypto";
import { parse } from "csv-parse/sync";
import { stringify } from "csv-stringify/sync";
import { contactEmail, identifier } from "@zoeskoul/platform-server/mail/contracts";
import { projectContact } from "@zoeskoul/platform-server/mail/operations";
import { permit } from "@zoeskoul/platform-server/mail/policy";
import { normalizeSendingDomain } from "@zoeskoul/app-config/customer-hostname";
import { db, type Actor } from "./store";
import { projectAccess } from "./applications";
import { digest, need } from "./provider";
import { id, str, header, type Input } from "./input";
import { instructions, verifySender } from "./senders";

export async function marketing(actor: Actor, input: Input) {
  const tenantId = actor.tenantId,
    projectId = identifier(input.projectId),
    scope = { tenantId, projectId };
  const action = String(input.action),
    permission = action.startsWith("sender.") ? "mail.domain" : "mail.marketing";
  if (action === "sender.check") {
    const senderId = id(input.senderId);
    await db().$transaction(async (tx) => {
      await projectAccess(tx, actor, projectId, permission);
      await tx.mailSender.findFirstOrThrow({ where: { ...scope, id: senderId } });
    });
    if(productionMarketingEnabled()){
      // Request a DNS lane refresh. The web process has no resolver privilege.
      await db().mailSender.updateMany({where:{...scope,id:senderId,owner:actor.identity.userId},data:{nextCheck:new Date()}});
      return {verified:false,checks:{},pending:true};
    }
    return verifySender(tenantId, senderId);
  }
  return db().$transaction(
    async (tx) => {
      const ctx = await projectAccess(tx, actor, projectId, permission),
        owner = ctx.userId;
      if (action === "sender.add") {
        const email = contactEmail(input.email),
          domain = normalizeSendingDomain(header(input.domain, 512));
        need(email.split("@")[1] === domain);
        return tx.mailSender.create({
          data: { ...scope, owner, domain, email, challenge: randomUUID(), checks: {} },
        });
      }
      if (action === "sender.list") {
        const rows = await tx.mailSender.findMany({ where: scope, take: 40 });
        return rows.map((s) => ({ ...s, records: instructions(s) }));
      }
      permit(ctx, "mail.contacts");
      const change = (cmd: Input, evidence?: string) =>
        projectContact(
          tx,
          scope,
          owner,
          evidence ? "csv" : "manual",
          { ...cmd, version: 1 },
          permission,
          "accounts",
          evidence,
        );
      if (action === "audience.create")
        return change({
          operation: "mail.audiences.create",
          name: input.name,
          purpose: input.purpose,
          requestKey: input.requestKey,
        });
      if (action === "subscribers.unsubscribe" || action === "subscribers.block") {
        const marketing = action === "subscribers.unsubscribe";
        return change({
          operation: marketing ? "mail.subscriptions.unsubscribe" : "mail.suppressions.blockTransactional",
          email: input.email,
          purpose: marketing ? "marketing" : "transactional",
          requestKey: input.requestKey,
        });
      }
      if (action === "subscribers.import") {
        const audienceId = id(input.audienceId),
          { purpose } = await tx.mailAudience.findFirstOrThrow({ where: { tenantId, id: audienceId } });
        const records = parse(str(input.csv, 80000), {
          bom: true,
          skip_empty_lines: true,
          trim: true,
          max_record_size: 512,
        }) as string[][];
        need(
          records.length >= 2 && records.length <= 101 && records.shift()?.join(",") === "email,evidence",
        );
        for (const row of records) {
          need(row.length === 2);
          const email = contactEmail(row[0]),
            evidence = identifier(row[1]);
          const requestKey = digest(
            JSON.stringify([tenantId, projectId, audienceId, purpose, email, evidence]),
          );
          // A CSV cell cannot by itself prove opt-in. Match a separately approved evidence digest.
          need(process.env.ZOEMAIL_OPT_INS?.split(",").includes(requestKey), "MAIL_DENIED");
          await change(
            { operation: "mail.contacts.capture", requestKey, email, audienceId, purpose },
            evidence,
          );
        }
        return { processed: records.length };
      }
      const audienceId = input.audienceId ? id(input.audienceId) : undefined,
        q = header(input.q ?? "", 128).toLowerCase();
      const page = Number(input.page ?? 0);
      need(Number.isInteger(page) && page >= 0 && page <= 1000);
      const audiences = await tx.mailAudience.findMany({
        where: { tenantId },
        take: 100,
        orderBy: { name: "asc" },
      });
      const people = await tx.mailContact.findMany({
        where: {
          tenantId,
          email: { contains: q },
          ...(audienceId ? { consents: { some: { memberships: { some: { audienceId } } } } } : {}),
        },
        skip: page * 100,
        take: 100,
        orderBy: { email: "asc" },
        select: {
          id: true,
          email: true,
          blocks: { select: { channel: true } },
          consents: {
            orderBy: { createdAt: "desc" },
            take: 10,
            select: { decision: true, purpose: true, createdAt: true, evidenceRef: true },
          },
        },
      });
      const csv =
        action === "subscribers.export"
          ? stringify(
              people.map((row) => [row.email, row.blocks.map((b) => b.channel).join(" ")]),
              { header: true, columns: ["email", "suppressed"], escape_formulas: true },
            )
          : undefined;
      return { audiences, people, csv };
    },
    { timeout: 15000 },
  );
}
