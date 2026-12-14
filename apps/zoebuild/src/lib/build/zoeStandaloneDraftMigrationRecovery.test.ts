import {createHash} from "node:crypto";
import {beforeEach,describe,expect,it,vi} from "vitest";
import {prepareOwnedStandaloneDraftMigration} from "./zoeStandaloneDraftMigration";

const h=vi.hoisted(()=>({prepare:vi.fn(),admin:vi.fn(),verify:vi.fn(),journal:vi.fn(),allocate:vi.fn(),copy:vi.fn(),readCopy:vi.fn(),baseline:vi.fn(),active:vi.fn(),quiescent:vi.fn(),dispatch:vi.fn(),authorize:vi.fn()}));
vi.mock("server-only",()=>({}));
vi.mock("./zoeStandaloneDraftDependencies",()=>({prepareOwnedStandaloneDraftDependencies:h.prepare}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:h.admin,verifyStandaloneDatabaseAdmission:h.verify,createStandaloneDatabaseJournal:h.journal,ensureVerificationDatabase:h.allocate}));
vi.mock("./standaloneExistingDataVerification",()=>({parseExistingDataCopyPlan:(v:unknown)=>v,readExistingDataCopy:h.readCopy,assertCopiedBaselinePreserved:h.baseline,prepareExistingDataVerificationCopy:h.copy}));
vi.mock("./standaloneActiveRuntimePlan",()=>({readActiveStandaloneRuntimePlan:h.active}));
vi.mock("./standaloneSyntheticBrowserDebug",()=>({confirmRunnerQuiescent:h.quiescent}));
vi.mock("./standaloneVerificationDatabaseAuthority",()=>({standaloneVerificationDatabaseAllowed:h.authorize}));
vi.mock("./buildExecutorValidation",()=>({executeScopedVerificationMigrationAtRunner:h.dispatch}));
vi.mock("./zoeStandaloneDraftAuthority",()=>({}));
vi.mock("./zoeBrowserDebugAgent",()=>({}));
vi.mock("./standaloneInitialDevelopmentApplyOrder",()=>({}));
vi.mock("./standaloneAdditiveMigrationPolicy",()=>({compilePendingAdditiveMigrations:()=>[]}));
vi.mock("@zoeskoul/build-executor-contracts",()=>({requiresCandidateCommerceVerification:()=>false,hasCandidateCommerceTransport:()=>false}));
vi.mock("./standaloneVerificationRuntimeJournal",()=>({}));
vi.mock("./zoeVerifiedCandidateEvidence",()=>({candidateCommitRequestDigest:(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex")}));
const digest=(v:unknown)=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const ownerId="fixture-owner",projectId="fixture-project",sourceVersion=2,attemptId="12345678-1234-4234-8234-123456789abc",executionId="12345678-1234-4234-8234-123456789abd",operationId=`zb:edit:${projectId}:12345678-1234-4234-8234-123456789abe`;
const checkpointSha256="b".repeat(64),allocationId="a".repeat(32),resourceId="fixture-resource";
const sql="CREATE TABLE item (id integer PRIMARY KEY);";
const files=[{path:"package.json",content:'{"dependencies":{"prisma":"7.8.0"}}'},{path:"prisma.config.ts",content:"export default {};"},{path:"prisma/schema.prisma",content:'datasource db { provider = "postgresql" }'},{path:"prisma/migrations/initial/migration.sql",content:sql}];
const snapshotSha256=digest({files,binaryFiles:[]}),history=[{name:"initial",checksum:createHash("sha256").update(sql).digest("hex")}];
const scope={ownerId,projectId,sourceVersion,attemptId,snapshotSha256};
const copyPlan={baseline:history,target:history};
const copyReceipt={evidence:{clusterSystemId:"123",seal:"c".repeat(64)},recoveryArchive:{seal:"d".repeat(64)}};
const active={executionId,operationId,checkpointSha256};
let resource: {id:string;status:string;providerRef:string;config:Record<string,unknown>};
let migrationClaim:boolean,runtimeClaim:boolean,duplicates:boolean,owned:boolean;
let client: unknown;
const plan=()=>prepareOwnedStandaloneDraftMigration({client,access:{userId:ownerId,entitlements:[]},buildProjectId:projectId,operationId,baseVersion:sourceVersion,approvedCheckpointSha256:checkpointSha256,executionId,assertDatabaseAuthorization:async()=>{}} as unknown as Parameters<typeof prepareOwnedStandaloneDraftMigration>[0]);
beforeEach(()=>{
 vi.resetAllMocks();migrationClaim=false;runtimeClaim=false;duplicates=false;owned=true;
 resource={id:resourceId,status:"ready",providerRef:allocationId,config:{schemaVersion:1,environment:"verification",ownerId,clusterSystemId:"123",allocationId,attemptId,sourceVersion,snapshotSha256,expiresAtMs:Date.now()+60000,existingDataVerification:copyPlan}};
 const workspace={fixture:true};
 h.prepare.mockResolvedValue({state:"dependencies-prepared-unverified",workspace,workspaceSha256:digest(workspace),snapshotSha256,ownerId,projectId,baseVersion:sourceVersion,operationId,checkpointSha256,savedHasMigrationSql:true,savedMigrationHistory:history,specification:{requirements:{commerce:false}},request:{buildProjectId:projectId,sourceVersion,stackId:"tanstack-start-v1",templateId:"tanstack-start-v1",files},assertCurrent:async()=>{if(!owned)throw Error("stale");}});
 h.admin.mockReturnValue({fence:{applicationSystemId:"123",platformSystemId:"456"}});h.verify.mockResolvedValue(undefined);h.authorize.mockReturnValue(true);h.active.mockImplementation(async()=>structuredClone(active));h.readCopy.mockImplementation(async()=>structuredClone(copyReceipt));h.quiescent.mockResolvedValue(true);
 h.baseline.mockImplementation(async({authorize})=>{if(!await authorize())throw Error("copy binding lost");});
 client={buildProject:{findFirst:vi.fn(async()=>owned?{id:projectId}:null)},buildResource:{findFirst:vi.fn(async()=>({id:resource.id})),findMany:vi.fn(async()=>duplicates?[structuredClone(resource),structuredClone(resource)]:[structuredClone(resource)])},buildRun:{findFirst:vi.fn(async({where,select})=>{
  if(where.id===`runtime:${attemptId}`)return runtimeClaim?{id:where.id}:null;
  if(where.id!==attemptId||!migrationClaim)return null;
  return select.meta?{meta:{kind:"zoebuild-verification-migration-v1",ownerId,resourceId,snapshotSha256,bindingFingerprint:"e".repeat(64),history}}:{id:attemptId};
 })}};
 h.dispatch.mockImplementation(async()=>{if(migrationClaim)throw Error("duplicate migration");migrationClaim=true;return {state:"migration-history-verified",projectId,sourceVersion,attemptId,snapshotSha256};});
});

describe("completed isolated copy awaiting first migration",()=>{
 it("observes a completed copy without claiming migration success, then admits exactly the first migration",async()=>{
  const p=await plan();expect(await p.canResumeCopiedMigration(attemptId)).toBe(true);expect(await p.observeScopedMigration(attemptId)).toBeNull();expect(h.dispatch).not.toHaveBeenCalled();
  expect(await p.executeScopedMigration(attemptId)).toMatchObject({state:"migration-history-verified-unpromoted",resourceId,attemptId});
  expect(h.quiescent).toHaveBeenCalledWith(scope);expect(h.baseline).toHaveBeenCalledOnce();expect(h.dispatch).toHaveBeenCalledOnce();expect(h.allocate).not.toHaveBeenCalled();expect(h.copy).not.toHaveBeenCalled();
  expect(await p.canResumeCopiedMigration(attemptId)).toBe(false);await expect((await plan()).executeScopedMigration(attemptId)).rejects.toThrow();expect(h.dispatch).toHaveBeenCalledOnce();
 });
 it("denies missing copy evidence, mismatched scope, expired or duplicate allocations and any prior claim",async()=>{
  for(const defect of ["copy","owner","snapshot","expiry","duplicate","migration","runtime","operation","checkpoint","stale"]){
   const original=structuredClone(resource);migrationClaim=false;runtimeClaim=false;duplicates=false;owned=true;h.readCopy.mockResolvedValue(copyReceipt);h.active.mockResolvedValue(active);
   if(defect==="copy")h.readCopy.mockResolvedValue(null);
   if(defect==="owner")resource.config.ownerId="other";
   if(defect==="snapshot")resource.config.snapshotSha256="f".repeat(64);
   if(defect==="expiry")resource.config.expiresAtMs=1;
   if(defect==="duplicate")duplicates=true;
   if(defect==="migration")migrationClaim=true;
   if(defect==="runtime")runtimeClaim=true;
   if(defect==="operation")h.active.mockResolvedValue({...active,operationId:"other"});
   if(defect==="checkpoint")h.active.mockResolvedValue({...active,checkpointSha256:"f".repeat(64)});
   const p=await plan();if(defect==="stale")owned=false;
   expect(await p.canResumeCopiedMigration(attemptId)).toBe(false);await expect(p.executeScopedMigration(attemptId)).rejects.toThrow();resource=original;
  }
  expect(h.dispatch).not.toHaveBeenCalled();expect(h.allocate).not.toHaveBeenCalled();expect(h.copy).not.toHaveBeenCalled();
 });
 it("does not dispatch if Runner is not quiescent",async()=>{h.quiescent.mockResolvedValue(false);await expect((await plan()).executeScopedMigration(attemptId)).rejects.toThrow();expect(h.baseline).not.toHaveBeenCalled();expect(h.dispatch).not.toHaveBeenCalled();});
 it("does not dispatch on failed baseline or archive verification",async()=>{h.baseline.mockRejectedValue(Error("baseline mismatch"));await expect((await plan()).executeScopedMigration(attemptId)).rejects.toThrow();expect(h.dispatch).not.toHaveBeenCalled();});
 it("rechecks the exact copy and absence of a claim after the baseline check",async()=>{h.baseline.mockImplementation(async()=>{migrationClaim=true;});await expect((await plan()).executeScopedMigration(attemptId)).rejects.toThrow();expect(h.dispatch).not.toHaveBeenCalled();});
 it("rejects a changed copy seal during the baseline check",async()=>{h.baseline.mockImplementation(async()=>{h.readCopy.mockResolvedValue({...copyReceipt,evidence:{...copyReceipt.evidence,seal:"f".repeat(64)}});});await expect((await plan()).executeScopedMigration(attemptId)).rejects.toThrow();expect(h.dispatch).not.toHaveBeenCalled();});
});
