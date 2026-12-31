/** Disposable platform DB only. Synthetic journal receipts, NO application DDL. */
import assert from "node:assert/strict";
import {createHash,randomBytes} from "node:crypto";
import {createAppDatabasePlan,prisma,type PrismaClient} from "@zoeskoul/db";
import {createStandaloneDatabaseJournal,readOwnedProductionDatabaseBinding} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {privateWorkerAdmissionTicket,withHostingAdmission} from "./src/authority/admission";
import {hostingDatabasePrivileges} from "./src/authority/databasePrivileges";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const ownerId="hosting-owner",provider="zoebuild-hosted-publication-command-v1";
const fixtures=[{projectId:"hosting-binding-running",operationId:"bb0b0000-0000-4000-8000-000000000001",pending:false},{projectId:"hosting-binding-recovery",operationId:"bb0b0000-0000-4000-8000-000000000002",pending:true}];
const scopeOf=(projectId:string)=>({ownerId,projectId,sourceVersion:1,environment:"production" as const});
async function main(){
 const url=new URL(process.env.DATABASE_URL!);assert.equal(url.host,"127.0.0.1:58439");assert.equal(url.pathname,"/zoe_fresh_hosting01");
 const [identity]=await prisma.$queryRaw<Array<{db:string;actor:string;port:number;sid:string}>>`SELECT current_database()::text AS db,session_user::text AS actor,inet_server_port() AS port,system_identifier::text AS sid FROM pg_control_system()`;
 assert(identity);assert.equal(identity.db,"zoe_fresh_hosting01");assert.equal(identity.actor,url.username);assert.equal(identity.port,58439);
 const fence={platformSystemId:identity.sid,applicationSystemId:identity.sid==="1"?"2":"1",maintenanceDatabase:"postgres"};
 const mode=process.argv[2];
 if(mode==="seed"){
  assert.equal(identity.actor,"hosting_test");
  const journal=createStandaloneDatabaseJournal(prisma,randomBytes(32));
  for(const fixture of fixtures){
   const {projectId,operationId,pending}=fixture;const scope=scopeOf(projectId);
   const cp=await prisma.codeProject.create({data:{ownerId,title:projectId,language:"web",currentVersion:1,workspace:{}}});
   await prisma.codeProjectRevision.create({data:{projectId:cp.id,version:1,snapshot:{}}});
   await prisma.buildProject.create({data:{id:projectId,codeProjectId:cp.id,stackId:"tanstack-start-v1"}});
   const plan=createAppDatabasePlan(projectId,"production");const created=await journal.begin(scope,plan,fence);assert(created.created);
   await journal.finish(scope,created.entry,fence); // synthetic receipt only, never physical provisioning
   const meta={kind:provider,ownerId,projectId,sourceVersion:1,operationId,snapshotSha256:hash(projectId),expectedGeneration:"0"};
   await prisma.buildRun.create({data:{id:"hosted-command:"+hash(projectId),buildProjectId:projectId,provider,operation:"deploy",sourceVersion:1,status:"running",startedAt:new Date(),meta}});
   if(pending){
    const d=await prisma.buildDeployment.create({data:{id:projectId+"-deployment",buildProjectId:projectId,sourceVersion:1,environment:"production",kind:"tanstack-runtime-v1",provider:"zoebuild-hosted-runtime-v1",providerRef:hash("object"),artifactHash:hash("artifact"),status:"ready"}});
    await prisma.buildHostedPublicationOperation.create({data:{id:operationId,buildProjectId:projectId,requestedByOwnerId:ownerId,expectedGeneration:0n,action:"publish",targetDeploymentId:d.id,targetSourceVersion:1,targetArtifactHash:hash("artifact"),targetObjectSha256:hash("object")}});
   }
  }
  console.log("HOSTING_BINDING_SYNTHETIC_JOURNAL_SEEDED=PASS");return;
 }
 assert(mode==="api"||mode==="worker");assert.equal(identity.actor,"zoehosting_"+mode);assert.equal(await hostingDatabasePrivileges(prisma,mode),true);
 const resources=await Promise.all(fixtures.map(f=>prisma.buildResource.findFirstOrThrow({where:{buildProjectId:f.projectId,provider:"zoebuild-independent-postgres-v1",type:"database"}})));
 const fake="bb0b0000-0000-4000-8000-000000000003";
 const first=fixtures[0]!,resource=resources[0]!;
 const scope=scopeOf(first.projectId);
 const proof={ticket:fake,operationId:first.operationId,snapshotSha256:hash(first.projectId),expectedGeneration:"0"};
 const lock=(db:Pick<PrismaClient,"$queryRaw">,ticket:string)=>db.$queryRaw<Array<{ok:boolean}>>`SELECT public.hosting_lock_production_binding(${ticket}::uuid,${ownerId}::text,${scope.projectId}::text,1::integer,${first.operationId}::text,${proof.snapshotSha256}::text,'0'::text,${resource.id}::text,${fence.platformSystemId}::text,${fence.applicationSystemId}::text) AS ok`;
 if(mode==="api"){
  await assert.rejects(()=>lock(prisma,fake),/permission denied for function/);
  console.log("HOSTING_BINDING_API_DENIED=PASS");return;
 }
 const denied=(work:()=>Promise<unknown>)=>assert.rejects(work,/APP_DATABASE_SCOPE_STALE/);
 await denied(()=>readOwnedProductionDatabaseBinding(prisma,scope,fence,resource.id,proof));
 await assert.rejects(()=>prisma.$queryRaw`SELECT id FROM "CodeProject" WHERE id='unused' FOR UPDATE`,/permission denied/);
 await assert.rejects(()=>prisma.$queryRaw`SELECT id FROM "BuildSecret" LIMIT 1`,/permission denied/);
 let used=proof;
 await withHostingAdmission(prisma,"private-worker",async()=>{
  const ticket=privateWorkerAdmissionTicket();assert(ticket);used={...proof,ticket};
  const read=(patch:Partial<typeof used>={},s=scope,id=resource.id,f=fence)=>readOwnedProductionDatabaseBinding(prisma,s,f,id,{...used,...patch});
  const binding=await read();assert.equal(binding.resourceId,resource.id);assert.equal(binding.allocationId,resource.providerRef);assert.equal(binding.clusterSystemId,fence.applicationSystemId);
  assert.deepEqual(Object.keys(binding).sort(),["allocationId","clusterSystemId","database","resourceId"]);
  await denied(()=>read({ticket:fake}));await denied(()=>read({operationId:fixtures[1]!.operationId}));await denied(()=>read({snapshotSha256:hash("wrong")}));
  await denied(()=>read({expectedGeneration:"1"}));await denied(()=>read({}, {...scope,ownerId:"wrong-owner"}));await denied(()=>read({}, {...scope,sourceVersion:2}));
  await denied(()=>read({},scope,resources[1]!.id));await denied(()=>read({},scope,resource.id,{...fence,applicationSystemId:"3"}));
  // Real conflicting transaction: lock survives the function return and is
  // released with the outer transaction. Worker can lock BuildProject by its
  // existing updatedAt grant, but cannot directly lock CodeProject.
  const compete=()=>prisma.$queryRaw<Array<{id:string}>>`SELECT id FROM "BuildProject" WHERE id=${scope.projectId} FOR UPDATE NOWAIT`;
  await prisma.$transaction(async tx=>{
   assert.deepEqual(await lock(tx,ticket),[{ok:true}]);
   await assert.rejects(compete,/could not obtain lock on row/);
  });
  assert.deepEqual(await compete(),[{id:scope.projectId}]);
  console.log("HOSTING_BINDING_TRANSACTION_LOCK=PASS");
 });
 assert.equal(privateWorkerAdmissionTicket(),undefined);
 // Same still-running command, same resource and generation: only the
 // released ticket has changed. Do not confuse cancellation with ticket expiry.
 await denied(()=>readOwnedProductionDatabaseBinding(prisma,scope,fence,resource.id,used));
 await withHostingAdmission(prisma,"private-worker",async()=>{
  const ticket=privateWorkerAdmissionTicket();assert(ticket);
  const read=()=>readOwnedProductionDatabaseBinding(prisma,scope,fence,resource.id,{...proof,ticket});
  // A failed command with no matching pending publication is not recovery authority.
  await prisma.buildRun.update({where:{id:"hosted-command:"+hash(scope.projectId)},data:{status:"failed",completedAt:new Date(),errorCode:"FIXTURE"}});
  await denied(()=>read());
  // An exact pending publication can still read the existing binding after failure.
  const second=fixtures[1]!;const secondScope=scopeOf(second.projectId);const secondResource=resources[1]!;
  const recovery={ticket,operationId:second.operationId,snapshotSha256:hash(second.projectId),expectedGeneration:"0"};
  await prisma.buildRun.update({where:{id:"hosted-command:"+hash(second.projectId)},data:{status:"failed",completedAt:new Date(),errorCode:"FIXTURE"}});
  assert.equal((await readOwnedProductionDatabaseBinding(prisma,secondScope,fence,secondResource.id,recovery)).resourceId,secondResource.id);
  await prisma.buildRun.update({where:{id:"hosted-command:"+hash(second.projectId)},data:{status:"canceled",completedAt:new Date()}});
  await denied(()=>readOwnedProductionDatabaseBinding(prisma,secondScope,fence,secondResource.id,recovery));
 });
 assert.equal(privateWorkerAdmissionTicket(),undefined);
 // Only synthetic command status was updated. No resource or secret was changed.
 assert.deepEqual(await Promise.all(fixtures.map(f=>prisma.buildResource.findFirstOrThrow({where:{buildProjectId:f.projectId,provider:"zoebuild-independent-postgres-v1",type:"database"}}))),resources);
 console.log("HOSTING_PRODUCTION_BINDING_SCOPE=PASS");
}
main().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
