-- Read-only by default. The apply switch only records metadata evidence.
\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply false
\endif
\if :apply
BEGIN ISOLATION LEVEL REPEATABLE READ;
\else
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
\endif
SET LOCAL search_path=pg_catalog,public;
SET LOCAL statement_timeout='120s';
SET LOCAL lock_timeout='2s';
-- Run as an authorized audit reader with complete visibility. Fail closed on
-- partial RLS snapshots instead of reporting a fictitious zero.
SET LOCAL row_security=off;
WITH objects(family,tenant,scope,namespace,key,digest,bytes,valid,eligible) AS (
 SELECT 'original',a."ownerId",a."buildProjectId",'builder-media',a."objectKey",a.sha256,a."byteLength",
   c."ownerId"=a."ownerId" AND a.visibility='private'
   AND a."objectKey"=concat_ws('/','project-media',a."ownerId",a."buildProjectId",a.id,a.sha256)
   AND a."objectKey" ~ '^project-media/[A-Za-z0-9_-]{4,128}/[A-Za-z0-9_-]{4,128}/[A-Za-z0-9_-]{10,128}/[a-f0-9]{64}$',
   a.state='ready'
 FROM "BuildMediaAsset" a JOIN "BuildProject" b ON b.id=a."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
 UNION ALL
 SELECT 'variant',v."ownerId",v."buildProjectId",'builder-media',v."objectKey",v.sha256,v."byteLength",
   c."ownerId"=v."ownerId" AND a."ownerId"=v."ownerId" AND a.sha256=v."sourceSha256" AND a."buildProjectId"=v."buildProjectId"
   AND v.identity=concat_ws('/','project-media-variants',v."ownerId",v."buildProjectId",v."sourceAssetId",v."sourceSha256",v."profileId")
   AND v."objectKey"=v.identity||'/'||v.sha256 AND v."profileId" ~ '^(image-(thumb|card|hero)|video-(desktop|mobile|background-mobile|poster))-v1$',
   a.state='ready'
 FROM "BuildMediaVariant" v JOIN "BuildMediaAsset" a ON a.id=v."sourceAssetId"
 JOIN "BuildProject" b ON b.id=a."buildProjectId" JOIN "CodeProject" c ON c.id=b."codeProjectId"
 UNION ALL
 SELECT 'mail',o."tenantId",o.kind,o.namespace,o."objectKey",o.sha256,o."byteLength",
   EXISTS(SELECT FROM "MailTenant" t WHERE t.id=o."tenantId")
   AND o."objectKey"=concat_ws('/','mail-private/v1',encode(sha256(convert_to(o."tenantId",'UTF8')),'hex'),o.kind,o.sha256),
   o."verifiedAt" IS NOT NULL
 FROM "MailPrivateObject" o
), checked AS (
 SELECT family,bytes,valid AND digest ~ '^[0-9a-f]{64}$' AND bytes>0 AS valid,eligible,
   encode(sha256(convert_to(jsonb_build_array('storage-v1',family,tenant,scope,namespace,key,digest,bytes)::text,'UTF8')),'hex') AS fingerprint
 FROM objects
), report AS (
 SELECT family,count(*) AS objects,sum(bytes) AS bytes,count(*) FILTER(WHERE valid IS NOT TRUE) AS invalid,
   count(*) FILTER(WHERE NOT eligible) AS pending,
   count(*) FILTER(WHERE valid AND eligible AND a.fingerprint IS NULL) AS unrecorded
 FROM checked LEFT JOIN "ZoeStorageAdoption" a USING(fingerprint,family) GROUP BY family
)
\if :apply
, recorded AS (
 INSERT INTO "ZoeStorageAdoption"(family,fingerprint)
 SELECT family,fingerprint FROM checked c WHERE valid AND eligible
 AND NOT EXISTS(SELECT FROM report WHERE invalid>0)
 AND NOT EXISTS(SELECT FROM "ZoeStorageAdoption" a WHERE a.fingerprint=c.fingerprint)
 ORDER BY fingerprint LIMIT 1000 ON CONFLICT DO NOTHING RETURNING family
)
SELECT r.*, (SELECT count(*) FROM recorded WHERE family=r.family) AS added FROM report r ORDER BY family;
\else
SELECT * FROM report ORDER BY family;
\endif
SELECT resource,count(*) AS accounts,sum("usedUnits") AS used FROM "PlatformResourceAccount" GROUP BY resource ORDER BY resource;
SELECT resource,state,count(*) AS operations,sum("maximumUnits") AS maximum,sum("settledUnits") AS settled
 FROM "PlatformResourceReservation" GROUP BY resource,state ORDER BY resource,state;
SELECT (SELECT count(*) FROM "BuildManagedBinaryRevision") AS revisions,
 (SELECT count(*) FROM "BuildManagedBinaryVariantPin") AS pins,
 (SELECT count(*) FROM "BuildMediaAsset" WHERE "trashedAt" IS NOT NULL) AS trash,
 (SELECT count(*) FROM "BuildMediaOriginalPurge" WHERE "completedAt" IS NULL) AS unresolved,
 (SELECT count(*) FROM "BuildHostedPublicationOperation") AS publications,
 (SELECT count(*) FROM "MailSentArchive") AS submissions;
COMMIT;
