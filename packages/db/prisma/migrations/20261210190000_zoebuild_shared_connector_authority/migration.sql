-- Source-stage foundation; no existing credentials copied, retired or modified.
CREATE TABLE "ConnectorInstallation" (
  "id" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "connectorId" VARCHAR(64) NOT NULL,
  "applicationId" VARCHAR(253) NOT NULL,
  "externalResourceId" VARCHAR(253) NOT NULL,
  "environment" "CommerceProviderEnvironment" NOT NULL,
  "accountLabel" VARCHAR(253) NOT NULL,
  "status" VARCHAR(32) NOT NULL,
  "capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "credentialRevision" INTEGER NOT NULL DEFAULT 0,
  "credentialEnvelope" JSONB,
  "operationId" VARCHAR(64),
  "operationExpiresAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorInstallation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorInstallation_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorInstallation_state_check" CHECK (
    "credentialRevision" >= 0 AND (
      ("status" IN ('authorizing','rotating') AND "operationId" IS NOT NULL AND "operationExpiresAt" IS NOT NULL) OR
      ("status" IN ('active','reauthorization-required','revoked') AND "operationId" IS NULL AND "operationExpiresAt" IS NULL)
    ) AND ("status" <> 'active' OR ("credentialEnvelope" IS NOT NULL AND jsonb_typeof("credentialEnvelope") = 'object' AND "credentialRevision" > 0))
  )
);
CREATE UNIQUE INDEX "ConnectorInstallation_external_identity_key" ON "ConnectorInstallation"("connectorId", "applicationId", "externalResourceId");
CREATE UNIQUE INDEX "ConnectorInstallation_binding_scope_key" ON "ConnectorInstallation"("id", "ownerId", "connectorId", "environment");
CREATE INDEX "ConnectorInstallation_owner_lookup_idx" ON "ConnectorInstallation"("ownerId", "connectorId", "environment", "status");
CREATE TABLE "ConnectorProjectBinding" (
  "id" TEXT NOT NULL,
  "buildProjectId" TEXT NOT NULL,
  "installationId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "connectorId" VARCHAR(64) NOT NULL,
  "environment" "CommerceProviderEnvironment" NOT NULL,
  "capabilities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ConnectorProjectBinding_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ConnectorProjectBinding_buildProjectId_fkey" FOREIGN KEY ("buildProjectId") REFERENCES "BuildProject"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ConnectorProjectBinding_installation_scope_fkey" FOREIGN KEY ("installationId","ownerId","connectorId","environment") REFERENCES "ConnectorInstallation"("id","ownerId","connectorId","environment") ON DELETE CASCADE ON UPDATE RESTRICT
);
CREATE UNIQUE INDEX "ConnectorProjectBinding_project_slot_key" ON "ConnectorProjectBinding"("buildProjectId","connectorId","environment");
CREATE INDEX "ConnectorProjectBinding_installation_idx" ON "ConnectorProjectBinding"("installationId");

-- Existing pending states lack the new consent boundary and cannot be consumed.
ALTER TABLE "CommerceProviderOAuthState" ADD COLUMN "ownerId" TEXT, ADD COLUMN "applicationId" TEXT, ADD COLUMN "requestedScopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
