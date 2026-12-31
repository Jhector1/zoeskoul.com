BEGIN;
-- Write evidence has no TTL. A network timeout is never proof of failure.
CREATE TABLE "ZoeStorageMutation"(
 id uuid PRIMARY KEY, "objectKey" text NOT NULL, action text NOT NULL CHECK(action IN ('begin','part','complete','thumbnail','publication','buffered','retire')),
 dispatched timestamptz NOT NULL DEFAULT now(), confirmed timestamptz
);
CREATE INDEX "ZoeStorageMutation_objectKey_idx" ON "ZoeStorageMutation"("objectKey");
-- Serialize the decision in PostgreSQL, never the provider request.
CREATE FUNCTION public.zoestorage_dispatch(k text, op text, ticket uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF length(k) NOT BETWEEN 10 AND 700 OR k !~ '^(project-media(-variants)?|project-thumbnails|published-artifacts)/' THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('zoestorage:'||k,0));
 IF op='retire' THEN
   IF EXISTS(SELECT FROM public."ZoeStorageMutation" WHERE "objectKey"=k AND action<>'retire' AND confirmed IS NULL)
     OR EXISTS(SELECT FROM public."ZoeStorageBufferedDispatch" WHERE "objectKey"=k AND confirmed IS NULL)
     THEN RETURN false; END IF;
 ELSIF EXISTS(SELECT FROM public."ZoeStorageMutation" WHERE "objectKey"=k AND action='retire') THEN RETURN false;
 END IF;
 INSERT INTO public."ZoeStorageMutation"(id,"objectKey",action) VALUES(ticket,k,op);
 RETURN true;
END $$;
CREATE FUNCTION public.zoestorage_ack(k text,ticket uuid) RETURNS boolean
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE public."ZoeStorageMutation" SET confirmed=clock_timestamp() WHERE id=ticket AND "objectKey"=k AND confirmed IS NULL;
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION public.zoestorage_dispatch(text,text,uuid),public.zoestorage_ack(text,uuid) FROM PUBLIC;

CREATE VIEW "ZoeStorageOriginalRetirement" AS
 SELECT a."ownerId",a."buildProjectId",a."objectKey",a.id,a."byteLength",u."writeId",u."uploadId",u.phase
 FROM "BuildMediaAsset" a JOIN "ZoeStorageProject" p USING("ownerId","buildProjectId")
 JOIN "BuildMediaMultipartUpload" u ON u."assetId"=a.id
 JOIN "PlatformResourceReservation" r ON r."userId"=a."ownerId" AND r.resource='build_managed_binary_bytes'
   AND r."operationKey"='media-upload:'||a.id AND r."maximumUnits"=a."byteLength"
 WHERE a.origin='uploaded' AND a.visibility='private' AND u."uploadId" IS NOT NULL
 AND ((a.state='pending' AND u.phase='canceling' AND r.state='reserved' AND r."settledUnits"=0)
 OR (a.state='purging' AND u.phase='ready' AND r.state='settled' AND r."settledUnits"=a."byteLength"
  AND a."folderTrashId" IS NULL AND a."sourceTrashVersion" IS NULL
  AND EXISTS(SELECT FROM "BuildMediaOriginalPurge" z WHERE z."assetId"=a.id AND z."completedAt" IS NULL
   AND z."ownerId"=a."ownerId" AND z."buildProjectId"=a."buildProjectId" AND z."objectKey"=a."objectKey"
   AND z.sha256=a.sha256 AND z."byteLength"=a."byteLength" AND z."trashedAt"=a."trashedAt"
   AND z."writeId"=u."writeId" AND z."uploadId"=u."uploadId")))
 AND NOT EXISTS(SELECT FROM "BuildMediaVariant" v WHERE v."sourceAssetId"=a.id)
 AND NOT EXISTS(SELECT FROM "BuildMediaOptimizationAttempt" t WHERE t."sourceAssetId"=a.id)
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryRevision" m WHERE m."buildProjectId"=a."buildProjectId" AND strpos(m.manifest::text,a.id)>0)
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryUploadIntent" i WHERE i."assetId"=a.id OR i."objectKey"=a."objectKey")
 AND NOT EXISTS(SELECT FROM "BuildMediaGenerationJob" g WHERE g."assetId"=a.id);
CREATE VIEW "ZoeStorageStaleIntent" AS
 SELECT i."ownerId",i."buildProjectId",i."objectKey",i."byteLength"
 FROM "BuildManagedBinaryUploadIntent" i JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 JOIN "PlatformResourceReservation" r ON r."userId"=i."ownerId" AND r.resource='build_managed_binary_bytes'
 AND r."operationKey"=i."assetId" AND r.state='settled' AND r."settledUnits"=i."byteLength"
 WHERE i.state='uploaded' AND i."updatedAt" <= (now() AT TIME ZONE 'UTC')-interval '15 minutes'
 AND p."currentVersion">i."plannedBaseVersion" AND i."assetId"~'^asset_[a-f0-9]{32}$'
 AND i."objectKey"=concat_ws('/','project-media',i."ownerId",i."buildProjectId",i."assetId",i.sha256)
 AND NOT EXISTS(SELECT FROM "BuildMediaAsset" a WHERE a.id=i."assetId" OR a."objectKey"=i."objectKey")
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryRevision" m WHERE m."buildProjectId"=i."buildProjectId"
 AND (strpos(m.manifest::text,i."assetId")>0 OR strpos(m.manifest::text,i."objectKey")>0));
