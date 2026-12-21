import "server-only";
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
export function isQuickSupportEditablePath(path:string):boolean {
  // V1 only changes existing application presentation source, not build
  // controls, auth, server modules, environment or credentials.
  return /^src\/(?:(?:components|routes|layouts|styles|data)\/[A-Za-z0-9_$/.-]+\.(?:tsx|ts|css|scss|json|svg)|[A-Za-z0-9_-]+\.(?:css|scss))$/.test(path) &&
    !/(?:^|\/|\.)(?:server|functions|api|auth|secrets?|env|generated|routetree|password|credentials?)(?:[./_-]|$)/i.test(path) &&
    !path.split("/").some(x=>x===".."||x===".");
}
