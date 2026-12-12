import "server-only";
import type {PrismaClient} from "@zoeskoul/db";
import {resolveAuthorityPlatformIdentity} from "../../../scripts/zoebuild-worker-platform-identity.cjs";
import {checkV1Feature} from "../billing/v1FeatureAccess";
import {productionHostedConfig,productionHostedScope,type HostedEnv} from "./hostedProductionPolicy";
import {HOSTED_RUNTIME_GRANT_MS} from "./hostedProductionRuntimeGrant";
import {isValidReservation} from "./hostedHostname";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const TOKEN=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$/;
type Row={projectId:string;ownerId:string;hostname:string;operationId:string;deploymentId:string;fence:string;sourceVersion:number;artifactHash:string;objectSha256:string;snapshotSha256:string;activatedAt:string;databaseRequired:boolean};
export type HostedProductionRouteGrant=Readonly<Row & {issuedAtMs:number;expiresAtMs:number}>;
function need(v:unknown):asserts v{if(!v)throw Error("HOSTED_ROUTE_GRANT_DENIED");}
export function validateHostedRouteGrant(row:Row,issuedAtMs:number,now:number,env:HostedEnv):HostedProductionRouteGrant{
 need(row&&productionHostedScope(row.projectId,row.ownerId,env)&&[row.projectId,row.ownerId,row.operationId,row.deploymentId].every(v=>typeof v==="string"&&ID.test(v))&&typeof row.hostname==="string"&&isValidReservation(row.hostname));
 need(row.fence==="1"&&Number.isSafeInteger(row.sourceVersion)&&row.sourceVersion>0&&[row.artifactHash,row.objectSha256,row.snapshotSha256].every(v=>typeof v==="string"&&SHA.test(v))&&typeof row.activatedAt==="string"&&TOKEN.test(row.activatedAt)&&Number.isFinite(Date.parse(row.activatedAt))&&typeof row.databaseRequired==="boolean");
 need(Number.isSafeInteger(issuedAtMs)&&now>=issuedAtMs&&now<issuedAtMs+HOSTED_RUNTIME_GRANT_MS-2000);
 const {projectId,ownerId,hostname,operationId,deploymentId,fence,sourceVersion,artifactHash,objectSha256,snapshotSha256,activatedAt,databaseRequired}=row;
 return Object.freeze({projectId,ownerId,hostname,operationId,deploymentId,fence,sourceVersion,artifactHash,objectSha256,snapshotSha256,activatedAt,databaseRequired,issuedAtMs,expiresAtMs:issuedAtMs+HOSTED_RUNTIME_GRANT_MS});
}
/** Exact committed deployment, not a route derived from a reservation. One
 * platform snapshot, followed by current paid access checks. No vault reads. */
