import "server-only";
import type { Prisma } from "@zoeskoul/db";
import type { QuickSupportActor } from "./quickSupport";

type BuildActorAccess = Readonly<{userId:string|null;supportActor?:Pick<QuickSupportActor,"userId">}>;

/** Use only an authenticated access snapshot. For delegated support, the
 * actor's current platform role is authoritative, never the customer's role.
 * This is a role check, not a commercial-entitlement override. */
export async function isBuildActorAdmin(client:Pick<Prisma.TransactionClient,"user">,access:BuildActorAccess):Promise<boolean>{
  if(!access.userId)return false;
  const actorId=access.supportActor?.userId??access.userId;
  if(!actorId.trim())return false;
  const user=await client.user.findUnique({where:{id:actorId},select:{roles:true}});
  return user?.roles.includes("admin")===true;
}
