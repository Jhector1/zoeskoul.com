import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import "server-only";
import {deriveAppDatabaseNames,type PrismaClient} from "@zoeskoul/db";
import {resolveHostedGrantPlatformIdentity} from "../../../zoebuild/scripts/zoebuild-worker-platform-identity.cjs";
import {checkV1Feature} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {productionHostedConfig,productionHostedScope,type HostedEnv} from "../authority/hostedProductionPolicy";

// The same ten-second grant budget as committed hosting. No secret, host
// credential, browser input, hostname-only grant or lease extension on failure.
export const HOSTED_RUNTIME_GRANT_MS=10_000;
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const TOKEN=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$/;
type Row={projectId:string;ownerId:string;hostname:string;operationId:string;sourceOperationId:string;fence:string;deploymentId:string;sourceVersion:number;artifactHash:string;objectSha256:string;snapshotSha256:string;phase:"pending"|"committed";activationToken:string|null;resourceId:string;allocationId:string;database:string;clusterSystemId:string};
export type HostedProductionRuntimeGrant=Readonly<Row & {issuedAtMs:number;expiresAtMs:number}>;
function need(v:unknown):asserts v{if(!v)throw Error("HOSTED_RUNTIME_GRANT_DENIED");}
export function validateHostedRuntimeGrant(row:Row,issuedAtMs:number,now:number,scope:{projectId:string;ownerId:string;clusterSystemId:string}):HostedProductionRuntimeGrant{
 need(row&&row.projectId===scope.projectId&&row.ownerId===scope.ownerId&&row.clusterSystemId===scope.clusterSystemId);
 need([row.projectId,row.ownerId,row.operationId,row.sourceOperationId,row.deploymentId,row.resourceId].every(x=>typeof x==="string"&&ID.test(x))&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sites\.zoebuild\.test$/.test(row.hostname));
 need(typeof row.fence==="string"&&/^[1-9][0-9]{0,18}$/.test(row.fence)&&BigInt(row.fence)<=9223372036854775807n);
 need(Number.isSafeInteger(row.sourceVersion)&&row.sourceVersion>0&&[row.artifactHash,row.objectSha256,row.snapshotSha256].every(x=>typeof x==="string"&&SHA.test(x))&&/^[a-f0-9]{32}$/.test(row.allocationId)&&/^\d{1,20}$/.test(row.clusterSystemId));
 need(row.database===deriveAppDatabaseNames(row.projectId,"production",row.allocationId).database);
 need(row.phase==="pending"&&row.activationToken===null||row.phase==="committed"&&typeof row.activationToken==="string"&&TOKEN.test(row.activationToken)&&Number.isFinite(Date.parse(row.activationToken)));
 need(Number.isSafeInteger(issuedAtMs)&&now>=issuedAtMs&&now<issuedAtMs+HOSTED_RUNTIME_GRANT_MS-2000);
 const {projectId,ownerId,hostname,operationId,sourceOperationId,fence,deploymentId,sourceVersion,artifactHash,objectSha256,snapshotSha256,phase,activationToken,resourceId,allocationId,database,clusterSystemId}=row;
 return Object.freeze({projectId,ownerId,hostname,operationId,sourceOperationId,fence,deploymentId,sourceVersion,artifactHash,objectSha256,snapshotSha256,phase,activationToken,resourceId,allocationId,database,clusterSystemId,issuedAtMs,expiresAtMs:issuedAtMs+HOSTED_RUNTIME_GRANT_MS});
}

/** One MVCC statement joins the existing durable first-publication intent,
 * exact artifact, migration receipt, runtime claim, allocation and selection.
 * A saved editor revision may advance after commit without revoking the live
 * deployment. A pending publication still requires the original saved source.
 * No vault reads and no application-cluster connections are needed to renew.
 */
