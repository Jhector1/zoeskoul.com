-- Additive. No backfill: existing accounts must never receive a new lifetime welcome.
CREATE TABLE "PlatformWelcomeDelivery" (
    "userId" TEXT NOT NULL,
    "product" VARCHAR(20) NOT NULL,
    "locale" VARCHAR(8) NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "claimId" UUID,
    CONSTRAINT "PlatformWelcomeDelivery_pkey" PRIMARY KEY ("userId"),
    CONSTRAINT "PlatformWelcomeDelivery_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "PlatformWelcomeDelivery_product_check" CHECK ("product" IN ('zoeskoul','zoebuild','zoecommerce','zoemail')),
    CONSTRAINT "PlatformWelcomeDelivery_state_check" CHECK (
        ("state" = 'pending' AND "claimId" IS NULL AND "claimedAt" IS NULL AND "completedAt" IS NULL AND "providerMessageId" IS NULL) OR
        ("state" = 'dispatching' AND "claimId" IS NOT NULL AND "claimedAt" IS NOT NULL AND "completedAt" IS NULL AND "providerMessageId" IS NULL) OR
        ("state" = 'accepted' AND "claimId" IS NOT NULL AND "claimedAt" IS NOT NULL AND "completedAt" IS NOT NULL AND "providerMessageId" IS NOT NULL) OR
        ("state" = 'unknown' AND "claimId" IS NOT NULL AND "claimedAt" IS NOT NULL AND "completedAt" IS NOT NULL AND "providerMessageId" IS NULL)
    )
);
CREATE INDEX "PlatformWelcomeDelivery_state_createdAt_idx" ON "PlatformWelcomeDelivery"("state", "createdAt");
