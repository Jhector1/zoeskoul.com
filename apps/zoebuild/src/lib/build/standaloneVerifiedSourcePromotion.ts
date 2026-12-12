import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import {STANDALONE_RENDER_SMOKE_MODE,STANDALONE_SKIPPED_READBACK_SHA256} from "@zoeskoul/build-executor-contracts";
import "server-only";
import {requiresCandidateCommerceVerification} from "@zoeskoul/build-executor-contracts";
import {createHash} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import type {Prisma} from "@zoeskoul/db";
import type {WorkspaceStateV2} from "@zoeskoul/learner-workspace/ide/types";
import {createRegisteredWorkerVerificationJob} from "@zoeskoul/build-preparation";
import {parseProjectSpecification} from "@zoeskoul/build-application";
import {candidateCommitRequestDigest,ZOE_COMMIT_EVIDENCE_MAX_AGE_MS} from "./zoeVerifiedCandidateEvidence";
import {parseRuntimeEvidence,type RuntimeEvidence} from "./standaloneVerificationRuntimeJournal";
import {parseExpectedMigrationHistory,verificationMigrationBindingFingerprint,verificationRuntimeBindingFingerprint,type ExpectedMigration} from "./standaloneVerificationMigrationJournal";
import {consumeDevelopmentMigrationReadiness,lockDevelopmentMigrationReadiness} from "./standaloneDevelopmentMigrationJournal";
import {ZoeAgentCheckpointError} from "./zoeAgentCheckpointStore";
import type {ZoeAgentCommitScope} from "./zoeAgentCommitOutcome";