export async function projectHostedProductionRuntimeGrant(client:PrismaClient,requested:{projectId:string;ownerId:string;operationId:string},env:HostedEnv=process.env):Promise<HostedProductionRuntimeGrant|null>{
 const scope=productionHostedScope(requested.projectId,requested.ownerId,env);if(!scope)return null;
 need(typeof requested.operationId==="string"&&ID.test(requested.operationId));
 const featureDenied=async(feature:"publish"|"database")=>{
  const denial=await checkV1Feature(scope.ownerId,feature);
  if(env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS==="1"&&denial?.status===503)throw Error("HOSTED_RENEWAL_POLICY_UNAVAILABLE");
  return Boolean(denial);
 };
 const started=Date.now(),identity=resolveHostedGrantPlatformIdentity(env),platform=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"",cluster=env.ZOEBUILD_APP_DB_SYSTEM_ID??"";
 need(identity?.database==="zoeskoul"&&identity.role&&/^\d{1,20}$/.test(platform)&&/^\d{1,20}$/.test(cluster)&&platform!==cluster);
 if(await featureDenied("publish")||await featureDenied("database"))return null;
 const rows=await client.$queryRaw<Row[]>`SELECT p.id AS "projectId",c."ownerId",h.hostname,o.id AS "operationId",source.id AS "sourceOperationId",(o."expectedGeneration"+1)::text AS fence,d.id AS "deploymentId",d."sourceVersion",d."artifactHash",d."providerRef" AS "objectSha256",m.meta->>'snapshotSha256' AS "snapshotSha256",CASE WHEN o."completedAt" IS NULL AND o."supersededBy" IS NULL THEN 'pending' ELSE 'committed' END AS phase,o."activationToken",r.id AS "resourceId",r.config->>'allocationId' AS "allocationId",r.config->>'database' AS database,r.config->>'clusterSystemId' AS "clusterSystemId"
 FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId"
 JOIN "BuildHostedHostname" h ON h."buildProjectId"=p.id
 JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=p.id AND o.action IN ('publish','rollback') AND o."requestedByOwnerId"=c."ownerId"
 JOIN "BuildDeployment" d ON d.id=o."targetDeploymentId" AND d."buildProjectId"=p.id AND d."sourceVersion"=o."targetSourceVersion" AND d."artifactHash"=o."targetArtifactHash" AND d."providerRef"=o."targetObjectSha256"
 LEFT JOIN "BuildHostedActivation" a ON a."buildProjectId"=p.id
 JOIN LATERAL (SELECT po.id FROM "BuildHostedPublicationOperation" po WHERE po."buildProjectId"=p.id AND po.action='publish' AND po."requestedByOwnerId"=c."ownerId" AND po."targetDeploymentId"=d.id AND po."targetSourceVersion"=d."sourceVersion" AND po."targetArtifactHash"=d."artifactHash" AND po."targetObjectSha256"=d."providerRef" AND (po.id=o.id OR (po."completedAt" IS NOT NULL AND po."activationToken" IS NOT NULL)) ORDER BY (po.id=o.id) DESC,po."expectedGeneration" DESC LIMIT 1) source ON true
 JOIN "BuildRun" m ON m.id=('hosted-db:'||source.id) AND m."buildProjectId"=p.id AND m.provider='zoebuild-hosted-production-database-v1' AND m.operation='migrate' AND m.status='succeeded' AND m."completedAt" IS NOT NULL AND m."errorCode" IS NULL AND m."sourceVersion"=d."sourceVersion"
 JOIN "BuildRun" q ON q.id=('hosted-runtime:'||source.id) AND q."buildProjectId"=p.id AND q.provider='zoebuild-hosted-private-runtime-v1' AND q.operation='deploy' AND q."errorCode" IS NULL AND q."sourceVersion"=d."sourceVersion"
 JOIN "BuildResource" r ON r.id=m.meta->'binding'->>'resourceId' AND r."buildProjectId"=p.id AND r.provider='zoebuild-independent-postgres-v1' AND r.type='database' AND r.status='ready'
 WHERE p.id=${scope.projectId} AND c."ownerId"=${scope.ownerId} AND o.id=${requested.operationId} AND p.status<>'archived' AND p."stackId"='tanstack-start-v1' AND c."archivedAt" IS NULL
 AND EXISTS(SELECT 1 FROM "CodeProjectRevision" v WHERE v."projectId"=c.id AND v.version=d."sourceVersion")
 AND d.environment='production' AND d.kind='tanstack-runtime-v1' AND d.provider='zoebuild-hosted-runtime-v1' AND d.status='ready' AND d.hostname=h.hostname
 AND current_database()=${identity.database} AND current_schema()='public' AND inet_server_port()=${identity.port} AND current_user=${identity.role} AND session_user=${identity.role} AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${platform} FROM pg_control_system())
 AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261211223000_zoebuild_production_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
 AND r.config->>'environment'='production' AND r.config->>'ownerId'=c."ownerId" AND r.config->>'clusterSystemId'=${cluster} AND r.config->>'schemaVersion'='1' AND r."providerRef"=r.config->>'allocationId'
 AND r."secretRef" LIKE 'zoebuild-secret:v1:%' AND r.config->>'migrationSecretRef' LIKE 'zoebuild-secret:v1:%' AND r."secretRef"<>r.config->>'migrationSecretRef'
 AND m.meta->>'kind'='zoebuild-hosted-production-database-v1' AND m.meta->>'ownerId'=c."ownerId" AND m.meta->>'operationId'=source.id AND m.meta->>'deploymentId'=d.id AND m.meta->>'artifactHash'=d."artifactHash" AND m.meta->>'objectSha256'=d."providerRef" AND m.meta->'databaseRequired'='true'::jsonb AND m.meta->>'runtime'='not-admitted'
 AND m.meta->'binding'=jsonb_build_object('resourceId',r.id,'allocationId',r.config->>'allocationId','database',r.config->>'database','clusterSystemId',r.config->>'clusterSystemId')
 AND jsonb_typeof(m.meta->'history')='array' AND m.meta->'history'<>'[]'::jsonb
 AND q.meta->>'kind'='zoebuild-hosted-private-runtime-v1' AND q.meta->>'ownerId'=c."ownerId" AND q.meta->>'operationId'=source.id AND q.meta->>'deploymentId'=d.id AND q.meta->>'snapshotSha256'=m.meta->>'snapshotSha256' AND q.meta->>'artifactHash'=d."artifactHash" AND q.meta->>'objectSha256'=d."providerRef" AND q.meta->'databaseRequired'='true'::jsonb AND q.meta->'binding'=m.meta->'binding'
 AND (o.action='publish' OR EXISTS(SELECT 1 FROM "BuildRun" proof WHERE proof.id=('hosted-rollback:'||o.id) AND proof."buildProjectId"=p.id AND proof.provider='zoebuild-hosted-rollback-proof-v1' AND proof.operation='deploy' AND proof.status='succeeded' AND proof."completedAt" IS NOT NULL AND proof."errorCode" IS NULL AND proof."sourceVersion"=d."sourceVersion" AND proof.meta->>'kind'=proof.provider AND proof.meta->>'ownerId'=c."ownerId" AND proof.meta->>'operationId'=o.id AND proof.meta->>'expectedGeneration'=o."expectedGeneration"::text AND proof.meta->>'sourceOperationId'=source.id AND proof.meta->>'hostname'=h.hostname AND proof.meta->>'deploymentId'=d.id AND proof.meta->>'artifactHash'=d."artifactHash" AND proof.meta->>'objectSha256'=d."providerRef" AND proof.meta->>'snapshotSha256'=m.meta->>'snapshotSha256' AND proof.meta->'binding'=m.meta->'binding'))
 AND ((o.action='publish' AND o."completedAt" IS NULL AND o."supersededBy" IS NULL AND o."activationToken" IS NULL AND coalesce(a.generation,0)=o."expectedGeneration" AND c."currentVersion"=d."sourceVersion" AND (q.status='running' AND q."completedAt" IS NULL AND q."startedAt">=statement_timestamp()-interval '15 minutes' OR q.status='succeeded' AND q."completedAt" IS NOT NULL AND q.meta->'receipt'=jsonb_build_object('state','private-runtime-ready','projectId',p.id,'operationId',source.id,'objectSha256',d."providerRef",'publicRouting',false,'databaseAdmitted',true)))
 OR (o.action='rollback' AND o."completedAt" IS NULL AND o."supersededBy" IS NULL AND o."activationToken" IS NULL AND coalesce(a.generation,0)=o."expectedGeneration" AND q.status='succeeded' AND q."completedAt" IS NOT NULL AND q.meta->'receipt'=jsonb_build_object('state','private-runtime-ready','projectId',p.id,'operationId',source.id,'objectSha256',d."providerRef",'publicRouting',false,'databaseAdmitted',true))
 OR (o."completedAt" IS NOT NULL AND o."activationToken" IS NOT NULL AND a.generation=o."expectedGeneration"+1 AND a."deploymentId"=d.id AND a."activationToken"=o."activationToken" AND q.status='succeeded' AND q."completedAt" IS NOT NULL AND q.meta->'receipt'=jsonb_build_object('state','private-runtime-ready','projectId',p.id,'operationId',source.id,'objectSha256',d."providerRef",'publicRouting',false,'databaseAdmitted',true) AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=p.id AND pending."completedAt" IS NULL AND pending."supersededBy" IS NULL AND pending.action='unpublish')))`;
 if(!rows.length)return null;need(rows.length===1&&rows[0]!.operationId===requested.operationId);
 // Recheck paid access after the coherent DB observation. Time spent reading
 // the platform or entitlements consumes the same short lease budget.
 if(await featureDenied("publish")||await featureDenied("database"))return null;
 return validateHostedRuntimeGrant(rows[0]!,started,Date.now(),{...scope,clusterSystemId:cluster});
}

