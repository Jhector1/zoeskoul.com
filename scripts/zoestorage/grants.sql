-- As migration owner after provisioning a private LOGIN without membership,
-- superuser, CREATEROLE, CREATEDB, BYPASSRLS or schema creation.
GRANT USAGE ON SCHEMA public TO zoestorage_runtime;
GRANT SELECT ON "ZoeStorageMultipart","ZoeStorageImage","ZoeAiFundedMedia" TO zoestorage_runtime;
GRANT SELECT,INSERT,DELETE ON "ZoeStorageNonce" TO zoestorage_runtime;
