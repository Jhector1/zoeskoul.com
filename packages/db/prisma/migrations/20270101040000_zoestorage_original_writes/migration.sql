BEGIN;
-- Dispatch evidence, not another ownership or quota journal. Never expire a
-- creation receipt: a lost response must not authorize a second creation.
CREATE TABLE "ZoeStorageOriginalDispatch" (
  "writeId" varchar(32) PRIMARY KEY,
  dispatched timestamptz NOT NULL DEFAULT now()
);
CREATE VIEW "ZoeStorageOriginalWrite" AS
SELECT a."ownerId",a."buildProjectId",a.id,a."objectKey",a."byteLength",a.sha256,
       a."mimeType",u."writeId",u."uploadId",u.phase
FROM "BuildMediaMultipartUpload" u
JOIN "BuildMediaAsset" a ON a.id=u."assetId"
JOIN "BuildProject" b ON b.id=a."buildProjectId"
JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=a."ownerId"
JOIN "PlatformResourceReservation" r ON r."userId"=a."ownerId"
 AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-upload:'||a.id
WHERE a.visibility='private' AND a.origin='uploaded' AND a.state='pending' AND a."trashedAt" IS NULL
 AND a.kind IN ('file','image','video') AND a."providerId" IS NULL AND a."modelId" IS NULL
 AND a."displayName"=u."requestName" AND a."folderId" IS NOT DISTINCT FROM u."requestFolderId"
 AND b.status<>'archived' AND c."archivedAt" IS NULL
 AND r.state='reserved' AND r."maximumUnits"=a."byteLength" AND r."settledUnits"=0
 AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
   AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
   AND br.status IN ('deleting','deleted'))
 AND ((u.phase='starting' AND u."uploadId" IS NULL AND NOT EXISTS(
     SELECT 1 FROM "BuildMediaMultipartPart" p WHERE p."assetId"=a.id))
      OR (u.phase='uploading' AND u."uploadId" IS NOT NULL));
CREATE VIEW "ZoeStorageOriginalWritePart" AS
SELECT v.*,p."partNumber",p."byteLength" AS "partBytes",p.sha256 AS "partDigest",p.etag
FROM "ZoeStorageOriginalWrite" v JOIN "BuildMediaMultipartPart" p ON p."assetId"=v.id
WHERE v.phase='uploading';
REVOKE ALL ON "ZoeStorageOriginalDispatch","ZoeStorageOriginalWrite","ZoeStorageOriginalWritePart" FROM PUBLIC;
COMMIT;