/** Candidate scopes are selected from existing runtime journals and live project
 * ownership, not environment-selected customers. The full projection above
 * independently rechecks the exact operation, entitlement and allocation. */
export async function readHostedRuntimeGrantScopes(client:PrismaClient,env:HostedEnv=process.env){
 if(!productionHostedConfig(env))return [];
 const rows=await client.$queryRaw<Array<{projectId:string;ownerId:string;operationId:string}>>`SELECT DISTINCT p.id AS "projectId",c."ownerId",o.id AS "operationId"
 FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId"
 JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=p.id AND o."requestedByOwnerId"=c."ownerId" AND o.action IN ('publish','rollback')
 JOIN "BuildHostedPublicationOperation" source ON source."buildProjectId"=p.id AND source.action='publish' AND source."requestedByOwnerId"=c."ownerId" AND source."targetDeploymentId"=o."targetDeploymentId" AND source."targetObjectSha256"=o."targetObjectSha256"
 JOIN "BuildRun" q ON q.id=('hosted-runtime:'||source.id) AND q."buildProjectId"=p.id AND q.provider='zoebuild-hosted-private-runtime-v1' AND q.operation='deploy' AND q."errorCode" IS NULL AND q.meta->'databaseRequired'='true'::jsonb
 LEFT JOIN "BuildHostedActivation" a ON a."buildProjectId"=p.id
 WHERE p.status<>'archived' AND p."stackId"='tanstack-start-v1' AND c."archivedAt" IS NULL
 AND ((o.action='publish' AND o.id=source.id AND o."completedAt" IS NULL AND o."supersededBy" IS NULL AND (q.status='running' AND q."startedAt">=statement_timestamp()-interval '15 minutes' OR q.status='succeeded') AND coalesce(a.generation,0)=o."expectedGeneration") OR (o.action='rollback' AND o."completedAt" IS NULL AND o."supersededBy" IS NULL AND source."completedAt" IS NOT NULL AND q.status='succeeded' AND coalesce(a.generation,0)=o."expectedGeneration" AND EXISTS(SELECT 1 FROM "BuildRun" proof WHERE proof.id=('hosted-rollback:'||o.id) AND proof."buildProjectId"=p.id AND proof.provider='zoebuild-hosted-rollback-proof-v1' AND proof.operation='deploy' AND proof.status='succeeded' AND proof."completedAt" IS NOT NULL AND proof."errorCode" IS NULL)) OR (o."completedAt" IS NOT NULL AND source."completedAt" IS NOT NULL AND q.status='succeeded' AND a.generation=o."expectedGeneration"+1 AND a."deploymentId"=o."targetDeploymentId" AND a."activationToken"=o."activationToken"))
 ORDER BY p.id,o.id LIMIT 33`;
 // Each project may have one active and one pending operation. Reject an
 // oversized or duplicate inventory rather than silently omit leases.
 need(rows.length<=32&&new Set(rows.map(r=>r.projectId)).size<=16&&new Set(rows.map(r=>JSON.stringify([r.projectId,r.operationId]))).size===rows.length&&rows.every(r=>typeof r.operationId==="string"&&ID.test(r.operationId)&&productionHostedScope(r.projectId,r.ownerId,env)));
 return rows;
}
