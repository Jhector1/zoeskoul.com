BEGIN;
CREATE VIEW "ZoeStorageCompletionPart" AS
SELECT v.*,p."partNumber",p."byteLength" AS "partBytes",p.etag
FROM "ZoeStorageMultipart" v
JOIN "BuildMediaMultipartPart" p ON p."assetId"=v.id
JOIN "BuildMediaAsset" a ON a.id=v.id
JOIN "BuildMediaMultipartUpload" u ON u."assetId"=v.id
WHERE a.kind IN ('file','image','video') AND a."providerId" IS NULL AND a."modelId" IS NULL
AND a."displayName"=u."requestName" AND a."folderId" IS NOT DISTINCT FROM u."requestFolderId"
AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=v."buildProjectId"
 AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
 AND br.status IN ('deleting','deleted'));
REVOKE ALL ON "ZoeStorageCompletionPart" FROM PUBLIC;
COMMIT;
