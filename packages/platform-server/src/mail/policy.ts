import type { Prisma } from "@zoeskoul/db";
import { hasPermission, type Principal, type Rights } from "../access/business";
import { validateAccountsSessionProof } from "../auth/accountsSessionProof";
import { evaluateResourceGrowth } from "../billing/resourceCapacityPolicy";
import type { MailLimits } from "./contracts";

export const resourcesV1 = {
  contacts: "mail_v1_contacts",
  subscribers: "mail_v1_subscribers",
  audiences: "mail_v1_audiences",
  mailboxes: "mail_v1_mailboxes",
  syncMessages: "mail_v1_sync_messages",
  historyMessages: "mail_v1_history_messages",
  attachmentBytes: "mail_v1_attachment_bytes",
  storageBytes: "mail_v1_storage_bytes",
  businessSends: "mail_v1_business_sends",
  transactionalSends: "mail_v1_transactional_sends",
  marketingSends: "mail_v1_marketing_sends",
  campaignConcurrency: "mail_v1_campaign_concurrency",
  automations: "mail_v1_automations",
  providerConnections: "mail_v1_provider_connections",
} as const satisfies Record<string,Prisma.PlatformResourceAccountCreateInput["resource"]>;
export type Limit = keyof typeof resourcesV1;
export type Context = { businessId:string; userId:string; rights:Rights; limits:MailLimits };
export function allowance(ctx:Context,key:Limit) {
  const n=ctx.limits[key];
  if(typeof n!=="bigint" || n<=0n || n>BigInt(Number.MAX_SAFE_INTEGER)) throw Error("MAIL_POLICY_UNAVAILABLE");
  return Number(n);
}
export function growth(ctx:Context,key:Limit,used:number,delta:number) {
  const included=BigInt(allowance(ctx,key));
  if(!evaluateResourceGrowth({included,used:BigInt(used),reserved:0n,purchased:0n},BigInt(delta)).allowed)
    throw Error("MAIL_CAPACITY_REACHED");
}
export function permit(ctx:Context, permission:string, mailbox?:string) {
  if(!hasPermission(ctx.rights,mailbox?"mailbox":"workspace",mailbox??ctx.businessId,permission))
    throw Error("MAIL_DENIED");
}
type Row={epoch:string;rights:Rights;limits:Record<string,string>};
export async function businessContext(tx:Prisma.TransactionClient,businessId:string,principal:Principal) {
  const row=await project(tx,businessId,principal.userId);
  if(!await validateAccountsSessionProof(principal.userId,principal.authority,async()=>row.epoch))
    throw Error("MAIL_SESSION_EXPIRED");
  return context(businessId,principal.userId,row);
}
async function project(tx:Prisma.TransactionClient,businessId:string,userId:string) {
  const [row]=await tx.$queryRaw<Row[]>`SELECT epoch::text, rights, limits FROM public.mail_context(${businessId},${userId})`;
  if(!row) throw Error("MAIL_DENIED");
  return row;
}
function context(businessId:string,userId:string,row:Row):Context {
  const limits:Partial<Record<Limit,bigint>>={};
  for(const key of Object.keys(resourcesV1) as Limit[]){
    const value=row.limits[resourcesV1[key]];
    if(value && /^\d+$/.test(value)) limits[key]=BigInt(value);
  }
  const ctx={businessId,userId,rights:row.rights,limits};
  if(process.env.NODE_ENV==="production" && process.env.ZOEMAIL_PRODUCTION_ENABLED==="1") {
    if(process.env.ZOEMAIL_RETENTION_ONLY==="1" || businessId!==process.env.ZOEMAIL_BUSINESS)throw Error("MAIL_DENIED");
    allowance(ctx,"storageBytes");
    allowance(ctx,"mailboxes");
    permit(ctx,"mail.open");
  }
  return ctx;
}
// Only the durable worker may use the originating principal without a browser.
export async function syncContext(tx:Prisma.TransactionClient,businessId:string,userId:string,mailbox:string) {
  const ctx=context(businessId,userId,await project(tx,businessId,userId));
  permit(ctx,"mail.sync",mailbox);
  return ctx;
}

export async function mailLock(tx:Prisma.TransactionClient,tenantId:string){
 await tx.$executeRaw`SELECT pg_advisory_xact_lock(21001, hashtext(${tenantId}))`;
}
// Never accept the user ID directly from an application payload. Project it from a
// persisted authorization, checked against tenant, resource and current owner.
export async function projectAuthority(tx:Prisma.TransactionClient,businessId:string,projectId:string,userId:string){
 const [ok]=await tx.$queryRaw<{allowed:boolean}[]>`SELECT public.mail_owner_epoch(${businessId},${projectId},${userId}) IS NOT NULL
 AND public.mail_bound_project(${businessId},${projectId}) AS allowed`;
 if(!ok?.allowed)throw Error("MAIL_DENIED");
 return context(businessId,userId,await project(tx,businessId,userId));
}
