import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import { beforeEach, describe, expect, it, vi } from "vitest";
const h=vi.hoisted(()=>({privileges:vi.fn(),query:vi.fn(),project:vi.fn(),verify:vi.fn(),admin:vi.fn(),actor:vi.fn(),resolve:vi.fn(),saved:vi.fn(),request:vi.fn(),observe:vi.fn(),fenceState:vi.fn(),reopen:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({observeDevelopmentRuntimeFence:h.fenceState,assertIndependentRuntimePrivileges:h.privileges,deriveAppDatabaseNames:()=>({database:`zb_${"c".repeat(40)}`,runtimeRole:`zb_${"c".repeat(40)}_r`,migrationRole:`zb_${"c".repeat(40)}_m`})}));
vi.mock("./standaloneDevelopmentMigrationJournal",async(original)=>({...await original<typeof import("./standaloneDevelopmentMigrationJournal")>(),reopenPromotedDevelopmentRuntime:h.reopen}));
vi.mock("./readBuildProjects",()=>({createPrismaBuildProjectReader:()=>({getOwnedBuildProject:h.saved})}));
vi.mock("@zoeskoul/build-preparation",()=>({createRegisteredDetachedProductionBuildJob:h.request}));
vi.mock("./standaloneVerificationMigrationJournal",async(importOriginal)=>({...await importOriginal<typeof import("./standaloneVerificationMigrationJournal")>(),observeStandaloneMigrationHistory:h.observe}));
vi.mock("@zoeskoul/platform-server/prisma",()=>({prisma:{$queryRaw:h.query,buildProject:{findFirst:h.project}}}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.verify,createStandaloneDatabaseCredentialResolver:()=>({withRuntimeCredential:h.resolve})}));
vi.mock("@/lib/server/runnerActorKey",()=>({requireRunnerActorKey:h.actor}));
import { parseStandaloneDatabaseRuntimeRequest, resolveStandaloneDatabaseRuntimeAuthority, standaloneDatabaseRuntimeConfigured, StandaloneDatabaseRuntimeAuthorityUnavailable } from "./standaloneDatabaseRuntimeAuthority";
const actorKey=`u:${"a".repeat(64)}`,projectId="pilot-project",ownerId="test-owner",allocationId="b".repeat(32),database=`zb_${"c".repeat(40)}`;
const req={action:"resolve",actorKey,projectId,sourceVersion:2};
const env={NODE_ENV:"development",DATABASE_URL:"postgresql://user:password@127.0.0.1:55432/learnoir_db?schema=public",ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(40),ZOEBUILD_APP_DB_ADMIN_HOST:"127.0.0.1",ZOEBUILD_APP_DB_ADMIN_PORT:"55434",ZOEBUILD_APP_DB_ADMIN_CA_B64:Buffer.from("-----BEGIN CERTIFICATE-----").toString("base64")};
const row=()=>({id:"resource-1",status:"ready",providerRef:allocationId,secretRef:"zoebuild-secret:v1:runtime",config:{schemaVersion:1,environment:"development",ownerId,clusterSystemId:"123",allocationId,database,migrationSecretRef:"zoebuild-secret:v1:migration"}});
const project=()=>({codeProject:{ownerId},resources:[row()]});
beforeEach(()=>{vi.resetAllMocks();h.fenceState.mockResolvedValue({state:"open",binding:null});h.reopen.mockResolvedValue(undefined);h.privileges.mockResolvedValue(undefined);h.query.mockImplementation(async(sql:TemplateStringsArray)=>sql.join("?").includes("AS blocked")?[{blocked:false}]:[{ok:true}]);h.project.mockImplementation(async()=>project());h.actor.mockResolvedValue(actorKey);h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456",maintenanceDatabase:"postgres"}});h.verify.mockResolvedValue(undefined);h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:2,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{}});h.request.mockReturnValue({request:{files:[{path:"prisma.config.ts",content:"config"},{path:"prisma/schema.prisma",content:"schema"},{path:"prisma/migrations/init/migration.sql",content:"SELECT 1;"}]}});h.observe.mockResolvedValue(undefined);h.resolve.mockImplementation(async(input,consume)=>{if(!await input.authorize(input.scope,"runtime"))throw Error("revoked");return consume({purpose:"runtime",allocationId,database,username:database+"_r",password:"d".repeat(64)});});});
describe("Scoped development database authority",()=>{
  it("rejects extra job fields, migration requests, malformed identity and source revision",()=>{for(const v of [{...req,password:"client"},{...req,action:"migration"},{...req,sourceVersion:0},{...req,actorKey:"not-service"}])expect(parseStandaloneDatabaseRuntimeRequest(v)).toBeNull();});
  it("requires the verified local development environment and service secret, not a project selector",async()=>{for(const e of [{...env,NODE_ENV:"production"},{...env,ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"short"},{...env,DATABASE_URL:"postgresql://localhost:5432/production"}])expect(await resolveStandaloneDatabaseRuntimeAuthority(req,e)).toBeNull();expect(h.query).not.toHaveBeenCalled();expect(standaloneDatabaseRuntimeConfigured(projectId,env)).toBe(true);expect(standaloneDatabaseRuntimeConfigured("another-project",env)).toBe(true);});
  it("refuses stale/foreign/invalid platform identity and ambiguous resource",async()=>{h.query.mockResolvedValueOnce([{ok:false}]);expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();h.project.mockResolvedValueOnce(null);expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();h.actor.mockResolvedValueOnce(`u:${"z".repeat(64)}`.replace(/z/g,"e"));expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();h.project.mockResolvedValueOnce({...project(),resources:[row(),row()]});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.resolve).not.toHaveBeenCalled();});
  it("reuses runtime vault resolver and returns no migration, admin or vault metadata",async()=>{const value=await resolveStandaloneDatabaseRuntimeAuthority(req,env);expect(value).toMatchObject({ok:true,database,username:database+"_r",password:"d".repeat(64),port:55434});expect(Object.keys(value!).sort()).toEqual(["bindingFingerprint","caPem","database","ok","password","port","username"]);expect(h.verify).toHaveBeenCalledOnce();expect(h.resolve).toHaveBeenCalledOnce();expect(h.project.mock.calls[0]![0].where.codeProject).toMatchObject({currentVersion:2,visibility:"private",scopeKind:"personal",archivedAt:null});});
  it("checks fresh authorization without reading the vault, and denies changed binding",async()=>{const value=await resolveStandaloneDatabaseRuntimeAuthority(req,env);if(!value||!("bindingFingerprint" in value))throw Error("missing fixture grant");const poll={...req,action:"authorize",bindingFingerprint:value.bindingFingerprint};h.resolve.mockClear();expect(await resolveStandaloneDatabaseRuntimeAuthority(poll,env)).toEqual({ok:true});h.project.mockResolvedValueOnce({...project(),resources:[{...row(),secretRef:"zoebuild-secret:v1:rotated"}]});expect(await resolveStandaloneDatabaseRuntimeAuthority(poll,env)).toBeNull();h.project.mockResolvedValueOnce({...project(),resources:[{...row(),status:"revoked"}]});expect(await resolveStandaloneDatabaseRuntimeAuthority(poll,env)).toBeNull();expect(h.resolve).not.toHaveBeenCalled();});
  it("denies missing table privileges after saved history and before runtime vault",async()=>{h.privileges.mockRejectedValueOnce(Error("APP_DATABASE_RUNTIME_PRIVILEGES_MISSING"));expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.observe).toHaveBeenCalledOnce();expect(h.privileges).toHaveBeenCalledOnce();expect(h.resolve).not.toHaveBeenCalled();});
  it("rejects revoked access during vault resolution",async()=>{h.resolve.mockImplementationOnce(async(input,consume)=>{h.project.mockResolvedValueOnce(null);if(!await input.authorize(input.scope,"runtime"))throw Error("denied");return consume({});});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();});
  it("requires exact saved migration history before opening the vault",async()=>{h.observe.mockRejectedValueOnce(Error("history mismatch"));expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.resolve).not.toHaveBeenCalled();expect(h.observe).toHaveBeenCalledWith(expect.objectContaining({environment:"development",database,allocationId,history:[{name:"init",checksum:expect.stringMatching(/^[a-f0-9]{64}$/)}]}));});
  it("denies stale saved revision, missing migration source and invalid allocation before vault resolution",async()=>{h.saved.mockResolvedValueOnce({buildProjectId:projectId,sourceVersion:1});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();h.request.mockReturnValueOnce({request:{files:[]}});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();h.project.mockResolvedValueOnce({...project(),resources:[{...row(),config:{...row().config,database:"other"}}]});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.observe).not.toHaveBeenCalled();expect(h.resolve).not.toHaveBeenCalled();});
  it("rechecks scope after read-only observation before credential resolution",async()=>{h.observe.mockImplementationOnce(async()=>{h.project.mockResolvedValueOnce(null);});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.resolve).not.toHaveBeenCalled();});

});

