import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import {beforeEach,describe,expect,it,vi} from "vitest";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type {PrismaClient} from "@zoeskoul/db";
import type {DevelopmentMigrationScope} from "./standaloneDevelopmentMigrationJournal";
const h=vi.hoisted(()=>({query:vi.fn(),project:vi.fn(),findRun:vi.fn(),verify:vi.fn(),admin:vi.fn(),active:vi.fn(),actor:vi.fn(),admit:vi.fn(),claim:vi.fn(),complete:vi.fn(),read:vi.fn(),blocked:vi.fn(),plan:vi.fn(),resolve:vi.fn(),fenceState:vi.fn(),fenceSet:vi.fn(),copied:vi.fn(),observe:vi.fn(),trustedApply:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({observeDevelopmentRuntimeFence:h.fenceState,setDevelopmentRuntimeFence:h.fenceSet,deriveAppDatabaseNames:()=>({database:"zb_"+"c".repeat(40),migrationRole:"zb_"+"c".repeat(40)+"_m",runtimeRole:"zb_"+"c".repeat(40)+"_r"})}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:h.query,buildProject:{findFirst:h.project},buildRun:{findFirst:h.findRun}}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.verify,createStandaloneDatabaseCredentialResolver:()=>({withMigrationCredential:h.resolve})}));
vi.mock("./zoeAgentExecution",()=>({checkZoeAgentExecution:h.active}));
vi.mock("../server/runnerActorKey",()=>({requireRunnerActorKey:h.actor}));
vi.mock("./standaloneDevelopmentMigrationJournal",()=>({admitDevelopmentMigration:h.admit,claimDevelopmentMigration:h.claim,completeDevelopmentMigration:h.complete,readDevelopmentMigrationRun:h.read,hasBlockingDevelopmentMigration:h.blocked}));
vi.mock("./standaloneDevelopmentMigrationPlan",()=>({observeDevelopmentMigrationPlan:h.plan}));
vi.mock("./standaloneTrustedExistingDataApply",()=>({readTrustedExistingDataApply:h.copied}));
vi.mock("./standaloneDevelopmentDataPreservation",()=>({observeExistingDevelopmentData:h.observe}));
vi.mock("./standaloneTrustedAdditiveApply",()=>({applyTrustedAdditiveMigration:h.trustedApply}));
import {prisma} from "@zoeskoul/platform-server/prisma";
import {issueInitialDevelopmentMigrationTicket,resolveStandaloneDevelopmentMigrationAuthority} from "./standaloneDevelopmentMigrationAuthority";
import {readDevelopmentMigrationTicket,signDevelopmentMigrationTicket} from "./standaloneDevelopmentMigrationTicket";
const files=[{path:"prisma.config.ts",content:"config"},{path:"prisma/schema.prisma",content:"schema"},{path:"prisma/migrations/init/migration.sql",content:"SELECT 1;"}];
const actorKey="u:"+"a".repeat(64),ownerId="test-owner",projectId="pilot-project",attemptId="12345678-1234-4234-8234-123456789abc",executionId="12345678-1234-4234-8234-123456789abd",snapshotSha256=createHash("sha256").update(JSON.stringify({files,binaryFiles:[]})).digest("hex"),allocationId="b".repeat(32),database="zb_"+"c".repeat(40),resourceId="resource-1",key="9".repeat(64);
const operationId=`zb:edit:${projectId}:12345678-1234-4234-8234-123456789abe`;
const env={NODE_ENV:"development",DATABASE_URL:"postgresql://user:fixture@127.0.0.1:55432/learnoir_db?schema=public",ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40),ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY:key,ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
const history=[{name:"init",checksum:createHash("sha256").update("SELECT 1;").digest("hex")}];
const prepared={state:"dependencies-prepared-unverified",ownerId,projectId,baseVersion:2,operationId,snapshotSha256,checkpointSha256:"e".repeat(64),savedHasMigrationSql:false,request:{files,buildProjectId:projectId,sourceVersion:2,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1"},assertCurrent:async()=>{}} as unknown as Parameters<typeof issueInitialDevelopmentMigrationTicket>[1];
const row=()=>({id:resourceId,status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime",config:{schemaVersion:1,environment:"development",ownerId,clusterSystemId:"123",allocationId,database,migrationSecretRef:"zoebuild-secret:v1:migration"}});
const credential={purpose:"migration",resourceId,allocationId,clusterSystemId:"123",database,username:database+"_m",password:"f".repeat(64)};
let run:{status:string;scope:DevelopmentMigrationScope}|null;
const issue=()=>issueInitialDevelopmentMigrationTicket(prisma as PrismaClient,prepared,executionId,attemptId,env);
const base=async()=>({actorKey,projectId,sourceVersion:2,attemptId,snapshotSha256,ticket:(await issue()).ticket});
const call=(request:unknown,override=env)=>resolveStandaloneDevelopmentMigrationAuthority(request,override);
beforeEach(()=>{vi.resetAllMocks();run=null;h.query.mockResolvedValue([{ok:true}]);h.project.mockImplementation(async()=>({resources:[row()]}));h.findRun.mockImplementation(async()=>run?{id:`development:${attemptId}`}:null);h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"}});h.actor.mockResolvedValue(actorKey);h.active.mockResolvedValue(undefined);h.verify.mockResolvedValue(undefined);h.blocked.mockImplementation(async()=>!!run);h.plan.mockResolvedValue({kind:"initial"});
 h.fenceState.mockResolvedValue({state:"open",binding:null});
 h.fenceSet.mockImplementation(async(_connect,_fence,_scope,target,binding,authorize)=>{if(target!=="suspended"||!await authorize())throw Error("fence denied");h.fenceState.mockResolvedValue({state:target,binding});});
 h.admit.mockImplementation(async(_client,input)=>{if(run||!await input.authorize())throw Error("denied");run={status:"queued",scope:structuredClone(input.scope)};});
 h.read.mockImplementation(async(_client,scope,_system,status)=>run?.status===status&&isDeepStrictEqual(run?.scope,scope));
 h.claim.mockImplementation(async(_client,input)=>{if(!await input.authorize()||run?.status!=="queued"||!isDeepStrictEqual(run?.scope,input.scope))throw Error("denied");run={...run!,status:"running"};});
 h.complete.mockImplementation(async(_client,input)=>{if(!await input.authorize()||run?.status!=="running"||!isDeepStrictEqual(run?.scope,input.scope))throw Error("denied");run={...run!,status:"succeeded"};});
 h.resolve.mockImplementation(async(input,consume)=>{expect(input.scope).toEqual({ownerId,projectId,sourceVersion:2});expect(await input.authorize(input.scope,"runtime")).toBe(false);if(!await input.authorize(input.scope,"migration"))throw Error("revoked");return consume(credential);});
});
describe("Initial persistent development migration authority",()=>{
 it("preflights only the live unclaimed ticket without opening credentials or admitting DDL",async()=>{
  const b=await base();expect(await call({...b,action:"preflight"})).toEqual({ok:true});expect(h.admit).not.toHaveBeenCalled();expect(h.claim).not.toHaveBeenCalled();expect(h.resolve).not.toHaveBeenCalled();h.active.mockRejectedValueOnce(Error("revoked"));expect(await call({...b,action:"preflight"})).toBeNull();expect(await call({...b,action:"admit",history})).toEqual({ok:true});expect(await call({...b,action:"preflight"})).toBeNull();expect(h.resolve).not.toHaveBeenCalled();
 });
 it("admits once, verifies zero-session plan before and after claim, grants migration only, polls without vault and completes",async()=>{
  const b=await base();expect(await call({...b,action:"resolve"})).toBeNull();expect(await call({...b,action:"admit",history})).toEqual({ok:true});expect(run?.scope.authorityFingerprint).toBe(createHash("sha256").update(b.ticket).digest("hex"));expect(await call({...b,action:"admit",history})).toBeNull();const grant=await call({...b,action:"resolve"});if(!grant||!("bindingFingerprint" in grant))throw Error("fixture denied");expect(grant).toMatchObject({ok:true,database,username:database+"_m"});expect(h.plan).toHaveBeenCalledTimes(2);expect(h.resolve).toHaveBeenCalledOnce();expect(await call({...b,action:"resolve"})).toBeNull();expect(await call({...b,action:"authorize",bindingFingerprint:grant.bindingFingerprint})).toEqual({ok:true});expect(h.resolve).toHaveBeenCalledOnce();expect(await call({...b,action:"complete"})).toEqual({ok:true});expect(await call({...b,action:"authorize",bindingFingerprint:grant.bindingFingerprint})).toBeNull();expect(run?.status).toBe("succeeded");
 });
 it("rejects wrong actor, history, expiry, extra fields and missing ticket key before admission",async()=>{
  const b=await base();h.query.mockClear();for(const change of [{actorKey:"u:"+"0".repeat(64)},{snapshotSha256:"0".repeat(64)},{history:[]},{password:"untrusted"},{ticket:b.ticket+"x"}])expect(await call({...b,action:"admit",history,...change})).toBeNull();expect(await call({...b,action:"admit",history},{...env,ZOEBUILD_APP_DB_DEVELOPMENT_MIGRATION_KEY:"invalid"})).toBeNull();expect(h.query).not.toHaveBeenCalled();expect(h.admit).not.toHaveBeenCalled();
 });
 it("rejects changed checkpoint, execution, allocation and vault reference",async()=>{
  const b=await base();await call({...b,action:"admit",history});h.query.mockResolvedValueOnce([{ok:true}]).mockResolvedValueOnce([{ok:false}]);expect(await call({...b,action:"resolve"})).toBeNull();h.active.mockRejectedValueOnce(Error("stopped"));expect(await call({...b,action:"resolve"})).toBeNull();h.project.mockResolvedValueOnce({resources:[{...row(),secretRef:"zoebuild-secret:v1:rotated"}]});expect(await call({...b,action:"resolve"})).toBeNull();expect(h.resolve).not.toHaveBeenCalled();expect(run?.status).toBe("queued");
 });
 it("never opens credentials on busy database or a failed post-claim recheck",async()=>{
  const b=await base();await call({...b,action:"admit",history});h.plan.mockRejectedValueOnce(Error("busy"));expect(await call({...b,action:"resolve"})).toBeNull();expect(h.claim).not.toHaveBeenCalled();h.plan.mockResolvedValueOnce({kind:"initial"}).mockRejectedValueOnce(Error("busy after claim"));expect(await call({...b,action:"resolve"})).toBeNull();expect(run?.status).toBe("running");expect(h.resolve).not.toHaveBeenCalled();expect(await call({...b,action:"resolve"})).toBeNull();
 });
 it("cannot replace an admitted ticket, and cannot reissue a journaled attempt",async()=>{
  const b=await base();await call({...b,action:"admit",history});const data=readDevelopmentMigrationTicket(b.ticket,key)!;const changed=signDevelopmentMigrationTicket({...data,expiresAtMs:data.expiresAtMs-1000},key);expect(await call({...b,ticket:changed,action:"resolve"})).toBeNull();await expect(issue()).rejects.toThrow();expect(h.resolve).not.toHaveBeenCalled();
 });
 it("initial pilot does not authorize edits to previously migrated saved source",async()=>{
  await expect(issueInitialDevelopmentMigrationTicket(prisma as PrismaClient,{...prepared,savedHasMigrationSql:true},executionId,attemptId,env)).rejects.toThrow();expect(h.query).not.toHaveBeenCalled();
 });
});

it("requires database fence after claim and during migration polling and completion",async()=>{
 const b=await base();await call({...b,action:"admit",history});h.fenceSet.mockRejectedValueOnce(Error("unconfirmed fence"));
 expect(await call({...b,action:"resolve"})).toBeNull();expect(run?.status).toBe("running");expect(h.resolve).not.toHaveBeenCalled();
});
it("denies polling and completion if the claimed database fence disappears",async()=>{
 const b=await base();await call({...b,action:"admit",history});const grant=await call({...b,action:"resolve"});if(!grant||!("bindingFingerprint" in grant))throw Error("missing grant");
 expect(h.fenceSet).toHaveBeenCalledOnce();h.fenceState.mockResolvedValue({state:"open",binding:null});
 expect(await call({...b,action:"authorize",bindingFingerprint:grant.bindingFingerprint})).toBeNull();expect(await call({...b,action:"complete"})).toBeNull();expect(h.complete).not.toHaveBeenCalled();
});

it("uses the trusted executor for existing data with no credential release, and never repeats the journaled attempt",async()=>{
 const b=await base(),original=readDevelopmentMigrationTicket(b.ticket,key)!;
 const sql='ALTER TABLE "Product" ADD COLUMN "sku" TEXT;';
 const next=[...history,{name:"next",checksum:createHash("sha256").update(sql).digest("hex")}];
 const t={...original,baseline:history,history:next};const request={...b,ticket:signDevelopmentMigrationTicket(t,key)};
 const evidence={observation:{},baseline:{},verificationResourceId:"verification-resource",verificationAllocationId:"c".repeat(32),recovery:{},archive:{}};
 h.copied.mockResolvedValue(evidence);h.observe.mockResolvedValue({});h.plan.mockResolvedValue({kind:"append"});h.trustedApply.mockImplementation(async input=>{expect(await input.observation.authorize()).toBe(true);});
 expect(await call({...request,action:"preflight"})).toEqual({ok:true,mode:"trusted-additive"});
 expect(await call({...request,action:"admit",history:next})).toEqual({ok:true});
 expect(await call({...request,action:"resolve"})).toBeNull();expect(await call({...request,action:"complete"})).toBeNull();
 const pending=[{path:"prisma/migrations/next/migration.sql",content:sql}];
 expect(await call({...request,action:"trusted-apply",files:[{...pending[0],content:"DROP TABLE \"Product\";"}]})).toBeNull();expect(h.claim).not.toHaveBeenCalled();
 expect(await call({...request,action:"trusted-apply",files:pending})).toEqual({ok:true});expect(run?.status).toBe("succeeded");expect(h.trustedApply).toHaveBeenCalledOnce();expect(h.resolve).not.toHaveBeenCalled();
 expect(await call({...request,action:"trusted-apply",files:pending})).toBeNull();expect(h.trustedApply).toHaveBeenCalledOnce();
});
it("rejects stale copied data before journal admission",async()=>{
 const b=await base(),original=readDevelopmentMigrationTicket(b.ticket,key)!;const request={...b,ticket:signDevelopmentMigrationTicket({...original,baseline:history},key)};
 h.copied.mockResolvedValue({observation:{},baseline:{}});h.observe.mockRejectedValue(Error("changed data"));
 expect(await call({...request,action:"admit",history})).toBeNull();expect(h.admit).not.toHaveBeenCalled();expect(h.claim).not.toHaveBeenCalled();expect(h.trustedApply).not.toHaveBeenCalled();
});

it("binds production migration SQL to DB17 identity before accepting a signed ticket",async()=>{
 const b=await base();h.query.mockClear();h.project.mockClear();h.active.mockClear();
 const productionEnv={...env,NODE_ENV:"production",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"456",UPSTASH_REDIS_REST_URL:"https://example.invalid",UPSTASH_REDIS_REST_TOKEN:"fixture",ZOEBUILD_APP_DB_ADMIN_HOST:"10.10.0.8"};
 // The old development endpoint must fail before any platform query.
 expect(await call({...b,action:"preflight"},{...productionEnv,ZOEBUILD_APP_DB_ADMIN_HOST:env.ZOEBUILD_APP_DB_ADMIN_HOST})).toBeNull();
 expect(h.query).not.toHaveBeenCalled();
 h.query.mockResolvedValueOnce([{ok:false}]);
 expect(await call({...b,action:"preflight"},productionEnv)).toBeNull();
 const [sql,...args]=h.query.mock.calls[0]!;expect(sql.join("?")).toContain("current_setting('server_version_num')");expect(args).toEqual(["zoeskoul",5432,"zoeskoul_app","zoeskoul_app",platformPostgres.major,"456"]);
 expect(h.project).not.toHaveBeenCalled();expect(h.active).not.toHaveBeenCalled();expect(h.resolve).not.toHaveBeenCalled();
});
