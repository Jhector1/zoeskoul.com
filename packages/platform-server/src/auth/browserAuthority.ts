import "server-only";
import { randomBytes } from "node:crypto";
import { prisma } from "../prisma";
import { getBuildHandoffRedisReady } from "./handoffRedis";
import { activeAccountsSessionProof } from "./accountsSessionProof";

const valid = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
function key(id: string) {
  if (!valid(id)) throw Error("INVALID_BROWSER_AUTHORITY");
  return "zoeskoul:accounts-browser:v1:" + id;
}

// Only Accounts creates this lease. A missing, evicted or expired binding can
// never be recreated by replaying a product JWT or a Builder session hash.
export async function newBrowserLogin(userId: string, epoch: string, expiresAt: number) {
  const redis = await getBuildHandoffRedisReady();
  const browser = randomBytes(32).toString("hex");
  const saved = await redis.set(
    key(browser),
    JSON.stringify([userId, epoch, expiresAt]),
    "PXAT",
    expiresAt,
    "NX",
  );
  if (saved !== "OK") throw Error("BROWSER_LEASE_FAILED");
  return { browser, epoch, expiresAt };
}

export async function browserActive(userId: string, value: unknown, sessionHash?: string) {
  const proof = activeAccountsSessionProof(value);
  if (!proof?.browser) return false;
  const lease = key(proof.browser);
  const expected = JSON.stringify([userId, proof.epoch, proof.expiresAt]);
  const redis = await getBuildHandoffRedisReady();
  if (!sessionHash) return (await redis.get(lease)) === expected;
  if (!valid(sessionHash)) return false;
  // Registration and logout serialize in Redis. The durable session already
  // exists at registration. A late redemption fails and revokes its own row.
  return (
    (await redis.eval(
      `
    if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
    redis.call('SADD', KEYS[2], ARGV[2])
    redis.call('PEXPIREAT', KEYS[2], ARGV[3])
    return 1`,
      2,
      lease,
      lease + ":sessions",
      expected,
      sessionHash,
      proof.expiresAt,
    )) === 1
  );
}

export type BrowserSessionRevoker = (userId: string, epoch: string, hashes: string[]) => Promise<void>;
async function revokeSessions(userId: string, epoch: string, hashes: string[]) {
  await prisma.zoeBuildGenerationSessionAuthority.updateMany({
    where: { userId, epoch, sessionHash: { in: hashes }, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function endBrowserLogin(userId: string, value: unknown, revoke: BrowserSessionRevoker = revokeSessions) {
  const proof = activeAccountsSessionProof(value);
  if (!proof?.browser) return false;
  const lease = key(proof.browser);
  const redis = await getBuildHandoffRedisReady();
  const hashes = await redis.eval(
    `
    if redis.call('GET', KEYS[1]) ~= ARGV[1] then return nil end
    redis.call('DEL', KEYS[1])
    local sessions = redis.call('SMEMBERS', KEYS[2])
    return sessions`,
    2,
    lease,
    lease + ":sessions",
    JSON.stringify([userId, proof.epoch, proof.expiresAt]),
  );
  if (!Array.isArray(hashes) || !hashes.every(valid)) return false;
  if (hashes.length) {
    // Keep the index (with its existing expiry) if durable revocation fails.
    // A failed persistence call must never produce a logout continuation.
    await revoke(userId, proof.epoch, hashes);
    try { await redis.del(lease + ":sessions"); }
    catch { /* Already revoked durably; the index expires with the proof. */ }
  }
  return true;
}
