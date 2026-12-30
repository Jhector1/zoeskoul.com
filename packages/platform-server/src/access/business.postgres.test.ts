import {test,expect} from "vitest";
import {getPrismaClient} from "@zoeskoul/db";
import {changeBusiness} from "./business";
import {resourcesV1} from "../mail/policy";

const socket=process.env.ZOEMAIL_ADMIN_FIXTURE;
test.skipIf(!socket)("owners, grants, revocation and audited business scope",async()=>{
  expect(socket).toMatch(/^\/tmp\/zoemail\.[a-zA-Z0-9]{8}$/);
  expect(process.env.DATABASE_URL).toBe("postgresql://fixture@localhost:55439/zoe_fresh_mail_test?host="+socket);
  const db=getPrismaClient();
  const actor={userId:"owner-a",authority:{epoch:"11111111-1111-4111-8111-111111111111",expiresAt:Date.now()+60000}};
  const other={userId:"owner-b",authority:{epoch:"22222222-2222-4222-8222-222222222222",expiresAt:Date.now()+60000}};
  const businessId="tenant-a";
  const change=(c:Parameters<typeof changeBusiness>[3])=>changeBusiness(db,actor,businessId,c);
  try {
    await change({op:"create"});
    await change({op:"bind",kind:"workspace",resourceId:businessId});
    await change({op:"bind",kind:"project",resourceId:"build-a"});
    await expect(change({op:"bind",kind:"project",resourceId:"build-b"})).rejects.toThrow("BUSINESS_ACCESS_DENIED");
    await change({op:"member",userId:other.userId,role:"member"});
    await expect(changeBusiness(db,other,businessId,{op:"member",userId:other.userId,role:"admin"})).rejects.toThrow("BUSINESS_ACCESS_DENIED");
    const workspace={kind:"workspace",resourceId:businessId} as const;
    expect(await db.platformBusinessPermission.count()).toBe(0);
    await change({...workspace,op:"grant",userId:other.userId,permission:"mail.contacts"});
    await change({op:"revoke",userId:other.userId});
    expect(await db.platformBusinessPermission.count()).toBe(0);
    expect(await db.platformBusinessAudit.count()).toBe(6);
    for(const permission of ["mail.contacts","mail.connect","mail.open","mail.forms","mail.applications","mail.studio","mail.marketing","mail.domain","mail.approve"])
      await change({...workspace,op:"grant",userId:actor.userId,permission});
    const units={contacts:100,subscribers:5,audiences:10,mailboxes:3,syncMessages:8,historyMessages:100,
      storageBytes:20_000_000,attachmentBytes:500_000,businessSends:10,transactionalSends:30,marketingSends:40,
      campaignConcurrency:2,automations:0,providerConnections:2};
    for(const k of Object.keys(resourcesV1) as (keyof typeof resourcesV1)[]) {
      if(!units[k]) continue;
      await db.platformResourceAccount.create({data:{userId:actor.userId,resource:resourcesV1[k],meteredAt:new Date(),
        grants:{create:{businessId,sourceKey:"fixture-"+k,startsAt:new Date(Date.now()-10000),endsAt:new Date(Date.now()+3600000),units:units[k]}}}});
    }
  } finally { await db.$disconnect(); }
});
