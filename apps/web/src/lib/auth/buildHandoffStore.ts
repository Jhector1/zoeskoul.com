import {accountsExchangeRequested} from "@zoeskoul/app-config/accounts";
import {browserActive} from "@zoeskoul/platform-server/auth/browserAuthority";
import type {AccountsSessionProof} from "@zoeskoul/platform-auth";
import "server-only";

import { prisma } from "@/lib/prisma";
import {ensureGenerationAuthorityEpoch,registerGenerationAuthority,readGenerationAuthority,revokeGenerationSessionAuthority} from "@zoeskoul/db/zoe-generation-authority";
import { resolveRoleCapabilities } from "@/lib/access/roleCapabilities";
import { appOnboardingProfileSelect, projectAppOnboarding } from "@/lib/access/appOnboardingProjection";
import { getBuildHandoffRedisReady } from "./buildHandoffRedis";
import type { AppSessionResponse } from "@zoeskoul/api-contracts";
import {
  BUILD_SESSION_SECONDS, HANDOFF_TICKET_SECONDS, constantTimeEqual,
  isOpaque, isSha256, randomOpaque, sha256,
} from "./buildHandoffProtocol";

import {TICKET_PREFIX,SESSION_PREFIX,USER_PREFIX,EPOCH_PREFIX} from "@zoeskoul/platform-server/auth/buildHandoffKeys";
import {revokeAccountSessions} from "@zoeskoul/platform-server/auth/revokeAccountSessions";

export const EMPTY_BUILD_SESSION: AppSessionResponse = {
  authenticated: false, user: null, roles: [], capabilities: [], onboarding: null,
};

export async function issueBuildHandoff(args: {
  userId: string; state: string; expectedGenerationEpoch?:string; proof?:AccountsSessionProof; logoutBinding?:string;
}): Promise<string> {
  if (!isSha256(args.state) || !args.userId.trim()) throw new Error("Invalid handoff request");
  const redis = await getBuildHandoffRedisReady();
  // Bound authenticated ticket creation; never issue unbounded login challenges.
  const count = await redis.incr(USER_PREFIX + args.userId + ":issue-rate");
  await redis.expire(USER_PREFIX + args.userId + ":issue-rate", 60);
  if (count > 30) throw new Error("Too many handoff attempts");
  const generationEpoch=await ensureGenerationAuthorityEpoch(prisma,args.userId);
  if(generationEpoch===null || (args.expectedGenerationEpoch!==undefined && generationEpoch!==args.expectedGenerationEpoch))throw Error("Handoff account unavailable");
  const ticket = randomOpaque();
  const saved = await redis.set(
    TICKET_PREFIX + sha256(ticket),
    JSON.stringify({ userId: args.userId, state: args.state, generationEpoch, proof: args.proof, logoutBinding: args.logoutBinding,
      epoch: (await redis.get(EPOCH_PREFIX + args.userId)) ?? "0" }),
    "EX", HANDOFF_TICKET_SECONDS, "NX",
  );
  if (saved !== "OK") throw new Error("Handoff ticket allocation failed");
  return ticket;
}

export async function exchangeBuildHandoff(args: {
  ticket: string; state: string; sessionHash: string;
}): Promise<boolean> {
  if (!isOpaque(args.ticket) || !isSha256(args.state) || !isSha256(args.sessionHash)) return false;
  const redis = await getBuildHandoffRedisReady();
  // GETDEL atomically consumes the ticket, including for invalid exchange attempts.
  const raw = await redis.getdel(TICKET_PREFIX + sha256(args.ticket));
  if (!raw) return false;
  let record: { userId: string; state: string; epoch: string; generationEpoch:string; proof?:AccountsSessionProof; logoutBinding?:string };
  try { record = JSON.parse(raw) as { userId: string; state: string; epoch: string; generationEpoch:string; proof?:AccountsSessionProof; logoutBinding?:string }; }
  catch { return false; }
  if (!record.userId || !constantTimeEqual(record.state, args.state) ||
      record.epoch !== ((await redis.get(EPOCH_PREFIX + record.userId)) ?? "0")) return false;
  const account = await prisma.user.findUnique({ where: { id: record.userId }, select: { id: true } });
  if (!account) return false;
  // Create durable authority before making a browser session visible. A
  // failed or racing exchange never makes a previously revoked hash live.
  if(!await registerGenerationAuthority(prisma,{userId:account.id,sessionHash:args.sessionHash,epoch:record.generationEpoch}))return false;
  const sessionKey = SESSION_PREFIX + args.sessionHash;
  let sessionCreated=false;
  try {
    if (accountsExchangeRequested() && (!record.proof || record.proof.epoch !== record.generationEpoch ||
      !await browserActive(account.id, record.proof, args.sessionHash))) {
      await revokeGenerationSessionAuthority(prisma,args.sessionHash);
      return false;
    }
    const result = await redis.set(sessionKey, JSON.stringify({ userId: account.id, epoch: record.epoch, proof: record.proof, logoutBinding: record.logoutBinding }),
      "EX", BUILD_SESSION_SECONDS, "NX");
    if(result!=="OK"){await revokeGenerationSessionAuthority(prisma,args.sessionHash);return false;}
    sessionCreated=true;
    // Redis remains the short-lived browser session and index.
    await redis.sadd(USER_PREFIX + account.id, args.sessionHash);
    await redis.expire(USER_PREFIX + account.id, BUILD_SESSION_SECONDS + 60);
  } catch (error) {
    await revokeGenerationSessionAuthority(prisma,args.sessionHash);
    if(sessionCreated)await redis.del(sessionKey);
    throw error;
  }
  return true;
}

