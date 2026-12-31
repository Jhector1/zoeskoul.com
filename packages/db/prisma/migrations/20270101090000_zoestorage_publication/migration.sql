BEGIN;
-- The current command can stage only its saved head. Reservation authorization
-- is checked separately by exact SHA-256 operation key and serialized byte size.
CREATE VIEW "ZoeStoragePublicationStage" AS
SELECT c."ownerId",b.id AS "buildProjectId",r."sourceVersion",r.meta->>'operationId' AS "operationId",r.summary
FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
JOIN "BuildRun" r ON r."buildProjectId"=b.id
LEFT JOIN "BuildHostedActivation" a ON a."buildProjectId"=b.id
WHERE b.status<>'archived' AND c."archivedAt" IS NULL AND b."stackId"='tanstack-start-v1'
AND NOT EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" z WHERE z."buildProjectId"=b.id AND z."completedAt" IS NULL)
AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
 AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
 AND br.status IN ('deleting','deleted'))
AND r.provider='zoebuild-hosted-publication-command-v1' AND r.operation='deploy' AND r.status='running'
AND r."completedAt" IS NULL AND r."errorCode" IS NULL AND r."sourceVersion"=c."currentVersion"
AND r.meta->>'kind'=r.provider AND r.meta->>'ownerId'=c."ownerId" AND r.meta->>'projectId'=b.id
AND r.meta->>'snapshotSha256'~'^[a-f0-9]{64}$'
AND r.meta->>'sourceVersion'=r."sourceVersion"::text AND r.meta->>'expectedGeneration'=COALESCE(a.generation,0)::text
AND r.id='hosted-command:'||encode(sha256(convert_to(b.id,'UTF8')),'hex')
AND r.summary IN ('Hosted publication phase: ARTIFACT_STORAGE','Hosted publication phase: HOSTED_RUNTIME');
CREATE VIEW "ZoeStoragePublicationReservation" AS
SELECT "userId" AS "ownerId","operationKey","maximumUnits" AS "byteLength"
FROM "PlatformResourceReservation" WHERE resource='build_managed_binary_bytes'
AND "operationKey"~'^publication:[a-f0-9]{64}$' AND "maximumUnits">0
AND ((state='reserved' AND "settledUnits"=0) OR (state='settled' AND "settledUnits"="maximumUnits"));
-- Exact retained release for the original, non-superseded recovery command.
-- Historic bundles may predate ledger adoption. The existing immutable
-- artifact/deployment/intent relation remains the read authority in that case.
CREATE VIEW "ZoeStoragePublicationRetained" AS
SELECT c."ownerId",b.id AS "buildProjectId",p."targetSourceVersion" AS "sourceVersion",p.id AS "operationId",a."outputPath" AS "objectKey"
FROM "BuildHostedPublicationOperation" p JOIN "BuildProject" b ON b.id=p."buildProjectId"
JOIN "CodeProject" c ON c.id=b."codeProjectId"
JOIN "BuildDeployment" d ON d.id=p."targetDeploymentId" AND d."buildProjectId"=b.id
JOIN "BuildArtifact" a ON a.id=d."buildArtifactId" AND a."buildProjectId"=b.id
LEFT JOIN "BuildHostedActivation" h ON h."buildProjectId"=b.id
WHERE b.status<>'archived' AND c."archivedAt" IS NULL AND b."stackId"='tanstack-start-v1'
AND NOT EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" z WHERE z."buildProjectId"=b.id AND z."completedAt" IS NULL)
AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
 AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
 AND br.status IN ('deleting','deleted'))
AND p."requestedByOwnerId"=c."ownerId" AND p.action='publish' AND p."supersededBy" IS NULL
AND p."completedAt" IS NULL AND p."activationToken" IS NULL AND p."expectedGeneration"=COALESCE(h.generation,0)
AND d.environment='production' AND d.status='ready' AND d.kind='tanstack-runtime-v1'
AND d.provider='zoebuild-hosted-runtime-v1' AND a.provider=d.provider
AND d."sourceVersion"=p."targetSourceVersion" AND a."sourceVersion"=p."targetSourceVersion"
AND a.kind='node-server-bundle-v1' AND a."artifactHash"=p."targetArtifactHash"
AND d."artifactHash"=p."targetArtifactHash" AND d."providerRef"=p."targetObjectSha256"
AND a."outputPath"=concat('published-artifacts/',c."ownerId",'/',b.id,'/',p."targetSourceVersion",'/',p."targetArtifactHash",'/',p."targetObjectSha256");
REVOKE ALL ON "ZoeStoragePublicationStage","ZoeStoragePublicationReservation","ZoeStoragePublicationRetained" FROM PUBLIC;
COMMIT;
