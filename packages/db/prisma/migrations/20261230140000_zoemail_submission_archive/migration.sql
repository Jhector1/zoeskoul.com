-- Keep an independent immutable submission archive; no SMTP replay authority.
CREATE TABLE "MailSentArchive" (
  "tenantId" TEXT NOT NULL,
  "actionId" TEXT NOT NULL,
  "bytes" INTEGER NOT NULL,
  "mime" BYTEA,
  "mimeObjectKey" TEXT,
  CONSTRAINT "MailSentArchive_pkey" PRIMARY KEY ("tenantId","actionId"),
  CONSTRAINT "MailSentArchive_action_fkey" FOREIGN KEY ("tenantId","actionId") REFERENCES "MailAction"("tenantId","id") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "MailSentArchive_tenantId_mimeObjectKey_fkey" FOREIGN KEY ("tenantId","mimeObjectKey") REFERENCES "MailPrivateObject"("tenantId","objectKey") ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT "MailSentArchive_payload" CHECK ("bytes">0 AND (("mime" IS NOT NULL AND "mimeObjectKey" IS NULL AND octet_length("mime")="bytes") OR ("mime" IS NULL AND "mimeObjectKey" IS NOT NULL)))
);
ALTER TABLE "MailSentArchive" RENAME CONSTRAINT "MailSentArchive_action_fkey" TO "MailSentArchive_tenantId_actionId_fkey";
CREATE INDEX "MailSentArchive_tenantId_mimeObjectKey_idx" ON "MailSentArchive"("tenantId","mimeObjectKey");
ALTER TABLE "MailSentArchive" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailSentArchive" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
REVOKE ALL ON "MailSentArchive" FROM PUBLIC;
CREATE FUNCTION public.mail_verify_sent_archive() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW."mimeObjectKey" IS NOT NULL OR NOT EXISTS (SELECT FROM public."MailAction" WHERE "tenantId"=NEW."tenantId" AND id=NEW."actionId" AND kind='send' AND status='submitting')
    THEN RAISE EXCEPTION 'Invalid submission archive' USING ERRCODE='23514'; END IF;
  ELSE
    IF OLD."mime" IS NULL OR NEW."mime" IS NOT NULL OR NEW."mimeObjectKey" IS NULL OR NOT EXISTS (SELECT FROM public."MailPrivateObject" WHERE "tenantId"=NEW."tenantId" AND "objectKey"=NEW."mimeObjectKey" AND kind='message' AND "verifiedAt" IS NOT NULL AND "byteLength"=OLD."bytes" AND sha256=encode(pg_catalog.sha256(OLD."mime"),'hex'))
    THEN RAISE EXCEPTION 'Invalid submission archive transition' USING ERRCODE='23514'; END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MailSentArchive_verified_payload" BEFORE INSERT OR UPDATE ON "MailSentArchive" FOR EACH ROW EXECUTE FUNCTION public.mail_verify_sent_archive();
REVOKE EXECUTE ON FUNCTION public.mail_verify_sent_archive() FROM PUBLIC;
