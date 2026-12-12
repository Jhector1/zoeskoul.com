import "server-only";
import {isDeepStrictEqual} from "node:util";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
import type {StandaloneDatabaseAdminConfiguration,VerificationDatabaseScope} from "@zoeskoul/platform-server/projects/standaloneDatabaseCoordinator";
import type {DevelopmentMigrationTicket} from "./standaloneDevelopmentMigrationTicket";
import {resolveActiveStandaloneRuntimePlan} from "./standaloneActiveRuntimePlan";
import {parseExistingDataCopyPlan,readExistingDataCopy} from "./standaloneExistingDataVerification";
import {parseExpectedMigrationHistory,verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint} from "./standaloneVerificationMigrationJournal";
import {parseRuntimeEvidence,runtimeEvidenceMatchesPlan} from "./standaloneVerificationRuntimeJournal";
import type {ExistingDataObservation} from "./standaloneDevelopmentDataPreservation";
/** Re-derive the copy and successful runtime proof from durable state, not Runner input. */
export async function readTrustedExistingDataApply(client:PrismaClient,ticket:DevelopmentMigrationTicket,admin:StandaloneDatabaseAdminConfiguration,env:Readonly<Record<string,string|undefined>>){
 const {ownerId,projectId,sourceVersion,snapshotSha256,allocationId}=ticket;
 const secret=env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 if(!secret||!ticket.baseline.length)return null;
 const active=await resolveActiveStandaloneRuntimePlan(client,{ownerId,projectId,sourceVersion,snapshotSha256},env);
 if(!active||active.executionId!==ticket.executionId||active.operationId!==ticket.operationId||active.checkpointSha256!==ticket.checkpointSha256)return null;
 const attemptId=active.attemptId;
 const scope:VerificationDatabaseScope={ownerId,projectId,sourceVersion,snapshotSha256,attemptId};
 const resources=await client.buildResource.findMany({where:{buildProjectId:projectId,type:"database",provider:"zoebuild-independent-postgres-v1",config:{path:["environment"],equals:"verification"},AND:[{config:{path:["attemptId"],equals:attemptId}}]},select:{id:true,status:true,providerRef:true,secretRef:true,config:true}});
 const row=resources[0],c=row?.config;
 if(resources.length!==1||row?.status!=="ready"||typeof row.providerRef!=="string"||!/^[a-f0-9]{32}$/.test(row.providerRef)||row.providerRef===allocationId||typeof row.secretRef!=="string"||!row.secretRef.startsWith("zoebuild-secret:v1:")||!c||typeof c!=="object"||Array.isArray(c)||c.schemaVersion!==1||c.environment!=="verification"||c.ownerId!==ownerId||c.clusterSystemId!==admin.fence.applicationSystemId||c.allocationId!==row.providerRef||c.attemptId!==attemptId||c.snapshotSha256!==snapshotSha256||c.sourceVersion!==sourceVersion||typeof c.expiresAtMs!=="number"||!Number.isSafeInteger(c.expiresAtMs)||c.expiresAtMs<=Date.now()||c.database!==deriveAppDatabaseNames(projectId,"verification",row.providerRef).database||typeof c.migrationSecretRef!=="string"||!c.migrationSecretRef.startsWith("zoebuild-secret:v1:")||c.migrationSecretRef===row.secretRef)return null;
 const plan=parseExistingDataCopyPlan(c.existingDataVerification);
 if(!plan||!isDeepStrictEqual(plan,{baseline:ticket.baseline,target:ticket.history}))return null;
 const copied=await readExistingDataCopy(client,scope,row.id,row.providerRef,plan,env);
 if(!copied||copied.evidence.sourceAllocationId!==allocationId||copied.evidence.clusterSystemId!==admin.fence.applicationSystemId)return null;
 const fingerprint=verificationMigrationBindingFingerprint(scope,{id:row.id,providerRef:row.providerRef,secretRef:row.secretRef,migrationSecretRef:c.migrationSecretRef,database:c.database as string,clusterSystemId:admin.fence.applicationSystemId,expiresAtMs:c.expiresAtMs},secret,plan);
 const common={buildProjectId:projectId,sourceVersion,status:"succeeded" as const,errorCode:null,completedAt:{not:null}};
 const migration=await client.buildRun.findFirst({where:{...common,id:attemptId,operation:"migrate",provider:"zoebuild-verification-migration-v1"},select:{meta:true,completedAt:true}});
 const runtime=await client.buildRun.findFirst({where:{...common,id:`runtime:${attemptId}`,operation:"test",provider:"zoebuild-verification-runtime-v1"},select:{meta:true,completedAt:true}});
 const m=migration?.meta,v=runtime?.meta;
 if(!m||typeof m!=="object"||Array.isArray(m)||m.kind!=="zoebuild-verification-migration-v1"||m.ownerId!==ownerId||m.resourceId!==row.id||m.snapshotSha256!==snapshotSha256||m.bindingFingerprint!==fingerprint||!isDeepStrictEqual(parseExpectedMigrationHistory(m.history),ticket.history))return null;
 if(!v||typeof v!=="object"||Array.isArray(v)||v.kind!=="zoebuild-verification-runtime-v1"||v.ownerId!==ownerId||v.resourceId!==row.id||v.snapshotSha256!==snapshotSha256||typeof v.executionId!=="string"||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/).test(v.executionId)||v.operationId!==ticket.operationId||v.checkpointSha256!==ticket.checkpointSha256||v.bindingFingerprint!==verificationRuntimeBindingFingerprint(fingerprint,active.plan,secret)||v.browserSha256!==active.plan.browserSha256||v.apiSha256!==active.plan.apiSha256||v.commerceRequired!==active.plan.commerceRequired||v.verificationMode!==active.plan.verificationMode||v.readbackSha256!==active.plan.readbackSha256||v.readbackCount!==active.plan.checks.length||"rejection" in v)return null;
 const evidence=parseRuntimeEvidence(v.evidence),now=Date.now();
 if(!evidence||!runtimeEvidenceMatchesPlan(evidence,active.plan)||!migration?.completedAt||!runtime?.completedAt||migration.completedAt>runtime.completedAt||runtime.completedAt.getTime()>now||now-runtime.completedAt.getTime()>30*60_000||c.expiresAtMs<=now)return null;
 const observation:ExistingDataObservation={scope,admin,environment:"development",allocationId,database:deriveAppDatabaseNames(projectId,"development",allocationId).database,history:ticket.baseline,evidenceKey:copied.key,authorize:async()=>false};
 return {observation,baseline:copied.evidence,verificationResourceId:row.id,verificationAllocationId:row.providerRef,recovery:copied.recovery,archive:copied.recoveryArchive};
}
