import "server-only";
import {revokeUserGenerationAuthority} from "@zoeskoul/db/zoe-generation-authority";
import {BUILD_SESSION_SECONDS,HANDOFF_TICKET_SECONDS,EPOCH_PREFIX,SESSION_PREFIX,USER_PREFIX} from "./buildHandoffKeys";
import type {getBuildHandoffRedisReady} from "./handoffRedis";

/** Existing account-wide Builder revocation, shared by both login hosts.
 * The durable epoch is revoked FIRST. An unavailable Redis cannot restore a
 * previously authorized Builder or central JWT; callers report failure. */
export async function revokeAccountSessions(client:Parameters<typeof revokeUserGenerationAuthority>[0],userId:string,getRedis:typeof getBuildHandoffRedisReady):Promise<void>{
  if(!userId)return;
  await revokeUserGenerationAuthority(client,userId);
  const redis=await getRedis();
  await redis.incr(EPOCH_PREFIX+userId);
  await redis.expire(EPOCH_PREFIX+userId,BUILD_SESSION_SECONDS+HANDOFF_TICKET_SECONDS+120);
  const members=await redis.smembers(USER_PREFIX+userId);
  if(members.length)await redis.del(...members.map(member=>SESSION_PREFIX+member));
  await redis.del(USER_PREFIX+userId);
}
