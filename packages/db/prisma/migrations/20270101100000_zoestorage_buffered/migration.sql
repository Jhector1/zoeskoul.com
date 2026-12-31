BEGIN;
-- Existing journals determine the only admissible identities. Never project workspace content.
CREATE VIEW "ZoeStorageProject" AS
 SELECT p.id AS "buildProjectId",p."ownerId",p."currentVersion"
 FROM "ZoeAiAuthorizedProject" p
 WHERE NOT EXISTS (SELECT FROM "BuildResource" r WHERE r."buildProjectId"=p.id
 AND r.type='preview_origin' AND r.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
 AND r.status IN ('deleting','deleted'));

CREATE VIEW "ZoeStorageBuffered" AS
 SELECT a."ownerId",a."buildProjectId",a."objectKey",a.sha256,a."byteLength",a."mimeType",a.id AS identity
 FROM "BuildMediaAsset" a JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 WHERE a.visibility='private' AND a.state='pending' AND a."trashedAt" IS NULL
 AND NOT EXISTS (SELECT FROM "BuildMediaMultipartUpload" u WHERE u."assetId"=a.id)
 AND NOT EXISTS (SELECT FROM "BuildMediaOriginalPurge" z WHERE z."assetId"=a.id)
 AND ((a.origin='uploaded' AND EXISTS (SELECT FROM "PlatformResourceReservation" r
   WHERE r."userId"=a."ownerId" AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-upload:'||a.id
   AND r.state='reserved' AND r."maximumUnits"=a."byteLength" AND r."settledUnits"=0))
 OR (a.origin='generated' AND EXISTS (SELECT FROM "BuildMediaGenerationJob" j
   JOIN "ZoeAiFundedMedia" f ON f.id=j.id JOIN "PlatformResourceReservation" r ON r."userId"=j."ownerId"
    AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-original:'||j.id
   WHERE j."ownerId"=a."ownerId" AND j."buildProjectId"=a."buildProjectId" AND j."assetId"=a.id AND j.kind=a.kind
   AND j."modelId"=a."modelId" AND j."providerId"=a."providerId"
   AND ((a.kind='image' AND j.state='dispatching') OR (a.kind='video' AND j.state='pending' AND j."providerJobId" IS NOT NULL
   AND j."pollLeaseId" IS NOT NULL AND j."pollLeaseUntil">now() AT TIME ZONE 'UTC'))
   AND r.state='reserved' AND r."maximumUnits">=a."byteLength" AND r."settledUnits"=0)))
 UNION ALL
 SELECT i."ownerId",i."buildProjectId",i."objectKey",i.sha256,i."byteLength",i."mimeType",i."assetId"
 FROM "BuildManagedBinaryUploadIntent" i JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 JOIN "PlatformResourceReservation" r ON r."userId"=i."ownerId" AND r.resource='build_managed_binary_bytes'
  AND r."operationKey"=i."assetId" AND r.state='reserved' AND r."maximumUnits"=i."byteLength" AND r."settledUnits"=0
 WHERE i.state='pending' AND i."plannedBaseVersion"=p."currentVersion"
 AND NOT EXISTS (SELECT FROM "BuildMediaAsset" a WHERE a.id=i."assetId" OR a."objectKey"=i."objectKey");

CREATE VIEW "ZoeStorageDerivative" AS
 SELECT t."ownerId",t."buildProjectId",t.identity,t."profileId",a.kind,least(a."byteLength"-1,r."maximumUnits") AS maximum
 FROM "BuildMediaOptimizationAttempt" t JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 JOIN "BuildMediaAsset" a ON a.id=t."sourceAssetId" AND a.sha256=t."sourceSha256"
 AND a."ownerId"=t."ownerId" AND a."buildProjectId"=t."buildProjectId"
 JOIN "PlatformResourceReservation" r ON r."userId"=t."ownerId" AND r.resource='build_managed_binary_bytes'
 AND r."operationKey"='media-variant:'||encode(sha256(convert_to(t.identity,'UTF8')),'hex')
 WHERE t.state='reserved' AND a.state='ready' AND a.visibility='private' AND a."trashedAt" IS NULL
 AND t.identity=concat_ws('/','project-media-variants',a."ownerId",a."buildProjectId",a.id,a.sha256,t."profileId")
 AND NOT EXISTS (SELECT FROM "BuildMediaVariant" v WHERE v.identity=t.identity)
 AND NOT EXISTS (SELECT FROM "BuildMediaOriginalPurge" z WHERE z."assetId"=a.id)
 AND r.state='reserved' AND r."settledUnits"=0;

