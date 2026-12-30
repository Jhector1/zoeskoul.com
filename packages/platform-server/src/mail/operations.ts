import {mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {mailProductionFormsEnabled,mailStagingFormsEnabled} from "@zoeskoul/app-config/mail";
import {mailLock,projectAuthority} from "./policy";
type Mutation=Omit<MailAuthorization,"identity"|"expiresAt">&{identity:{userId:string}};
import { businessContext, permit } from "./policy";
import type { Principal } from "../access/business";
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@zoeskoul/db";
import { validateAccountsSessionProof } from "../auth/accountsSessionProof";
import { evaluateResourceGrowth } from "../billing/resourceCapacityPolicy";
import {
  identifier, mailOperations, parseMailCommand, requireMail,
  type AuthorizeMail, type MailAuthorization, type MailCommand, type MailScope,
} from "./contracts";

type Tx = Prisma.TransactionClient;

function validateGrant(scope: MailScope, command: MailCommand, grant: MailAuthorization | null):
  asserts grant is MailAuthorization {
  requireMail(grant && grant.tenantId === scope.tenantId && grant.projectId === scope.projectId &&
    grant.operation === command.operation &&
    (mailOperations[command.operation] as readonly string[]).includes(grant.source) &&
    Number.isSafeInteger(grant.expiresAt) && grant.expiresAt > Date.now());
  identifier(grant.approvalRef);
  identifier(grant.identity.userId);
  if (grant.verifiedLink) {
    requireMail(command.operation === "mail.contacts.capture" && grant.verifiedLink.email === command.email &&
      grant.verifiedLink.tenantId === scope.tenantId && grant.verifiedLink.projectId === scope.projectId &&
      ["account", "customer", "external"].includes(grant.verifiedLink.kind));
    identifier(grant.verifiedLink.reference);
  }
  if (command.operation === "mail.contacts.capture" && command.audienceId) {
    const proof = grant.verifiedOptIn;
    requireMail(proof && proof.tenantId === scope.tenantId && proof.projectId === scope.projectId &&
      proof.email === command.email && proof.purpose === command.purpose &&
      proof.audienceId === command.audienceId, "MAIL_OPT_IN_REQUIRED");
    identifier(proof.evidenceRef);
  } else {
    requireMail(!grant.verifiedOptIn);
  }
  if (command.operation === "mail.contacts.capture" || command.operation === "mail.audiences.create")
    requireMail(grant.limits, "MAIL_POLICY_UNAVAILABLE");
}

async function lockAndAuthorize(tx: Tx, grant: MailAuthorization) {
  const { tenantId, projectId, identity } = grant;
  // One short ReadCommitted section per business, including replay and quota checks.
  await mailLock(tx,tenantId);
  const valid = await validateAccountsSessionProof(identity.userId, identity.authority, async userId => {
    const [row] = await tx.$queryRaw<{ epoch: string | null }[]>
      `SELECT public.mail_owner_epoch(${tenantId}, ${projectId}, ${userId})::text AS epoch`;
    return row?.epoch ?? null;
  });
  requireMail(valid && grant.expiresAt > Date.now() && grant.identity.authority.expiresAt > Date.now());
}

export async function contactUsage(tx:Tx,tenantId:string,key:"audiences"|"contacts"|"subscribers"){
  const where = { tenantId };
  return key === "audiences" ? await tx.mailAudience.count({ where })
    : key === "contacts" ? await tx.mailContact.count({ where })
    : await tx.mailContact.count({ where: { ...where, consents: { some: { memberships: { some: {} } } } } });
}
async function checkCapacity(tx: Tx, grant: Mutation,
  key: "contacts" | "subscribers" | "audiences", growth: boolean) {
  const included = grant.limits?.[key];
  requireMail(typeof included === "bigint" && included >= 0n && included <= 9223372036854775807n,
    "MAIL_POLICY_UNAVAILABLE");
  if (!growth) return;
  const used=await contactUsage(tx,grant.tenantId,key);
  requireMail(evaluateResourceGrowth({ included, used: BigInt(used), purchased: 0n, reserved: 0n }, 1n).allowed,
    "MAIL_CAPACITY_REACHED");
}

async function linkContact(tx: Tx, grant: Mutation, contactId: string) {
  if (!grant.verifiedLink) return;
  const { kind, reference } = grant.verifiedLink;
  const key = { tenantId: grant.tenantId, kind, reference };
  const prior = await tx.mailContactLink.findUnique({ where: { tenantId_kind_reference: key } });
  requireMail(!prior || prior.contactId === contactId, "MAIL_LINK_CONFLICT");
  if (!prior) await tx.mailContactLink.create({ data: { ...key, contactId } });
}

async function enroll(tx: Tx, grant: Mutation, contactId: string, audienceId: string,
  purpose: string, eventId: string) {
  const { tenantId } = grant;
  const contact = { tenantId, contactId };
  requireMail(!await tx.mailSuppression.findFirst({ where: { ...contact, channel: "marketing" } }), "MAIL_SUPPRESSED");
  const subscribed = await tx.mailMembership.findFirst({ where: contact });
  await checkCapacity(tx, grant, "subscribers", !subscribed);
  const evidenceRef = grant.verifiedOptIn!.evidenceRef;
  requireMail(!await tx.mailConsent.findFirst({ where: { tenantId, purpose, evidenceRef } }), "MAIL_EVIDENCE_REUSED");
  await tx.mailConsent.create({ data: { ...contact, purpose, decision: "grant", eventId, evidenceRef } });
  const membership = { ...contact, audienceId };
  if (!await tx.mailMembership.findFirst({ where: membership }))
    await tx.mailMembership.create({ data: { ...membership, purpose, eventId } });
}

async function block(tx: Tx, tenantId: string, contactId: string, channel: "transactional" | "marketing",
  eventId: string) {
  const contact = { tenantId, contactId };
  const where = { ...contact, channel };
  if (!await tx.mailSuppression.findFirst({ where }))
    await tx.mailSuppression.create({ data: where });
  await tx.mailDelivery.updateMany({where:{tenantId,channel,status:{in:["queued","paused"]},
    recipient:(await tx.mailContact.findFirstOrThrow({where:{tenantId,id:contactId}})).email},data:{status:"suppressed"}});
  if (channel === "marketing") {
    await tx.mailMembership.deleteMany({ where: contact });
    await tx.mailConsent.create({ data: { ...contact, eventId, purpose: channel,
      decision: "withdraw", evidenceRef: eventId } });
  }
}

async function mutate(tx: Tx, grant: Mutation, command: MailCommand) {
  const { tenantId, projectId, source, approvalRef, verifiedLink, verifiedOptIn } = grant;
  const { operation, purpose, requestKey } = command;
  const key = { tenantId, projectId, source, requestKey };
  const actorId = grant.identity.userId;
  const fingerprint = createHash("sha256").update(JSON.stringify([
    actorId, command, verifiedLink?.kind, verifiedLink?.reference, verifiedOptIn?.evidenceRef,
  ])).digest("hex");
  const prior = await tx.mailEvent.findUnique({ where: { tenantId_projectId_source_requestKey: key } });
  if (prior) {
    requireMail(prior.fingerprint === fingerprint, "MAIL_REQUEST_CONFLICT");
    return prior;
  }
  const event = { ...key, operation, actorId, approvalRef, purpose, fingerprint };
  if (command.operation === "mail.audiences.create") {
    await checkCapacity(tx, grant, "audiences", true);
    const audience = await tx.mailAudience.create({ data: { tenantId, purpose, name: command.name } });
    return tx.mailEvent.create({ data: { ...event, audienceId: audience.id } });
  }
  const address = { tenantId, email: command.email };
  let contact = await tx.mailContact.findUnique({ where: { tenantId_email: address } });
  const capture = command.operation === "mail.contacts.capture";
  if (capture) await checkCapacity(tx, grant, "contacts", !contact);
  // A withdrawal can precede the first capture. Retain a suppression identity
  // even when no growth entitlement exists.
  contact ??= await tx.mailContact.create({ data: address });
  const audienceId = capture ? command.audienceId : undefined;
  if (audienceId) {
    const audience = await tx.mailAudience.findUnique({ where: { tenantId_id: { tenantId, id: audienceId } } });
    requireMail(audience?.purpose === purpose, "MAIL_AUDIENCE_DENIED");
  }
  const receipt = await tx.mailEvent.create({ data: { ...event, contactId: contact.id, audienceId } });
  if (capture) {
    await linkContact(tx, grant, contact.id);
    if (audienceId) await enroll(tx, grant, contact.id, audienceId, purpose, receipt.id);
  } else {
    await block(tx, tenantId, contact.id, command.purpose, receipt.id);
  }
  return receipt;
}

/** Server composition root. The authorizer authenticates the originating principal
 * and supplies independent evidence and policy. Never bind it to an input object.
 * Opaque receipts avoid revealing whether a visitor was already in the database. */
export function createMailOperations(client: PrismaClient, authorize: AuthorizeMail | Principal) {
  return async (requested: MailScope, input: unknown) => {
    requireMail(process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test", "MAIL_DISABLED");
    const scope = Object.freeze({ tenantId: identifier(requested.tenantId), projectId: identifier(requested.projectId) });
    const command = Object.freeze(parseMailCommand(input));
    const fixture = typeof authorize === "function";
    requireMail(!fixture || process.env.NODE_ENV === "test", "MAIL_DENIED");
    const injected = fixture ? structuredClone(await authorize(scope, command)) : null;
    if(fixture) validateGrant(scope,command,injected);
    return client.$transaction(async tx => {
      let grant=injected;
      if(typeof authorize!=="function"){
        const ctx=await businessContext(tx,scope.tenantId,authorize);
        permit(ctx,"mail.contacts");
        grant={...scope,operation:command.operation,source:"manual",identity:authorize,
          approvalRef:"accounts",expiresAt:authorize.authority.expiresAt,limits:ctx.limits};
      }
      validateGrant(scope,command,grant);
      await lockAndAuthorize(tx, grant);
      const event = await mutate(tx, grant, command);
      const receipt = { version: 1 as const, eventId: event.id };
      if (command.operation !== "mail.audiences.create") return receipt;
      requireMail(event.audienceId, "MAIL_RECEIPT_INVALID");
      return { ...receipt, audienceId: event.audienceId };
    }, { isolationLevel: "ReadCommitted" });
  };
}

// Privileged composition boundary for checked project capabilities and audited consent evidence.
export async function projectContact(tx:Tx,scope:MailScope,owner:string,source:MailAuthorization["source"],input:unknown,
 permission:string,approvalRef:string,evidence?:string){
  const command=parseMailCommand(input);
  const inquiry=source==="contact_form" && permission==="mail.forms" && command.operation==="mail.contacts.capture" &&
    command.purpose==="inquiry" && !command.audienceId && evidence===undefined;
  const sameTenant=scope.tenantId===process.env.ZOEMAIL_BUSINESS;
  const forms=sameTenant && inquiry && (mailStagingFormsEnabled() || mailProductionFormsEnabled());
  const marketing=sameTenant && mailProductionRuntimeConfigured() && process.env.ZOEMAIL_MARKETING_ENABLED==="1" &&
    process.env.ZOEMAIL_RETENTION_ONLY!=="1" && permission==="mail.marketing" &&
    (source==="manual" && command.operation!=="mail.contacts.capture" && !evidence ||
     source==="csv" && command.operation==="mail.contacts.capture" && command.audienceId && evidence &&
     process.env.ZOEMAIL_OPT_INS?.split(",").includes(command.requestKey) &&
     command.requestKey===createHash("sha256").update(JSON.stringify([scope.tenantId,scope.projectId,command.audienceId,
       command.purpose,command.email,evidence])).digest("hex"));
  requireMail(process.env.NODE_ENV==="test"||process.env.NODE_ENV==="development"||forms||marketing,"MAIL_DISABLED");
  requireMail((mailOperations[command.operation] as readonly string[]).includes(source));
  await mailLock(tx,scope.tenantId);
  const ctx=await projectAuthority(tx,scope.tenantId,scope.projectId,owner);
  permit(ctx,permission);
  let verifiedOptIn:MailAuthorization["verifiedOptIn"];
  if(command.operation==="mail.contacts.capture"&&command.audienceId){
    requireMail(source==="csv"&&evidence,"MAIL_OPT_IN_REQUIRED");
    verifiedOptIn={...scope,audienceId:command.audienceId,email:command.email,purpose:command.purpose,evidenceRef:identifier(evidence)};
  }
  return mutate(tx,{...scope,source,operation:command.operation,approvalRef:identifier(approvalRef),identity:{userId:owner},limits:ctx.limits,verifiedOptIn},command);
}

// Only called after authentication of a feedback event or a signed withdrawal.
// These capabilities survive a change of staff. Scope and address come from the journal.
export async function suppressReceipt(tx:Tx,tenantId:string,id:string,reason:"withdraw"|"failure") {
  requireMail(process.env.NODE_ENV==="test"||process.env.NODE_ENV==="development"||
    (mailProductionRuntimeConfigured() && process.env.ZOEMAIL_RECEIPTS_ENABLED==="1" && tenantId===process.env.ZOEMAIL_BUSINESS),"MAIL_DISABLED");
  await mailLock(tx,tenantId);
  const row=await tx.mailDelivery.findFirstOrThrow({where:{tenantId,id},include:{event:true}});
  const {actorId,projectId}=row.event;
  const marketing=row.channel==="marketing";
  requireMail(marketing||reason==="failure"&&row.channel==="transactional");
  const command=parseMailCommand({version:1,requestKey:reason+"-"+id,email:row.recipient,
    operation:marketing?"mail.subscriptions.unsubscribe":"mail.suppressions.blockTransactional",
    purpose:marketing?"marketing":"transactional"});
  return mutate(tx,{tenantId,projectId,source:"integration",operation:command.operation,
    approvalRef:id,limits:null,identity:{userId:actorId}},command);
}
