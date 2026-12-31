/** Isolated two-cluster fixture. Never use an external database URL. */
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {createRequire,registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {prisma,createHostingJournalClient,deriveAppDatabaseNames,initialProductionRuntimeFenceBinding,type PrismaClient} from "@zoeskoul/db";
import * as coordinator from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import {commandHandler,commandDigest,phase,signedCommand,checkSelection} from "./src/authority/delegation";
import {databaseAuthority,privateWorkerAdmissionTicket} from "./src/authority/admission";

const marker=pathToFileURL(require.resolve("next/dist/compiled/server-only/empty.js")).href;
registerHooks({resolve(s,c,next){return s==="server-only"?{url:marker,shortCircuit:true}:next(s,c)}});
const hash=(s:string)=>createHash("sha256").update(s).digest("hex");
const ownerId="hosting-owner",projectId="hosting-physical",provider="zoebuild-hosted-publication-command-v1";
const second=["seed-next","restart"].includes(process.argv[2]??"");
const operationId=second?"afa76307-e513-4432-ad2b-5ab5cda590ac":"afa76307-e513-4432-ad2b-5ab5cda590ab";
const sourceVersion=second?2:1,snapshotSha256=hash("physical"+sourceVersion),expectedGeneration=second?"1":"0";
const scope={ownerId,projectId,sourceVersion},verification={...scope,attemptId:operationId,snapshotSha256},production={...scope,environment:"production" as const};
const id="hosted-command:"+hash(projectId);
const initialSql='CREATE TABLE "Item" ("id" TEXT NOT NULL, CONSTRAINT "Item_pkey" PRIMARY KEY ("id"));';
const supplierSql='CREATE TABLE "Supplier" ("id" TEXT NOT NULL, CONSTRAINT "Supplier_pkey" PRIMARY KEY ("id"));';
const meta={...scope,kind:provider,operationId,snapshotSha256,expectedGeneration};
const selection=(db:PrismaClient)=>db.buildRun.findUniqueOrThrow({where:{id},include:{buildProject:{select:{codeProject:{select:{ownerId:true}}}}}});
async function work(worker:PrismaClient){
 const authority=databaseAuthority(worker),ticket=privateWorkerAdmissionTicket()!;
 assert.equal(authority,prisma);assert(ticket);
 const command=await selection(worker);
 checkSelection(command);
 assert.throws(()=>checkSelection({...command,meta:{...meta,expectedGeneration:"2"}}));
 const authorize=async()=>commandDigest(await selection(worker))===commandDigest(command)&&privateWorkerAdmissionTicket()===ticket;
 const admin=coordinator.configuredStandaloneDatabaseAdmin(),{connect,fence}=admin;
 await coordinator.verifyStandaloneDatabaseAdmission(worker,admin);
 const journal=coordinator.createStandaloneDatabaseJournal(authority);
 const base={...admin,journal,authorize};
 if(second){
  const row=await worker.buildResource.findFirstOrThrow({where:{buildProjectId:projectId,type:"database",config:{path:["environment"],equals:"production"}}});
  const ready=await coordinator.ensureProductionDatabase({...base,scope:production});
  assert.equal(ready.resourceId,row.id);
  const proof={ticket,operationId,snapshotSha256,expectedGeneration};
  const bound=await coordinator.readOwnedProductionDatabaseBinding(worker,production,fence,row.id,proof);
  await assert.rejects(()=>coordinator.readOwnedProductionDatabaseBinding(worker,production,fence,row.id,{...proof,expectedGeneration:"0"}),/SCOPE_STALE/);
  const {database,allocationId,resourceId}=bound;
  assert.equal(allocationId,row.providerRef);
  const ctx={scope:production,database,allocationId,admin,authorize,fenceBinding:initialProductionRuntimeFenceBinding(projectId,allocationId)};
  const baseline=[
   {name:"init",checksum:hash(initialSql)},
   {name:"next",checksum:hash(supplierSql)}
  ];
  const {verifyOpenProductionMigrationRuntime}=require("../zoebuild/src/lib/build/standaloneVerificationMigrationJournal");
  await verifyOpenProductionMigrationRuntime({...ctx,history:baseline});
  const content='CREATE TABLE "Delivery" ("id" TEXT NOT NULL, CONSTRAINT "Delivery_pkey" PRIMARY KEY ("id"));';
  const target=[...baseline,{name:"revision2",checksum:hash(content)}];
  const {applyProductionOnlineMigration}=require("../zoebuild/src/lib/build/standaloneProductionInitialMigration");
  await applyProductionOnlineMigration({...ctx,baseline,target,files:[{path:"prisma/migrations/revision2/migration.sql",content}]});
  await verifyOpenProductionMigrationRuntime({...ctx,history:target});
  await coordinator.createStandaloneDatabaseCredentialResolver(authority).withProductionRuntimeCredential(
   {scope:production,fence,resourceId,allocationId,authorize},async credential=>{
    const {Client}=createRequire(require.resolve("@zoeskoul/db"))("pg");
    const db=new Client({host:"127.0.0.1",port:58440,user:credential.username,password:credential.password,database,
     ssl:{ca:Buffer.from(process.env.ZOEBUILD_APP_DB_ADMIN_CA_B64!,"base64").toString(),rejectUnauthorized:true}});
    await db.connect();
    try{
     assert.deepEqual((await db.query('SELECT id FROM public."Item"')).rows,[{id:"persistent"}]);
     assert.equal((await db.query('SELECT * FROM public."Delivery"')).rows.length,0);
    }finally{await db.end()}
   });
  console.log("RESTART_REVISION_TWO_SAME_ALLOCATION_NEW_SCHEMA_RECOVERED_LOGIN_PERSISTENCE=PASS");
  return;
 }
 const dev=await coordinator.ensureDevelopmentDatabase({...base,scope});
 const names=async(resourceId:string,env:"development"|"verification")=>{
  const row=await worker.buildResource.findUniqueOrThrow({where:{id:resourceId}});
  return {...deriveAppDatabaseNames(projectId,env,row.providerRef!),allocationId:row.providerRef!};
 };
 const d=await names(dev.resourceId,"development");
 const sql=initialSql;
 const history=[{name:"init",checksum:hash(sql)}],plan={baseline:history,target:history};
 await connect(d.database,async session=>{
  await session.query('SET ROLE "'+d.migrationRole+'"');
  await session.query("SET search_path=public");
  await session.query(sql);
  await session.query("INSERT INTO public.\"Item\" VALUES ('synthetic-development')");
  await session.query("CREATE TABLE public._prisma_migrations(id VARCHAR(36) PRIMARY KEY,checksum VARCHAR(64) NOT NULL,finished_at TIMESTAMPTZ,migration_name VARCHAR(255) NOT NULL,logs TEXT,rolled_back_at TIMESTAMPTZ,started_at TIMESTAMPTZ NOT NULL DEFAULT now(),applied_steps_count INTEGER NOT NULL DEFAULT 0)");
  await session.query("INSERT INTO public._prisma_migrations(id,checksum,finished_at,migration_name,applied_steps_count) VALUES ($1,$2,now(),'init',1)",[randomUUID(),hash(sql)]);
 });
 console.log("DEVELOPMENT_TLS_PROVISIONED=PASS");
 const v=await coordinator.ensureVerificationDatabase({...base,scope:verification,journal:coordinator.createStandaloneDatabaseJournal(authority,undefined,{scope:verification,...plan,publicationOperationId:operationId})});
 const target=await names(v.resourceId,"verification");
 assert.notEqual(target.database,d.database);
 const copy=require("../zoebuild/src/lib/build/standaloneExistingDataVerification");
 assert(copy.parseExistingDataCopyPlan(plan));
 require("../zoebuild/src/lib/build/standaloneExistingDataRecoveryArchive").configuredRecoveryArchive(process.env,"0".repeat(64));
 require("../zoebuild/src/lib/build/standaloneExistingDataCopyTransport").configuredCopyTransport(process.env);
 assert(copy.existingDataVerificationConfigured(process.env));
 assert(await authorize());
 await copy.prepareExistingDataVerificationCopy({client:worker,credentialClient:authority,scope:verification,resourceId:v.resourceId,admin,plan,authorize,env:process.env});
 assert(await copy.readExistingDataCopy(worker,verification,v.resourceId,target.allocationId,plan,process.env));
 await connect(target.database,async s=>{
  assert.equal((await s.query('SELECT id FROM public."Item"')).rows[0]?.id,"synthetic-development");
  await s.query('DELETE FROM public."Item"');
 });
 await connect(d.database,async s=>assert.equal((await s.query('SELECT id FROM public."Item"')).rows[0]?.id,"synthetic-development"));
 assert.equal((await coordinator.retireVerificationAllocation({client:authority,scope:verification,resourceId:v.resourceId,admin,authorize})).state,"deleted");
 console.log("VERIFICATION_ENCRYPTED_COPY_AND_ISOLATION_RETIREMENT=PASS");
 const first=await coordinator.ensureProductionDatabase({...base,scope:production});
 const proof={ticket,operationId,snapshotSha256,expectedGeneration};
 const binding=await coordinator.readOwnedProductionDatabaseBinding(worker,production,fence,first.resourceId,proof);
 const {resourceId,allocationId,database}=binding;
 assert.notEqual(database,d.database);assert.notEqual(database,target.database);
 for(const bad of [{expectedGeneration:"1"},{ticket:randomUUID()},{snapshotSha256:hash("stale")},{operationId:randomUUID()}])
  await assert.rejects(()=>coordinator.readOwnedProductionDatabaseBinding(worker,production,fence,resourceId,{...proof,...bad}),/SCOPE_STALE/);
 for(const bad of [{ownerId:"unrelated"},{projectId:"unrelated"}])
  await assert.rejects(()=>coordinator.readOwnedProductionDatabaseBinding(worker,{...production,...bad},fence,resourceId,proof),/SCOPE_STALE/);
 console.log("PHYSICAL_ALLOCATION_BINDING_AND_SUBSTITUTION_DENIAL=PASS");
 const migration=require("../zoebuild/src/lib/build/standaloneProductionInitialMigration");
 const runtime=require("../zoebuild/src/lib/build/standaloneVerificationMigrationJournal");
 const ctx={scope:production,admin,authorize,database,allocationId,fenceBinding:initialProductionRuntimeFenceBinding(projectId,allocationId),history};
 const file=(name:string,content:string)=>({path:"prisma/migrations/"+name+"/migration.sql",content});
 await migration.applyProductionInitialMigration({...ctx,baseline:[],target:history,files:[file("init",sql)]});
 await runtime.reconcileProductionMigrationHistory(ctx);
 await runtime.reopenProductionMigrationRuntime(ctx);
 await runtime.reopenProductionMigrationRuntime(ctx);
 await runtime.verifyOpenProductionMigrationRuntime(ctx);
 const credential={scope:production,fence,resourceId,allocationId,authorize};
 const resolve=()=>coordinator.createStandaloneDatabaseCredentialResolver(authority);
 const {Client}=createRequire(require.resolve("@zoeskoul/db"))("pg");
 const login=async(write=false)=>resolve().withProductionRuntimeCredential(credential,async c=>{
  const db=new Client({host:"127.0.0.1",port:58440,user:c.username,password:c.password,database,ssl:{ca:Buffer.from(process.env.ZOEBUILD_APP_DB_ADMIN_CA_B64!,"base64").toString(),rejectUnauthorized:true}});
  await db.connect();
  try{
   if(write)await db.query("INSERT INTO public.\"Item\" VALUES ('persistent')");
   assert.deepEqual((await db.query('SELECT id FROM public."Item"')).rows,[{id:"persistent"}]);
   await assert.rejects(()=>db.query("SELECT * FROM public._prisma_migrations"),/permission denied/);
  }finally{await db.end()}
 });
 await login(true);
 for(const bad of [{allocationId:"0".repeat(32)},{resourceId:dev.resourceId},{authorize:async()=>false}])
  await assert.rejects(()=>resolve().withProductionRuntimeCredential({...credential,...bad},async()=>assert.fail()),/APP_DATABASE_/);
 assert.deepEqual(await coordinator.ensureProductionDatabase({...base,scope:production}),first);
 console.log("PRODUCTION_INITIAL_MIGRATION_RECOVERED_RUNTIME_LOGIN_REUSE=PASS");
 const online=(content:string)=>migration.applyProductionOnlineMigration({...ctx,baseline:history,target:[...history,{name:"next",checksum:hash(content)}],files:[file("next",content)]});
 await assert.rejects(()=>online('CREATE TABLE "Aborted" ("id" TEXT); CREATE TABLE "Item" ("id" TEXT);'));
 await connect(database,async s=>assert.equal((await s.query("SELECT to_regclass('public.\"Aborted\"') IS NULL AS ok")).rows[0]?.ok,true));
 await runtime.verifyOpenProductionMigrationRuntime(ctx);
 await login();
 const updated=await online(supplierSql);
 await runtime.verifyOpenProductionMigrationRuntime({...ctx,history:updated.history});
 await assert.rejects(()=>runtime.verifyOpenProductionMigrationRuntime(ctx));
 await login();
 console.log("ATOMIC_DDL_FAILURE_HISTORY_PROOF_ADDITIVE_UPDATE_PERSISTENCE=PASS");
}

async function gatewayReceipt(worker:PrismaClient){
 const {readFileSync}=require("node:fs"),https=require("node:https");
 const {createAuthorityGateway}=require("../zoebuild/scripts/zoebuild-private-authority-gateway.cjs");
 const {privateCommands}=require("./src/authority/privateCommand");
 Object.assign(process.env,{NODE_ENV:"production",ZOEBUILD_HOSTED_FENCED_PRODUCTION:"1",
  ZOEBUILD_HOSTED_PRODUCTION_HTTPS_READY:"1",ZOEBUILD_HOSTED_PRODUCTION_PUBLIC_ORIGIN:"https://example.site",
  ZOEBUILD_HOSTED_PRODUCTION_CONTROL_ORIGIN:"https://build.example.com",ZOEBUILD_RUNTIME_DEPENDENCY_EXPORT:"1",
  ZOEBUILD_PUBLICATION_STORAGE_MODE:"remote"});
 globalThis.fetch=async()=>{throw Error("EXTERNAL_IO_DENIED")};
 const dir=process.env.TMPDIR,ca=readFileSync(dir+"/cert");
 const handler=await privateCommands(prisma);
 const authorityHost="127.0.0.1:33004";
 let accepted=0;
 const gateway=createAuthorityGateway({privateOnly:true,authorityHost,tlsOptions:{key:readFileSync(dir+"/key"),cert:ca},
  handleAuthority:async()=>{throw Error("UNEXPECTED_ROUTE")},
  handleHosting:async(request:Request)=>{
   const reply=await handler.handle(request);
   if(reply.status===204&&++accepted===2)throw Error("SIMULATE_LOST_REPLY");
   return reply;
  }});
 await new Promise<void>((resolve,reject)=>gateway.once("error",reject).listen(0,"127.0.0.1",resolve));
 try{
  const send=(ticket:string,commandId:string,digest:string,forward=false)=>new Promise<number>((resolve,reject)=>{
   const {headers,body}=signedCommand(ticket,commandId,digest);
   const req=https.request({hostname:"127.0.0.1",port:gateway.address().port,ca,agent:false,method:"POST",
    path:"/api/internal/build/hosting-command",headers:{...headers,host:authorityHost,...(forward?{"x-forwarded-host":authorityHost}:{})}},(res:any)=>{
     res.resume();res.on("end",()=>resolve(res.statusCode));
    });
   req.on("error",reject);req.end(body);
  });
  assert.equal(await send(randomUUID(),"","",true),403);
  assert.equal(await send(randomUUID(),"",""),204);
  const ticket=randomUUID(),row=await selection(worker);
  const digest=commandDigest(row);
  await worker.$queryRaw`SELECT public.hosting_authority_admit('private-worker',${ticket}::uuid)`;
  await phase(worker,ticket,id,digest,"bind");
  assert.equal(await send(ticket,id,digest),503);
  assert.equal(accepted,2);
  assert.equal((await selection(worker)).status,"succeeded");
  assert.equal(await send(ticket,id,digest),403);
  await worker.$queryRaw`SELECT public.hosting_authority_leave('private-worker',${ticket}::uuid)`;
  assert.equal(gateway.authorityDrainStatus().activeRequests,0);
  console.log("PRIVATE_TLS_TERMINAL_RECEIPT_LOST_ACK_NO_REPLAY=PASS");
 }finally{
  await new Promise(resolve=>gateway.close(resolve));
  await handler.close();
 }
}
async function main(){
 const url=new URL(process.env.DATABASE_URL!);
 assert.equal(url.host,"127.0.0.1:58439");assert.equal(url.pathname,"/zoe_fresh_hosting01");
 if(process.argv[2]==="seed-next"){
  assert.equal(url.username,"hosting_test");
  const previous=await prisma.buildHostedPublicationOperation.findFirstOrThrow({where:{buildProjectId:projectId,completedAt:{not:null}}});
  const project=await prisma.buildProject.findUniqueOrThrow({where:{id:projectId}});
  assert.equal((await selection(prisma)).status,"succeeded");
  await prisma.buildHostedActivation.create({data:{buildProjectId:projectId,generation:1n,deploymentId:previous.targetDeploymentId,activationToken:previous.activationToken}});
  await prisma.codeProjectRevision.create({data:{projectId:project.codeProjectId,version:2,snapshot:{revision:2}}});
  await prisma.codeProject.update({where:{id:project.codeProjectId},data:{currentVersion:2}});
  await prisma.buildRun.update({where:{id},data:{status:"running",sourceVersion,meta,completedAt:null,startedAt:new Date()}});
  return;
 }
 if(process.argv[2]==="seed"){
  assert.equal(url.username,"hosting_test");
  const cp=await prisma.codeProject.create({data:{ownerId,title:projectId,language:"web",currentVersion:1,workspace:{}}});
  await prisma.codeProjectRevision.create({data:{projectId:cp.id,version:1,snapshot:{}}});
  await prisma.buildProject.create({data:{id:projectId,codeProjectId:cp.id,stackId:"tanstack-start-v1"}});
  await prisma.buildRun.create({data:{id,buildProjectId:projectId,provider,operation:"deploy",sourceVersion,status:"running",startedAt:new Date(),meta}});
  const now=new Date(),token=now.toISOString(),sha=hash("object");
  const d=await prisma.buildDeployment.create({data:{id:"physical-receipt",buildProjectId:projectId,sourceVersion,environment:"production",kind:"tanstack-runtime-v1",provider:"zoebuild-hosted-runtime-v1",providerRef:sha,artifactHash:sha,status:"ready"}});
  await prisma.buildHostedPublicationOperation.create({data:{id:operationId,buildProjectId:projectId,requestedByOwnerId:ownerId,expectedGeneration:0n,action:"publish",targetDeploymentId:d.id,targetSourceVersion:1,targetArtifactHash:sha,targetObjectSha256:sha,completedAt:now,activationToken:token}});
  return;
 }
 assert.equal(url.username,"zoeskoul_app");assert.equal(process.env.ZOEBUILD_APP_DB_ADMIN_HOST,"127.0.0.1");assert.equal(process.env.ZOEBUILD_APP_DB_ADMIN_PORT,"58440");
 const worker=createHostingJournalClient();
 try{
  const digest=commandDigest(await selection(worker)),ticket=randomUUID();
  const admit=(t:string)=>worker.$queryRaw`SELECT public.hosting_authority_admit('private-worker',${t}::uuid)`;
  const leave=(t:string)=>worker.$queryRaw`SELECT public.hosting_authority_leave('private-worker',${t}::uuid)`;
  await admit(ticket);
  await phase(worker,ticket,id,digest,"bind");
  await assert.rejects(()=>phase(worker,ticket,id,digest,"bind"));
  await assert.rejects(()=>phase(prisma,ticket,id,hash("wrong"),"claim"));
  let error:unknown,executions=0;
  const handler=commandHandler(prisma,worker,async cmd=>{
   try{
    executions++;assert.equal(cmd,id);
    await assert.rejects(()=>leave(ticket),/HOSTING_DELEGATION_ACTIVE/);
    const other=randomUUID();await admit(other);await phase(worker,other,id,digest,"bind");
    await assert.rejects(()=>phase(prisma,other,id,digest,"claim"),/unique|23505/i);
    await leave(other);
    await work(worker);
    return true;
   }catch(e){error=e;throw e}
  });
  const req=(alter=false)=>{
   const signed=signedCommand(ticket,id,digest);
   if(alter)signed.headers["x-hosting-proof"]="0".repeat(64);
   return new Request("https://localhost/api/internal/build/hosting-command",{method:"POST",...signed});
  };
  assert.equal((await handler(req(true))).status,403);
  const reply=await handler(req());
  if(error)throw error;
  assert.equal(reply.status,204);
  assert.equal((await handler(req())).status,403);
  await leave(ticket);
  await assert.rejects(()=>phase(prisma,ticket,id,digest,"claim"));
  assert.equal(executions,1);
  if(!second)await gatewayReceipt(worker);
  console.log("SIGNED_DISPATCH_REPLAY_CONCURRENT_CLAIM_RELEASE_PIN=PASS");
 }finally{await worker.$disconnect()}
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await prisma.$disconnect();process.exit(process.exitCode??0)});
