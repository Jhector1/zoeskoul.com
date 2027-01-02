import {platformPostgres} from "@zoeskoul/app-config/postgres-policy";
import "server-only";
import {Prisma,type PrismaClient} from "@zoeskoul/db";
import {resolveHostedGrantPlatformIdentity} from "../../../zoebuild/scripts/zoebuild-worker-platform-identity.cjs";
import {builderCapabilityConfigured} from "@zoeskoul/platform-server/billing/platformCapabilityPolicy";
import {checkV1Feature,readV1CapabilityScope} from "../../../zoebuild/src/lib/billing/v1FeatureAccess";
import {productionHostedConfig,productionHostedScope,type HostedEnv} from "../authority/hostedProductionPolicy";
import {HOSTED_RUNTIME_GRANT_MS} from "./hostedProductionRuntimeGrant";
import {isValidReservation} from "../domains/hostedHostname";
import {isPublicSocialImagePath} from "../../../zoebuild/src/lib/build/projectSeoSettings";
import {customDomainRedirectTarget,hostedCustomHostnameSetAllowed,isCustomDomainPair} from "@zoeskoul/hosting-core/hostedCustomDomainPair";
import {effectiveDomainRedirects,validateDomainRedirects,type DomainRedirect} from "@zoeskoul/hosting-core/hostedDomainRedirectPolicy";
const ID=/^[A-Za-z0-9_-]{4,128}$/;
const SHA=/^[a-f0-9]{64}$/;
const TOKEN=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}\+00:00$/;
type Row={projectId:string;ownerId:string;hostname:string;operationId:string;deploymentId:string;fence:string;sourceVersion:number;artifactHash:string;objectSha256:string;snapshotSha256:string;activatedAt:string;databaseRequired:boolean;customHostnames:readonly string[];redirectCustomHostname?:string|null;domainRedirects?:readonly DomainRedirect[];showZoeBuildBranding?:boolean;socialImagePath?:string};
type ProjectedRow=Row & {primaryCustomHostname:string|null;redirectCustomDomains:boolean;projectSocialImagePath?:unknown;projectDomainRedirects?:unknown};
export type HostedProductionRouteGrant=Readonly<Row & {issuedAtMs:number;expiresAtMs:number}>;
function need(v:unknown):asserts v{if(!v)throw Error("HOSTED_ROUTE_GRANT_DENIED");}
export function validateHostedRouteGrant(row:Row,issuedAtMs:number,now:number,env:HostedEnv):HostedProductionRouteGrant{
 need(row&&productionHostedScope(row.projectId,row.ownerId,env)&&[row.projectId,row.ownerId,row.operationId,row.deploymentId].every(v=>typeof v==="string"&&ID.test(v))&&typeof row.hostname==="string"&&isValidReservation(row.hostname));
 need(/^[1-9][0-9]{0,18}$/.test(row.fence)&&BigInt(row.fence)<9223372036854775807n&&Number.isSafeInteger(row.sourceVersion)&&row.sourceVersion>0&&[row.artifactHash,row.objectSha256,row.snapshotSha256].every(v=>typeof v==="string"&&SHA.test(v))&&typeof row.activatedAt==="string"&&TOKEN.test(row.activatedAt)&&Number.isFinite(Date.parse(row.activatedAt))&&typeof row.databaseRequired==="boolean");
 need(Array.isArray(row.customHostnames)&&hostedCustomHostnameSetAllowed(row.customHostnames,row.domainRedirects!==undefined)&&row.customHostnames.every(host=>typeof host==="string"&&host.length<=253&&!host.split(".").some(label=>label.startsWith("xn--"))&&host===host.toLowerCase()&&/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(host)&&!["zoebuild.site","zoeskoul.com","sites.zoebuild.test"].some(suffix=>host===suffix||host.endsWith("."+suffix))));
 need(row.redirectCustomHostname===undefined||row.redirectCustomHostname===null||row.customHostnames.length===2&&isCustomDomainPair(row.customHostnames[0]!,row.customHostnames[1]!)&&row.customHostnames.includes(row.redirectCustomHostname));
 const domainRedirects=row.domainRedirects===undefined?undefined:validateDomainRedirects(row.domainRedirects,row.hostname,row.customHostnames,productionHostedConfig(env)!.domain);
 need(domainRedirects===undefined||!row.redirectCustomHostname);
 need(row.showZoeBuildBranding===undefined||typeof row.showZoeBuildBranding==="boolean");
 need(row.socialImagePath===undefined||isPublicSocialImagePath(row.socialImagePath));
 need(Number.isSafeInteger(issuedAtMs)&&now>=issuedAtMs&&now<issuedAtMs+HOSTED_RUNTIME_GRANT_MS-2000);
 const {projectId,ownerId,hostname,operationId,deploymentId,fence,sourceVersion,artifactHash,objectSha256,snapshotSha256,activatedAt,databaseRequired}=row,customHostnames=Object.freeze([...row.customHostnames]);
 return Object.freeze({projectId,ownerId,hostname,operationId,deploymentId,fence,sourceVersion,artifactHash,objectSha256,snapshotSha256,activatedAt,databaseRequired,customHostnames,...(domainRedirects===undefined?{}:{domainRedirects}),...(row.redirectCustomHostname?{redirectCustomHostname:row.redirectCustomHostname}:{}),...(row.showZoeBuildBranding===undefined?{}:{showZoeBuildBranding:row.showZoeBuildBranding}),...(row.socialImagePath===undefined?{}:{socialImagePath:row.socialImagePath}),issuedAtMs,expiresAtMs:issuedAtMs+HOSTED_RUNTIME_GRANT_MS});
}
/** Exact committed deployment, not a route derived from a reservation. One
 * platform snapshot, followed by current paid access checks. No vault reads. */
