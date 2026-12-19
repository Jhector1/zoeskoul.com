-- Additive infrastructure only.
-- No backfill, cancellation, payment, grant or existing record mutation.

CREATE TABLE "PlatformBillingIdentity" (
    "userId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "providerCustomerId" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformBillingIdentity_pkey"
        PRIMARY KEY (
            "userId", "product", "provider",
            "providerAccountId", "livemode"
        ),

    CONSTRAINT "PlatformBillingIdentity_userId_fkey"
        FOREIGN KEY ("userId")
        REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "PlatformBillingIdentity_scope_check"
        CHECK (
            "product" IN ('learning', 'builder_ai')
            AND "provider" = 'stripe'
            AND "providerAccountId" ~ '^acct_[A-Za-z0-9_]+$'
            AND "providerCustomerId" ~ '^cus_[A-Za-z0-9_]+$'
        )
);

CREATE UNIQUE INDEX "PlatformBillingIdentity_customer_scope_key"
ON "PlatformBillingIdentity" (
    "provider", "providerAccountId", "livemode",
    "product", "providerCustomerId"
);

CREATE TABLE "PlatformProductCheckoutReservation" (
    "userId" TEXT NOT NULL,
    "product" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "livemode" BOOLEAN NOT NULL,
    "attemptId" TEXT NOT NULL,
    "reservedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformProductCheckoutReservation_pkey"
        PRIMARY KEY ("userId", "product", "livemode"),

    CONSTRAINT "PlatformProductCheckoutReservation_userId_fkey"
        FOREIGN KEY ("userId")
        REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE,

    CONSTRAINT "PlatformProductCheckoutReservation_scope_check"
        CHECK (
            "product" IN ('learning', 'builder_ai')
            AND "provider" = 'stripe'
            AND "providerAccountId" ~ '^acct_[A-Za-z0-9_]+$'
            AND length(btrim("attemptId")) > 0
        )
);
