BEGIN;
-- Only ready catalog identities. The owner/project join is authoritative;
-- retained Trash exact-ID reads remain possible, but retirement and purge do not.
CREATE VIEW "ZoeStorageCatalogRead" AS
WITH eligible AS NOT MATERIALIZED (
 SELECT a.* FROM "BuildMediaAsset" a
 JOIN "BuildProject" b ON b.id=a."buildProjectId"
 JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=a."ownerId"
 WHERE a.state='ready' AND a.visibility='private' AND b.status<>'archived' AND c."archivedAt" IS NULL
 AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
   AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
   AND br.status IN ('deleting','deleted'))
 AND NOT EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."assetId"=a.id)
 AND NOT EXISTS(SELECT 1 FROM "BuildMediaMultipartUpload" u WHERE u."assetId"=a.id AND (
   u.phase<>'ready' OR u."uploadId" IS NULL OR NOT EXISTS(
     SELECT 1 FROM "PlatformResourceReservation" r WHERE r."userId"=a."ownerId"
       AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-upload:'||a.id
       AND r.state='settled' AND r."maximumUnits"=a."byteLength" AND r."settledUnits"=a."byteLength")))
)
SELECT 'original'::text AS kind,a."ownerId",a."buildProjectId",a.id AS "assetId",a.sha256 AS "sourceSha256",
 ''::text AS "profileId",a."objectKey",a.sha256,a."byteLength"
FROM eligible a
UNION ALL
SELECT 'variant'::text,v."ownerId",v."buildProjectId",v."sourceAssetId",v."sourceSha256",
 v."profileId",v."objectKey",v.sha256,v."byteLength"::bigint
FROM "BuildMediaVariant" v JOIN eligible a ON a.id=v."sourceAssetId" AND a."ownerId"=v."ownerId"
 AND a."buildProjectId"=v."buildProjectId" AND a.sha256=v."sourceSha256"
WHERE v."objectKey"=v.identity||'/'||v.sha256;
REVOKE ALL ON "ZoeStorageCatalogRead" FROM PUBLIC;
COMMIT;
