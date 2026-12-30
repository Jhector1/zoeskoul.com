-- Additive reference journal. Existing payload bytes are not modified by migration.
CREATE TABLE "MailPrivateObject" (
    "tenantId" TEXT NOT NULL,
    "objectKey" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "byteLength" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "verifiedAt" TIMESTAMP(3),
    CONSTRAINT "MailPrivateObject_pkey" PRIMARY KEY ("tenantId","objectKey"),
    CONSTRAINT "MailPrivateObject_identity" CHECK (
      "kind" IN ('message','form-upload') AND "sha256" ~ '^[0-9a-f]{64}$' AND "byteLength" > 0
      AND "namespace" ~ '^[0-9a-f]{32}/zoemail-r2(-[a-z0-9]+(-[a-z0-9]+)*)?$'
      AND "objectKey" = 'mail-private/v1/' || encode(sha256(convert_to("tenantId",'UTF8')),'hex') || '/' || "kind" || '/' || "sha256"
    )
);
ALTER TABLE "MailPrivateObject" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailPrivateObject" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
REVOKE ALL ON "MailPrivateObject" FROM PUBLIC;
ALTER TABLE "MailLetter" ADD COLUMN "mimeObjectKey" TEXT;
ALTER TABLE "MailInquiry" ADD COLUMN "fileObjectKey" TEXT;
ALTER TABLE "MailLetter" ADD CONSTRAINT "MailLetter_tenantId_mimeObjectKey_fkey" FOREIGN KEY ("tenantId","mimeObjectKey") REFERENCES "MailPrivateObject"("tenantId","objectKey") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "MailInquiry" ADD CONSTRAINT "MailInquiry_tenantId_fileObjectKey_fkey" FOREIGN KEY ("tenantId","fileObjectKey") REFERENCES "MailPrivateObject"("tenantId","objectKey") ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE "MailLetter" ADD CONSTRAINT "MailLetter_one_payload" CHECK ("mimeObjectKey" IS NULL OR ("mime" IS NULL AND "uid" IS NOT NULL));
ALTER TABLE "MailInquiry" ADD CONSTRAINT "MailInquiry_one_payload" CHECK ("fileObjectKey" IS NULL OR ("file" IS NULL AND "filename" IS NOT NULL));
CREATE INDEX "MailLetter_tenantId_mimeObjectKey_idx" ON "MailLetter"("tenantId","mimeObjectKey");
CREATE INDEX "MailInquiry_tenantId_fileObjectKey_idx" ON "MailInquiry"("tenantId","fileObjectKey");

-- A row may reference only a verified object of its own payload kind. No
-- definer privileges: the same tenant RLS applies when the runtime attaches it.
CREATE FUNCTION public.mail_require_verified_payload() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE ref text; expected text;
BEGIN
  IF TG_TABLE_NAME = 'MailLetter' THEN
    ref := NEW."mimeObjectKey"; expected := 'message';
  ELSE
    ref := NEW."fileObjectKey"; expected := 'form-upload';
  END IF;
  IF ref IS NOT NULL AND NOT EXISTS (SELECT FROM public."MailPrivateObject"
    WHERE "tenantId"=NEW."tenantId" AND "objectKey"=ref AND "kind"=expected AND "verifiedAt" IS NOT NULL)
  THEN RAISE EXCEPTION 'Unverified Mail payload reference' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MailLetter_verified_payload" BEFORE INSERT OR UPDATE OF "mimeObjectKey","tenantId"
ON "MailLetter" FOR EACH ROW EXECUTE FUNCTION public.mail_require_verified_payload();
CREATE TRIGGER "MailInquiry_verified_payload" BEFORE INSERT OR UPDATE OF "fileObjectKey","tenantId"
ON "MailInquiry" FOR EACH ROW EXECUTE FUNCTION public.mail_require_verified_payload();
CREATE FUNCTION public.mail_preserve_verified_payload() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF OLD."verifiedAt" IS NOT NULL AND NEW."verifiedAt" IS DISTINCT FROM OLD."verifiedAt"
  THEN RAISE EXCEPTION 'Verified Mail payload is immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "MailPrivateObject_preserve_verification" BEFORE UPDATE OF "verifiedAt"
ON "MailPrivateObject" FOR EACH ROW EXECUTE FUNCTION public.mail_preserve_verified_payload();
REVOKE EXECUTE ON FUNCTION public.mail_require_verified_payload(),public.mail_preserve_verified_payload() FROM PUBLIC;
