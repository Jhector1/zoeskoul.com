/** Disposable local DB receipt-path test only. No build, DNS, SSH or R2. */
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {prisma} from "@zoeskoul/db";
import {hostingDatabasePrivileges} from "./src/authority/databasePrivileges";
import {withHostingAdmission} from "./src/authority/admission";

const ownerId="hosting-owner", publishProject="hosting-worker-publish", manageProject="hosting-worker-manage";
const publishProvider="zoebuild-hosted-publication-command-v1", manageProvider="zoebuild-hosted-management-command-v1";
const publishOperation="hosting-worker-publication-receipt", manageOperation="hosting-worker-unpublish-receipt";
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const publishId=`hosted-command:${hash(publishProject)}`,manageId=`hosted-management:${hash(manageProject)}`;
const unrelatedId="hosting-worker-unrelated-ai";
const sha=hash("synthetic-artifact"), object=hash("synthetic-object");
const pubMeta={kind:publishProvider,ownerId,projectId:publishProject,sourceVersion:1,snapshotSha256:hash("synthetic-source"),operationId:publishOperation,expectedGeneration:"0"};
const manageMeta={kind:manageProvider,ownerId,projectId:manageProject,operationId:manageOperation,expectedGeneration:"1",request:"unpublish",action:"unpublish",target:null};
const marker=pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;
registerHooks({resolve(specifier,context,next){return specifier==="server-only"?{url:marker,shortCircuit:true}:next(specifier,context)}});

