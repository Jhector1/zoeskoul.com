import type { PrismaClient, Prisma } from "@zoeskoul/db";
import type { AccountsIdentity } from "../auth/accountsExchangeProtocol";
import { validateAccountsSessionProof } from "../auth/accountsSessionProof";

export type Principal = Pick<AccountsIdentity, "userId" | "authority">;
type Resource = {kind: "project" | "mailbox" | "store" | "campaign" | "workspace"; resourceId: string};
type Change =
  | {op:"create"}
  | {op:"member"; userId:string; role:"member"|"admin"}
  | {op:"revoke"; userId:string}
  | ({op:"bind"} & Resource)
  | ({op:"grant"|"remove"; userId:string; permission:string} & Resource);

function check(value: unknown): asserts value {
  if (!value) throw Error("BUSINESS_ACCESS_DENIED");
}

// Restricted platform control plane only. Actor is from a verified Accounts session.
// Product runtimes have no direct DML privileges on this graph.
export async function changeBusiness(client:PrismaClient, actor:Principal, businessId:string, change:Change) {
  return client.$transaction(async tx => {
    const actorId=actor.userId;
    check(await validateAccountsSessionProof(actorId,actor.authority,async userId=>{
      const [row]=await tx.$queryRaw<{epoch:string}[]>`SELECT epoch::text FROM "ZoeBuildGenerationAccountAuthority" WHERE "userId"=${userId} FOR SHARE`;
      return row?.epoch??null;
    }));
    if(change.op==="create") {
      await tx.platformBusiness.create({data:{id:businessId,ownerId:actorId,members:{create:{userId:actorId,role:"owner"}}}});
    } else {
      const [business]=await tx.$queryRaw<{ownerId:string}[]>`SELECT "ownerId" FROM "PlatformBusiness" WHERE id=${businessId} FOR UPDATE`;
      check(business);
      const owner=business.ownerId===actorId;
      const membership=async(userId:string)=>tx.platformBusinessMember.findFirst({where:{businessId,userId,revokedAt:null}});
      const active=await membership(actorId);
      check(active && (owner || active.role==="admin"));
      if(change.op==="bind") {
        check(owner);
        if(change.kind==="project") check(await tx.buildProject.findFirst({where:{id:change.resourceId,
          status:{not:"archived"},codeProject:{ownerId:actorId,archivedAt:null}}}));
        else if(change.kind==="store") check(await tx.commerceStore.findFirst({where:{id:change.resourceId,
          buildProject:{codeProject:{ownerId:actorId,archivedAt:null}}}}));
        else check(change.kind==="workspace" && change.resourceId===businessId);
        await tx.platformBusinessResource.create({data:{businessId,kind:change.kind,resourceId:change.resourceId}});
      } else {
        const key={businessId,userId:change.userId};
        const target=await membership(change.userId);
        if(change.op==="member"){
          check(change.userId!==business.ownerId && ["member","admin"].includes(change.role));
          check(owner || (!target && change.role==="member"));
          check(await tx.user.findUnique({where:{id:change.userId},select:{id:true}}));
          await tx.platformBusinessMember.upsert({where:{businessId_userId:key},create:{...key,role:change.role},
            update:{role:change.role,revokedAt:null}});
        } else if(change.op==="revoke"){
          check(target && change.userId!==business.ownerId && (owner || target.role==="member"));
          await tx.platformBusinessPermission.deleteMany({where:key});
          await tx.platformBusinessMember.update({where:{businessId_userId:key},data:{revokedAt:new Date()}});
        } else {
          check(owner && target && /^[a-z][a-z.]{1,63}$/.test(change.permission));
          const data={...key,kind:change.kind,resourceId:change.resourceId,permission:change.permission};
          if(change.op==="grant") await tx.platformBusinessPermission.create({data});
          else if(change.op==="remove") await tx.platformBusinessPermission.deleteMany({where:data});
          else throw Error("BUSINESS_INVALID");
        }
      }
    }
    await tx.platformBusinessAudit.create({data:{businessId,actorId,operation:change.op,detail:change as Prisma.InputJsonValue}});
  });
}

export type Rights = [string,string,string][];
export function hasPermission(rights:Rights, kind:Resource["kind"], id:string, permission:string) {
  return rights.some(([type,key,action])=>type===kind && key===id && action===permission);
}
