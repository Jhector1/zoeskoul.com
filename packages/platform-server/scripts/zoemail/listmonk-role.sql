-- Run in one dedicated Listmonk 6.2.0 database as the installer.
-- The passive API identity cannot send, start campaigns, query arbitrary SQL,
-- administer users or change instance settings.
BEGIN;
LOCK TABLE roles IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE expected ON COMMIT DROP AS
 SELECT type, 'ZoeMail projection'::text AS name,
   ARRAY['lists:get_all','lists:manage_all','subscribers:get','subscribers:get_all',
         'subscribers:manage','campaigns:get','campaigns:get_all','campaigns:manage',
         'campaigns:manage_all','templates:get'] AS permissions
 FROM roles WHERE name='Super Admin';
INSERT INTO roles(type,name,permissions)
 SELECT type,name,permissions FROM expected WHERE NOT EXISTS(SELECT FROM roles WHERE name='ZoeMail projection');
DO $$ BEGIN
 IF (SELECT count(*) FROM roles r JOIN expected e USING(name,type) WHERE r.permissions::text[]=e.permissions)<>1
   THEN RAISE EXCEPTION 'Missing or drifted projection role'; END IF;
END $$;
COMMIT;
