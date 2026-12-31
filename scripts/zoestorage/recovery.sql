-- Operator report only. Keep key material, upload IDs and tenant identity private.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout='30s';
SELECT action, confirmed IS NOT NULL AS acknowledged, count(*), min(dispatched)
 FROM "ZoeStorageMutation" GROUP BY 1,2 ORDER BY 1,2;
SELECT id,action,dispatched,encode(sha256(convert_to("objectKey",'UTF8')),'hex') AS key_fingerprint
 FROM "ZoeStorageMutation" WHERE confirmed IS NULL ORDER BY dispatched,id;
SELECT count(*) AS unresolved_buffered_claims FROM "ZoeStorageBufferedDispatch" WHERE confirmed IS NULL;
SELECT phase,count(*) FROM "BuildMediaMultipartUpload" GROUP BY phase ORDER BY phase;
SELECT state,count(*) FROM "BuildManagedBinaryUploadIntent" GROUP BY state ORDER BY state;
SELECT count(*) AS stale_candidates FROM "ZoeStorageStaleIntent";
SELECT count(*) AS reviewed_orphans FROM "ZoeStorageOrphanRetirement";
COMMIT;
