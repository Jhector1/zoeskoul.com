-- CreateTable
CREATE TABLE "MailCampaign" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "owner" TEXT NOT NULL,
    "designId" UUID NOT NULL,
    "audienceId" UUID NOT NULL,
    "senderId" UUID NOT NULL,
    "filter" TEXT NOT NULL,
    "budget" INTEGER NOT NULL,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "timezone" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "artifact" TEXT NOT NULL,
    "policy" TEXT NOT NULL,
    "approval" TEXT,
    "approvedBy" TEXT,
    "approvedAt" TIMESTAMP(3),
    "selected" TEXT[],
    "excluded" INTEGER NOT NULL DEFAULT 0,
    "eventId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailCampaign_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateIndex
CREATE INDEX "MailCampaign_tenantId_status_scheduledAt_idx" ON "MailCampaign"("tenantId", "status", "scheduledAt");

-- CreateIndex
CREATE UNIQUE INDEX "MailCampaign_tenantId_eventId_key" ON "MailCampaign"("tenantId", "eventId");

ALTER TABLE "MailCampaign" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailCampaign" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
ALTER TABLE "MailCampaign" ADD CHECK ("budget">0 AND "budget"<=500 AND status IN ('draft','validated','approved','scheduled','queued','sending','completed','paused','cancelled','partial','failed','uncertain'));
