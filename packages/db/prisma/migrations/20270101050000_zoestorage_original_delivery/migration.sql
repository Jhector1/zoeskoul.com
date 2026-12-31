BEGIN;
-- Owner-authorized delivery intentionally includes retained Trash originals,
-- matching the existing exact-ID product read. Purging/pending objects and
-- unowned, archived or retiring projects never acquire delivery authority.
CREATE VIEW "ZoeStorageOriginalDelivery" AS
SELECT a."ownerId",a."buildProjectId",a.id,a."objectKey",a."byteLength",a.sha256,
       u."writeId",u."uploadId"
FROM "BuildMediaMultipartUpload" u
JOIN "BuildMediaAsset" a ON a.id=u."assetId"
JOIN "BuildProject" b ON b.id=a."buildProjectId"
JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=a."ownerId"
JOIN "PlatformResourceReservation" r ON r."userId"=a."ownerId"
 AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-upload:'||a.id
WHERE a.visibility='private' AND a.origin='uploaded' AND a.state='ready'
 AND a.kind IN ('file','image','video') AND a."providerId" IS NULL AND a."modelId" IS NULL
 AND u.phase='ready' AND u."uploadId" IS NOT NULL
 AND b.status<>'archived' AND c."archivedAt" IS NULL
 AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
   AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
   AND br.status IN ('deleting','deleted'))
 AND NOT EXISTS(SELECT 1 FROM "BuildMediaOriginalPurge" p WHERE p."assetId"=a.id)
 AND r.state='settled' AND r."maximumUnits"=a."byteLength" AND r."settledUnits"=a."byteLength";
REVOKE ALL ON "ZoeStorageOriginalDelivery" FROM PUBLIC;
COMMIT;
