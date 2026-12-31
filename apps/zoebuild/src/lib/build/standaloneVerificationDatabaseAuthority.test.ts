import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
const h=vi.hoisted(()=>({initial:vi.fn(),debug:vi.fn(),plan:vi.fn(),publicationPlan:vi.fn(),privileges:vi.fn(),query:vi.fn(),project:vi.fn(),verify:vi.fn(),admin:vi.fn(),actor:vi.fn(),migration:vi.fn(),runtime:vi.fn(),create:vi.fn(),findRun:vi.fn(),updateRun:vi.fn(),saved:vi.fn(),copy:vi.fn(),commerce:vi.fn(),names:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({assertIndependentRuntimePrivileges:h.privileges,deriveAppDatabaseNames:h.names}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:h.query,buildProject:{findFirst:h.project},buildRun:{create:h.create,findFirst:h.findRun,updateMany:h.updateRun}}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.verify,createStandaloneDatabaseCredentialResolver:()=>({withMigrationCredential:h.migration,withRuntimeCredential:h.runtime})}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:h.actor}));
vi.mock("../commerce/candidateCommerceAuthority",()=>({candidateCommerceGrantCurrent:h.commerce}));
vi.mock("./initialWorkspaceAuthority",()=>({readActiveInitialWorkspaceExecution:h.initial}));
vi.mock("./standaloneSyntheticBrowserDebug",async(importOriginal)=>({...await importOriginal<typeof import("./standaloneSyntheticBrowserDebug")>(),readSyntheticDebugAdmission:h.debug}));
vi.mock("./hostedPublicationDatabasePlan",()=>({readHostedPublicationDatabasePlan:h.publicationPlan}));
vi.mock("./standaloneActiveRuntimePlan",()=>({readActiveStandaloneRuntimePlan:h.plan}));
vi.mock("./standaloneExistingDataVerification",async(importOriginal)=>({...await importOriginal<typeof import("./standaloneExistingDataVerification")>(),readExistingDataCopy:h.copy}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:h.saved})}));
vi.mock("@zoeskoul/learner-workspace/ide/fsTree",()=>({pathOf:(_nodes:unknown,id:string)=>id}));
import {parseStandaloneVerificationDatabaseRequest,resolveStandaloneVerificationDatabaseAuthority} from "./standaloneVerificationDatabaseAuthority";
const actorKey=`u:${"a".repeat(64)}`,projectId="pilot-project",ownerId="test-owner",allocationId="b".repeat(32),database=`zb_${"c".repeat(40)}`,attemptId="12345678-1234-4234-8234-123456789abc",snapshotSha256="d".repeat(64);
const req={action:"resolve",actorKey,projectId,sourceVersion:2,attemptId,snapshotSha256};
const env={NODE_ENV:"development",DATABASE_URL:"postgresql://user:password@127.0.0.1:55432/learnoir_db?schema=public",ZOEBUILD_STANDALONE_DRAFT_PILOT_SCOPE:`${ownerId}:${projectId}:2`,ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE:`${projectId}:2:${attemptId}:${snapshotSha256}`,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40),ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
let expiresAtMs:number;
let run:{status:string;meta:unknown}|null;
let runtimeRun:{status:string;meta:unknown}|null;
const history=[{name:"20261205_init",checksum:"a".repeat(64)}];
const admit=()=>resolveStandaloneVerificationDatabaseAuthority({...req,action:"admit",history},env);
const row=()=>({id:"resource-1",status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime",config:{schemaVersion:1,environment:"verification",ownerId,clusterSystemId:"123",allocationId,attemptId,snapshotSha256,sourceVersion:2,expiresAtMs,database,migrationSecretRef:"zoebuild-secret:v1:migration"}});
const project=()=>({status:"draft",codeProject:{ownerId},resources:[row()]});
beforeEach(()=>{vi.resetAllMocks();h.privileges.mockResolvedValue(undefined);run=null;runtimeRun=null;
 h.create.mockImplementation(async({data})=>{if(data.id===`runtime:${attemptId}`){if(runtimeRun)throw Error("duplicate");runtimeRun={status:data.status,meta:data.meta};return {id:data.id};}if(run)throw Error("duplicate");run={status:data.status,meta:data.meta};return {id:attemptId};});
 h.findRun.mockImplementation(async({where})=>{const v=where.id===`runtime:${attemptId}`?runtimeRun:run;return v&&v.status===where.status&&(!where.meta||JSON.stringify(v.meta)===JSON.stringify(where.meta.equals))?{id:where.id,meta:v.meta}:null;});
 h.updateRun.mockImplementation(async({where,data})=>{const isRuntime=where.id===`runtime:${attemptId}`,old=isRuntime?runtimeRun:run;if(old?.status!==where.status||JSON.stringify(old?.meta)!==JSON.stringify(where.meta.equals))return {count:0};const next={status:data.status,meta:data.meta??old!.meta};if(isRuntime)runtimeRun=next;else run=next;return {count:1};});
 h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:2,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{nodes:[]}});
 expiresAtMs=Date.now()+60_000;h.query.mockResolvedValue([{ok:true}]);h.project.mockImplementation(async()=>project());h.actor.mockResolvedValue(actorKey);h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"}});h.verify.mockResolvedValue(undefined);h.migration.mockImplementation(async(input,consume)=>{if(!await input.authorize(input.scope,"migration"))throw Error("revoked");return consume({purpose:"migration",allocationId,database,username:database+"_m",password:"e".repeat(64)});});});
describe("Scoped verification migration authority",()=>{
 it("binds the authenticated actor to the resource owner without title or pilot scope",async()=>{
  const unscoped={...env,ZOEBUILD_STANDALONE_DRAFT_PILOT_SCOPE:"",ZOEBUILD_APP_DB_VERIFICATION_PILOT_SCOPE:""};
  expect(await resolveStandaloneVerificationDatabaseAuthority({...req,action:"admit",history},unscoped)).toEqual({ok:true});
  expect(h.project.mock.calls[0]![0].where.codeProject).toEqual({visibility:"private",scopeKind:"personal",archivedAt:null,currentVersion:2});
  h.project.mockResolvedValue({...project(),codeProject:{ownerId:"other-owner"}});
  h.actor.mockResolvedValue(`u:${"f".repeat(64)}`);
  expect(await resolveStandaloneVerificationDatabaseAuthority(req,unscoped)).toBeNull();expect(h.migration).not.toHaveBeenCalled();
 });
 it("rejects an empty verification allocation for a saved application with existing migrations",async()=>{
  h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:2,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{nodes:[{kind:"file",id:"prisma.config.ts",content:"config"},{kind:"file",id:"prisma/schema.prisma",content:"schema"},{kind:"file",id:"prisma/migrations/20261205_init/migration.sql",content:"CREATE TABLE x(id int)"}]}});
  expect(await admit()).toBeNull();expect(h.create).not.toHaveBeenCalled();expect(h.migration).not.toHaveBeenCalled();
 });
 it("denies a copy-required allocation until its exact durable copy journal succeeds",async()=>{
  const r=row();h.project.mockResolvedValue({...project(),resources:[{...r,config:{...r.config,existingDataVerification:{baseline:history,target:history}}}]});
  h.plan.mockResolvedValue({executionId:"current"});h.copy.mockResolvedValue(null);
  expect(await resolveStandaloneVerificationDatabaseAuthority({...req,action:"admit",history},env)).toBeNull();expect(h.copy).toHaveBeenCalledOnce();expect(h.create).not.toHaveBeenCalled();expect(h.migration).not.toHaveBeenCalled();
 });
 it("requires exact saved history, active task and copy evidence without an operator scope, and fences copy-plan drift on polls",async()=>{
  const sql="CREATE TABLE x(id int)",baseline=[{name:"20261205_init",checksum:createHash("sha256").update(sql).digest("hex")}],target=[...baseline,{name:"20261206_add",checksum:"c".repeat(64)}];
  h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:2,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{nodes:[{kind:"file",id:"prisma.config.ts",content:"config"},{kind:"file",id:"prisma/schema.prisma",content:"schema"},{kind:"file",id:"prisma/migrations/20261205_init/migration.sql",content:sql}]}});
  const r=row(),withCopy={...r,config:{...r.config,existingDataVerification:{baseline,target}}};
  h.project.mockResolvedValue({...project(),resources:[withCopy]});
  h.copy.mockResolvedValue({evidence:{seal:"verified"}});
  const request={...req,action:"admit",history:target};
  expect(await resolveStandaloneVerificationDatabaseAuthority(request,env)).toBeNull();expect(h.copy).not.toHaveBeenCalled();expect(h.create).not.toHaveBeenCalled();
  h.plan.mockResolvedValue({executionId:"current"});
  expect(await resolveStandaloneVerificationDatabaseAuthority({...request,history:baseline},env)).toBeNull();expect(h.create).not.toHaveBeenCalled();
  expect(await resolveStandaloneVerificationDatabaseAuthority(request,env)).toEqual({ok:true});
  const grant=await resolveStandaloneVerificationDatabaseAuthority(req,env);
  if(!grant||!("bindingFingerprint" in grant))throw Error("copy grant denied");
  const poll={...req,action:"authorize",bindingFingerprint:grant.bindingFingerprint};
  expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toEqual({ok:true});
  h.plan.mockResolvedValue(null);expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  h.plan.mockResolvedValue({executionId:"current"});h.copy.mockResolvedValue(null);expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  h.copy.mockResolvedValue({evidence:{seal:"verified"}});h.project.mockResolvedValue({...project(),resources:[r]});
  expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  h.project.mockResolvedValue({...project(),resources:[{...withCopy,config:{...withCopy.config,existingDataVerification:{baseline,target:baseline}}}]});
  expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  expect(h.migration).toHaveBeenCalledOnce();
 });
 it("rejects extra fields, caller credentials, and malformed scopes",()=>{for(const v of [{...req,password:"client"},{...req,action:"runtime"},{...req,attemptId:"invalid"},{...req,snapshotSha256:"invalid"},{...req,sourceVersion:-1}])expect(parseStandaloneVerificationDatabaseRequest(v)).toBeNull();});
 it("refuses malformed or unsigned requests before database access and requires measured database identity",async()=>{
  expect(await resolveStandaloneVerificationDatabaseAuthority(req,{...env,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:""})).toBeNull();
  expect(await resolveStandaloneVerificationDatabaseAuthority({...req,snapshotSha256:"bad"},env)).toBeNull();expect(h.query).not.toHaveBeenCalled();
  h.query.mockResolvedValueOnce([{ok:false}]);expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();expect(h.project).not.toHaveBeenCalled();expect(h.migration).not.toHaveBeenCalled();
 });
 it("rejects missing journal, foreign actor and stale or ambiguous allocation",async()=>{h.query.mockResolvedValueOnce([{ok:false}]);expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();h.actor.mockResolvedValueOnce(`u:${"f".repeat(64)}`);expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();for(const override of [{environment:"development"},{attemptId:"other"},{snapshotSha256:"f".repeat(64)},{sourceVersion:3},{expiresAtMs:1},{clusterSystemId:"456"}]){const r=row();h.project.mockResolvedValueOnce({...project(),resources:[{...r,config:{...r.config,...override}}]});expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();}h.project.mockResolvedValueOnce({...project(),resources:[row(),row()]});expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();expect(h.migration).not.toHaveBeenCalled();});
 it("uses only migration vault credential and returns scoped secret-free metadata plus one role",async()=>{expect(await admit()).toEqual({ok:true});const v=await resolveStandaloneVerificationDatabaseAuthority(req,env);expect(v).toMatchObject({ok:true,database,username:database+"_m",expiresAtMs});expect(Object.keys(v!).sort()).toEqual(["bindingFingerprint","caPem","database","expiresAtMs","ok","password","port","username"]);expect(h.runtime).not.toHaveBeenCalled();expect(h.migration).toHaveBeenCalledOnce();});
 it("authorizes without reopening vault and revokes on resource drift or expiry",async()=>{expect(await admit()).toEqual({ok:true});const v=await resolveStandaloneVerificationDatabaseAuthority(req,env);if(!v||!("bindingFingerprint" in v))throw Error("fixture denied");const poll={...req,action:"authorize",bindingFingerprint:v.bindingFingerprint};expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toEqual({ok:true});expect(await resolveStandaloneVerificationDatabaseAuthority({...poll,bindingFingerprint:"f".repeat(64)},env)).toBeNull();h.project.mockResolvedValueOnce({...project(),resources:[{...row(),status:"deleting"}]});expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();expiresAtMs=1;expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();expect(h.migration).toHaveBeenCalledOnce();expect(h.verify).toHaveBeenCalledOnce();});
 it("rejects runtime or wrong allocation credentials and revocation during handoff",async()=>{expect(await admit()).toEqual({ok:true});h.migration.mockImplementationOnce(async(_input,consume)=>consume({purpose:"runtime",allocationId,database,username:database+"_r",password:"e".repeat(64)}));expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();run=null;expect(await admit()).toEqual({ok:true});h.migration.mockImplementationOnce(async(_input,consume)=>{expiresAtMs=1;return consume({purpose:"migration",allocationId,database,username:database+"_m",password:"e".repeat(64)});});expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();});
 it("does not release credentials before durable admission and grants only one concurrent claim",async()=>{expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();expect(await admit()).toEqual({ok:true});expect(await admit()).toBeNull();const results=await Promise.all([resolveStandaloneVerificationDatabaseAuthority(req,env),resolveStandaloneVerificationDatabaseAuthority(req,env)]);expect(results.filter(Boolean)).toHaveLength(1);expect(h.migration).toHaveBeenCalledOnce();expect(await resolveStandaloneVerificationDatabaseAuthority(req,env)).toBeNull();});
});

