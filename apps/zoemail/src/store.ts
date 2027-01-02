import {mailStagingRuntimeConfigured,mailProductionRuntimeConfigured} from "@zoeskoul/app-config/accounts";
import {localMailEnabled} from "./runtimePolicy";
import {attestMailboxRuntime} from "./runtime";
import { randomUUID } from "node:crypto";
import { getPrismaClient, type Prisma } from "@zoeskoul/db";
import { acquireMailOwnership } from "@zoeskoul/db/zoe-generation-ownership";
import {
  mailLock,
  allowance,
  businessContext,
  growth,
  permit,
  syncContext,
  type Context,
} from "@zoeskoul/platform-server/mail/policy";
import type { Principal } from "@zoeskoul/platform-server/access/business";
import { contactEmail } from "@zoeskoul/platform-server/mail/contracts";
import { need, verify, displayError } from "./provider";
import { hostname } from "./network";
import {oauthProvider,oauthHosts} from "./providerPolicy";
import { open,seal } from "./vault";

export const db = getPrismaClient;
export type Tx = Prisma.TransactionClient;
export type Box = Prisma.MailBoxGetPayload<{}>;
export type Actor = { tenantId: string; identity: Principal };
export const until = (seconds: number) => new Date(Date.now() + seconds * 1000);
export function local() {
  need(
    localMailEnabled(),
    "MAIL_DISABLED",
  );
}
export const lock = mailLock;
export async function access(tx: Tx, actor: Actor) {
  if(!mailStagingRuntimeConfigured() && !mailProductionRuntimeConfigured())local();
  const ctx = await businessContext(tx, actor.tenantId, actor.identity);
  permit(ctx, "mail.open");
  allowance(ctx, "mailboxes");
  return ctx;
}
export async function audit(
  tx: Tx,
  ctx: Context,
  boxId: string,
  kind: string,
  status = "done",
  id: string = randomUUID(),
) {
  return tx.mailAction.create({
    data: { tenantId: ctx.businessId, id, boxId, kind, status, actor: ctx.userId },
  });
}
async function slots(tx: Tx, ctx: Context) {
  const tenantId = ctx.businessId;
  const active = await tx.mailBox.count({ where: { tenantId, leaseUntil: { gt: new Date() } } });
  const pending = await tx.mailAction.count({
    where: { tenantId, kind: "connect", status: "checking", createdAt: { gt: until(-120) } },
  });
  growth(ctx, "providerConnections", active + pending, 1);
}
export async function connectMailbox(actor: Actor, input: Record<string, unknown>) {
  await attestMailboxRuntime(actor.tenantId);
  const { password, provider } = input;
  const oauth=oauthProvider(provider);
  const fixed=oauth?oauthHosts[provider]:null;
  const port=fixed?.port??input.port;
  need(
    oauth ? password===undefined : typeof password === "string" &&
      password.length &&
      password.length <= 1024 &&
      !/[\0\r\n]/.test(password),
  );
  need(oauth || provider === "network-solutions" || provider === "generic");
  need(port === 465 || port === 587);
  const tenantId = actor.tenantId,
    userId = actor.identity.userId,
    email = contactEmail(input.email);
  const imap = hostname(fixed?.imap??input.imap),
    smtp = hostname(fixed?.smtp??input.smtp);
  const { id, attempt, old } = await db().$transaction(async (tx) => {
    await lock(tx, tenantId);
    const ctx = await access(tx, actor);
    permit(ctx, "mail.connect");
    const old = await tx.mailBox.findUnique({ where: { tenantId_email: { tenantId, email } } });
    if (old) {
      permit(ctx, "mail.manage", old.id);
      need(old.userId === userId && (!old.secret || (input.rotate===old.id && old.provider===provider &&
        old.imap===imap && old.smtp===smtp && old.port===port)), "DUPLICATE");
      need(!old.leaseUntil || old.leaseUntil<=new Date(),"BUSY");
    }
    if(input.rotate!==undefined)need(old?.secret && input.rotate===old.id,"MAIL_DENIED");
    const id = old?.id ?? randomUUID();
    const recent = await tx.mailAction.count({
      where: { tenantId, kind: "connect", createdAt: { gt: until(-600) } },
    });
    need(recent < 6, "RATE_LIMIT");
    await slots(tx, ctx);
    if(!old?.secret)growth(ctx, "mailboxes", await mailboxUsage(tx, tenantId), 1);
    const attempt = await audit(tx, ctx, id, "connect", "checking");
    return { id, attempt, old };
  });
  const data = {
    tenantId,
    id,
    userId,
    email,
    provider,
    imap,
    smtp,
    port,
    saveSent: input.saveSent === true,
  };
  const where = { tenantId_id: { tenantId, id: attempt.id } };
  try {
    const credential=oauth?await (await import("./oauth")).redeem(actor,input):password as string;
    const box = {
      ...data,
      secret: seal(data, credential),
      health: "queued",
      failures: 0,
      nextSync: new Date(),
      syncedAt: null,
    };
    await verify(box);
    if(actor.identity.authority.browser){
      const {browserActive}=await import("@zoeskoul/platform-server/auth/browserAuthority");
      need(await browserActive(userId,actor.identity.authority),"MAIL_SESSION_EXPIRED");
    }
    await db().$transaction(async (tx) => {
      await lock(tx, tenantId);
      const ctx = await access(tx, actor);
      permit(ctx, "mail.connect");
      if(!old?.secret)growth(ctx, "mailboxes", await mailboxUsage(tx, tenantId), 1);
      if (old) {
        permit(ctx, "mail.manage", id);
        need(
          (await tx.mailBox.updateMany({ where: { tenantId, id, userId, secret: old.secret, OR:[{lease:null},{leaseUntil:{lt:new Date()}}] }, data: box })).count === 1,
          "DUPLICATE",
        );
      } else {
        await tx.mailBox.create({ data: box });
        await tx.$executeRaw`SELECT public.mail_register(${tenantId},${userId},${id}::uuid)`;
      }
      if(old?.secret)await audit(tx,ctx,id,"rotate","verified");
      await tx.mailAction.update({ where, data: { status: "verified" } });
    });
    return { id };
  } catch (e) {
    const status = displayError(e);
    await db().mailAction.update({ where, data: { status } });
    throw Error(status);
  }
}