it("blocks both runtime grant and authorization poll during unresolved development migration or unpromoted readiness",async()=>{const granted=await resolveStandaloneDatabaseRuntimeAuthority(req,env);if(!granted||!("bindingFingerprint" in granted))throw Error("fixture grant missing");h.query.mockImplementation(async(sql:TemplateStringsArray)=>sql.join("?").includes("AS blocked")?[{blocked:true}]:[{ok:true}]);h.resolve.mockClear();expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(await resolveStandaloneDatabaseRuntimeAuthority({...req,action:"authorize",bindingFingerprint:granted.bindingFingerprint},env)).toBeNull();expect(h.resolve).not.toHaveBeenCalled();});

it("does not release runtime credentials when the promoted fence cannot be reconciled",async()=>{h.fenceState.mockResolvedValue({state:"suspended",binding:"a".repeat(64)});h.reopen.mockRejectedValueOnce(Error("no promoted journal"));expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toBeNull();expect(h.reopen).toHaveBeenCalledOnce();expect(h.resolve).not.toHaveBeenCalled();});
it("restores a durably promoted fence before ordinary runtime history and ACL admission",async()=>{h.fenceState.mockResolvedValue({state:"suspended",binding:"a".repeat(64)});expect(await resolveStandaloneDatabaseRuntimeAuthority(req,env)).toMatchObject({ok:true});expect(h.reopen).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({binding:"a".repeat(64),resourceId:"resource-1",allocationId}));expect(h.reopen.mock.invocationCallOrder[0]).toBeLessThan(h.resolve.mock.invocationCallOrder[0]!);});


