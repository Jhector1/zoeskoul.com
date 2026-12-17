CREATE TABLE "PlatformBuilderCatalogPriceBinding" (
    "priceId" VARCHAR(160) NOT NULL,
    "revisionId" VARCHAR(64) NOT NULL,
    "packageKey" VARCHAR(24) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PlatformBuilderCatalogPriceBinding_pkey" PRIMARY KEY ("priceId"),
    CONSTRAINT "PlatformBuilderCatalogPriceBinding_key_check" CHECK ("packageKey" IN ('basic','intermediate','advanced')),
    CONSTRAINT "PlatformBuilderCatalogPriceBinding_price_check" CHECK ("priceId" ~ '^price_[A-Za-z0-9_]+$'),
    CONSTRAINT "PlatformBuilderCatalogPriceBinding_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "PlatformBuilderCatalogRevision"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "PlatformBuilderCatalogPriceBinding_revisionId_packageKey_key" ON "PlatformBuilderCatalogPriceBinding"("revisionId", "packageKey");
