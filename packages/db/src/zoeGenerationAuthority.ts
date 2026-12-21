import {randomUUID} from "node:crypto";
import type {PrismaClient} from "@prisma/client";

export type GenerationAuthorityState="active"|"revoked"|"missing";
const hashPattern=/^[a-f0-9]{64}$/;
const validUser=(id:string)=>typeof id==="string"&&id.trim()===id&&id.length>0&&id.length<=160;
const validEpoch=(epoch:unknown):epoch is string=>typeof epoch==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(epoch);

/** Authenticated handoff issuance ensures a durable random account epoch.
 * A missing row is never interpreted as an old/default valid epoch. */
export async function ensureGenerationAuthorityEpoch(client:PrismaClient,userId:string):Promise<string|null>{
  if(!validUser(userId))return null;
  const rows=await client.$queryRaw<{epoch:string}[]>`INSERT INTO "ZoeBuildGenerationAccountAuthority" ("userId",epoch) SELECT id,${randomUUID()}::uuid FROM "User" WHERE id=${userId} ON CONFLICT ("userId") DO UPDATE SET "userId"=EXCLUDED."userId" RETURNING epoch::text AS epoch`;
  if(rows.length===0)return null;
  if(rows.length!==1||!validEpoch(rows[0]?.epoch))throw Error("GENERATION_AUTHORITY_INVALID");
  return rows[0]!.epoch;
}

/** Called only during authenticated, one-use handoff redemption. The same
 * authority row lock serializes ticket redemption against account revocation.
 * A previously used or revoked session hash can never be registered again. */
export async function registerGenerationAuthority(client:PrismaClient,input:{userId:string;sessionHash:string;epoch:string}):Promise<boolean>{
  if(!validUser(input.userId)||!hashPattern.test(input.sessionHash)||!validEpoch(input.epoch))return false;
  return client.$transaction(async tx=>{
    const rows=await tx.$queryRaw<{epoch:string}[]>`SELECT epoch::text AS epoch FROM "ZoeBuildGenerationAccountAuthority" WHERE "userId"=${input.userId} FOR UPDATE`;
    if(rows.length!==1||rows[0]?.epoch!==input.epoch)return false;
    const inserted=await tx.$executeRaw`INSERT INTO "ZoeBuildGenerationSessionAuthority" ("sessionHash","userId",epoch) VALUES (${input.sessionHash},${input.userId},${input.epoch}::uuid) ON CONFLICT ("sessionHash") DO NOTHING`;
    return inserted===1;
  },{isolationLevel:"ReadCommitted"});
}

/** A grant is still separately encrypted and scoped to its exact project,
 * execution, operation, revision and funding. This record only proves that
 * the authenticated originating identity has not been explicitly revoked.
 * Natural browser-session expiry does not affect it. */
export async function readGenerationAuthority(client:Pick<PrismaClient,"$queryRaw">,input:{userId:string;sessionHash:string}):Promise<GenerationAuthorityState>{
  if(!validUser(input.userId)||!hashPattern.test(input.sessionHash))return "revoked";
  const rows=await client.$queryRaw<{userId:string;active:boolean}[]>`SELECT a."userId", (a."revokedAt" IS NULL AND a.epoch=e.epoch AND (s."ticketHash" IS NULL OR (s."revokedAt" IS NULL AND s."expiresAt">(clock_timestamp() AT TIME ZONE 'UTC') AND s."targetId"=a."userId" AND s."targetEpoch"=e.epoch AND s."actorEpoch"=ae.epoch AND 'admin'::"UserRole"=ANY(actor.roles) AND NOT ('admin'::"UserRole"=ANY(target.roles))))) AS active FROM "ZoeBuildGenerationSessionAuthority" a JOIN "ZoeBuildGenerationAccountAuthority" e ON e."userId"=a."userId" LEFT JOIN "ZoeBuildSupportSession" s ON s."sessionHash"=a."sessionHash" LEFT JOIN "ZoeBuildGenerationAccountAuthority" ae ON ae."userId"=s."actorId" LEFT JOIN "User" actor ON actor.id=s."actorId" LEFT JOIN "User" target ON target.id=s."targetId" WHERE a."sessionHash"=${input.sessionHash}`;
  if(rows.length===0)return "missing";
  if(rows.length!==1||rows[0]?.userId!==input.userId||rows[0]?.active!==true)return "revoked";
  return "active";
}

/** Explicit session revocation is durable even if the Redis session expired. */
export async function revokeGenerationSessionAuthority(client:PrismaClient,sessionHash:string):Promise<void>{
  if(!hashPattern.test(sessionHash))return;
  await client.$executeRaw`UPDATE "ZoeBuildGenerationSessionAuthority" SET "revokedAt"=clock_timestamp() AT TIME ZONE 'UTC' WHERE "sessionHash"=${sessionHash} AND "revokedAt" IS NULL`;
}

/** Invalidate all existing and in-flight pre-revocation tickets/grants.
 * A fresh random epoch never expires or resets to an old value on login. */
export async function revokeUserGenerationAuthority(client:PrismaClient,userId:string):Promise<void>{
  if(!validUser(userId))return;
  await client.$executeRaw`INSERT INTO "ZoeBuildGenerationAccountAuthority" ("userId",epoch) SELECT id,${randomUUID()}::uuid FROM "User" WHERE id=${userId} ON CONFLICT ("userId") DO UPDATE SET epoch=EXCLUDED.epoch`;
}