it("does not turn a failed database authority query into revocation",async()=>{
  const grant=await resolveStandaloneDatabaseRuntimeAuthority(req,env);
  if(!grant||!("bindingFingerprint" in grant))throw Error("fixture grant missing");
  const poll={...req,action:"authorize",bindingFingerprint:grant.bindingFingerprint};
  h.query.mockRejectedValueOnce(Error("temporary query failure"));
  await expect(resolveStandaloneDatabaseRuntimeAuthority(poll,env)).rejects.toBeInstanceOf(StandaloneDatabaseRuntimeAuthorityUnavailable);
  await expect(resolveStandaloneDatabaseRuntimeAuthority(poll,env)).resolves.toEqual({ok:true});
  h.project.mockResolvedValueOnce(null);
  await expect(resolveStandaloneDatabaseRuntimeAuthority(poll,env)).resolves.toBeNull();
});


describe("database saved revision transition authority",()=>{
 it("suspends an authenticated superseded fingerprint but never authorizes the stale source",async()=>{
   const original=await resolveStandaloneDatabaseRuntimeAuthority(req,env);
   if(!original||!("bindingFingerprint" in original))throw Error("missing grant");
   const poll={...req,action:"authorize",bindingFingerprint:original.bindingFingerprint};
   h.project.mockResolvedValueOnce(null).mockResolvedValueOnce({...project(),codeProject:{ownerId,currentVersion:3}});
   await expect(resolveStandaloneDatabaseRuntimeAuthority(poll,env)).rejects.toBeInstanceOf(StandaloneDatabaseRuntimeAuthorityUnavailable);
   h.project.mockResolvedValueOnce(null).mockResolvedValueOnce({...project(),codeProject:{ownerId,currentVersion:3},resources:[{...row(),secretRef:"zoebuild-secret:v1:replaced"}]});
   expect(await resolveStandaloneDatabaseRuntimeAuthority(poll,env)).toBeNull();
 });
 it("requires the previous exact grant and the current saved history for rebind",async()=>{
   const original=await resolveStandaloneDatabaseRuntimeAuthority(req,env);
   if(!original||!("bindingFingerprint" in original))throw Error("missing grant");
   h.saved.mockResolvedValue({buildProjectId:projectId,sourceVersion:3,status:"draft",stackId:"tanstack-start-v1",specification:{stackId:"tanstack-start-v1"},workspace:{}});
   const rebind={...req,action:"rebind",sourceVersion:3,previousSourceVersion:2,previousBindingFingerprint:original.bindingFingerprint};
   const fresh=await resolveStandaloneDatabaseRuntimeAuthority(rebind,env);
   expect(fresh).toMatchObject({ok:true,database,username:database+"_r",password:"d".repeat(64)});
   expect(fresh).not.toMatchObject({bindingFingerprint:original.bindingFingerprint});
   h.resolve.mockClear();
   expect(await resolveStandaloneDatabaseRuntimeAuthority({...rebind,previousBindingFingerprint:"e".repeat(64)},env)).toBeNull();
   h.fenceState.mockResolvedValueOnce({state:"suspended",binding:{}});
   expect(await resolveStandaloneDatabaseRuntimeAuthority(rebind,env)).toBeNull();
   expect(h.reopen).not.toHaveBeenCalled();expect(h.resolve).not.toHaveBeenCalled();
 });
});

it("binds production runtime SQL to DB17 identity and denies mismatched live observations before credentials",async()=>{
 const productionEnv={...env,NODE_ENV:"production",DATABASE_URL:"postgresql://zoeskoul_app:fixture@zoeskoul-postgres17:5432/zoeskoul?schema=public",ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID:"456",UPSTASH_REDIS_REST_URL:"https://example.invalid",UPSTASH_REDIS_REST_TOKEN:"fixture"};
 h.query.mockResolvedValueOnce([{ok:false}]);
 expect(await resolveStandaloneDatabaseRuntimeAuthority(req,productionEnv)).toBeNull();
 const [sql,...args]=h.query.mock.calls[0]!;expect(sql.join("?")).toContain("current_setting('server_version_num')");expect(args).toEqual(["zoeskoul",5432,"zoeskoul_app","zoeskoul_app",platformPostgres.major,"456"]);
 expect(h.project).not.toHaveBeenCalled();expect(h.resolve).not.toHaveBeenCalled();
});
