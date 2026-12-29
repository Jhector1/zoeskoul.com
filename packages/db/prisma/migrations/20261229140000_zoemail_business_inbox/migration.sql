-- CreateTable
CREATE TABLE "MailBox" (
    "tenantId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "imap" TEXT NOT NULL,
    "smtp" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "saveSent" BOOLEAN NOT NULL,
    "signature" TEXT NOT NULL DEFAULT '',
    "secret" TEXT,
    "health" TEXT NOT NULL,
    "nextSync" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "syncedAt" TIMESTAMP(3),
    "failures" INTEGER NOT NULL DEFAULT 0,
    "lease" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailBox_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateTable
CREATE TABLE "MailFolder" (
    "tenantId" TEXT NOT NULL,
    "boxId" UUID NOT NULL,
    "path" TEXT NOT NULL,
    "special" TEXT,
    "validity" TEXT NOT NULL,
    "lastUid" DOUBLE PRECISION NOT NULL,
    "partial" BOOLEAN NOT NULL,

    CONSTRAINT "MailFolder_pkey" PRIMARY KEY ("tenantId","boxId","path")
);

-- CreateTable
CREATE TABLE "MailLetter" (
    "tenantId" TEXT NOT NULL,
    "boxId" UUID NOT NULL,
    "id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "validity" TEXT,
    "uid" DOUBLE PRECISION,
    "messageId" TEXT,
    "thread" TEXT NOT NULL,
    "seen" BOOLEAN NOT NULL,
    "flagged" BOOLEAN NOT NULL DEFAULT false,
    "subject" TEXT NOT NULL,
    "sender" TEXT NOT NULL,
    "draftOwner" TEXT,
    "bcc" TEXT NOT NULL DEFAULT '',
    "recipients" TEXT NOT NULL,
    "cc" TEXT NOT NULL,
    "replyTo" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "attachments" JSONB NOT NULL,
    "bytes" INTEGER NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailLetter_pkey" PRIMARY KEY ("tenantId","boxId","id")
);

-- CreateTable
CREATE TABLE "MailAction" (
    "tenantId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "boxId" UUID NOT NULL,
    "actor" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "messageId" TEXT,
    "fingerprint" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailAction_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateIndex
CREATE INDEX "MailBox_tenantId_nextSync_idx" ON "MailBox"("tenantId", "nextSync");

-- CreateIndex
CREATE UNIQUE INDEX "MailBox_tenantId_email_key" ON "MailBox"("tenantId", "email");

-- CreateIndex
CREATE INDEX "MailLetter_tenantId_boxId_path_date_idx" ON "MailLetter"("tenantId", "boxId", "path", "date");

-- CreateIndex
CREATE INDEX "MailLetter_tenantId_boxId_messageId_idx" ON "MailLetter"("tenantId", "boxId", "messageId");

-- CreateIndex
CREATE INDEX "MailAction_tenantId_kind_createdAt_idx" ON "MailAction"("tenantId", "kind", "createdAt");

-- AddForeignKey
ALTER TABLE "MailBox" ADD CONSTRAINT "MailBox_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "MailTenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailFolder" ADD CONSTRAINT "MailFolder_tenantId_boxId_fkey" FOREIGN KEY ("tenantId", "boxId") REFERENCES "MailBox"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailLetter" ADD CONSTRAINT "MailLetter_tenantId_boxId_fkey" FOREIGN KEY ("tenantId", "boxId") REFERENCES "MailBox"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MailLetter" ADD CHECK (("uid" IS NULL AND path='$local/drafts' AND "draftOwner" IS NOT NULL)
  OR ("uid" IS NOT NULL AND path<>'$local/drafts' AND "draftOwner" IS NULL AND bcc=''));
ALTER TABLE "MailBox" ADD CHECK ("port" IN (465,587));
DO $policies$
DECLARE tab text;
BEGIN
 FOREACH tab IN ARRAY ARRAY['MailBox','MailFolder','MailLetter','MailAction'] LOOP
   EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',tab);
   EXECUTE format('CREATE POLICY mail_scope ON public.%I USING
     ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user))',tab);
 END LOOP;
END $policies$;

-- Issue permissions only for the member who authenticated the new connection.
-- A grant that is subsequently revoked cannot be restored by reconnecting.
CREATE FUNCTION public.mail_register(business text,actor text,box uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM public.mail_context(business,actor) c
   JOIN public."MailBox" b ON b."tenantId"=business AND b.id=box AND b."userId"=actor
   WHERE c.rights @> jsonb_build_array(jsonb_build_array('workspace',business,'mail.connect'))
   AND b.secret IS NOT NULL) THEN RAISE EXCEPTION 'MAIL_DENIED'; END IF;
 INSERT INTO public."PlatformBusinessResource" ("businessId",kind,"resourceId") VALUES (business,'mailbox',box::text);
 INSERT INTO public."PlatformBusinessPermission" ("businessId","userId",kind,"resourceId",permission)
   SELECT business,actor,'mailbox',box::text,x FROM unnest(ARRAY['mail.read','mail.manage','mail.sync','mail.send']) x;
 INSERT INTO public."PlatformBusinessAudit" (id,"businessId","actorId",operation,detail)
   VALUES (gen_random_uuid(),business,actor,'mail.register',jsonb_build_object('id',box));
END $$;
REVOKE ALL ON FUNCTION public.mail_register(text,text,uuid) FROM PUBLIC;