export async function projectHostedProductionRouteGrants(client:PrismaClient,env:HostedEnv=process.env):Promise<HostedProductionRouteGrant[]>{
 if(!productionHostedConfig(env))return [];
 const started=Date.now(),identity=resolveAuthorityPlatformIdentity(env),platform=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"";
 need(identity?.database==="zoeskoul"&&identity.role&&/^\d{1,20}$/.test(platform));
 const rows=await client.$queryRaw<Row[]>`SELECT p.id AS "projectId",c."ownerId",h.hostname,o.id AS "operationId",d.id AS "deploymentId",a.generation::text AS fence,d."sourceVersion",d."artifactHash",d."providerRef" AS "objectSha256",m.meta->>'snapshotSha256' AS "snapshotSha256",a."activationToken" AS "activatedAt",(m.meta->>'databaseRequired')::boolean AS "databaseRequired"
 FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId"
 JOIN "BuildHostedHostname" h ON h."buildProjectId"=p.id
 JOIN "BuildHostedActivation" a ON a."buildProjectId"=p.id AND a.generation=1
 JOIN "BuildDeployment" d ON d.id=a."deploymentId" AND d."buildProjectId"=p.id
 JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=p.id AND o."expectedGeneration"=0 AND o.action='publish' AND o."requestedByOwnerId"=c."ownerId" AND o."targetDeploymentId"=d.id AND o."targetSourceVersion"=d."sourceVersion" AND o."targetArtifactHash"=d."artifactHash" AND o."targetObjectSha256"=d."providerRef" AND o."activationToken"=a."activationToken" AND o."completedAt" IS NOT NULL
 JOIN "BuildRun" m ON m.id=('hosted-db:'||o.id) AND m."buildProjectId"=p.id AND m.provider='zoebuild-hosted-production-database-v1' AND m.operation='migrate' AND m.status='succeeded' AND m."completedAt" IS NOT NULL AND m."errorCode" IS NULL AND m."sourceVersion"=d."sourceVersion"
 JOIN "BuildRun" q ON q.id=('hosted-runtime:'||o.id) AND q."buildProjectId"=p.id AND q.provider='zoebuild-hosted-private-runtime-v1' AND q.operation='deploy' AND q.status='succeeded' AND q."completedAt" IS NOT NULL AND q."errorCode" IS NULL AND q."sourceVersion"=d."sourceVersion"
 WHERE p.status<>'archived' AND p."stackId"='tanstack-start-v1' AND c."archivedAt" IS NULL AND d.environment='production' AND d.kind='tanstack-runtime-v1' AND d.provider='zoebuild-hosted-runtime-v1' AND d.status='ready' AND d.hostname=h.hostname
 AND EXISTS(SELECT 1 FROM "CodeProjectRevision" v WHERE v."projectId"=c.id AND v.version=d."sourceVersion")
 AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=p.id AND pending."completedAt" IS NULL)
 AND current_database()=${identity.database} AND current_schema()='public' AND inet_server_port()=${identity.port} AND current_user=${identity.role} AND session_user=${identity.role} AND current_setting('server_version_num')::int BETWEEN 170000 AND 179999 AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${platform} FROM pg_control_system())
 AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261211223000_zoebuild_production_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
 AND m.meta->>'kind'='zoebuild-hosted-production-database-v1' AND m.meta->>'ownerId'=c."ownerId" AND m.meta->>'operationId'=o.id AND m.meta->>'deploymentId'=d.id AND m.meta->>'artifactHash'=d."artifactHash" AND m.meta->>'objectSha256'=d."providerRef" AND m.meta->>'runtime'='not-admitted' AND jsonb_typeof(m.meta->'databaseRequired')='boolean'
 AND q.meta->>'kind'='zoebuild-hosted-private-runtime-v1' AND q.meta->>'ownerId'=c."ownerId" AND q.meta->>'operationId'=o.id AND q.meta->>'deploymentId'=d.id AND q.meta->>'snapshotSha256'=m.meta->>'snapshotSha256' AND q.meta->>'artifactHash'=d."artifactHash" AND q.meta->>'objectSha256'=d."providerRef"
 AND q.meta->'receipt'=jsonb_build_object('state','private-runtime-ready','projectId',p.id,'operationId',o.id,'objectSha256',d."providerRef",'publicRouting',false,'databaseAdmitted',m.meta->'databaseRequired')
 AND ((m.meta->'databaseRequired'='false'::jsonb AND q.meta->'databaseRequired' IS NULL AND q.meta->'binding' IS NULL AND m.meta->'binding'='null'::jsonb AND m.meta->'history'='[]'::jsonb) OR (m.meta->'databaseRequired'='true'::jsonb AND q.meta->'databaseRequired'='true'::jsonb AND q.meta->'binding'=m.meta->'binding'))
 ORDER BY p.id LIMIT 17`;
 need(rows.length<=16&&new Set(rows.map(r=>r.projectId)).size===rows.length&&new Set(rows.map(r=>r.hostname)).size===rows.length);
 const grants=await Promise.all(rows.map(async row=>{
  const checked=validateHostedRouteGrant(row,started,Date.now(),env);
  if(await checkV1Feature(checked.ownerId,"publish")||checked.databaseRequired&&await checkV1Feature(checked.ownerId,"database"))return null;
  return validateHostedRouteGrant(row,started,Date.now(),env);
 }));
 return grants.filter((g):g is HostedProductionRouteGrant=>g!==null);
}
