BEGIN;
-- Read scope is current owner and saved head. Only the client may select the
-- current or three previous revisions; no raw key or bucket is authorized.
CREATE VIEW "ZoeStorageThumbnailScope" AS
SELECT c."ownerId",b.id AS "buildProjectId",c."currentVersion"
FROM "BuildProject" b JOIN "CodeProject" c ON c.id=b."codeProjectId"
WHERE b.status<>'archived' AND c."archivedAt" IS NULL AND b."stackId"='tanstack-start-v1'
AND NOT EXISTS(SELECT 1 FROM "BuildResource" br WHERE br."buildProjectId"=b.id
 AND br.type='preview_origin' AND br.provider IN ('zoebuild-fly-preview-v1','zoebuild-cloudflare-pages-preview-v1')
 AND br.status IN ('deleting','deleted'));
-- Never authorize a second PUT (including replace) for an uncertain dispatch.
CREATE TABLE "ZoeStorageThumbnailDispatch" (
 "operationId" uuid PRIMARY KEY,
 dispatched timestamptz NOT NULL DEFAULT now()
);
CREATE VIEW "ZoeStorageThumbnailWrite" AS
SELECT s.*,r.id AS "journalId",r.meta->>'operationId' AS "operationId",r.meta->>'objectKey' AS "objectKey",
 r.meta->>'sha256' AS sha256,r.meta->>'replace' AS "replace"
FROM "ZoeStorageThumbnailScope" s JOIN "BuildRun" r ON r."buildProjectId"=s."buildProjectId"
WHERE r.provider='zoebuild-project-thumbnail-v1' AND r.operation='build' AND r.status='running'
 AND r."completedAt" IS NULL AND r."sourceVersion"=s."currentVersion"
 AND r.meta->>'kind'=r.provider AND r.meta->>'ownerId'=s."ownerId"
 AND r.meta->>'buildProjectId'=s."buildProjectId" AND r.meta->>'sourceVersion'=s."currentVersion"::text
 AND jsonb_typeof(r.meta->'replace')='boolean';
REVOKE ALL ON "ZoeStorageThumbnailScope","ZoeStorageThumbnailWrite","ZoeStorageThumbnailDispatch" FROM PUBLIC;
COMMIT;