describe("Scoped post-migration runtime authority",()=>{
 const runtimeEnv=env;
 const active={executionId:"12345678-1234-4234-8234-123456789abd",operationId:`zb:edit:${projectId}:fixture`,checkpointSha256:"e".repeat(64),plan:{browserSha256:"1".repeat(64),browserSteps:2,apiSha256:null,readbackSha256:"2".repeat(64),checks:[{table:"Item",keyColumn:"id",keyValue:"fixture",valueColumn:"quantity",value:"43"}]}};
 const runtimeRequest={...req,action:"runtime-resolve",browserSha256:active.plan.browserSha256};
 beforeEach(()=>h.plan.mockResolvedValue(active));
 async function migrated(){
  expect(await admit()).toEqual({ok:true});
  const migrationGrant=await resolveStandaloneVerificationDatabaseAuthority(req,env);
  if(!migrationGrant||!("bindingFingerprint" in migrationGrant)||!run)throw Error("fixture denied");
  run={...run,status:"succeeded"};
  h.runtime.mockImplementation(async(input,consume)=>{if(!await input.authorize(input.scope,"runtime"))throw Error("revoked");return consume({purpose:"runtime",allocationId,database,username:database+"_r",password:"f".repeat(64)});});
  return migrationGrant;
 }
 it("requires a current checkpoint and succeeded migration journal",async()=>{
  h.plan.mockResolvedValueOnce(null);expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,env)).toBeNull();expect(h.runtime).not.toHaveBeenCalled();
  expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();
  expect(await admit()).toEqual({ok:true});expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();
  await resolveStandaloneVerificationDatabaseAuthority(req,env);expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();expect(h.runtime).not.toHaveBeenCalled();
 });
 it("denies missing or changed browser plan before journal claim or vault access",async()=>{
  const {browserSha256,...missing}=runtimeRequest;
  expect(await resolveStandaloneVerificationDatabaseAuthority(missing,runtimeEnv)).toBeNull();
  expect(await resolveStandaloneVerificationDatabaseAuthority({...runtimeRequest,browserSha256:"f".repeat(64)},runtimeEnv)).toBeNull();
  expect(h.runtime).not.toHaveBeenCalled();expect(h.create).not.toHaveBeenCalled();
 });
 it("denies missing runtime grants before claiming or opening runtime vault",async()=>{await migrated();const count=h.updateRun.mock.calls.length;h.privileges.mockRejectedValueOnce(Error("APP_DATABASE_RUNTIME_PRIVILEGES_MISSING"));expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();expect(h.privileges).toHaveBeenCalledOnce();expect(h.updateRun).toHaveBeenCalledTimes(count);expect(h.runtime).not.toHaveBeenCalled();});
 it("opens only the runtime role, never claims migration again, and polls without reopening vault",async()=>{
  const migrationGrant=await migrated();const grants=h.updateRun.mock.calls.length;
  const v=await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv);
  expect(v).toMatchObject({ok:true,database,username:database+"_r",expiresAtMs});
  if(!v||!("bindingFingerprint" in v))throw Error("fixture denied");
  expect(v.bindingFingerprint).not.toBe(migrationGrant.bindingFingerprint);
  const poll={...req,action:"runtime-authorize",bindingFingerprint:v.bindingFingerprint};
  expect(await resolveStandaloneVerificationDatabaseAuthority(poll,runtimeEnv)).toEqual({ok:true});
  expect(await resolveStandaloneVerificationDatabaseAuthority({...poll,bindingFingerprint:migrationGrant.bindingFingerprint},runtimeEnv)).toBeNull();
  expect(await resolveStandaloneVerificationDatabaseAuthority({...poll,action:"authorize"},runtimeEnv)).toBeNull();
  expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();expect(h.updateRun).toHaveBeenCalledTimes(grants);expect(h.migration).toHaveBeenCalledOnce();expect(h.runtime).toHaveBeenCalledOnce();
 });
 it("fails closed on journal drift, changed execution, wrong role, or expired allocation",async()=>{
  await migrated();const v=await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv);if(!v||!("bindingFingerprint" in v))throw Error("fixture denied");
  const poll={...req,action:"runtime-authorize",bindingFingerprint:v.bindingFingerprint};
  h.plan.mockResolvedValueOnce({...active,executionId:"other"});expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  h.plan.mockResolvedValueOnce(null);expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
  runtimeRun=null;h.runtime.mockImplementationOnce(async(_input,consume)=>consume({purpose:"migration",allocationId,database,username:database+"_m",password:"f".repeat(64)}));
  expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();
  const saved=run!;run={...saved,status:"running"};expect(await resolveStandaloneVerificationDatabaseAuthority(poll,runtimeEnv)).toBeNull();
  run=saved;expiresAtMs=1;expect(await resolveStandaloneVerificationDatabaseAuthority(poll,runtimeEnv)).toBeNull();
 });
 it("requires independent commerce evidence before completing the existing database journal",async()=>{
  const hybrid={...active,plan:{...active.plan,commerceRequired:true as const}};h.plan.mockResolvedValue(hybrid);
  await migrated();h.commerce.mockResolvedValue(false);
  expect(await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv)).toBeNull();expect(h.runtime).not.toHaveBeenCalled();
  let observed=false;h.commerce.mockImplementation(async(_scope,_owner,read)=>!read||observed);
  const grant=await resolveStandaloneVerificationDatabaseAuthority(runtimeRequest,runtimeEnv);expect(grant).toMatchObject({ok:true});
  const evidence={artifactSha256:"a".repeat(64),browserSha256:active.plan.browserSha256,browserSteps:2,apiSha256:null,apiSteps:0};
  const complete={...req,action:"runtime-complete",evidence};
  expect(parseStandaloneVerificationDatabaseRequest({...complete,evidence:{...evidence,commerceReadVerified:true}})).toBeNull();
  expect(await resolveStandaloneVerificationDatabaseAuthority(complete,runtimeEnv)).toBeNull();expect(runtimeRun?.status).toBe("running");
  observed=true;h.names.mockReturnValue({database,migrationRole:database+"_m",runtimeRole:database+"_r"});
  const query=vi.fn(async(sql:string)=>sql.includes("pg_control_system")?{rows:[{db:database,sid:"123",writable:true,direct:true,admin:true}]}:sql.includes("pg_stat_activity")?{rows:[{active:"0"}]}:sql.includes("pg_attribute")?{rows:[{name:"id"},{name:"quantity"}]}:sql.startsWith("SELECT ")?{rows:[{value:"43"}]}:{rows:[]});
  h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"},connect:async(_db:string,work:(s:{query:typeof query})=>Promise<unknown>)=>work({query})});
  expect(await resolveStandaloneVerificationDatabaseAuthority(complete,runtimeEnv)).toMatchObject({ok:true,readback:{checksPassed:1}});
  expect(runtimeRun).toMatchObject({status:"succeeded",meta:{commerceRequired:true,evidence:{commerceReadVerified:true}}});
  expect(h.commerce).toHaveBeenCalledWith({actorKey,projectId,sourceVersion:2,verificationId:attemptId,snapshotSha256},ownerId,true);
 });

});


