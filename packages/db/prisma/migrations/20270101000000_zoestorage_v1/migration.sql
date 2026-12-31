BEGIN;
CREATE TABLE "ZoeStorageNonce" (
  nonce uuid PRIMARY KEY,
  expires timestamptz NOT NULL
);
CREATE INDEX "ZoeStorageNonce_expires_idx" ON "ZoeStorageNonce"(expires);

-- Evidence only. No duplicate ownership, reference, readiness or billing state.
CREATE TABLE "ZoeStorageAdoption" (
  fingerprint varchar(64) PRIMARY KEY CHECK (fingerprint ~ '^[a-f0-9]{64}$'),
  family text NOT NULL CHECK (family IN ('original','variant','mail')),
  observed timestamptz NOT NULL DEFAULT now()
);

CREATE VIEW "ZoeStorageMultipart" AS
SELECT a."ownerId", a."buildProjectId", a.id, a."objectKey", a."byteLength", a.sha256,
       u."writeId", u."uploadId"
FROM "BuildMediaMultipartUpload" u
JOIN "BuildMediaAsset" a ON a.id=u."assetId"
JOIN "BuildProject" b ON b.id=a."buildProjectId"
JOIN "CodeProject" c ON c.id=b."codeProjectId" AND c."ownerId"=a."ownerId"
JOIN "PlatformResourceReservation" r ON r."userId"=a."ownerId"
 AND r.resource='build_managed_binary_bytes' AND r."operationKey"='media-upload:'||a.id
WHERE a.visibility='private' AND a.state='pending' AND a.origin='uploaded'
 AND u.phase='completing' AND u."uploadId" IS NOT NULL AND a."trashedAt" IS NULL
 AND b.status<>'archived' AND c."archivedAt" IS NULL AND r.state='reserved'
 AND r."maximumUnits"=a."byteLength" AND r."settledUnits"=0;

CREATE VIEW "ZoeStorageImage" AS
SELECT i.*, a."objectKey" FROM "ZoeAiPrivateImage" i JOIN "BuildMediaAsset" a ON a.id=i.id;
REVOKE ALL ON "ZoeStorageNonce","ZoeStorageAdoption","ZoeStorageMultipart","ZoeStorageImage" FROM PUBLIC;
COMMIT;
