import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAppDatabasePlan, deriveAppDatabaseNames } from "@zoeskoul/db";
import { createStandaloneDatabaseJournal } from "./standaloneDatabaseCoordinator";
vi.mock("server-only",()=>({}));

// Journal acceptance only: no connections to the application cluster and no
// application DDL. Reuse the existing disposable PostgreSQL rehearsal harness.
const enabled=process.env.RESOURCE_PG_ACCEPTANCE==="ISOLATED_LOCAL_55432";
describe.runIf(enabled)("persistent production database journal in isolated PostgreSQL",()=>{
 it("isolates environments, serializes allocation and prevents retirement or mutation",async()=>{
  const url=new URL(process.env.DATABASE_URL??""),database=process.env.RESOURCE_PG_DATABASE??"";
  if(!["postgresql:","postgres:"].includes(url.protocol)||!["localhost","127.0.0.1","[::1]"].includes(url.hostname)||url.port!=="55432"||!/^zoe_billing_accept_[a-f0-9]{24}$/.test(database)||url.pathname!==`/${database}`||(url.searchParams.get("schema")??"public")!=="public"||url.searchParams.has("options")||process.env.NODE_ENV==="production")throw Error("HOSTED_JOURNAL_ACCEPTANCE_REFUSED_URL");
  const {getPrismaClient}=await import("@zoeskoul/db");const db=getPrismaClient();
  try{
   const [identity]=await db.$queryRaw<Array<{db:string;schema:string;addr:string;port:number;replica:boolean;sid:string}>>`SELECT current_database() AS db,current_schema() AS schema,host(inet_server_addr()) AS addr,inet_server_port() AS port,pg_is_in_recovery() AS replica,system_identifier::text AS sid FROM pg_control_system()`;
   expect(identity).toMatchObject({db:database,schema:"public",port:55432,replica:false});expect(["127.0.0.1","::1"]).toContain(identity?.addr);
   if(!identity?.sid||!/^\d{1,20}$/.test(identity.sid))throw Error("HOSTED_JOURNAL_ACCEPTANCE_CLUSTER_INVALID");
   const fence={platformSystemId:identity.sid,applicationSystemId:identity.sid==="1"?"2":"1",maintenanceDatabase:"postgres"};
   const nonce=randomBytes(12).toString("hex"),ownerId=`hosted-journal-${nonce}`;
   await db.user.create({data:{id:ownerId,email:`${nonce}@example.invalid`}});
   const cp=await db.codeProject.create({data:{ownerId,title:"hosted journal fixture",language:"typescript",workspace:{},currentVersion:1}});
   const project=await db.buildProject.create({data:{codeProjectId:cp.id,stackId:"tanstack-start-v1"}});
   const dev={ownerId,projectId:project.id,sourceVersion:1},prod={...dev,environment:"production" as const};
   const journal=createStandaloneDatabaseJournal(db,Buffer.alloc(32,7));
   const create=()=>journal.begin(prod,createAppDatabasePlan(project.id,"production"),fence);
   await expect(create()).rejects.toMatchObject({code:"APP_DATABASE_SCOPE_STALE"});
   await db.codeProjectRevision.create({data:{projectId:cp.id,version:1,snapshot:{}}});
   const a=await journal.begin(dev,createAppDatabasePlan(project.id,"development"),fence);await journal.finish(dev,a.entry,fence);
   const results=await Promise.all([create(),create()]);
   expect(results.filter(r=>r.created)).toHaveLength(1);expect(results[0]?.entry.resourceId).toBe(results[1]?.entry.resourceId);
   const b=results[0]!.entry;expect(b.resourceId).not.toBe(a.entry.resourceId);
   // Only test metadata transitions against the disposable platform DB.
   await journal.finish(prod,b,fence);
   const row=await db.buildResource.findUniqueOrThrow({where:{id:b.resourceId}});
   expect(row.config).toMatchObject({environment:"production",ownerId,allocationId:b.allocationId,database:deriveAppDatabaseNames(project.id,"production",b.allocationId).database});
   expect(await db.buildSecret.count({where:{buildProjectId:project.id}})).toBe(4);
   const config=row.config as Record<string,string|number>;
   const duplicate=createAppDatabasePlan(project.id,"production");
   await expect(db.buildResource.create({data:{buildProjectId:project.id,type:"database",provider:row.provider,providerRef:duplicate.allocationId,status:"provisioning",secretRef:row.secretRef,config:{...config,allocationId:duplicate.allocationId,database:duplicate.database}}})).rejects.toMatchObject({code:"P2002"});
   await expect(db.buildResource.update({where:{id:row.id},data:{status:"deleting"}})).rejects.toThrow("APP_DATABASE_RECONCILIATION_REQUIRED");
   await expect(db.buildResource.delete({where:{id:row.id}})).rejects.toThrow("APP_DATABASE_DEPROVISION_REQUIRED");
   await db.codeProjectRevision.create({data:{projectId:cp.id,version:2,snapshot:{}}});
   await db.codeProject.update({where:{id:cp.id},data:{currentVersion:2}});
   const again=await journal.begin({...prod,sourceVersion:2},createAppDatabasePlan(project.id,"production"),fence);
   expect(again).toEqual({created:false,entry:{...b,state:"ready"}});
   expect(await db.buildResource.count({where:{buildProjectId:project.id}})).toBe(2);
   expect(await db.buildSecret.count({where:{buildProjectId:project.id}})).toBe(4);
  }finally{await db.$disconnect();}
 },30000);
});