it("admits the zero-head synthetic child only through its existing rejected-parent journal",async()=>{
 const marker={parentAttemptId:"12345678-1234-4234-8234-123456789abd",executionId:"12345678-1234-4234-8234-123456789abe",checkpointSha256:"e".repeat(64),operationId:`zb:edit:${projectId}:12345678-1234-4234-8234-123456789abf`};
 const resource=row();h.project.mockResolvedValue({...project(),resources:[{...resource,config:{...resource.config,sourceVersion:0,syntheticBrowserDebug:marker}}]});
 h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:0,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{nodes:[]}});
 const input={...req,sourceVersion:0,action:"admit",history};
 h.initial.mockResolvedValue(false);expect(await resolveStandaloneVerificationDatabaseAuthority(input,env)).toBeNull();expect(h.debug).not.toHaveBeenCalled();
 h.initial.mockResolvedValue(true);h.debug.mockResolvedValue(null);expect(await resolveStandaloneVerificationDatabaseAuthority(input,env)).toBeNull();expect(h.create).not.toHaveBeenCalled();
 h.debug.mockResolvedValue({active:{executionId:marker.executionId,operationId:marker.operationId,checkpointSha256:marker.checkpointSha256},phase:"awaiting",sequence:0});
 expect(await resolveStandaloneVerificationDatabaseAuthority(input,env)).toEqual({ok:true});expect(h.plan).not.toHaveBeenCalled();
 expect(await resolveStandaloneVerificationDatabaseAuthority({...req,sourceVersion:0,action:"runtime-complete",evidence:{artifactSha256:"a".repeat(64),browserSha256:"b".repeat(64),browserSteps:1,apiSha256:null,apiSteps:0}},env)).toBeNull();
});