export async function readBuildHandoffSession(sessionHash: string): Promise<AppSessionResponse> {
  if (!isSha256(sessionHash)) return EMPTY_BUILD_SESSION;
  const redis = await getBuildHandoffRedisReady();
  const raw = await redis.get(SESSION_PREFIX + sessionHash);
  if (!raw) return EMPTY_BUILD_SESSION;
  let record: { userId: string; epoch: string; proof?:AccountsSessionProof };
  try { record = JSON.parse(raw) as { userId: string; epoch: string }; }
  catch { return EMPTY_BUILD_SESSION; }
  if (!record.userId || record.epoch !== ((await redis.get(EPOCH_PREFIX + record.userId)) ?? "0")) {
    await redis.del(SESSION_PREFIX + sessionHash);
    return EMPTY_BUILD_SESSION;
  }
  if (accountsExchangeRequested() && !await browserActive(record.userId, record.proof)) return EMPTY_BUILD_SESSION;
  // Old pre-cutover sessions require a new handoff; no automatic enrollment
  // from a Redis record that has no durable revocation provenance.
  if(await readGenerationAuthority(prisma,{userId:record.userId,sessionHash})!=="active")return EMPTY_BUILD_SESSION;
  const user = await prisma.user.findUnique({
    where: { id: record.userId },
    select: { id: true, email: true, name: true, image: true, roles: true,
      onboardingProfile: { select: appOnboardingProfileSelect },
    },
  });
  if (!user) {
    await redis.del(SESSION_PREFIX + sessionHash);
    return EMPTY_BUILD_SESSION;
  }
  const access = resolveRoleCapabilities(user.roles);
  return {
    authenticated: true,
    user: { id: user.id, email: user.email, name: user.name, image: user.image },
    roles: access.appRoles,
    capabilities: access.capabilities,
    onboarding: projectAppOnboarding(user.onboardingProfile),
  };
}

export async function revokeBuildHandoffSession(sessionHash: string): Promise<void> {
  if (!isSha256(sessionHash)) return;
  await revokeGenerationSessionAuthority(prisma,sessionHash);
  const redis = await getBuildHandoffRedisReady();
  const raw = await redis.get(SESSION_PREFIX + sessionHash);
  await redis.del(SESSION_PREFIX + sessionHash);
  if (raw) {
    try {
      const session = JSON.parse(raw) as { userId: string };
      if (session.userId) await redis.srem(USER_PREFIX + session.userId, sessionHash);
    } catch { /* Invalid sessions are already deleted. */ }
  }
}

export async function revokeUserBuildSessions(userId: string): Promise<void> {
  return revokeAccountSessions(prisma,userId,getBuildHandoffRedisReady);
}

/** Extend an existing, already-authorized session without issuing a new login.
 * Redis Lua renews the lease and its logout-revocation index atomically, after
 * checking the epoch and session membership. It never recreates an expired key.
 */
export async function renewBuildHandoffSession(sessionHash: string): Promise<AppSessionResponse> {
  if (!isSha256(sessionHash)) return EMPTY_BUILD_SESSION;
  const session = await readBuildHandoffSession(sessionHash);
  if (!session.authenticated || !session.user?.id) return EMPTY_BUILD_SESSION;
  const redis = await getBuildHandoffRedisReady();
  const userId = session.user.id;
  const renewed = await redis.eval(
    `local raw = redis.call('GET', KEYS[1])
     if not raw then return 0 end
     local ok, record = pcall(cjson.decode, raw)
     if not ok or type(record) ~= 'table' or record.userId ~= ARGV[2] then return 0 end
     local epoch = redis.call('GET', KEYS[3]) or '0'
     if record.epoch ~= epoch then return 0 end
     if redis.call('SISMEMBER', KEYS[2], ARGV[1]) ~= 1 then return 0 end
     if redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3])) ~= 1 then return 0 end
     if redis.call('EXPIRE', KEYS[2], tonumber(ARGV[3]) + 60) ~= 1 then return 0 end
     return 1`,
    3,
    SESSION_PREFIX + sessionHash,
    USER_PREFIX + userId,
    EPOCH_PREFIX + userId,
    sessionHash, userId, BUILD_SESSION_SECONDS,
  );
  if (renewed !== 1) return EMPTY_BUILD_SESSION;
  // A concurrent logout may have happened immediately after the Lua script;
  // the authority must still validate identity/epoch before reporting success.
  return readBuildHandoffSession(sessionHash);
}

// Use the immutable epoch registered for THIS session, never a new lookup
// of the account's current epoch after validating a potentially old cookie.
export async function builderLogoutAuthority(sessionHash: string) {
  const session = await readBuildHandoffSession(sessionHash);
  if (!session.authenticated || !session.user?.id) return null;
  const redis = await getBuildHandoffRedisReady();
  const raw = await redis.get(SESSION_PREFIX + sessionHash);
  if (!raw) return null;
  const record = JSON.parse(raw);
  const row = await prisma.zoeBuildGenerationSessionAuthority.findUnique({
    where: {sessionHash}, select: {userId: true, epoch: true, revokedAt: true},
  });
  if (!row || row.revokedAt || row.userId !== session.user.id || record.userId !== row.userId) return null;
  if (record.logoutBinding !== undefined && !isSha256(record.logoutBinding)) return null;
  return {userId: row.userId, epoch: row.epoch, proof:record.proof, binding: record.logoutBinding as string | undefined};
}