-- First accepted output binds the digest before PUT. A different output may
-- never take over a paid transformation after a lost response.
CREATE TABLE "ZoeStorageBufferedDispatch" (
 identity text PRIMARY KEY, "objectKey" text UNIQUE NOT NULL, "byteLength" bigint NOT NULL CHECK ("byteLength">0),
 dispatched timestamptz NOT NULL DEFAULT now(), confirmed timestamptz
);

CREATE VIEW "ZoeStorageRetained" AS
 SELECT m."ownerId",m."buildProjectId",x->>'objectKey' AS "objectKey",x->>'sha256' AS sha256,
 (x->>'byteLength')::bigint AS "byteLength"
 FROM "BuildManagedBinaryRevision" m JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 CROSS JOIN LATERAL jsonb_array_elements(m.manifest->'bindings') x
 WHERE m."sourceVersion" BETWEEN 1 AND p."currentVersion" AND (x->>'byteLength')~'^[1-9][0-9]{0,9}$'
 AND NOT EXISTS (SELECT FROM "BuildMediaOriginalPurge" z WHERE z."objectKey"=x->>'objectKey')
 AND (x->>'objectKey' NOT LIKE 'project-media-variants/%' OR EXISTS (
   SELECT FROM "BuildManagedBinaryVariantPin" pin JOIN "BuildMediaVariant" v ON v.identity=pin."variantIdentity"
   WHERE pin."ownerId"=m."ownerId" AND pin."buildProjectId"=m."buildProjectId" AND pin."sourceVersion"=m."sourceVersion"
   AND v."objectKey"=x->>'objectKey' AND pin."variantSha256"=x->>'sha256'));

CREATE VIEW "ZoeStorageMediaMeasurement" AS
 SELECT a."ownerId",a."buildProjectId",a."objectKey" FROM "BuildMediaAsset" a JOIN "BuildProject" b ON b.id=a."buildProjectId"
 JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=a."ownerId" WHERE a.visibility='private'
 UNION ALL SELECT i."ownerId",i."buildProjectId",i."objectKey" FROM "BuildManagedBinaryUploadIntent" i
 JOIN "BuildProject" b ON b.id=i."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=i."ownerId"
 UNION ALL SELECT v."ownerId",v."buildProjectId",v."objectKey" FROM "BuildMediaVariant" v
 JOIN "BuildProject" b ON b.id=v."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=v."ownerId"
 UNION ALL SELECT "ownerId","buildProjectId","objectKey" FROM "ZoeStorageRetained";

CREATE VIEW "ZoeStorageReleaseMeasurement" AS
 SELECT c."ownerId",b.id AS "buildProjectId",a."outputPath" AS "objectKey"
 FROM "BuildArtifact" a JOIN "BuildProject" b ON b.id=a."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
 WHERE a."outputPath" LIKE 'published-artifacts/%'
 UNION ALL SELECT c."ownerId",b.id,concat_ws('/','published-artifacts',c."ownerId",b.id,p."targetSourceVersion",p."targetArtifactHash",p."targetObjectSha256")
 FROM "BuildHostedPublicationOperation" p JOIN "BuildProject" b ON b.id=p."buildProjectId"
 JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=p."requestedByOwnerId"
 WHERE p."targetSourceVersion" IS NOT NULL AND p."targetArtifactHash" IS NOT NULL AND p."targetObjectSha256" IS NOT NULL;
REVOKE ALL ON "ZoeStorageProject","ZoeStorageBuffered","ZoeStorageDerivative","ZoeStorageBufferedDispatch","ZoeStorageRetained","ZoeStorageMediaMeasurement","ZoeStorageReleaseMeasurement" FROM PUBLIC;
COMMIT;