it("binds production verification SQL to DB17 identity and denies wrong live identity before journal or vault access",async()=>{
 const productionEnv={...env,NODE_ENV:"production",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"456",UPSTASH_REDIS_REST_URL:"https://example.invalid",UPSTASH_REDIS_REST_TOKEN:"fixture"};
 h.query.mockResolvedValueOnce([{ok:false}]);
 expect(await resolveStandaloneVerificationDatabaseAuthority({...req,action:"admit",history},productionEnv)).toBeNull();
 const [sql,...args]=h.query.mock.calls[0]!;expect(sql.join("?")).toContain("current_setting('server_version_num')");expect(args).toEqual(["zoeskoul",5432,"zoeskoul_app","zoeskoul_app",platformPostgres.major,"456"]);
 expect(h.project).not.toHaveBeenCalled();expect(h.create).not.toHaveBeenCalled();expect(h.migration).not.toHaveBeenCalled();
});

it("requires the exact publication marker, copied baseline and active operation rather than an AI-edit task",async()=>{
 const sql="CREATE TABLE x(id int)",baseline=[{name:"20261205_init",checksum:createHash("sha256").update(sql).digest("hex")}],r=row();
 h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:2,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{nodes:[{kind:"file",id:"prisma.config.ts",content:"config"},{kind:"file",id:"prisma/schema.prisma",content:"schema"},{kind:"file",id:"prisma/migrations/20261205_init/migration.sql",content:sql}]}});
 const marker={...r,config:{...r.config,existingDataVerification:{baseline,target:baseline},publicationOperationId:attemptId}};
 h.project.mockResolvedValue({...project(),resources:[marker]});h.copy.mockResolvedValue({evidence:{seal:"verified"}});
 const active={operationId:attemptId,publicationBindingSha256:"1".repeat(64),copyPlan:{baseline,target:baseline}};
 const request={...req,action:"admit",history:baseline};
 expect(await resolveStandaloneVerificationDatabaseAuthority(request,env)).toBeNull();
 h.publicationPlan.mockResolvedValue(active);
 h.project.mockResolvedValueOnce({...project(),resources:[{...marker,config:{...marker.config,publicationOperationId:"other"}}]});
 expect(await resolveStandaloneVerificationDatabaseAuthority(request,env)).toBeNull();
 expect(await resolveStandaloneVerificationDatabaseAuthority(request,env)).toEqual({ok:true});
 const grant=await resolveStandaloneVerificationDatabaseAuthority(req,env);
 if(!grant||!("bindingFingerprint" in grant))throw Error("missing publication-bound grant");
 const poll={...req,action:"authorize",bindingFingerprint:grant.bindingFingerprint};
 expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toEqual({ok:true});
 h.publicationPlan.mockResolvedValue({...active,publicationBindingSha256:"2".repeat(64)});
 expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
 h.publicationPlan.mockResolvedValue(null);expect(await resolveStandaloneVerificationDatabaseAuthority(poll,env)).toBeNull();
 expect(h.plan).not.toHaveBeenCalled();
});
