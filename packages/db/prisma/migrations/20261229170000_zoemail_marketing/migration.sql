-- AlterTable
ALTER TABLE "MailDelivery" ADD COLUMN     "submittedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "MailSender" (
    "tenantId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "id" UUID NOT NULL,
    "owner" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "challenge" TEXT NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "nextCheck" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checks" JSONB NOT NULL,

    CONSTRAINT "MailSender_pkey" PRIMARY KEY ("tenantId","id")
);

-- CreateTable
CREATE TABLE "MailProjection" (
    "tenantId" TEXT NOT NULL,
    "localId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "externalId" INTEGER,
    "status" TEXT NOT NULL,
    "stamp" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MailProjection_pkey" PRIMARY KEY ("tenantId","kind","localId")
);

-- CreateIndex
CREATE INDEX "MailSender_tenantId_nextCheck_idx" ON "MailSender"("tenantId", "nextCheck");

-- CreateIndex
CREATE UNIQUE INDEX "MailSender_tenantId_domain_email_key" ON "MailSender"("tenantId", "domain", "email");

ALTER TABLE "MailSender" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailSender" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
ALTER TABLE "MailProjection" ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_scope ON "MailProjection" USING ("tenantId" IN (SELECT id FROM public."MailTenant" WHERE enabled AND "runtimeLogin"=session_user));
