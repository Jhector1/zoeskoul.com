-- CreateTable
CREATE TABLE "PaymentAuthority" (
    "domain" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "environment" "CommerceProviderEnvironment" NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentAuthority_pkey" PRIMARY KEY ("domain")
);

-- CreateTable
CREATE TABLE "PaymentNonce" (
    "id" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentNonce_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentThrottle" (
    "bucket" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentThrottle_pkey" PRIMARY KEY ("bucket")
);

-- CreateTable
CREATE TABLE "PaymentConnection" (
    "id" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "organizationId" TEXT,
    "provider" TEXT NOT NULL,
    "environment" "CommerceProviderEnvironment" NOT NULL,
    "accountRef" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "capabilities" TEXT[],
    "locations" TEXT[],
    "verifiedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentCredential" (
    "connectionId" TEXT NOT NULL,
    "keyId" TEXT NOT NULL,
    "encrypted" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "leaseId" TEXT,
    "leaseUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PaymentCredential_pkey" PRIMARY KEY ("connectionId")
);

-- CreateTable
CREATE TABLE "PaymentBinding" (
    "connectionId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "locationId" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentBinding_pkey" PRIMARY KEY ("connectionId","storeId","projectId","deploymentId")
);

-- CreateTable
CREATE TABLE "PaymentAuthorization" (
    "stateHash" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "sessionHash" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" "CommerceProviderEnvironment" NOT NULL,
    "redirectUri" TEXT NOT NULL,
    "returnTo" TEXT NOT NULL,
    "verifier" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "consumedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentAuthorization_pkey" PRIMARY KEY ("stateHash")
);

-- CreateTable
CREATE TABLE "MerchantPayment" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "deploymentId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "environment" "CommerceProviderEnvironment" NOT NULL,
    "locationId" TEXT,
    "amountMinor" INTEGER NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "state" TEXT NOT NULL,
    "sessionRef" TEXT,
    "chargeRef" TEXT,
    "checkoutUrl" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MerchantRefund" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "providerRef" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MerchantRefund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentReceipt" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "environment" "CommerceProviderEnvironment" NOT NULL,
    "accountRef" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "objectRef" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentOutbox" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acknowledgedAt" TIMESTAMP(3),

    CONSTRAINT "PaymentOutbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentAudit" (
    "id" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentNonce_expiresAt_idx" ON "PaymentNonce"("expiresAt");

-- CreateIndex
CREATE INDEX "PaymentThrottle_expiresAt_idx" ON "PaymentThrottle"("expiresAt");

-- CreateIndex
CREATE INDEX "PaymentConnection_ownerId_environment_status_idx" ON "PaymentConnection"("ownerId", "environment", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PaymentConnection_provider_environment_accountRef_key" ON "PaymentConnection"("provider", "environment", "accountRef");

-- CreateIndex
CREATE INDEX "PaymentCredential_expiresAt_idx" ON "PaymentCredential"("expiresAt");

-- CreateIndex
CREATE INDEX "PaymentBinding_storeId_projectId_deploymentId_idx" ON "PaymentBinding"("storeId", "projectId", "deploymentId");

-- CreateIndex
CREATE INDEX "PaymentAuthorization_expiresAt_idx" ON "PaymentAuthorization"("expiresAt");

-- CreateIndex
CREATE INDEX "MerchantPayment_dueAt_idx" ON "MerchantPayment"("dueAt");

-- CreateIndex
CREATE INDEX "MerchantPayment_connectionId_createdAt_idx" ON "MerchantPayment"("connectionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantPayment_storeId_orderId_key" ON "MerchantPayment"("storeId", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantPayment_connectionId_sessionRef_key" ON "MerchantPayment"("connectionId", "sessionRef");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantPayment_connectionId_chargeRef_key" ON "MerchantPayment"("connectionId", "chargeRef");

-- CreateIndex
CREATE INDEX "MerchantRefund_status_updatedAt_idx" ON "MerchantRefund"("status", "updatedAt");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantRefund_paymentId_requestId_key" ON "MerchantRefund"("paymentId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "MerchantRefund_paymentId_providerRef_key" ON "MerchantRefund"("paymentId", "providerRef");

-- CreateIndex
CREATE INDEX "PaymentReceipt_status_dueAt_idx" ON "PaymentReceipt"("status", "dueAt");

-- CreateIndex
CREATE INDEX "PaymentOutbox_connectionId_acknowledgedAt_createdAt_idx" ON "PaymentOutbox"("connectionId", "acknowledgedAt", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentAudit_subject_createdAt_idx" ON "PaymentAudit"("subject", "createdAt");

-- AddForeignKey
ALTER TABLE "PaymentCredential" ADD CONSTRAINT "PaymentCredential_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "PaymentConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentBinding" ADD CONSTRAINT "PaymentBinding_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "PaymentConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantPayment" ADD CONSTRAINT "MerchantPayment_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "PaymentConnection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MerchantRefund" ADD CONSTRAINT "MerchantRefund_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "MerchantPayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MerchantPayment" ADD CHECK ("amountMinor">0 AND "currency" ~ '^[A-Z]{3}$');
ALTER TABLE "MerchantRefund" ADD CHECK ("amountMinor">0);
ALTER TABLE "PaymentAuthority" ADD CHECK ("domain" IN ('platform','merchant') AND "owner" IN ('legacy','frozen','payment'));
ALTER TABLE "PaymentConnection" ADD CHECK ("provider" IN ('stripe','square','moncash','natcash'));
