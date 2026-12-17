import {beforeEach,describe,expect,it,vi} from "vitest";
import type {PrismaClient} from "@zoeskoul/db";
import {reconcileExpiredCopiedRuntime} from "./standaloneSyntheticBrowserDebug";
const h=vi.hoisted(()=>({
 owner:vi.fn(),check:vi.fn(),close:vi.fn(),checkpoint:vi.fn(),copy:vi.fn(),archive:vi.fn(),admit:vi.fn(),quiescent:vi.fn(),fence:vi.fn(),runner:vi.fn(),
 attempt:"12345678-1234-4123-8123-123456789abc",operation:"zb:edit:project:ab123456-1234-4123-8123-123456789abc",execution:"ab123456-1234-4123-8123-123456789abc",sha:"a".repeat(64),mf:"b".repeat(64),rf:"c".repeat(64),allocation:"d".repeat(32),
 history:[{name:"init",checksum:"e".repeat(64)}],plan:{browserSha256:"f".repeat(64),apiSha256:null,readbackSha256:"0".repeat(64)},
}));
vi.mock("server-only",()=>({}));
vi.mock("@zoeskoul/db",()=>({fenceIndependentVerificationDatabase:h.fence}));
vi.mock("@zoeskoul/db/zoe-generation-ownership",()=>({acquireZoeGenerationOwnership:h.owner}));
vi.mock("@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator",()=>({configuredStandaloneDatabaseAdmin:()=>({fence:{applicationSystemId:"123",platformSystemId:"456"},connect:()=>{}}),verifyStandaloneDatabaseAdmission:h.admit}));
vi.mock("./standaloneActiveRuntimePlan",()=>({readActiveStandaloneRuntimePlan:vi.fn()}));
vi.mock("./zoeAgentCheckpointStore",()=>({readOwnedZoeAgentCheckpoint:h.checkpoint}));
vi.mock("./standaloneDraftVerificationPlan",()=>({bindStandaloneDraftVerificationPlan:()=>({snapshotSha256:h.sha,plan:h.plan})}));
vi.mock("./standaloneExistingDataVerification",()=>({parseExistingDataCopyPlan:(x:unknown)=>x,readExistingDataCopy:h.copy}));
vi.mock("./standaloneExistingDataRecoveryArchive",()=>({verifyRecoveryArchive:h.archive}));
vi.mock("./standaloneVerificationRuntimeJournal",()=>({runtimeVerificationPlan:()=>h.plan,assertVerificationAllocationQuiescent:h.quiescent}));
vi.mock("./standaloneVerificationMigrationJournal",()=>({verificationMigrationBindingFingerprint:()=>h.mf,verificationRuntimeBindingFingerprint:()=>h.rf,parseExpectedMigrationHistory:(x:unknown)=>x}));
vi.mock("./zoeStandaloneDraftAuthority",()=>({syntheticBrowserDebugAttemptId:vi.fn(),approvedStandaloneMigrationAttempt:()=>h.attempt,readStandaloneDraftProject:async()=>true,resolveStandaloneRecoveryGeneration:async(tx:{buildRun:{findUnique:(a:unknown)=>Promise<{status:string}>}})=>(await tx.buildRun.findUnique({where:{id:`runtime:${h.attempt}`}})).status==="canceled"?1:0,RECONCILED_EXPIRED_RUNTIME:"APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED",RECONCILED_FENCED_RUNTIME:"fenced",VERIFICATION_RECOVERY_FENCE:"fence"}));
const env={ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET:"s".repeat(32)};
const id=()=>`runtime:${h.attempt}`;
function fixture(mode="ok"){
 const expiry=Date.now()-1000,startedAt=new Date(expiry-10000),completedAt=new Date(expiry-9000);
 const row={id:id(),buildProjectId:"project",sourceVersion:2,operation:"test",provider:"zoebuild-verification-runtime-v1",status:"running",errorCode:null as string|null,completedAt:null as Date|null,startedAt,meta:{kind:"zoebuild-verification-runtime-v1",ownerId:"owner",resourceId:"resource",snapshotSha256:h.sha,bindingFingerprint:h.rf,executionId:h.execution,checkpointSha256:h.sha,operationId:h.operation,...h.plan}};
 const parent={id:h.execution,buildProjectId:"project",operation:"ai_edit",status:mode==="parent"?"running":"succeeded",startedAt:new Date(expiry-20000),completedAt,meta:{kind:"zoe-agent-execution-v1",userId:"owner",operationId:h.operation,sourceVersion:2}};
 const migration={id:h.attempt,buildProjectId:"project",sourceVersion:2,operation:"migrate",provider:"zoebuild-verification-migration-v1",status:"succeeded",errorCode:null,completedAt:new Date(expiry-11000),meta:{kind:"zoebuild-verification-migration-v1",ownerId:"owner",resourceId:"resource",snapshotSha256:h.sha,bindingFingerprint:h.mf,history:h.history}};
 const resource={id:"resource",buildProjectId:"project",provider:"zoebuild-independent-postgres-v1",type:"database",status:"ready",providerRef:h.allocation,secretRef:"zoebuild-secret:v1:r",config:{schemaVersion:1,environment:"verification",ownerId:"owner",sourceVersion:2,attemptId:h.attempt,snapshotSha256:h.sha,clusterSystemId:"123",allocationId:h.allocation,database:"candidate",migrationSecretRef:"zoebuild-secret:v1:m",expiresAtMs:mode==="unexpired"?Date.now()+60000:expiry,existingDataVerification:{baseline:h.history,target:h.history}}};
 const cp={sourceVersion:2,phase:"working",nextStep:5,contentSha256:mode==="checkpoint"?"wrong":h.sha,commitOutcome:null};
 const update=vi.fn(async({data}:{data:Record<string,unknown>})=>{if(mode==="cas")return {count:0};Object.assign(row,data);return {count:1};});
 const tx={buildRun:{findUnique:async({where}:{where:{id:string}})=>structuredClone(where.id===id()?row:where.id===h.execution?parent:migration),findMany:async()=>[],count:async()=>mode==="busy"?1:0,updateMany:update},buildResource:{findUnique:async()=>structuredClone(resource)},zoeBuildAgentCheckpoint:{findUnique:async()=>structuredClone(cp)},aiCreditReservation:{count:async()=>mode==="credits"?1:0},$queryRaw:async(sql:TemplateStringsArray)=>String(sql).includes("clock_timestamp")?[{now:new Date()}]:[{id:"project"}]};
 const client={...tx,$transaction:async(fn:(v:typeof tx)=>Promise<boolean>)=>{const before=structuredClone(row);try{return await fn(tx);}catch(e){Object.assign(row,before);throw e;}}} as unknown as PrismaClient;
 return {row,parent,migration,resource,cp,update,run:()=>reconcileExpiredCopiedRuntime(client,id(),env,{confirmRunner:h.runner,fenceDatabase:h.fence})};
}
beforeEach(()=>{vi.resetAllMocks();h.owner.mockResolvedValue({check:h.check,close:h.close});h.check.mockResolvedValue(undefined);h.close.mockResolvedValue(undefined);h.checkpoint.mockResolvedValue({sourceVersion:2,contentSha256:h.sha,draft:{funding:"free_generation",state:{}}});h.copy.mockResolvedValue({evidence:{clusterSystemId:"123",sourceAllocationId:"9".repeat(32)},recovery:{},recoveryArchive:{}});h.archive.mockImplementation(async(_a:unknown,_r:unknown,authorize:()=>Promise<boolean>)=>{expect(await authorize()).toBe(true);});h.runner.mockResolvedValue(true);});
describe("idle copied-data runtime reconciliation",()=>{
 it("fences only the expired candidate and preserves the checkpoint and migration",async()=>{const f=fixture(),migration=structuredClone(f.migration),resource=structuredClone(f.resource),checkpoint=structuredClone(f.cp);expect(await f.run()).toBe(true);expect(f.row.status).toBe("canceled");expect(f.row.errorCode).toBe("APP_DATABASE_VERIFICATION_EXPIRED_RUNTIME_RECONCILED");expect(f.row.meta).not.toHaveProperty("evidence");expect(f.migration).toEqual(migration);expect(f.resource).toEqual(resource);expect(f.cp).toEqual(checkpoint);expect(h.fence).toHaveBeenCalledWith(expect.anything(),expect.anything(),{projectId:"project",allocationId:h.allocation});expect(h.runner).toHaveBeenCalledTimes(2);expect(h.close).toHaveBeenCalledOnce();expect(await f.run()).toBe(false);});
 it("refuses busy ownership without touching the archive or journal",async()=>{h.owner.mockResolvedValue(null);const f=fixture();expect(await f.run()).toBe(false);expect(f.update).not.toHaveBeenCalled();expect(h.archive).not.toHaveBeenCalled();});
 it.each(["parent","busy","credits","checkpoint","unexpired","archive","runner","sessions","fence","cas"])("retains unknown outcomes for %s",async mode=>{const f=fixture(mode);if(mode==="archive")h.archive.mockRejectedValue(Error("archive"));if(mode==="runner")h.runner.mockResolvedValue(false);if(mode==="sessions")h.quiescent.mockRejectedValue(Error("sessions"));if(mode==="fence")h.fence.mockRejectedValue(Error("fence"));await expect(f.run()).rejects.toThrow();expect(f.row.status).toBe("running");expect(h.close).toHaveBeenCalledOnce();if(mode!=="cas")expect(f.update).not.toHaveBeenCalled();if(!["fence","cas"].includes(mode))expect(h.fence).not.toHaveBeenCalled();});
});