type Specification=Parameters<typeof createRegisteredWorkerVerificationJob>[0]["specification"];
type Scope=Readonly<{ownerId:string;buildProjectId:string;operationId:string;baseVersion:number;executionId:string;checkpointContentSha256:string;editsSha256:string}>;
export type StandalonePromotionProof=Scope & Readonly<{
 attemptId:string;resourceId:string;snapshotSha256:string;workspaceSha256:string;specification:Specification;
 history:readonly ExpectedMigration[];evidence:RuntimeEvidence;readbackSha256:string;readbackCount:number;
}>;
const SHA=/^[a-f0-9]{64}$/;
const ATTEMPT=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const issued=new WeakSet<StandalonePromotionProof>();
const locked=new WeakMap<object,Readonly<{proof:StandalonePromotionProof;deadline:number;development:Awaited<ReturnType<typeof lockDevelopmentMigrationReadiness>>}>>();
function need(value:unknown):asserts value {if(!value)throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");}
function frozen<T>(value:T):T {if(value&&typeof value==="object"){for(const child of Object.values(value))frozen(child);Object.freeze(value);}return value;}
function object(value:unknown):Record<string,unknown>|null{return value&&typeof value==="object"&&!Array.isArray(value)?value as Record<string,unknown>:null;}
/** The proof is not authority by itself: only the transaction below can
 * authorize promotion, using exact terminal journal and resource evidence. */
function promotionPlan(p:StandalonePromotionProof){
 return {browserSha256:p.evidence.browserSha256,apiSha256:p.evidence.apiSha256,readbackSha256:p.readbackSha256,...(p.evidence.verificationMode?{verificationMode:p.evidence.verificationMode}:{}),...(p.evidence.commerceReadVerified?{commerceRequired:true as const}:{})};
}
function assertCanonicalEvidence(p:StandalonePromotionProof){
 const secret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET;
 need(typeof secret==="string"&&secret.length>=32&&p.evidence.apiSha256===null&&p.evidence.apiSteps===0);
}
/** Only the private candidate bridge constructs this in-process proof after
 * observing both succeeded journals. It is not a transferable API receipt.
 * The transaction independently rechecks all evidence before saving. */
export function issueStandalonePromotionProof(input:StandalonePromotionProof):StandalonePromotionProof {
 const p=frozen(structuredClone(input));
 need(ID.test(p.ownerId)&&ID.test(p.buildProjectId)&&ID.test(p.resourceId)&&ATTEMPT.test(p.attemptId)&&ATTEMPT.test(p.executionId)&&p.operationId.startsWith(`zb:edit:${p.buildProjectId}:`)&&Number.isSafeInteger(p.baseVersion)&&p.baseVersion>=0&&[p.snapshotSha256,p.workspaceSha256,p.checkpointContentSha256,p.editsSha256,p.readbackSha256].every(x=>typeof x==="string"&&SHA.test(x))&&p.specification.stackId==="tanstack-start-v1"&&isDeepStrictEqual(parseExpectedMigrationHistory(p.history),p.history)&&!!parseRuntimeEvidence(p.evidence)&&Number.isSafeInteger(p.readbackCount)&&(p.evidence.verificationMode===STANDALONE_RENDER_SMOKE_MODE?p.readbackCount===0&&p.readbackSha256===STANDALONE_SKIPPED_READBACK_SHA256:p.readbackCount>=1&&p.readbackCount<=4));
 assertCanonicalEvidence(p);issued.add(p);return p;
}
function requireProof(commit:ZoeAgentCommitScope):StandalonePromotionProof {
 const p=commit.standalonePromotion;
 need(p&&issued.has(p)&&commit.ownerId===p.ownerId&&commit.buildProjectId===p.buildProjectId&&commit.baseVersion===p.baseVersion&&commit.operationId===p.operationId&&commit.executionId===p.executionId&&commit.checkpointContentSha256===p.checkpointContentSha256&&commit.editsSha256===p.editsSha256&&commit.nativeMediaApplied===false);
 assertCanonicalEvidence(p);return p;
}
/** Rebuild the existing canonical request (including HMAC dependency approval)
 * from the exact workspace that the source writer is about to persist. Do not
 * invalidate the freshly signed lock as an ordinary manifest edit would. */
export function assertStandalonePromotionWorkspace(commit:ZoeAgentCommitScope,workspace:WorkspaceStateV2){
 const p=requireProof(commit);
 need(candidateCommitRequestDigest(workspace)===p.workspaceSha256);
 const request=createRegisteredWorkerVerificationJob({workspace,specification:p.specification,sourceVersion:p.baseVersion,buildProjectId:p.buildProjectId});
 need(candidateCommitRequestDigest({files:request.files,binaryFiles:request.binaryFiles??[]})===p.snapshotSha256);
 need(!!p.evidence.commerceReadVerified===(requiresCandidateCommerceVerification(request.files,p.specification.requirements.commerce)));
 const history=parseExpectedMigrationHistory(request.files.filter(f=>f.path.startsWith("prisma/migrations/")&&f.path.endsWith("/migration.sql")).map(f=>({name:/^prisma\/migrations\/([A-Za-z0-9_-]{1,255})\/migration\.sql$/.exec(f.path)?.[1],checksum:createHash("sha256").update(f.content,"utf8").digest("hex")})));
 need(isDeepStrictEqual(history,p.history));
}
type EvidenceRow=Readonly<{migration:unknown;runtime:unknown;resource:unknown;providerRef:string|null;secretRef:string|null;migrationCompleted:Date;runtimeCompleted:Date;specification:unknown;nowMs:string}>;
/** Existing writer holds the owner/head and funded execution locks first.
 * Lock the independently completed journal/resource rows inside the SAME
 * source transaction; no remote IO and no writes in this guard. */
export async function lockStandalonePromotionEvidence(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope){
 const p=requireProof(commit);
 if(p.baseVersion===0){
  const {initialWorkspaceWhere,initialWorkspaceOperationId}=await import("./initialWorkspaceAuthority");
  const initial=await tx.codeProject.findFirst({where:initialWorkspaceWhere({ownerId:p.ownerId,buildProjectId:p.buildProjectId}),select:{creationRequestKey:true}});
  const operation=initialWorkspaceOperationId(initial?.creationRequestKey);
  need(operation&&p.operationId===`zb:edit:${p.buildProjectId}:${operation}`);
 }
 const platform=process.env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID,app=process.env.ZOEBUILD_APP_DB_SYSTEM_ID;
 need(platform&&app&&/^[0-9]{1,20}$/.test(platform)&&/^[0-9]{1,20}$/.test(app)&&platform!==app);
 const platformIdentity=resolveAuthorityPlatformIdentity(process.env);need(platformIdentity);
 const rows=await tx.$queryRaw<EvidenceRow[]>`SELECT m.meta AS migration,v.meta AS runtime,r.config AS resource,r."providerRef",r."secretRef",m."completedAt" AS "migrationCompleted",v."completedAt" AS "runtimeCompleted",b.specification,(EXTRACT(EPOCH FROM clock_timestamp())*1000)::bigint::text AS "nowMs"
 FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
 JOIN "BuildRun" m ON m."buildProjectId"=b.id AND m.id=${p.attemptId}
 JOIN "BuildRun" v ON v."buildProjectId"=b.id AND v.id=${`runtime:${p.attemptId}`}
 JOIN "BuildResource" r ON r."buildProjectId"=b.id AND r.id=${p.resourceId}
 WHERE b.id=${p.buildProjectId} AND b."stackId"='tanstack-start-v1' AND b.status='draft'
 AND c."ownerId"=${p.ownerId} AND c."currentVersion"=${p.baseVersion} AND c."archivedAt" IS NULL AND c.visibility='private' AND c."scopeKind"='personal'
 AND m."sourceVersion"=${p.baseVersion} AND m.operation='migrate' AND m.provider='zoebuild-verification-migration-v1' AND m.status='succeeded' AND m."errorCode" IS NULL AND m."completedAt" IS NOT NULL
 AND v."sourceVersion"=${p.baseVersion} AND v.operation='test' AND v.provider='zoebuild-verification-runtime-v1' AND v.status='succeeded' AND v."errorCode" IS NULL AND v."completedAt" IS NOT NULL
 AND r.type='database' AND r.provider='zoebuild-independent-postgres-v1' AND r.status='ready'
 AND current_database()=${platformIdentity.database} AND current_schema()='public' AND inet_server_port()=${platformIdentity.port} AND (${platformIdentity.role}::text IS NULL OR (current_user::text=${platformIdentity.role}::text AND current_setting('server_version_num')::integer>=170000 AND current_setting('server_version_num')::integer<180000)) AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${platform} FROM pg_control_system())
 FOR SHARE OF m,v,r`;
 need(rows.length===1);const row=rows[0]!,m=object(row.migration),v=object(row.runtime),r=object(row.resource),now=Number(row.nowMs);
 const common=(meta:Record<string,unknown>|null,kind:string)=>meta&&meta.kind===kind&&meta.ownerId===p.ownerId&&meta.resourceId===p.resourceId&&meta.snapshotSha256===p.snapshotSha256&&typeof meta.bindingFingerprint==="string"&&SHA.test(meta.bindingFingerprint);
 need(Number.isSafeInteger(now)&&now>0&&row.migrationCompleted instanceof Date&&row.runtimeCompleted instanceof Date&&row.migrationCompleted.getTime()<=row.runtimeCompleted.getTime()&&row.runtimeCompleted.getTime()<=now&&now-row.runtimeCompleted.getTime()<=ZOE_COMMIT_EVIDENCE_MAX_AGE_MS&&isDeepStrictEqual(parseProjectSpecification(row.specification),p.specification));
 need(r&&r.schemaVersion===1&&r.environment==="verification"&&r.ownerId===p.ownerId&&r.clusterSystemId===app&&typeof row.providerRef==="string"&&/^[a-f0-9]{32}$/.test(row.providerRef)&&r.allocationId===row.providerRef&&r.attemptId===p.attemptId&&r.sourceVersion===p.baseVersion&&r.snapshotSha256===p.snapshotSha256&&typeof r.expiresAtMs==="number"&&Number.isSafeInteger(r.expiresAtMs)&&r.expiresAtMs>now&&typeof r.database==="string"&&/^zb_[a-f0-9]{40}$/.test(r.database)&&typeof r.migrationSecretRef==="string"&&r.migrationSecretRef.startsWith("zoebuild-secret:v1:")&&typeof row.secretRef==="string"&&row.secretRef.startsWith("zoebuild-secret:v1:")&&r.migrationSecretRef!==row.secretRef);
 // A copied candidate needs matching persistent development journal history, not just copy success.
 const copied="existingDataVerification" in r;
 const copyPlan=copied?(await import("./standaloneExistingDataVerification")).parseExistingDataCopyPlan(r.existingDataVerification):null;
 need(!copied||copyPlan&&isDeepStrictEqual(copyPlan.target,p.history));
 need(common(m,"zoebuild-verification-migration-v1")&&m&&isDeepStrictEqual(parseExpectedMigrationHistory(m.history),p.history));
 need(common(v,"zoebuild-verification-runtime-v1")&&v&&!("rejection" in v)&&v.checkpointSha256===p.checkpointContentSha256&&v.operationId===p.operationId&&v.browserSha256===p.evidence.browserSha256&&v.apiSha256===p.evidence.apiSha256&&v.commerceRequired===p.evidence.commerceReadVerified&&v.verificationMode===p.evidence.verificationMode&&v.readbackSha256===p.readbackSha256&&v.readbackCount===p.readbackCount&&isDeepStrictEqual(parseRuntimeEvidence(v.evidence),p.evidence));
 const secret=process.env.ZOEBUILD_PREVIEW_AUTHORITY_SHARED_SECRET!;
 const fingerprint=verificationMigrationBindingFingerprint({ownerId:p.ownerId,projectId:p.buildProjectId,sourceVersion:p.baseVersion,attemptId:p.attemptId,snapshotSha256:p.snapshotSha256},{id:p.resourceId,providerRef:row.providerRef,secretRef:row.secretRef,migrationSecretRef:r.migrationSecretRef,database:r.database,clusterSystemId:app,expiresAtMs:r.expiresAtMs},secret,copyPlan??undefined);
 need(m.bindingFingerprint===fingerprint&&v.bindingFingerprint===verificationRuntimeBindingFingerprint(fingerprint,promotionPlan(p),secret));
 const development=await lockDevelopmentMigrationReadiness(tx,{ownerId:p.ownerId,projectId:p.buildProjectId,sourceVersion:p.baseVersion,snapshotSha256:p.snapshotSha256,history:p.history,applicationSystemId:app}).catch(()=>{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");});
 need(isDeepStrictEqual(development.expected.baseline,copyPlan?.baseline??[]));
 assertCanonicalEvidence(p);need(!locked.has(tx));locked.set(tx,{proof:p,development,deadline:performance.now()+Math.min(r.expiresAtMs-now,ZOE_COMMIT_EVIDENCE_MAX_AGE_MS-(now-row.runtimeCompleted.getTime()))});
}
/** A standalone working draft can be compacted only in the very transaction
 * that locked its exact successful verification evidence. */
export async function consumeStandalonePromotionEvidence(tx:Prisma.TransactionClient,commit:ZoeAgentCommitScope){
 const p=requireProof(commit),binding=locked.get(tx);need(binding?.proof===p&&performance.now()<binding.deadline);locked.delete(tx);
 await consumeDevelopmentMigrationReadiness(tx,binding.development,p.baseVersion+1).catch(()=>{throw new ZoeAgentCheckpointError("AGENT_CHECKPOINT_CONFLICT");});
 need(performance.now()<binding.deadline);
}