CREATE VIEW "ZoeStorageThumbnailRetirement" AS
 SELECT c."ownerId",b.id AS "buildProjectId",r.meta->>'operationId' AS "operationId",c."currentVersion",
 r.meta->>'thumbnailNextVersion' AS cursor
 FROM "BuildRun" r JOIN "BuildProject" b ON b.id=r."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
 WHERE b.status='archived' AND c."archivedAt" IS NOT NULL AND r.status='running' AND r."completedAt" IS NULL
 AND r.provider='zoebuild-project-deletion-v1' AND r.operation='cleanup' AND r."sourceVersion"=c."currentVersion"
 AND r.id='project-delete:'||encode(sha256(convert_to(b.id,'UTF8')),'hex')
 AND r.meta->>'kind'=r.provider AND r.meta->>'ownerId'=c."ownerId" AND r.meta->>'buildProjectId'=b.id
 AND r.meta->>'expectedTitle'=c.title AND r.meta->>'sourceVersion'=c."currentVersion"::text
 AND NOT EXISTS(SELECT FROM "BuildRun" w WHERE w."buildProjectId"=b.id AND w.id<>r.id AND w.status IN ('running','queued'))
 AND NOT EXISTS(SELECT FROM "BuildArtifact" a WHERE a."buildProjectId"=b.id)
 AND NOT EXISTS(SELECT FROM "BuildMediaAsset" a WHERE a."buildProjectId"=b.id)
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryRevision" m WHERE m."buildProjectId"=b.id)
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryUploadIntent" i WHERE i."buildProjectId"=b.id);

-- No existing policy permits deleting catalog variants or retained releases.
-- Only an operator-approved, never-published orphan may pass this gate.
CREATE TABLE "ZoeStorageOrphanReview"(
 id uuid PRIMARY KEY, "ownerId" text NOT NULL, "buildProjectId" text NOT NULL, "objectKey" text UNIQUE NOT NULL,
 "operationKey" text NOT NULL, "byteLength" bigint NOT NULL CHECK("byteLength">0),
 "reviewSha256" text NOT NULL CHECK("reviewSha256" ~ '^[a-f0-9]{64}$'), "eligibleAt" timestamptz NOT NULL, "revokedAt" timestamptz
);
CREATE VIEW "ZoeStorageOrphanRetirement" AS
 SELECT o.id,o."ownerId",o."buildProjectId",o."objectKey",o."operationKey",o."byteLength"
 FROM "ZoeStorageOrphanReview" o JOIN "ZoeStorageProject" p USING ("ownerId","buildProjectId")
 JOIN "PlatformResourceReservation" r ON r."userId"=o."ownerId" AND r.resource='build_managed_binary_bytes'
  AND r."operationKey"=o."operationKey" AND r.state='released' AND r."settledUnits"=0 AND r."maximumUnits">=o."byteLength"
 WHERE o."revokedAt" IS NULL AND o."eligibleAt"<=now()
 AND EXISTS(SELECT FROM "ZoeStorageMutation" z WHERE z."objectKey"=o."objectKey" AND z.action IN ('buffered','publication') AND z.confirmed IS NOT NULL)
 AND NOT EXISTS(SELECT FROM "BuildMediaVariant" v WHERE v."objectKey"=o."objectKey")
 AND NOT EXISTS(SELECT FROM "BuildMediaOptimizationAttempt" t WHERE t.identity=left(o."objectKey",-65) AND t.state IN ('reserved','ready'))
 AND NOT EXISTS(SELECT FROM "BuildManagedBinaryRevision" m WHERE m."buildProjectId"=o."buildProjectId")
 AND NOT EXISTS(SELECT FROM "BuildArtifact" a WHERE a."buildProjectId"=o."buildProjectId")
 AND NOT EXISTS(SELECT FROM "BuildDeployment" d WHERE d."buildProjectId"=o."buildProjectId")
 AND NOT EXISTS(SELECT FROM "BuildHostedPublicationOperation" h WHERE h."buildProjectId"=o."buildProjectId")
 AND NOT EXISTS(SELECT FROM "BuildRun" w WHERE w."buildProjectId"=o."buildProjectId" AND w.status IN ('queued','running'));
REVOKE ALL ON "ZoeStorageMutation","ZoeStorageOrphanReview","ZoeStorageOriginalRetirement","ZoeStorageStaleIntent","ZoeStorageThumbnailRetirement","ZoeStorageOrphanRetirement" FROM PUBLIC;
COMMIT;
