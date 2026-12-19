import {randomBytes} from "node:crypto";
import {createRequire} from "node:module";
import {describe,expect,it} from "vitest";
import {getPrismaClient,type PrismaClient} from "@zoeskoul/db";
import {readBuilderPaidAccess} from "@zoeskoul/platform-server/billing/platformBuilderPaidAccess";
import {readBuilderCapabilityRevision} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {fundBuilderFreeMonth,readBuilderFreeMonth} from "@zoeskoul/platform-server/ai-credits/ledger";
const load=createRequire(import.meta.url);
const {columns,hostedRenewalColumns,verifyHostedRenewalPrivileges}=load("../../../scripts/zoebuild-hosted-renewal-privileges.cjs") as {columns:Readonly<Record<string,readonly string[]>>;hostedRenewalColumns(enabled:boolean):Readonly<Record<string,readonly string[]>>;verifyHostedRenewalPrivileges(db:PrismaClient,options?:{customDomainsEnabled:boolean}):Promise<boolean>};
const requireDb=createRequire(new URL("../../../../../packages/db/package.json",import.meta.url));
const {PrismaClient:Client}=requireDb("@prisma/client");
const {PrismaPg}=requireDb("@prisma/adapter-pg");
const {Pool}=requireDb("pg");
const ROLE="zoebuild_hosted_renewal";
const enabled=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_DISPOSABLE";
const ident=(s:string)=>{if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(s))throw Error("RENEWAL_FIXTURE_IDENTIFIER");return `"${s}"`;};
describe.runIf(enabled)("restricted renewal role on real disposable PostgreSQL",()=>{
 it("allows only reviewed projection reads, reuses paid and Free access, rejects privilege drift and persistent writes",async()=>{
  const url=new URL(process.env.DATABASE_URL??""),database=process.env.RESOURCE_PG_DATABASE??"",port=process.env.RESOURCE_PG_TEST_PORT??"",guard=process.env.RESOURCE_PG_TEST_NONCE??"";
  if(process.env.NODE_ENV==="production"||!['postgresql:','postgres:'].includes(url.protocol)||url.hostname!=="127.0.0.1"||url.username!=="zoe_acceptance"||!/^5543[3-9]$/.test(port)||url.port!==port||!/^zoe_billing_accept_[a-f0-9]{24}$/.test(database)||url.pathname!==`/${database}`||! /^[a-f0-9]{32}$/.test(guard)||url.hash||[...url.searchParams.keys()].some(k=>k!=="schema")||(url.searchParams.get("schema")??"public")!=="public")throw Error("HOSTED_RENEWAL_ACCEPTANCE_REFUSED_URL");
  const admin=getPrismaClient();let restricted:PrismaClient|undefined;let created=false;
  try{
   const [identity]=await admin.$queryRaw<Array<{db:string;role:string;sessionRole:string;schema:string;addr:string;port:number;replica:boolean;superuser:boolean;version:number}>>`SELECT current_database() AS db,current_user::text AS role,session_user::text AS "sessionRole",current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica,(SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,current_setting('server_version_num')::int AS version`;
   expect(identity).toMatchObject({db:database,role:"zoe_acceptance",sessionRole:"zoe_acceptance",schema:"public",addr:"127.0.0.1",port:Number(port),replica:false,superuser:true});
   expect(identity!.version).toBeGreaterThanOrEqual(170000);
   expect(await admin.$queryRaw`SELECT "nonce" FROM "__ai4b4e2e_guard" LIMIT 2`).toEqual([{nonce:guard}]);
   const password=randomBytes(24).toString("hex");
   await admin.$executeRawUnsafe(`CREATE ROLE ${ident(ROLE)} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '${password}'`);created=true;
   await admin.$executeRawUnsafe(`ALTER ROLE ${ident(ROLE)} SET default_transaction_read_only TO on`);
   await admin.$executeRawUnsafe(`GRANT CONNECT ON DATABASE ${ident(database)} TO ${ident(ROLE)}`);
   await admin.$executeRawUnsafe(`GRANT USAGE ON SCHEMA public TO ${ident(ROLE)}`);
   await admin.$executeRawUnsafe(`GRANT EXECUTE ON FUNCTION pg_catalog.pg_control_system() TO ${ident(ROLE)}`);
   const canonical=hostedRenewalColumns(false);
   for(const [table,names] of Object.entries(canonical))await admin.$executeRawUnsafe(`GRANT SELECT (${names.map(ident).join(",")}) ON TABLE public.${ident(table)} TO ${ident(ROLE)}`);
   const restrictedUrl=new URL(url);restrictedUrl.username=ROLE;restrictedUrl.password=password;
   restricted=new Client({adapter:new PrismaPg(new Pool({connectionString:restrictedUrl.href,max:1})),log:[]}) as PrismaClient;
   expect(await verifyHostedRenewalPrivileges(restricted,{customDomainsEnabled:false})).toBe(true);
   await expect(verifyHostedRenewalPrivileges(restricted,{customDomainsEnabled:true})).rejects.toMatchObject({code:"HOSTED_RENEWAL_PRIVILEGES_DENIED",denied:expect.arrayContaining(["required_reads"])});
   const delta=Object.fromEntries(Object.entries(columns).map(([table,names]):[string,string[]]=>[table,names.filter(c=>!(canonical[table]??[]).includes(c))]).filter(([,names])=>names.length));
   expect(delta).toEqual({BuildProject:["primaryCustomHostname","redirectCustomDomains"],BuildCustomDomain:["hostname","buildProjectId","ownerId","removedAt","providerStatus","sslStatus","operationStatus","operationKind"]});
   // Same exact reviewed column delta as paired_upgrade_sql, on the guarded
   // disposable cluster. No additional role, password change or broad grants.
   await admin.$transaction(async tx=>{
    for(const [table,names] of Object.entries(delta))await tx.$executeRawUnsafe(`GRANT SELECT (${names.map(ident).join(",")}) ON TABLE public.${ident(table)} TO ${ident(ROLE)}`);
   });
   expect(await verifyHostedRenewalPrivileges(restricted,{customDomainsEnabled:true})).toBe(true);
   await expect(verifyHostedRenewalPrivileges(restricted,{customDomainsEnabled:false})).rejects.toMatchObject({code:"HOSTED_RENEWAL_PRIVILEGES_DENIED",denied:expect.arrayContaining(["no_extra_reads"])});
   const owner=`renewal-${randomBytes(12).toString("hex")}`,now=new Date();
   await admin.user.create({data:{id:owner,email:`${owner}@example.invalid`}});
   expect(await readBuilderPaidAccess({client:restricted,userId:owner,now})).toBeNull();
   expect(await readBuilderCapabilityRevision(restricted)).toEqual(await readBuilderCapabilityRevision(admin));
   // Keep the composite primary-key field denied: the projection must not
   // silently grow its privileges to satisfy Prisma's implicit selection.
   await expect(restricted.$queryRaw`SELECT livemode FROM "PlatformProductCheckoutReservation" WHERE "userId"=${owner}`).rejects.toThrow();
   expect(await readBuilderFreeMonth({client:restricted,userId:owner,now})).toMatchObject({kind:"eligible"});
   const reservation={userId:owner,provider:"stripe",providerAccountId:"acct_"+randomBytes(12).toString("hex"),reservedAt:now};
   await admin.platformProductCheckoutReservation.create({data:{...reservation,product:"learning",livemode:true,attemptId:"learning-"+owner}});
   expect(await readBuilderFreeMonth({client:restricted,userId:owner,now})).toMatchObject({kind:"eligible"});
   for(const livemode of [false,true]){
    await admin.platformProductCheckoutReservation.create({data:{...reservation,product:"builder_ai",livemode,attemptId:"builder-"+owner}});
    await expect(readBuilderFreeMonth({client:restricted,userId:owner,now})).rejects.toThrow("V1_FREE_ELIGIBILITY_REQUIRED");
    await admin.platformProductCheckoutReservation.delete({where:{userId_product_livemode:{userId:owner,product:"builder_ai",livemode}}});
    expect(await readBuilderFreeMonth({client:restricted,userId:owner,now})).toMatchObject({kind:"eligible"});
   }
   await admin.platformProductCheckoutReservation.delete({where:{userId_product_livemode:{userId:owner,product:"learning",livemode:true}}});
   await fundBuilderFreeMonth({client:admin,userId:owner,now});
   expect(await readBuilderFreeMonth({client:restricted,userId:owner,now})).toMatchObject({kind:"active"});
   // Prove ACL enforcement independently of the role's default read-only mode.
   await expect(restricted.$transaction(async tx=>{await tx.$executeRawUnsafe("SET TRANSACTION READ WRITE");await tx.$executeRaw`UPDATE "User" SET "email"='denied@example.invalid' WHERE id=${owner}`;})).rejects.toThrow();
   await expect(restricted.$queryRaw`SELECT name FROM "User" WHERE id=${owner}`).rejects.toThrow();
   await admin.$executeRawUnsafe(`GRANT SELECT (name) ON TABLE public."User" TO ${ident(ROLE)}`);
   await expect(verifyHostedRenewalPrivileges(restricted)).rejects.toMatchObject({code:"HOSTED_RENEWAL_PRIVILEGES_DENIED",denied:expect.arrayContaining(["no_extra_reads"])});
   await admin.$executeRawUnsafe(`REVOKE SELECT (name) ON TABLE public."User" FROM ${ident(ROLE)}`);
   await admin.$executeRawUnsafe(`GRANT UPDATE (email) ON TABLE public."User" TO ${ident(ROLE)}`);
   await expect(verifyHostedRenewalPrivileges(restricted)).rejects.toMatchObject({denied:expect.arrayContaining(["no_relation_writes"])});
   await admin.$executeRawUnsafe(`REVOKE UPDATE (email) ON TABLE public."User" FROM ${ident(ROLE)}`);
   await admin.$executeRawUnsafe(`REVOKE SELECT (email) ON TABLE public."User" FROM ${ident(ROLE)}`);
   await expect(verifyHostedRenewalPrivileges(restricted)).rejects.toMatchObject({denied:expect.arrayContaining(["required_reads"])});
   await admin.$executeRawUnsafe(`GRANT SELECT (email) ON TABLE public."User" TO ${ident(ROLE)}`);
   expect(await verifyHostedRenewalPrivileges(restricted)).toBe(true);
  }finally{
   try{await restricted?.$disconnect();}finally{
    try{if(created){await admin.$executeRawUnsafe(`DROP OWNED BY ${ident(ROLE)}`);await admin.$executeRawUnsafe(`DROP ROLE ${ident(ROLE)}`);}}finally{await admin.$disconnect();}
   }
  }
 },30000);
});