export type Work = { box: Box; ctx: Context; fence: (tx: Tx) => Promise<Context> };
export async function withBox<T>(
  tenantId: string,
  id: string,
  actor: Actor | null,
  permission: string,
  work: (w: Work) => Promise<T>,
  disconnecting = false,
): Promise<T> {
  await attestMailboxRuntime(tenantId);
  need(typeof id === "string" && /^[a-f0-9-]{36}$/.test(id) && (!actor || actor.tenantId === tenantId));
  const owner = await acquireMailOwnership(tenantId, id);
  need(owner, "BUSY");
  const lease = randomUUID();
  const where = { tenantId_id: { tenantId, id } };
  const authorized = async (tx: Tx, box: Box) => {
    const ctx = actor ? await access(tx, actor) : await syncContext(tx, tenantId, box.userId, id);
    permit(ctx, permission, id);
    if (permission !== "mail.manage") permit(ctx, "mail.read", id);
    return ctx;
  };
  try {
    const { box, ctx } = await db().$transaction(async (tx) => {
      await lock(tx, tenantId);
      const box = await tx.mailBox.findUnique({ where });
      need(box?.secret, "DISCONNECTED");
      const ctx = await authorized(tx, box);
      if (!actor)
        need(box.nextSync <= new Date() && !["paused", "authentication"].includes(box.health), "BUSY");
      need(!box.leaseUntil || box.leaseUntil <= new Date(), "BUSY");
      if (!disconnecting) {
        need(box.health !== "authentication", "AUTHENTICATION_FAILED");
        await slots(tx, ctx);
      }
      await tx.mailBox.update({ where, data: { lease, leaseUntil: until(100) } });
      return { box, ctx };
    });
    if(!disconnecting && oauthProvider(box.provider)){
      const raw=open(box,box.secret);
      const renewed=await (await import("./oauth")).renew(box.provider,raw);
      if(renewed!==raw){
        const secret=seal(box,renewed);
        await db().$transaction(async tx=>{
          await owner.check();
          await lock(tx,tenantId);
          await authorized(tx,box);
          const result=await tx.mailBox.updateMany({where:{tenantId,id,lease,secret:box.secret,leaseUntil:{gt:new Date()}},data:{secret}});
          need(result.count===1,"BUSY");
        });
        box.secret=secret;
      }
    }
    return await work({
      box,
      ctx,
      fence: async (tx) => {
        await owner.check();
        await lock(tx, tenantId);
        const current = await tx.mailBox.findFirst({
          where: { tenantId, id, lease, leaseUntil: { gt: new Date() } },
        });
        need(current && current.secret === box.secret, "BUSY");
        return authorized(tx, current);
      },
    });
  } catch (e) {
    if (displayError(e) === "AUTHENTICATION_FAILED") {
      await db().mailBox.updateMany({ where: { tenantId, id, lease }, data: { health: "authentication" } });
    }
    throw e;
  } finally {
    try {
      await db().mailBox.updateMany({
        where: { tenantId, id, lease },
        data: { lease: null, leaseUntil: null },
      });
    } finally {
      await owner.close();
    }
  }
}

export async function disconnect(actor: Actor, id: string) {
  return withBox(
    actor.tenantId,
    id,
    actor,
    "mail.manage",
    async ({ fence }) =>
      db().$transaction(async (tx) => {
        const ctx = await fence(tx),
          tenantId = actor.tenantId;
        await tx.mailBox.update({
          where: { tenantId_id: { tenantId, id } },
          data: { secret: null, health: "disconnected" },
        });
        await tx.mailLetter.deleteMany({ where: { tenantId, boxId: id, uid: { not: null } } });
        await tx.mailFolder.deleteMany({ where: { tenantId, boxId: id } });
        await audit(tx, ctx, id, "disconnect");
        return { disconnected: true };
      }),
    true,
  );
}

export function mailboxUsage(tx: Tx, tenantId: string) {
  return tx.mailBox.count({ where: { tenantId, secret: { not: null } } });
}
export function deliveryUsage(tx: Tx, tenantId: string, channel: "transactional" | "marketing") {
  return tx.mailDelivery.count({
    where: { tenantId, channel, submittedAt: { gte: until(-86400) }, attempts: { gt: 0 } },
  });
}
export function correspondenceUsage(tx: Tx, tenantId: string) {
  return tx.mailAction.count({ where: { tenantId, kind: "send", createdAt: { gte: until(-86400) } } });
}