export async function projectHostedProductionRouteGrants(client:PrismaClient,env:HostedEnv=process.env,observeSelected?:(selected:number)=>void,onlyProject?:string):Promise<HostedProductionRouteGrant[]>{
 if(!productionHostedConfig(env)){observeSelected?.(0);return [];}
 const started=Date.now(),identity=resolveHostedGrantPlatformIdentity(env),platform=env.ZOEBUILD_APP_DB_PLATFORM_SYSTEM_ID??"";
 need(identity?.database==="zoeskoul"&&identity.role&&/^\d{1,20}$/.test(platform));
 // Disabled custom domains must not depend on a future schema or on grants
 // for unrelated data. The enabled path remains strict and never retries a
 // failed SQL query with weaker authorization.
 const domainsEnabled=env.ZOEBUILD_CUSTOM_DOMAINS_ENABLED==="1";
 const domainProjection=domainsEnabled?Prisma.sql`ARRAY(SELECT cd.hostname::text FROM "BuildCustomDomain" cd WHERE cd."buildProjectId"=p.id AND cd."ownerId"=c."ownerId" AND cd."removedAt" IS NULL AND cd."providerStatus"='active' AND cd."sslStatus"='active' AND cd."operationStatus"='succeeded' AND cd."operationKind" IN ('create','reconcile') ORDER BY cd.hostname) AS "customHostnames",p."primaryCustomHostname",p."redirectCustomDomains"`:Prisma.sql`ARRAY[]::text[] AS "customHostnames",NULL::text AS "primaryCustomHostname",false AS "redirectCustomDomains"`;
 const redirectsEnabled=domainsEnabled&&env.ZOEBUILD_HOSTED_DOMAIN_REDIRECTS_ENABLED==="1";
 const redirectProjection=redirectsEnabled?Prisma.sql`p."domainRedirects" AS "projectDomainRedirects"`:Prisma.sql`NULL::jsonb AS "projectDomainRedirects"`;
 const seoEnabled=env.ZOEBUILD_HOSTED_SEO_ENABLED==="1";
 const seoProjection=seoEnabled?Prisma.sql`p."seoSettings"->>'socialImagePath' AS "projectSocialImagePath"`:Prisma.sql`NULL::text AS "projectSocialImagePath"`;
 const rows=await client.$queryRaw<ProjectedRow[]>`SELECT p.id AS "projectId",c."ownerId",h.hostname,o.id AS "operationId",d.id AS "deploymentId",a.generation::text AS fence,d."sourceVersion",d."artifactHash",d."providerRef" AS "objectSha256",m.meta->>'snapshotSha256' AS "snapshotSha256",a."activationToken" AS "activatedAt",(m.meta->>'databaseRequired')::boolean AS "databaseRequired",${domainProjection},${seoProjection},${redirectProjection}
 FROM "BuildProject" p JOIN "CodeProject" c ON c.id=p."codeProjectId"
 JOIN "BuildHostedHostname" h ON h."buildProjectId"=p.id
 JOIN "BuildHostedActivation" a ON a."buildProjectId"=p.id AND a.generation>0
 JOIN "BuildDeployment" d ON d.id=a."deploymentId" AND d."buildProjectId"=p.id
 JOIN "BuildHostedPublicationOperation" o ON o."buildProjectId"=p.id AND o."expectedGeneration"=a.generation-1 AND o.action IN ('publish','rollback') AND o."requestedByOwnerId"=c."ownerId" AND o."targetDeploymentId"=d.id AND o."targetSourceVersion"=d."sourceVersion" AND o."targetArtifactHash"=d."artifactHash" AND o."targetObjectSha256"=d."providerRef" AND o."activationToken"=a."activationToken" AND o."completedAt" IS NOT NULL
 JOIN LATERAL (SELECT po.id FROM "BuildHostedPublicationOperation" po WHERE po."buildProjectId"=p.id AND po.action='publish' AND po."requestedByOwnerId"=c."ownerId" AND po."targetDeploymentId"=d.id AND po."targetSourceVersion"=d."sourceVersion" AND po."targetArtifactHash"=d."artifactHash" AND po."targetObjectSha256"=d."providerRef" AND po."completedAt" IS NOT NULL ORDER BY po."expectedGeneration" DESC LIMIT 1) source ON true
 JOIN "BuildRun" m ON m.id=('hosted-db:'||source.id) AND m."buildProjectId"=p.id AND m.provider='zoebuild-hosted-production-database-v1' AND m.operation='migrate' AND m.status='succeeded' AND m."completedAt" IS NOT NULL AND m."errorCode" IS NULL AND m."sourceVersion"=d."sourceVersion"
 JOIN "BuildRun" q ON q.id=('hosted-runtime:'||source.id) AND q."buildProjectId"=p.id AND q.provider='zoebuild-hosted-private-runtime-v1' AND q.operation='deploy' AND q.status='succeeded' AND q."completedAt" IS NOT NULL AND q."errorCode" IS NULL AND q."sourceVersion"=d."sourceVersion"
 WHERE p.status<>'archived' AND p."stackId"='tanstack-start-v1' AND c."archivedAt" IS NULL AND d.environment='production' AND d.kind='tanstack-runtime-v1' AND d.provider='zoebuild-hosted-runtime-v1' AND d.status='ready' AND d.hostname=h.hostname
 AND EXISTS(SELECT 1 FROM "CodeProjectRevision" v WHERE v."projectId"=c.id AND v.version=d."sourceVersion")
 AND NOT EXISTS(SELECT 1 FROM "BuildHostedPublicationOperation" pending WHERE pending."buildProjectId"=p.id AND pending."completedAt" IS NULL AND pending."supersededBy" IS NULL AND pending.action='unpublish')
 AND current_database()=${identity.database} AND current_schema()='public' AND inet_server_port()=${identity.port} AND current_user=${identity.role} AND session_user=${identity.role} AND current_setting('server_version_num')::int/10000=${platformPostgres.major}::int AND NOT pg_is_in_recovery() AND (SELECT system_identifier::text=${platform} FROM pg_control_system())
 AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261211223000_zoebuild_production_database_journal' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
 AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261215010000_zoebuild_custom_domain_lifecycle' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)
 ${domainsEnabled?Prisma.sql`AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261215150000_zoebuild_custom_domain_pairs' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)`:Prisma.empty}
 ${redirectsEnabled?Prisma.sql`AND EXISTS(SELECT 1 FROM "_prisma_migrations" WHERE migration_name='20261220130000_zoebuild_domain_redirects' AND finished_at IS NOT NULL AND rolled_back_at IS NULL)`:Prisma.empty}
 AND m.meta->>'kind'='zoebuild-hosted-production-database-v1'  AND m.meta->>'ownerId'=c."ownerId" AND m.meta->>'operationId'=source.id AND m.meta->>'deploymentId'=d.id AND m.meta->>'artifactHash'=d."artifactHash" AND m.meta->>'objectSha256'=d."providerRef" AND m.meta->>'runtime'='not-admitted' AND jsonb_typeof(m.meta->'databaseRequired')='boolean'
 AND q.meta->>'kind'='zoebuild-hosted-private-runtime-v1' AND q.meta->>'ownerId'=c."ownerId" AND q.meta->>'operationId'=source.id AND q.meta->>'deploymentId'=d.id AND q.meta->>'snapshotSha256'=m.meta->>'snapshotSha256' AND q.meta->>'artifactHash'=d."artifactHash" AND q.meta->>'objectSha256'=d."providerRef"
 AND q.meta->'receipt'=jsonb_build_object('state','private-runtime-ready','projectId',p.id,'operationId',source.id,'objectSha256',d."providerRef",'publicRouting',false,'databaseAdmitted',m.meta->'databaseRequired')
 AND ((m.meta->'databaseRequired'='false'::jsonb AND q.meta->'databaseRequired' IS NULL AND q.meta->'binding' IS NULL AND m.meta->'binding'='null'::jsonb AND m.meta->'history'='[]'::jsonb) OR (m.meta->'databaseRequired'='true'::jsonb AND q.meta->'databaseRequired'='true'::jsonb AND q.meta->'binding'=m.meta->'binding'))
 AND (o.action='publish' OR m.meta->'databaseRequired'='false'::jsonb OR EXISTS(SELECT 1 FROM "BuildRun" proof WHERE proof.id=('hosted-rollback:'||o.id) AND proof."buildProjectId"=p.id AND proof.provider='zoebuild-hosted-rollback-proof-v1' AND proof.operation='deploy' AND proof.status='succeeded' AND proof."completedAt" IS NOT NULL AND proof."errorCode" IS NULL AND proof."sourceVersion"=d."sourceVersion" AND proof.meta->>'kind'=proof.provider AND proof.meta->>'ownerId'=c."ownerId" AND proof.meta->>'operationId'=o.id AND proof.meta->>'expectedGeneration'=o."expectedGeneration"::text AND proof.meta->>'sourceOperationId'=source.id AND proof.meta->>'hostname'=h.hostname AND proof.meta->>'deploymentId'=d.id AND proof.meta->>'artifactHash'=d."artifactHash" AND proof.meta->>'objectSha256'=d."providerRef" AND proof.meta->>'snapshotSha256'=m.meta->>'snapshotSha256' AND proof.meta->'binding'=m.meta->'binding'))
 ${onlyProject===undefined?Prisma.empty:Prisma.sql`AND p.id=${onlyProject}`}
 ORDER BY p.id LIMIT 17`;
 need(rows.length<=16&&new Set(rows.map(r=>r.projectId)).size===rows.length&&new Set(rows.map(r=>r.hostname)).size===rows.length);
 const grants=await Promise.all(rows.map(async row=>{
  const denied=async(feature:"publish"|"database"|"custom_domain")=>{
   const denial=await checkV1Feature(row.ownerId,feature);
   if(env.ZOEBUILD_HOSTED_GRANT_RENEWAL_PROCESS==="1"&&denial?.status===503)throw Error("HOSTED_RENEWAL_POLICY_UNAVAILABLE");
   return Boolean(denial);
  };
  const projectedRules=redirectsEnabled?effectiveDomainRedirects(row.projectDomainRedirects,row.hostname,row.customHostnames,productionHostedConfig(env)!.domain,row.primaryCustomHostname,row.redirectCustomDomains):undefined;
  const checked=validateHostedRouteGrant({...row,domainRedirects:projectedRules},started,Date.now(),env);
  if(await denied("publish")||checked.databaseRequired&&await denied("database"))return null;
  const domainAccess=domainsEnabled&&(checked.customHostnames.length>0||redirectsEnabled)&&!await denied("custom_domain");
  const customHostnames=domainAccess?[...checked.customHostnames]:[];
  const domainRedirects=domainAccess?projectedRules:undefined;
  const redirectCustomHostname=domainRedirects===undefined?customDomainRedirectTarget(customHostnames,row.primaryCustomHostname,row.redirectCustomDomains):null;
  // Opt-in only after the committed gateway and independent renewal owner
  // have been reviewed for the extended grant protocol. No extra database ACL.
  let showZoeBuildBranding:boolean|undefined;
  if(env.ZOEBUILD_HOSTED_BRANDING_ENABLED==="1"){
   const scope=await readV1CapabilityScope(row.ownerId);
   if(scope.kind==="unavailable")throw Error("HOSTED_BRANDING_POLICY_UNAVAILABLE");
   if(scope.access&&!scope.configuration)throw Error("HOSTED_BRANDING_POLICY_UNAVAILABLE");
   showZoeBuildBranding=!scope.access||!builderCapabilityConfigured(scope.configuration!,scope.access.packageKey,"remove_branding");
  }
  const socialImagePath=seoEnabled&&isPublicSocialImagePath(row.projectSocialImagePath)?row.projectSocialImagePath:undefined;
  return validateHostedRouteGrant({...row,customHostnames,redirectCustomHostname,domainRedirects,showZoeBuildBranding,socialImagePath},started,Date.now(),env);
 }));
 observeSelected?.(rows.length);
 return grants.filter((g):g is HostedProductionRouteGrant=>g!==null);
}
