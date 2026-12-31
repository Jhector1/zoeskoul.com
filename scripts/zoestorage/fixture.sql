-- Only on the synthetic restored baseline in the local rehearsal.
BEGIN;
INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","updatedAt",width,height)
 SELECT 'asset_'||repeat('a',32),'site','owner','project-media/owner/site/asset_'||repeat('a',32)||'/'||hash,hash,'image','uploaded','private','ready','image/png',length(bytes),now(),2,2
 FROM (SELECT raw AS bytes,encode(sha256(raw),'hex') AS hash FROM (SELECT decode('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDasKb6QAAAABJRU5ErkJggg==','base64') raw) x) y;
INSERT INTO "BuildMediaVariant"(identity,"sourceAssetId","ownerId","buildProjectId","sourceSha256","profileId","providerId","objectKey",sha256,"mimeType","byteLength",width,height,"hasAudio")
 SELECT ident,id,'owner','site',sha256,'image-thumb-v1','fixture',ident||'/'||encode(sha256(convert_to(repeat('v',24),'UTF8')),'hex'),encode(sha256(convert_to(repeat('v',24),'UTF8')),'hex'),'image/webp',24,2,2,false
 FROM (SELECT id,sha256,'project-media-variants/owner/site/'||id||'/'||sha256||'/image-thumb-v1' ident FROM "BuildMediaAsset" WHERE id='asset_'||repeat('a',32)) x;
INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","updatedAt")
 SELECT 'asset_'||repeat('b',32),'site','owner','project-media/owner/site/asset_'||repeat('b',32)||'/'||hash,hash,'file','uploaded','private','pending','application/pdf',7,now()
 FROM (SELECT encode(sha256(convert_to('fixture','UTF8')),'hex') AS hash) x;
INSERT INTO "PlatformResourceAccount"("userId",resource,"includedUnits","usedUnits","updatedAt") VALUES ('owner','build_managed_binary_bytes',1024,103,now());
INSERT INTO "PlatformResourceReservation"("userId",resource,"operationKey","maximumUnits") VALUES ('owner','build_managed_binary_bytes','media-upload:asset_'||repeat('b',32),7);
INSERT INTO "BuildMediaMultipartUpload"("assetId","writeId",phase,"uploadId","requestName","updatedAt")
 VALUES ('asset_'||repeat('b',32),repeat('c',32),'completing','fixture','fixture.pdf',now());
INSERT INTO "BuildMediaMultipartPart"("assetId","partNumber","byteLength",sha256,etag)
 SELECT id,1,7,sha256,'"'||repeat('d',32)||'"' FROM "BuildMediaAsset" WHERE id='asset_'||repeat('b',32);
INSERT INTO "MailPrivateObject"("tenantId","objectKey",namespace,kind,sha256,"byteLength","verifiedAt")
 VALUES ('team','mail-private/v1/'||encode(sha256(convert_to('team','UTF8')),'hex')||'/message/'||repeat('a',64),repeat('a',32)||'/zoemail-r2-test','message',repeat('a',64),16,now());
COMMIT;
