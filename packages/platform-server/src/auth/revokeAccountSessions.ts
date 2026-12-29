import "server-only";
import {randomUUID} from "node:crypto";
import {revokeUserGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {BUILD_SESSION_SECONDS,HANDOFF_TICKET_SECONDS,EPOCH_PREFIX,SESSION_PREFIX,USER_PREFIX} from "./buildHandoffKeys";
import type {getBuildHandoffRedisReady} from "./handoffRedis";

/** Existing account-wide Builder revocation, shared by both login hosts.
 * The durable epoch is revoked FIRST. An unavailable Redis cannot restore a
 * previously authorized Builder or central JWT; callers report failure. */
type Client = Parameters<typeof revokeUserGenerationAuthority>[0];
type GetRedis = typeof getBuildHandoffRedisReady;
export function revokeAccountSessions(client:Client,userId:string,getRedis:GetRedis):Promise<void>;
export function revokeAccountSessions(client:Client,userId:string,getRedis:GetRedis,expectedEpoch:string):Promise<boolean>;
export async function revokeAccountSessions(client:Client,userId:string,getRedis:GetRedis,expectedEpoch?:string):Promise<void|boolean>{
  if (expectedEpoch !== undefined) {
    if (!userId || !expectedEpoch) return false;
    // Compare and rotate in ONE statement. A prior active-session read
    // alone cannot protect a new login racing a delayed logout.
    const result = await client.zoeBuildGenerationAccountAuthority.updateMany({
      where: {userId, epoch: expectedEpoch}, data: {epoch: randomUUID()},
    });
    if (result.count !== 1) return false;

    // Handoff registration and reads already enforce the durable epoch.
    // A blind Redis INCR or DEL of the whole index here could log out a
    // concurrent fresh login. Only remove immutable old session hashes.
    const redis = await getRedis();
    const index = USER_PREFIX + userId;
    const members = await redis.smembers(index);
    if (members.length) {
      const old = await client.zoeBuildGenerationSessionAuthority.findMany({
        where: {userId, epoch: expectedEpoch, sessionHash: {in: members}},
        select: {sessionHash: true},
      });
      if (old.length) {
        await redis.del(...old.map(row => SESSION_PREFIX + row.sessionHash));
        await redis.srem(index, ...old.map(row => row.sessionHash));
      }
    }
    return true;
  }
  // Legacy Web sessions predate durable epoch claims.
  if(!userId)return;
  await revokeUserGenerationAuthority(client,userId);
  const redis=await getRedis();
  await redis.incr(EPOCH_PREFIX+userId);
  await redis.expire(EPOCH_PREFIX+userId,BUILD_SESSION_SECONDS+HANDOFF_TICKET_SECONDS+120);
  const members=await redis.smembers(USER_PREFIX+userId);
  if(members.length)await redis.del(...members.map(member=>SESSION_PREFIX+member));
  await redis.del(USER_PREFIX+userId);
}
