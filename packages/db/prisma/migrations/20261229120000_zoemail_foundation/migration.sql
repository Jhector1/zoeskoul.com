BEGIN;

-- CreateTable
CREATE TABLE "MailTenant" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "runtimeLogin" VARCHAR(63) NOT NULL,
    "outboxLogin" VARCHAR(63),
    "enabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "MailTenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MailProject" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,

    CONSTRAINT "MailProject_pkey" PRIMARY KEY ("tenantId","projectId")
);

-- CreateTable
CREATE TABLE "MailContact" (
    "tenantId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailContact_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateTable
CREATE TABLE "MailContactLink" (
    "tenantId" TEXT NOT NULL,
    "contactId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "reference" TEXT NOT NULL,

    CONSTRAINT "MailContactLink_pkey" PRIMARY KEY ("tenantId","kind","reference")
);

-- CreateTable
CREATE TABLE "MailAudience" (
    "tenantId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "purpose" TEXT NOT NULL,

    CONSTRAINT "MailAudience_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateTable
CREATE TABLE "MailConsent" (
    "tenantId" TEXT NOT NULL,
    "contactId" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "eventId" UUID NOT NULL,
    "decision" TEXT NOT NULL,
    "evidenceRef" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailConsent_pkey" PRIMARY KEY ("tenantId","eventId")
);

-- CreateTable
CREATE TABLE "MailMembership" (
    "tenantId" TEXT NOT NULL,
    "contactId" UUID NOT NULL,
    "audienceId" UUID NOT NULL,
    "purpose" TEXT NOT NULL,
    "eventId" UUID NOT NULL,

    CONSTRAINT "MailMembership_pkey" PRIMARY KEY ("tenantId","contactId","audienceId")
);

-- CreateTable
CREATE TABLE "MailSuppression" (
    "tenantId" TEXT NOT NULL,
    "contactId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailSuppression_pkey" PRIMARY KEY ("tenantId","contactId","channel")
);

-- CreateTable
CREATE TABLE "MailEvent" (
    "tenantId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "projectId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "approvalRef" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "requestKey" TEXT NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "contactId" UUID,
    "audienceId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailEvent_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailTenant_runtimeLogin_key" ON "MailTenant"("runtimeLogin");

-- CreateIndex
CREATE UNIQUE INDEX "MailTenant_outboxLogin_key" ON "MailTenant"("outboxLogin");

-- CreateIndex
CREATE UNIQUE INDEX "MailProject_projectId_key" ON "MailProject"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "MailContact_tenantId_email_key" ON "MailContact"("tenantId", "email");

-- CreateIndex
CREATE INDEX "MailContactLink_tenantId_contactId_idx" ON "MailContactLink"("tenantId", "contactId");

-- CreateIndex
CREATE UNIQUE INDEX "MailAudience_tenantId_id_purpose_key" ON "MailAudience"("tenantId", "id", "purpose");

-- CreateIndex
CREATE UNIQUE INDEX "MailAudience_tenantId_name_key" ON "MailAudience"("tenantId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "MailConsent_tenantId_contactId_purpose_eventId_key" ON "MailConsent"("tenantId", "contactId", "purpose", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "MailConsent_tenantId_purpose_evidenceRef_key" ON "MailConsent"("tenantId", "purpose", "evidenceRef");

-- CreateIndex
CREATE INDEX "MailMembership_tenantId_audienceId_idx" ON "MailMembership"("tenantId", "audienceId");

-- CreateIndex
CREATE INDEX "MailEvent_tenantId_createdAt_id_idx" ON "MailEvent"("tenantId", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MailEvent_tenantId_projectId_source_requestKey_key" ON "MailEvent"("tenantId", "projectId", "source", "requestKey");

-- AddForeignKey
ALTER TABLE "MailProject" ADD CONSTRAINT "MailProject_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "MailTenant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailContact" ADD CONSTRAINT "MailContact_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "MailTenant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailContactLink" ADD CONSTRAINT "MailContactLink_tenantId_contactId_fkey" FOREIGN KEY ("tenantId", "contactId") REFERENCES "MailContact"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailAudience" ADD CONSTRAINT "MailAudience_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "MailTenant"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailConsent" ADD CONSTRAINT "MailConsent_tenantId_contactId_fkey" FOREIGN KEY ("tenantId", "contactId") REFERENCES "MailContact"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailConsent" ADD CONSTRAINT "MailConsent_tenantId_eventId_fkey" FOREIGN KEY ("tenantId", "eventId") REFERENCES "MailEvent"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailMembership" ADD CONSTRAINT "MailMembership_tenantId_audienceId_purpose_fkey" FOREIGN KEY ("tenantId", "audienceId", "purpose") REFERENCES "MailAudience"("tenantId", "id", "purpose") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailMembership" ADD CONSTRAINT "MailMembership_tenantId_contactId_purpose_eventId_fkey" FOREIGN KEY ("tenantId", "contactId", "purpose", "eventId") REFERENCES "MailConsent"("tenantId", "contactId", "purpose", "eventId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailSuppression" ADD CONSTRAINT "MailSuppression_tenantId_contactId_fkey" FOREIGN KEY ("tenantId", "contactId") REFERENCES "MailContact"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailEvent" ADD CONSTRAINT "MailEvent_tenantId_projectId_fkey" FOREIGN KEY ("tenantId", "projectId") REFERENCES "MailProject"("tenantId", "projectId") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MailEvent" ADD CONSTRAINT "MailEvent_tenantId_contactId_fkey" FOREIGN KEY ("tenantId", "contactId") REFERENCES "MailContact"("tenantId", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "MailEvent" ADD CONSTRAINT "MailEvent_tenantId_audienceId_fkey" FOREIGN KEY ("tenantId","audienceId") REFERENCES "MailAudience"("tenantId","id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Only this login's enabled business can be observed. No mutable GUC or SET ROLE
-- can select a different tenant. The migration owner retains provisioning access.
ALTER TABLE "MailTenant" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_binding ON "MailTenant" FOR SELECT
  USING (enabled AND ("runtimeLogin" = session_user OR "outboxLogin" = session_user));
DO $policies$
DECLARE tab text;
BEGIN
  FOREACH tab IN ARRAY ARRAY['MailProject','MailContact','MailContactLink','MailAudience',
    'MailConsent','MailMembership','MailSuppression','MailEvent'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tab);
    EXECUTE format('CREATE POLICY mail_scope ON public.%I USING
      ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin" = session_user))', tab);
  END LOOP;
END $policies$;
CREATE POLICY mail_outbox ON "MailEvent" FOR SELECT USING
  ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "outboxLogin" = session_user));

ALTER TABLE "MailConsent" ADD CHECK (decision IN ('grant','withdraw'));
ALTER TABLE "MailSuppression" ADD CHECK (channel IN ('marketing','transactional'));
ALTER TABLE "MailContact" ADD CHECK (email = lower(btrim(email)) AND email <> '');
ALTER TABLE "MailContactLink" ADD CHECK (kind IN ('account','customer','external'));

-- Read only the bound owner's live fence. Keep the binding, project and epoch
-- stable until the short mutation commits. No network calls under these locks.
CREATE FUNCTION public.mail_owner_epoch(business text, project text, actor text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.epoch
    FROM public."MailTenant" t
    JOIN public."MailProject" m ON m."tenantId" = t.id
    JOIN public."BuildProject" p ON p.id = m."projectId"
    JOIN public."CodeProject" c ON c.id = p."codeProjectId" AND c."ownerId" = t."ownerId"
    JOIN public."ZoeBuildGenerationAccountAuthority" a ON a."userId" = c."ownerId"
   WHERE t.id = business AND t.enabled AND t."runtimeLogin" = session_user
     AND m."projectId" = project AND t."ownerId" = actor
     AND c."archivedAt" IS NULL AND p.status <> 'archived'
   FOR SHARE OF t, m, p, c, a
$$;
REVOKE ALL ON FUNCTION public.mail_owner_epoch(text,text,text) FROM PUBLIC;
COMMIT;
