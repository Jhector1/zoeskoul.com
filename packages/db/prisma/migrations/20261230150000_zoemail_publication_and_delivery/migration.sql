-- New journal kinds. No legacy payloads are rewritten.
ALTER TABLE "MailPrivateObject" DROP CONSTRAINT "MailPrivateObject_identity",
 ADD CONSTRAINT "MailPrivateObject_identity" CHECK (
  kind IN ('message','form-upload','media','campaign-artifact') AND sha256 ~ '^[0-9a-f]{64}$' AND "byteLength">0
  AND namespace ~ '^[0-9a-f]{32}/zoemail-r2(-[a-z0-9]+(-[a-z0-9]+)*)?$'
  AND "objectKey"='mail-private/v1/' || encode(sha256(convert_to("tenantId",'UTF8')),'hex') || '/' || kind || '/' || sha256
 );
-- Publication itself is a permanent pin. No cascading dependency on the source.
CREATE TABLE "MailPublication" (
 "tenantId" text NOT NULL, id uuid NOT NULL, "projectId" text NOT NULL, actor text NOT NULL,
 "assetId" text NOT NULL, "sourceHash" text NOT NULL CHECK ("sourceHash" ~ '^[0-9a-f]{64}$'),
 "objectKey" text NOT NULL, "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY ("tenantId",id),
 UNIQUE ("tenantId","projectId","assetId","sourceHash","objectKey"),
 FOREIGN KEY ("tenantId","objectKey") REFERENCES "MailPrivateObject"("tenantId","objectKey") ON UPDATE RESTRICT ON DELETE RESTRICT
);
CREATE INDEX "MailPublication_tenantId_objectKey_idx" ON "MailPublication"("tenantId","objectKey");
CREATE TABLE "MailDeliveryArtifact" (
 "tenantId" text NOT NULL, "deliveryId" uuid NOT NULL, attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 4),
 bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 2000000), payload bytea, "objectKey" text,
 PRIMARY KEY ("tenantId","deliveryId",attempt),
 FOREIGN KEY ("tenantId","deliveryId") REFERENCES "MailDelivery"("tenantId",id) ON UPDATE RESTRICT ON DELETE RESTRICT,
 FOREIGN KEY ("tenantId","objectKey") REFERENCES "MailPrivateObject"("tenantId","objectKey") ON UPDATE RESTRICT ON DELETE RESTRICT,
 CHECK ((payload IS NOT NULL AND "objectKey" IS NULL AND octet_length(payload)=bytes) OR
        (payload IS NULL AND "objectKey" IS NOT NULL))
);
CREATE INDEX "MailDeliveryArtifact_tenantId_objectKey_idx" ON "MailDeliveryArtifact"("tenantId","objectKey");
ALTER TABLE "MailPublication" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "MailDeliveryArtifact" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailPublication" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
CREATE POLICY mail_scope ON "MailDeliveryArtifact" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
REVOKE ALL ON "MailPublication","MailDeliveryArtifact" FROM PUBLIC;

CREATE FUNCTION public.mail_check_artifact() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF TG_TABLE_NAME='MailPublication' THEN
   IF EXISTS (SELECT FROM public."MailPrivateObject" WHERE "tenantId"=NEW."tenantId" AND "objectKey"=NEW."objectKey"
     AND kind='media' AND "verifiedAt" IS NOT NULL AND "byteLength"<=1000000)
     AND EXISTS (SELECT FROM public.mail_media(NEW."tenantId",NEW."projectId",NEW.actor,ARRAY[NEW."sourceHash"]) m
       WHERE m.id=NEW."assetId" AND m.sha=NEW."sourceHash") THEN RETURN NEW; END IF;
 ELSIF TG_OP='INSERT' THEN
   IF NEW.payload IS NOT NULL AND EXISTS (SELECT FROM public."MailDelivery" WHERE "tenantId"=NEW."tenantId"
     AND id=NEW."deliveryId" AND attempts=NEW.attempt AND status='submitting' AND lease IS NOT NULL)
     THEN RETURN NEW; END IF;
 ELSIF OLD.payload IS NOT NULL AND NEW.payload IS NULL AND EXISTS (SELECT FROM public."MailPrivateObject"
   WHERE "tenantId"=NEW."tenantId" AND "objectKey"=NEW."objectKey" AND kind='campaign-artifact'
   AND "verifiedAt" IS NOT NULL AND "byteLength"=OLD.bytes AND sha256=encode(pg_catalog.sha256(OLD.payload),'hex'))
   THEN RETURN NEW;
 END IF;
 RAISE EXCEPTION 'Invalid Mail artifact' USING ERRCODE='23514';
END $$;
REVOKE EXECUTE ON FUNCTION public.mail_check_artifact() FROM PUBLIC;
CREATE TRIGGER mail_publication_pin BEFORE INSERT ON "MailPublication" FOR EACH ROW EXECUTE FUNCTION public.mail_check_artifact();
CREATE TRIGGER mail_delivery_transition BEFORE INSERT OR UPDATE ON "MailDeliveryArtifact" FOR EACH ROW EXECUTE FUNCTION public.mail_check_artifact();
