-- AlterTable
ALTER TABLE "MailFolder" ADD COLUMN     "history" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "MailLetter" ADD COLUMN     "mime" BYTEA,
ADD COLUMN     "mirror" TEXT;

-- CreateTable
CREATE TABLE "MailForm" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "boxId" UUID NOT NULL,
    "owner" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "template" TEXT NOT NULL,
    "reply" BOOLEAN NOT NULL,
    "acknowledge" BOOLEAN NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "kind" TEXT NOT NULL,

    CONSTRAINT "MailForm_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateTable
CREATE TABLE "MailInquiry" (
    "tenantId" TEXT NOT NULL,
    "eventId" UUID NOT NULL,
    "formId" UUID NOT NULL,
    "message" TEXT NOT NULL,
    "file" BYTEA,
    "filename" TEXT,
    "bytes" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailInquiry_pkey" PRIMARY KEY ("tenantId","eventId")
);

-- CreateTable
CREATE TABLE "MailDelivery" (
    "tenantId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "eventId" UUID NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "due" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "externalId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MailDelivery_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MailForm_tenantId_projectId_title_key" ON "MailForm"("tenantId", "projectId", "title");

-- CreateIndex
CREATE INDEX "MailInquiry_tenantId_createdAt_idx" ON "MailInquiry"("tenantId", "createdAt");

-- CreateIndex
CREATE INDEX "MailDelivery_tenantId_channel_status_due_idx" ON "MailDelivery"("tenantId", "channel", "status", "due");

-- CreateIndex
CREATE UNIQUE INDEX "MailDelivery_tenantId_eventId_recipient_purpose_key" ON "MailDelivery"("tenantId", "eventId", "recipient", "purpose");

-- AddForeignKey
ALTER TABLE "MailForm" ADD CONSTRAINT "MailForm_tenantId_projectId_fkey" FOREIGN KEY ("tenantId", "projectId") REFERENCES "MailProject"("tenantId", "projectId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailForm" ADD CONSTRAINT "MailForm_tenantId_boxId_fkey" FOREIGN KEY ("tenantId", "boxId") REFERENCES "MailBox"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailInquiry" ADD CONSTRAINT "MailInquiry_tenantId_formId_fkey" FOREIGN KEY ("tenantId", "formId") REFERENCES "MailForm"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailInquiry" ADD CONSTRAINT "MailInquiry_tenantId_eventId_fkey" FOREIGN KEY ("tenantId", "eventId") REFERENCES "MailEvent"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MailDelivery" ADD CONSTRAINT "MailDelivery_tenantId_eventId_fkey" FOREIGN KEY ("tenantId", "eventId") REFERENCES "MailEvent"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MailForm" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailForm" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
ALTER TABLE "MailInquiry" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailInquiry" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
ALTER TABLE "MailDelivery" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailDelivery" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));

CREATE FUNCTION public.mail_bound_project(business text, project text) RETURNS boolean LANGUAGE sql SECURITY DEFINER
SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM public."PlatformBusinessResource" r JOIN public."MailTenant" t ON t.id=r."businessId"
 WHERE t.enabled AND t."runtimeLogin"=session_user AND r."businessId"=business AND r.kind='project' AND r."resourceId"=project)
$$;
REVOKE ALL ON FUNCTION public.mail_bound_project(text,text) FROM PUBLIC;
