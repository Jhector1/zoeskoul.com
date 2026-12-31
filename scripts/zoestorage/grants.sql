-- As migration owner after provisioning a private LOGIN without membership,
-- superuser, CREATEROLE, CREATEDB, BYPASSRLS or schema creation.
GRANT USAGE ON SCHEMA public TO zoestorage_runtime;
GRANT SELECT ON "ZoeStorageMultipart","ZoeStorageOriginalInspection","ZoeStorageOriginalDelivery","ZoeStorageCompletionPart","ZoeStorageImage","ZoeAiFundedMedia" TO zoestorage_runtime;
GRANT SELECT,INSERT,DELETE ON "ZoeStorageNonce" TO zoestorage_runtime;
-- Do not grant the storage runtime SELECT on MailPrivateObject, MailTenant,
-- or the ticket table. Only these exact operations are executable.
GRANT EXECUTE ON FUNCTION public.mail_storage_claim(uuid,text),public.mail_storage_check(uuid,text),public.mail_storage_prune() TO zoestorage_runtime;

GRANT SELECT ON "ZoeStorageOriginalWrite","ZoeStorageOriginalWritePart" TO zoestorage_runtime;
GRANT INSERT ON "ZoeStorageOriginalDispatch" TO zoestorage_runtime;

GRANT SELECT ON "ZoeStorageCatalogRead" TO zoestorage_runtime;

GRANT SELECT ON "ZoeStorageThumbnailScope","ZoeStorageThumbnailWrite" TO zoestorage_runtime;
GRANT INSERT ON "ZoeStorageThumbnailDispatch" TO zoestorage_runtime;

GRANT SELECT ON "ZoeStoragePublicationStage","ZoeStoragePublicationReservation","ZoeStoragePublicationRetained" TO zoestorage_runtime;
GRANT SELECT ON "ZoeStorageBuffered","ZoeStorageDerivative","ZoeStorageRetained","ZoeStorageMediaMeasurement","ZoeStorageReleaseMeasurement" TO zoestorage_runtime;
GRANT SELECT,INSERT(identity,"objectKey","byteLength"),UPDATE(confirmed) ON "ZoeStorageBufferedDispatch" TO zoestorage_runtime;
GRANT EXECUTE ON FUNCTION public.zoestorage_dispatch(text,text,uuid),public.zoestorage_ack(text,uuid) TO zoestorage_runtime;
GRANT SELECT ON "ZoeStorageOriginalRetirement","ZoeStorageStaleIntent","ZoeStorageThumbnailRetirement","ZoeStorageOrphanRetirement" TO zoestorage_runtime;
