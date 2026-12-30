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
    await applyBusinessChange(tx,actorId,businessId,change,actorId);
  });
}

// The existing owner and operator enrollment paths share every graph mutation.
async function applyBusinessChange(tx:Prisma.TransactionClient,actorId:string,businessId:string,change:Change,auditActorId:string) {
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
        if(change.kind==="project") {
          const [row]=await tx.$queryRaw<{ok:boolean}[]>`SELECT public.platform_bind_owned_project(${businessId},${actorId},${change.resourceId},${auditActorId}) AS ok`;
          check(row?.ok===true);
          return; // The shared binding routine writes the canonical audit receipt.
        }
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
    await tx.platformBusinessAudit.create({data:{businessId,actorId:auditActorId,operation:change.op,detail:change as Prisma.InputJsonValue}});
}

// Operator-only, one-shot enrollment on the restored V1J3 clone. Never mint
// an Accounts proof from the epoch. The operator is explicitly audited, and
// the selected owner must already have a real Keycloak account and epoch.
export async function enrollRehearsalMailWorkspace(tx:Prisma.TransactionClient,ownerId:string,businessId:string,operator:string) {
  check(/^[A-Za-z0-9_-]{1,128}$/.test(ownerId) && businessId==="zoemail-stage-rehearsal" && /^[A-Za-z0-9_-]{1,48}$/.test(operator));
  const [target]=await tx.$queryRaw<{ok:boolean}[]>`SELECT system_identifier::text='7724924809030197291' AND current_database()='zoeskoul'
    AND current_user='postgres' AND session_user='postgres' AND NOT pg_is_in_recovery() AS ok FROM pg_control_system()`;
  check(target?.ok===true);
  const owner=await tx.user.findFirst({where:{id:ownerId,accounts:{some:{provider:"keycloak"}}},select:{id:true}});
  check(owner);
  const [epoch]=await tx.$queryRaw<{present:boolean}[]>`SELECT true AS present FROM "ZoeBuildGenerationAccountAuthority" WHERE "userId"=${ownerId} FOR SHARE`;
  check(epoch?.present===true);
  const auditActor="operator:"+operator;
  await applyBusinessChange(tx,ownerId,businessId,{op:"create"},auditActor);
  const workspace={kind:"workspace",resourceId:businessId} as const;
  await applyBusinessChange(tx,ownerId,businessId,{op:"bind",...workspace},auditActor);
  for(const permission of ["mail.open","mail.connect"])
    await applyBusinessChange(tx,ownerId,businessId,{op:"grant",...workspace,userId:ownerId,permission},auditActor);
}

export type Rights = [string,string,string][];
export function hasPermission(rights:Rights, kind:Resource["kind"], id:string, permission:string) {
  return rights.some(([type,key,action])=>type===kind && key===id && action===permission);
}
