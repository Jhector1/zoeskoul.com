import "server-only";
import {randomUUID} from "node:crypto";
import {prisma} from "@/lib/prisma";
import {ensureGenerationAuthorityEpoch,readGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {readZoeBuildOperationalConfiguration} from "@zoeskoul/platform-server/billing/platformOperationalPolicy";
import {appOnboardingProfileSelect,projectAppOnboarding} from "@/lib/access/appOnboardingProjection";
import {randomOpaque,sha256,isOpaque,isSha256} from "./buildHandoffProtocol";
import type {AppSessionResponse} from "@zoeskoul/api-contracts";
import type {Prisma} from "@zoeskoul/db";

/** Backward-compatible exported default (seconds). The authoritative value is
 * now read from the versioned `builder_operational` policy (default 120 minutes). */
export const SUPPORT_TTL_SECONDS=120*60;

async function readSupportSessionDurationMinutes():Promise<number>{
  try{return (await readZoeBuildOperationalConfiguration(prisma)).supportSessionDurationMinutes;}
  catch{return SUPPORT_TTL_SECONDS/60;}
}
async function readSupportSessionExtensionMinutes():Promise<number>{
  try{return (await readZoeBuildOperationalConfiguration(prisma)).supportSessionExtensionMinutes;}
  catch{return SUPPORT_TTL_SECONDS/60;}
}
type Row={ticketHash:string;actorId:string;targetId:string;actorEpoch:string;targetEpoch:string;reason:string;expiresAt:Date};
type AuditClient=Pick<Prisma.TransactionClient,"$executeRaw">;
async function audit(client:AuditClient,row:Pick<Row,"ticketHash"|"actorId"|"targetId">,action:string){
  await client.$executeRaw`INSERT INTO "ZoeBuildSupportAudit" (id,"ticketHash","actorId","targetId",action) VALUES (${randomUUID()},${row.ticketHash},${row.actorId},${row.targetId},${action.slice(0,240)})`;
}
export async function issueSupportTicket(actorId:string,targetId:string,reason:string){
  if(actorId===targetId||reason.trim().length<8||reason.length>160)throw Error("SUPPORT_INVALID");
  const [actor,target]=await Promise.all([prisma.user.findUnique({where:{id:actorId},select:{roles:true}}),prisma.user.findUnique({where:{id:targetId},select:{roles:true}})]);
  if(!actor?.roles.includes("admin")||!target||target.roles.includes("admin"))throw Error("SUPPORT_FORBIDDEN");
  const [actorEpoch,targetEpoch]=await Promise.all([ensureGenerationAuthorityEpoch(prisma,actorId),ensureGenerationAuthorityEpoch(prisma,targetId)]);
  if(!actorEpoch||!targetEpoch)throw Error("SUPPORT_FORBIDDEN");
  const ticket=randomOpaque(),ticketHash=sha256(ticket);
  await prisma.$transaction(async tx=>{
    await tx.$executeRaw`INSERT INTO "ZoeBuildSupportSession" ("ticketHash","actorId","targetId","actorEpoch","targetEpoch",reason,"expiresAt") VALUES (${ticketHash},${actorId},${targetId},${actorEpoch}::uuid,${targetEpoch}::uuid,${reason.trim()},(clock_timestamp() AT TIME ZONE 'UTC')+interval '60 seconds')`;
    await audit(tx,{ticketHash,actorId,targetId},"ticket-issued");
  });
  return ticket;
}
export async function exchangeSupportTicket(ticket:unknown,sessionHash:unknown){
  if(process.env.ZOEBUILD_ADMIN_SUPPORT_ENABLED!=="1"||!isOpaque(ticket)||!isSha256(sessionHash))return false;
  const minutes=await readSupportSessionDurationMinutes();
  return prisma.$transaction(async tx=>{
    const rows=await tx.$queryRaw<Row[]>`UPDATE "ZoeBuildSupportSession" s SET "sessionHash"=${sessionHash},"expiresAt"=(clock_timestamp() AT TIME ZONE 'UTC')+(${minutes} * interval '1 minute')
      FROM "User" actor,"User" target,"ZoeBuildGenerationAccountAuthority" ae,"ZoeBuildGenerationAccountAuthority" te
      WHERE s."ticketHash"=${sha256(ticket)} AND s."sessionHash" IS NULL AND s."revokedAt" IS NULL AND s."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')
      AND actor.id=s."actorId" AND target.id=s."targetId" AND 'admin'::"UserRole"=ANY(actor.roles) AND NOT ('admin'::"UserRole"=ANY(target.roles))
      AND ae."userId"=s."actorId" AND te."userId"=s."targetId" AND ae.epoch=s."actorEpoch" AND te.epoch=s."targetEpoch"
      RETURNING s.*`;
    const row=rows[0];if(rows.length!==1||!row)return false;
    const created=await tx.$executeRaw`INSERT INTO "ZoeBuildGenerationSessionAuthority" ("sessionHash","userId",epoch) VALUES (${sessionHash},${row.targetId},${row.targetEpoch}::uuid) ON CONFLICT ("sessionHash") DO NOTHING`;
    if(created!==1)throw Error("SUPPORT_HASH_COLLISION");
    await audit(tx,row,"entered");return true;
  },{isolationLevel:"Serializable"});
}
export async function readSupportSession(sessionHash:unknown,action:unknown){
  if(process.env.ZOEBUILD_ADMIN_SUPPORT_ENABLED!=="1"||!isSha256(sessionHash)||typeof action!=="string"||!action||action.length>240)return null;
  const rows=await prisma.$queryRaw<Row[]>`SELECT * FROM "ZoeBuildSupportSession" WHERE "sessionHash"=${sessionHash} AND "revokedAt" IS NULL AND "expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')`;
  const row=rows[0];if(rows.length!==1||!row||await readGenerationAuthority(prisma,{userId:row.targetId,sessionHash})!=="active")return null;
  const user=await prisma.user.findUnique({where:{id:row.targetId},select:{id:true,name:true,email:true,image:true,onboardingProfile:{select:appOnboardingProfileSelect}}});
  if(!user)return null;
  await audit(prisma,row,action);
  const session:AppSessionResponse={authenticated:true,user:{id:user.id,name:user.name,email:user.email,image:user.image},roles:[],capabilities:[],onboarding:projectAppOnboarding(user.onboardingProfile)};
  return {session,actorId:row.actorId,targetId:row.targetId,reason:row.reason,expiresAt:row.expiresAt.toISOString()};
}
/** Explicit audited support-session extension. Server-side revalidation of the
 * administrator role and the still-active session; no arbitrary cumulative
 * duration restriction — an authorized administrator may extend repeatedly. */
export async function extendSupportSession(sessionHash:unknown){
  if(process.env.ZOEBUILD_ADMIN_SUPPORT_ENABLED!=="1"||!isSha256(sessionHash))return false;
  const minutes=await readSupportSessionExtensionMinutes();
  return prisma.$transaction(async tx=>{
    const rows=await tx.$queryRaw<Row[]>`UPDATE "ZoeBuildSupportSession" s SET "expiresAt"=GREATEST("expiresAt",(clock_timestamp() AT TIME ZONE 'UTC'))+(${minutes} * interval '1 minute')
      FROM "User" actor
      WHERE s."sessionHash"=${sessionHash} AND s."revokedAt" IS NULL AND s."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC')
      AND actor.id=s."actorId" AND 'admin'::"UserRole"=ANY(actor.roles)
      RETURNING s.*`;
    if(rows.length!==1||!rows[0])return false;
    await audit(tx,rows[0],"extended:"+minutes+"m");
    return true;
  },{isolationLevel:"Serializable"});
}
export async function revokeSupportSession(sessionHash:unknown){
  if(!isSha256(sessionHash))return;
  await prisma.$transaction(async tx=>{
    const rows=await tx.$queryRaw<Row[]>`UPDATE "ZoeBuildSupportSession" SET "revokedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE "sessionHash"=${sessionHash} AND "revokedAt" IS NULL RETURNING *`;
    if(!rows.length)return;
    await tx.$executeRaw`UPDATE "ZoeBuildGenerationSessionAuthority" SET "revokedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE "sessionHash"=${sessionHash} AND "revokedAt" IS NULL`;
    await audit(tx,rows[0]!,"exited");
  });
}
