CREATE TABLE "BuildCustomDomain" (
    "hostname" VARCHAR(253) NOT NULL,
    "ownerId" VARCHAR(128) NOT NULL,
    "buildProjectId" TEXT,
    "providerHostnameId" VARCHAR(64),
    "cnameTarget" VARCHAR(253) NOT NULL,
    "providerStatus" VARCHAR(32) NOT NULL,
    "sslStatus" VARCHAR(32) NOT NULL,
    "validation" JSONB,
    "operationId" VARCHAR(128) NOT NULL,
    "operationKind" VARCHAR(16) NOT NULL,
    "operationStatus" VARCHAR(16) NOT NULL,
    "errorCode" VARCHAR(64),
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BuildCustomDomain_pkey" PRIMARY KEY ("hostname"),
    CONSTRAINT "BuildCustomDomain_hostname_check" CHECK (
      "hostname" = lower("hostname") AND length("hostname") BETWEEN 4 AND 253
      AND "hostname" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
    ),
    CONSTRAINT "BuildCustomDomain_target_check" CHECK (
      "cnameTarget" = lower("cnameTarget") AND length("cnameTarget") BETWEEN 4 AND 253
    ),
    CONSTRAINT "BuildCustomDomain_operation_kind_check" CHECK ("operationKind" IN ('create','remove','reconcile')),
    CONSTRAINT "BuildCustomDomain_operation_status_check" CHECK ("operationStatus" IN ('pending','succeeded','failed')),
    CONSTRAINT "BuildCustomDomain_removed_check" CHECK (
      ("removedAt" IS NULL) OR ("buildProjectId" IS NULL AND "operationKind" = 'remove' AND "operationStatus" = 'succeeded')
    )
);

CREATE UNIQUE INDEX "BuildCustomDomain_buildProjectId_key" ON "BuildCustomDomain"("buildProjectId");
CREATE UNIQUE INDEX "BuildCustomDomain_providerHostnameId_key" ON "BuildCustomDomain"("providerHostnameId");
CREATE INDEX "BuildCustomDomain_ownerId_updatedAt_idx" ON "BuildCustomDomain"("ownerId", "updatedAt");
CREATE INDEX "BuildCustomDomain_operationStatus_updatedAt_idx" ON "BuildCustomDomain"("operationStatus", "updatedAt");

ALTER TABLE "BuildCustomDomain"
  ADD CONSTRAINT "BuildCustomDomain_buildProjectId_fkey"
  FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;
