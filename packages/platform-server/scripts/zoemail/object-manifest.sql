-- Read only, from the isolated dump clone or the same exported snapshot as pg_dump.
-- Every reservation is included, even if it is currently unreachable.
WITH refs AS (
 SELECT "tenantId","mimeObjectKey" AS key,jsonb_build_array('letter',"boxId",id) AS ref FROM "MailLetter"
 UNION ALL SELECT "tenantId","fileObjectKey",jsonb_build_array('upload',"eventId") FROM "MailInquiry"
 UNION ALL SELECT "tenantId","mimeObjectKey",jsonb_build_array('submission',"actionId") FROM "MailSentArchive"
 UNION ALL SELECT "tenantId","objectKey",jsonb_build_array('delivery',"deliveryId",attempt) FROM "MailDeliveryArtifact"
 UNION ALL SELECT "tenantId","objectKey",jsonb_build_array('publication',id,"projectId","assetId","sourceHash",actor) FROM "MailPublication"
), grouped AS (
 SELECT "tenantId",key,jsonb_agg(ref ORDER BY ref) AS refs FROM refs WHERE key IS NOT NULL GROUP BY 1,2
)
SELECT to_jsonb(o) || jsonb_build_object('references',COALESCE(g.refs,'[]'::jsonb))
FROM "MailPrivateObject" o LEFT JOIN grouped g ON g."tenantId"=o."tenantId" AND g.key=o."objectKey"
ORDER BY o."tenantId" COLLATE "C",o."objectKey" COLLATE "C";
