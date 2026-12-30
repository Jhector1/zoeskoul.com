// Explicitly limited to the V1J3 restored rehearsal database; never a web route.
import {getPrismaClient} from "@zoeskoul/db";
import {enrollRehearsalMailWorkspace} from "../../src/access/business";
import {lockPlatformResourceAccount} from "../../src/billing/platformResourceLedger";
import {resourcesV1,type Limit} from "../../src/mail/policy";

const businessId="zoemail-stage-rehearsal", runtimeLogin="zoe_mail_tenant_stage_rehearsal";
const [ownerId,operator]=process.argv.slice(2);
const url=new URL(process.env.DATABASE_URL??"");
if(process.argv.length!==4 || !ownerId || !operator || process.env.ZOEMAIL_REHEARSAL_ENROLLMENT!=="1" ||
   url.protocol!=="postgresql:" || url.hostname!=="127.0.0.1" || url.port!=="55441" || url.pathname!=="/zoeskoul" ||
   url.username!=="postgres" || !/^[a-f0-9]{64}$/.test(url.password) || url.search || url.hash) throw Error("REHEARSAL_ENROLLMENT_REFUSED");
const db=getPrismaClient();
try {
  await db.$transaction(async tx=>{
    // Canonical graph helper attests cluster, actual administrator and owner.
    await enrollRehearsalMailWorkspace(tx,ownerId,businessId,operator);
    // No password: this login is for isolated role checks only. Do not use it
    // for a running application, and do not grant the general platform role.
    await tx.$executeRawUnsafe('CREATE ROLE zoe_mail_tenant_stage_rehearsal LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 8');
    await tx.$executeRawUnsafe('GRANT zoe_mail_runtime TO zoe_mail_tenant_stage_rehearsal WITH INHERIT TRUE, SET FALSE, ADMIN FALSE');
    await tx.mailTenant.create({data:{id:businessId,ownerId,runtimeLogin,enabled:true}});
    // Noncommercial, bounded rehearsal entitlements. No paid subscription,
    // Stripe event, AI credit, send or marketing grant is created.
    const units:Partial<Record<Limit,bigint>>={mailboxes:1n,syncMessages:50n,historyMessages:100n,
      storageBytes:20_000_000n,attachmentBytes:500_000n,providerConnections:1n};
    const now=new Date(),endsAt=new Date(now.getTime()+24*60*60*1000);
    for(const key of Object.keys(units) as Limit[]){
      const resource=resourcesV1[key],scope={userId:ownerId,resource};
      await tx.platformResourceAccount.create({data:{...scope,meteredAt:now}});
      await lockPlatformResourceAccount(tx,scope);
      await tx.platformResourceGrant.create({data:{...scope,businessId,sourceKey:`rehearsal:${businessId}:${resource}`,units:units[key]!,startsAt:now,endsAt}});
    }
  },{timeout:30000});
  console.log("V1J4_REHEARSAL_ENROLLMENT=PASS");
} finally {await db.$disconnect();}
