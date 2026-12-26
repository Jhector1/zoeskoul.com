import "server-only";
import {randomUUID} from "node:crypto";
import {readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import type { PrismaClient, Prisma } from "@zoeskoul/db";

export type QuickSupportActor = Readonly<{userId:string;reason:string;sessionHash?:string;targetId?:string}>;
type UserReader = Pick<PrismaClient,"user"> | Pick<Prisma.TransactionClient,"user">;

/** Off by default. Requires both an explicitly allowlisted platform account
 * and its current canonical admin role. Never changes the browser's identity. */
export async function isQuickSupportAdmin(client:UserReader,userId:string|null):Promise<boolean>{
  if(!userId || !(process.env.ZOEBUILD_SUPPORT_ADMIN_IDS??"").split(",").map(x=>x.trim()).includes(userId))return false;
  const user=await client.user.findUnique({where:{id:userId},select:{roles:true}});
  return Boolean(user?.roles.includes("admin"));
}
export async function assertQuickSupportActor(client:UserReader & Partial<Pick<Prisma.TransactionClient,"$queryRaw">>,actor:QuickSupportActor){
  if(actor.sessionHash){
    if(!client.$queryRaw||!actor.targetId)throw Error("SUPPORT_ACCESS_DENIED");
    const db=client as Pick<Prisma.TransactionClient,"$queryRaw">;
    if(await readGenerationAuthority(db,{userId:actor.targetId,sessionHash:actor.sessionHash})!=="active")throw Error("SUPPORT_ACCESS_DENIED");
    const rows=await db.$queryRaw<{actorId:string;reason:string;targetId:string}[]>`SELECT "actorId",reason,"targetId" FROM "ZoeBuildSupportSession" WHERE "sessionHash"=${actor.sessionHash} AND "revokedAt" IS NULL`;
    if(rows.length!==1||rows[0]?.actorId!==actor.userId||rows[0]?.targetId!==actor.targetId||rows[0]?.reason!==actor.reason)throw Error("SUPPORT_ACCESS_DENIED");
    return;
  }
  if(actor.reason.trim().length<8||actor.reason.length>160||!(await isQuickSupportAdmin(client,actor.userId)))throw Error("SUPPORT_ACCESS_DENIED");
}
/** Recheck delegated file writes in the owning transaction. Interactive and
 * durable callers must both supply the authenticated customer session. */
export async function assertProjectFileActor(tx:Prisma.TransactionClient,ownerId:string,actor:QuickSupportActor){
  if(!actor.sessionHash||actor.targetId!==ownerId)throw Error("SUPPORT_ACCESS_DENIED");
  await assertQuickSupportActor(tx,actor);
}
/** Explicit deployment policy, not a client-selectable funding source.
 * Existing operator-funded media remains the default until reviewed and enabled. */
export function customerFundedSupportMediaEnabled(env:Readonly<Record<string,string|undefined>>=process.env):boolean {
  return env.ZOEBUILD_SUPPORT_CUSTOMER_MEDIA_FUNDING==="1";
}
/** Called only after durable generation authority has authenticated the
 * exact session hash. Reconstruct the delegated actor, not a browser header. */
export async function readDurableSupportActor(client:UserReader & Pick<Prisma.TransactionClient,"$queryRaw">,userId:string,sessionHash:string):Promise<QuickSupportActor|undefined>{
  const rows=await client.$queryRaw<{actorId:string;reason:string;targetId:string}[]>`SELECT "actorId",reason,"targetId" FROM "ZoeBuildSupportSession" WHERE "sessionHash"=${sessionHash}`;
  if(rows.length===0)return undefined;
  if(rows.length!==1||rows[0]!.targetId!==userId||rows[0]!.actorId===userId)throw Error("SUPPORT_ACCESS_DENIED");
  const actor={userId:rows[0]!.actorId,reason:rows[0]!.reason,targetId:userId,sessionHash};
  await assertQuickSupportActor(client,actor);
  return actor;
}
/** Record the exact customer-funded media reservation in the existing support
 * journal, inside the same transaction as the wallet hold and job claim. */
export async function recordCustomerFundedSupportMedia(client:Pick<Prisma.TransactionClient,"$executeRaw">,actor:QuickSupportActor,input:{kind:"image"|"video";jobId:string;reservationId:string}){
  if(!actor.sessionHash||!actor.targetId||actor.targetId===actor.userId)throw Error("SUPPORT_ACCESS_DENIED");
  const action=`customer-credit media ${input.kind} job=${input.jobId} reservation=${input.reservationId}`;
  if(action.length>240)throw Error("SUPPORT_AUDIT_INVALID");
  const count=await client.$executeRaw`INSERT INTO "ZoeBuildSupportAudit" (id,"ticketHash","actorId","targetId",action) SELECT ${randomUUID()},"ticketHash","actorId","targetId",${action} FROM "ZoeBuildSupportSession" WHERE "sessionHash"=${actor.sessionHash} AND "actorId"=${actor.userId} AND "targetId"=${actor.targetId} AND reason=${actor.reason} AND "revokedAt" IS NULL AND "expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')`;
  if(count!==1)throw Error("SUPPORT_ACCESS_DENIED");
}
export function isQuickSupportEditablePath(path:string):boolean {
  // V1 only changes existing application presentation source, not build
  // controls, auth, server modules, environment or credentials.
  return /^src\/(?:(?:components|routes|layouts|styles|data)\/[A-Za-z0-9_$/.-]+\.(?:tsx|ts|css|scss|json|svg)|[A-Za-z0-9_-]+\.(?:css|scss))$/.test(path) &&
    !/(?:^|\/|\.)(?:server|functions|api|auth|secrets?|env|generated|routetree|password|credentials?)(?:[./_-]|$)/i.test(path) &&
    !path.split("/").some(x=>x===".."||x===".");
}