async function run(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(url.host,"127.0.0.1:58439");assert.equal(url.pathname,"/zoe_fresh_hosting01");
 const mode=process.argv[2];
 const [identity]=await prisma.$queryRaw<Array<{db:string;actor:string;port:number}>>`SELECT current_database()::text AS db,session_user::text AS actor,inet_server_port() AS port`;
 assert.deepEqual(identity,{db:"zoe_fresh_hosting01",actor:url.username,port:58439});
 if(mode==="seed"){
  assert.equal(url.username,"hosting_test");
  const now=new Date(),token=now.toISOString();
  for(const id of [publishProject,manageProject]){
   const cp=await prisma.codeProject.create({data:{ownerId,title:id,language:"web",currentVersion:1,workspace:{}}});
   await prisma.buildProject.create({data:{id,codeProjectId:cp.id,stackId:"tanstack-start-v1"}});
  }
  // Synthetic terminal receipts deliberately seed only the local recovery
  // boundary. No provider execution or external activation is being tested.
  const deployment=await prisma.buildDeployment.create({data:{id:"hosting-worker-deployment",buildProjectId:publishProject,sourceVersion:1,environment:"production",kind:"tanstack-runtime-v1",provider:"zoebuild-hosted-runtime-v1",providerRef:object,artifactHash:sha,status:"ready"}});
  await prisma.buildHostedActivation.create({data:{buildProjectId:publishProject,deploymentId:deployment.id,generation:1n,activationToken:token}});
  await prisma.buildHostedPublicationOperation.create({data:{id:publishOperation,buildProjectId:publishProject,requestedByOwnerId:ownerId,expectedGeneration:0n,action:"publish",targetDeploymentId:deployment.id,targetSourceVersion:1,targetArtifactHash:sha,targetObjectSha256:object,completedAt:now,activationToken:token}});
  await prisma.buildHostedActivation.create({data:{buildProjectId:manageProject,generation:2n}});
  await prisma.buildHostedPublicationOperation.create({data:{id:manageOperation,buildProjectId:manageProject,requestedByOwnerId:ownerId,expectedGeneration:1n,action:"unpublish",completedAt:now}});
  await prisma.buildRun.create({data:{id:publishId,buildProjectId:publishProject,provider:publishProvider,operation:"deploy",sourceVersion:1,status:"running",startedAt:now,meta:pubMeta}});
  await prisma.buildRun.create({data:{id:manageId,buildProjectId:manageProject,provider:manageProvider,operation:"deploy",status:"running",startedAt:now,meta:manageMeta}});
  await prisma.buildRun.create({data:{id:unrelatedId,buildProjectId:publishProject,provider:"zoe-agent-execution-v1",operation:"ai_edit",sourceVersion:1,status:"running",meta:{ownerId}}});
  console.log("HOSTING_WORKER_SYNTHETIC_RECEIPTS_SEEDED=PASS");return;
 }
 assert(mode==="api"||mode==="worker"||mode==="replay"||mode==="drift");
 const api=mode==="api", role=api?"api":"worker";
 assert.equal(url.username,"zoehosting_"+role);
 if(mode==="drift"){
  assert.equal(await hostingDatabasePrivileges(prisma,"worker"),false);
  console.log("HOSTING_WORKER_PRIVILEGE_DRIFT_REJECTED=PASS");return;
 }
 assert.equal(await hostingDatabasePrivileges(prisma,role),true);
 const lane=api?"private-api":"private-worker";
 // The exact database trigger error must appear; a missing SQL grant or
 // failed connection is not evidence that the command-scope guard works.
 const scopeDenied=async(work:()=>Promise<unknown>)=>assert.rejects(work,/HOSTING_COMMAND_SCOPE_DENIED/);
 const runRow=()=>prisma.buildRun.findUniqueOrThrow({where:{id:publishId}});
 const old=await runRow();
 await scopeDenied(()=>prisma.buildRun.update({where:{id:publishId},data:{summary:"outside admitted work"}}));
 await withHostingAdmission(prisma,lane,async()=>{
  await scopeDenied(()=>prisma.buildRun.update({where:{id:unrelatedId},data:{status:"succeeded"}}));
  await scopeDenied(()=>prisma.buildRun.update({where:{id:publishId},data:{meta:{...pubMeta,ownerId:"different-owner"}}}));
  await scopeDenied(()=>prisma.buildRun.create({data:{id:"not-the-canonical-id",buildProjectId:publishProject,provider:publishProvider,operation:"deploy",sourceVersion:1,status:"queued",meta:pubMeta}}));
  await scopeDenied(()=>prisma.buildRun.create({data:{id:"unrelated-verification",buildProjectId:publishProject,provider:"zoebuild-verification-migration-v1",operation:"migrate",sourceVersion:1,status:"queued",meta:{ownerId,kind:"zoebuild-verification-migration-v1",resourceId:"no-publication-allocation",snapshotSha256:sha}}}));
  if(api){
   await scopeDenied(()=>prisma.buildRun.update({where:{id:publishId},data:{status:"succeeded",completedAt:new Date()}}));
   await scopeDenied(()=>prisma.buildRun.create({data:{id:`hosted-db:${publishOperation}`,buildProjectId:publishProject,provider:"zoebuild-hosted-production-database-v1",operation:"migrate",sourceVersion:1,status:"running",meta:{kind:"zoebuild-hosted-production-database-v1",ownerId,operationId:publishOperation}}}));
  }
 });
 await assert.rejects(()=>prisma.buildRun.update({where:{id:publishId},data:{provider:"different-provider"}}));
 await assert.rejects(()=>prisma.$queryRaw`SELECT id FROM "BuildSecret" LIMIT 1`);
 await assert.rejects(()=>prisma.$executeRaw`UPDATE "CodeProject" SET title=title WHERE false`);
 assert.deepEqual(await runRow(),old);
 assert.equal((await prisma.buildRun.findUniqueOrThrow({where:{id:unrelatedId}})).status,"running");
 if(api){console.log("HOSTING_API_COMMAND_SCOPE=PASS");return}
 if(mode==="replay"){
  assert.equal(old.status,"succeeded");assert.equal((await prisma.buildRun.findUniqueOrThrow({where:{id:manageId}})).status,"succeeded");
 }
 process.env.ZOEHOSTING_PROCESS="worker";
 process.env.NODE_ENV="production";
 process.env.ZOEBUILD_HOSTED_FENCED_PRODUCTION="1";
 process.env.ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY="1";
 process.env.ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN="https://example.site";
 process.env.ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN="https://build.example.com";
 process.env.ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT="1";
 // The actual worker functions must settle receipts, not dispatch. Reject
 // all HTTP in this process so unexpected recovery cannot contact providers.
 globalThis.fetch=async()=>{throw Error("HOSTING_PROBE_NETWORK_FORBIDDEN")};
 const {advanceHostedManagement}=await import("./src/publication/hostedManagementCommand");
 const {advanceHostedPublication}=await import("./src/publication/hostedPublicationCommand");
 await withHostingAdmission(prisma,"private-worker",async()=>{
  await advanceHostedManagement(prisma);await advanceHostedPublication(prisma);
 });
 const result=await runRow(), managed=await prisma.buildRun.findUniqueOrThrow({where:{id:manageId}});
 assert.equal(result.status,"succeeded");assert(result.completedAt);assert.equal(managed.status,"succeeded");assert(managed.completedAt);
 if(mode==="replay")assert.deepEqual(result,old);
 console.log(mode==="replay"?"HOSTING_WORKER_RECEIPT_RESTART=PASS":"HOSTING_WORKER_RESTRICTED_RECEIPT_SETTLEMENT=PASS");
}
run().catch(error=>{console.error(error);process.exitCode=1}).finally(()=>prisma.$disconnect());
