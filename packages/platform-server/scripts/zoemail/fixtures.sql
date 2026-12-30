\set ON_ERROR_STOP on
DO $$ BEGIN
  IF current_database() <> 'zoe_fresh_mail_test' OR current_user <> 'fixture' OR inet_server_addr() IS NOT NULL
    THEN RAISE EXCEPTION 'Local fixture only'; END IF;
END $$;
CREATE ROLE mail_a LOGIN IN ROLE zoe_mail_runtime;
CREATE ROLE mail_b LOGIN IN ROLE zoe_mail_runtime;
CREATE ROLE mail_events_a LOGIN IN ROLE zoe_mail_outbox;
INSERT INTO "User"(id,"updatedAt") VALUES ('owner-a',now()),('owner-b',now());
INSERT INTO "ZoeBuildGenerationAccountAuthority" ("userId",epoch)
  VALUES ('owner-a','11111111-1111-4111-8111-111111111111'),('owner-b','22222222-2222-4222-8222-222222222222');
INSERT INTO "CodeProject"(id,"ownerId",title,language,workspace,"updatedAt")
  VALUES ('code-a','owner-a','A','typescript','{}',now()),('code-b','owner-b','B','typescript','{}',now());
INSERT INTO "BuildProject"(id,"codeProjectId","updatedAt")
  VALUES ('build-a','code-a',now()),('build-b','code-b',now());
INSERT INTO "MailTenant"(id,"ownerId","runtimeLogin",enabled)
  VALUES ('tenant-a','owner-a','mail_a',true),('tenant-b','owner-b','mail_b',true);
UPDATE "MailTenant" SET "outboxLogin"='mail_events_a' WHERE id='tenant-a';
INSERT INTO "MailProject"("tenantId","projectId") VALUES ('tenant-a','build-a'),('tenant-b','build-b');
SET SESSION AUTHORIZATION mail_b;
INSERT INTO "MailContact"("tenantId",id,email)
  VALUES ('tenant-b','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','same@example.org');
INSERT INTO "MailAudience"("tenantId",id,name,purpose)
  VALUES ('tenant-b','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Other','offers');
INSERT INTO "MailEvent"("tenantId",id,"projectId",operation,source,"actorId","approvalRef",purpose,"requestKey",fingerprint)
  VALUES ('tenant-b',gen_random_uuid(),'build-b','mail.contacts.capture','manual','owner-b','ref','inquiry','foreign',repeat('a',64));
DO $$ BEGIN
  IF public.mail_owner_epoch('tenant-a','build-a','owner-a') IS NOT NULL
    OR public.mail_owner_epoch('tenant-b','build-b','owner-b') IS NULL
    OR EXISTS (SELECT FROM "MailTenant" WHERE id='tenant-a')
    THEN RAISE EXCEPTION 'Tenant B scope failure'; END IF;
END $$;
RESET SESSION AUTHORIZATION;

INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","displayName","updatedAt")
SELECT 'brand-'||v,'build-a','owner-a','project-media/owner-a/build-a/brand-'||v,repeat(v,64),'image','uploaded','private',s,'image/png',200,'Logo',now()
FROM (VALUES ('a','ready'),('b','pending')) AS fixture(v,s);

WITH fixture AS (SELECT decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC','base64') AS raw)
INSERT INTO "BuildMediaAsset"(id,"buildProjectId","ownerId","objectKey",sha256,kind,origin,visibility,state,"mimeType","byteLength","displayName","updatedAt")
SELECT 'pixel','build-a','owner-a','project-media/owner-a/build-a/pixel',encode(sha256(raw),'hex'),'image','uploaded','private','ready','image/png',octet_length(raw),'Pixel',now() FROM fixture;
